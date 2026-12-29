// KiSoft: lectura automática de los reportes que se descargan del aplicativo KiSoft (a mano o con el robot) a sus carpetas, como la
// trazabilidad de Active. En cada revisión se toma el archivo más nuevo de cada carpeta y, si cambió desde la última carga, se carga con
// la misma función que la carga manual:
//   Top_Articles  → Distribución de totes OSR (Article number, Stock, Stock locations, FULL / HALF / QUARTER)
//   OSR_Capacity  → Capacidad del OSR por rack line (grilla «Aisle capacity»)
//   Load units    → Totes vacíos del OSR (foto del día de la descarga)
// KiSoft deja abierto el archivo exportado después de guardarlo: se lee igual (Windows permite leerlo en modo compartido).
import fs from 'node:fs';
import path from 'node:path';
import { q, pool } from '../db.js';
import { cargarDistribucionOsr, cargarCapacidadOsr } from '../gestion/services/totesOsr.js';
import { cargarVaciosOsr } from '../gestion/services/vaciosOsr.js';

const BASE = process.env.KISOFT_CARPETA || 'C:\\CENCOSUD\\Warehouse_Capacity';
const EXT = /\.(csv|xlsx|xls)$/i;
const ESTABLE_MS = 20000;   // un archivo modificado hace menos de esto puede estar escribiéndose: se espera a la próxima revisión
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export const CARPETAS = [
  { k: 'top', nombre: 'Top articles → Distribución de totes OSR', carpeta: 'Top_Articles', cargar: (b, n) => cargarDistribucionOsr(b, n) },
  { k: 'capacidad', nombre: 'OSR Capacity (Aisle capacity) → Capacidad del OSR', carpeta: 'OSR_Capacity', cargar: (b, n) => cargarCapacidadOsr(b, n) },
  { k: 'vacios', nombre: 'Load units → Totes vacíos del OSR', carpeta: 'Load units', cargar: (b, n, f) => cargarVaciosOsr(b, n, f) },
];

/** Archivo más nuevo de una carpeta (o null). */
function masNuevo(dir) {
  let mejor = null;
  for (const n of fs.readdirSync(dir)) {
    if (!EXT.test(n) || n.startsWith('~$')) continue;
    const st = fs.statSync(path.join(dir, n));
    if (st.isFile() && (!mejor || st.mtimeMs > mejor.mtime)) mejor = { nombre: n, mtime: st.mtimeMs, tam: st.size };
  }
  return mejor;
}

/** Revisa las carpetas y carga lo nuevo. forzar = vuelve a cargar el archivo más nuevo aunque ya se haya cargado. */
export async function revisarCarpetas({ forzar = false } = {}) {
  const { rows: [st] } = await q('SELECT cargados FROM kisoft_auto WHERE id = 1');
  const cargados = st?.cargados || {};
  const res = [];
  for (const C of CARPETAS) {
    const dir = path.join(BASE, C.carpeta);
    try {
      if (!fs.existsSync(dir)) { res.push({ k: C.k, nombre: C.nombre, estado: 'sin carpeta', detalle: dir }); continue; }
      const a = masNuevo(dir);
      if (!a) { res.push({ k: C.k, nombre: C.nombre, estado: 'carpeta vacía' }); continue; }
      const ant = cargados[C.k];
      if (!forzar && ant && ant.nombre === a.nombre && ant.mtime === a.mtime) { res.push({ k: C.k, nombre: C.nombre, estado: 'sin cambios', archivo: a.nombre }); continue; }
      if (Date.now() - a.mtime < ESTABLE_MS) { res.push({ k: C.k, nombre: C.nombre, estado: 'escribiéndose', archivo: a.nombre }); continue; }
      const t0 = Date.now();
      const r = await C.cargar(fs.readFileSync(path.join(dir, a.nombre)), a.nombre, ymd(new Date(a.mtime)));
      cargados[C.k] = { nombre: a.nombre, mtime: a.mtime, en: new Date().toISOString(), resumen: resumen(C.k, r) };
      res.push({ k: C.k, nombre: C.nombre, estado: 'cargado', archivo: a.nombre, segundos: Math.round((Date.now() - t0) / 100) / 10, resumen: cargados[C.k].resumen });
    } catch (e) {
      res.push({ k: C.k, nombre: C.nombre, estado: 'error', error: e.message });
    }
  }
  await q('UPDATE kisoft_auto SET cargados = $1::jsonb WHERE id = 1', [JSON.stringify(cargados)]);
  return res;
}

function resumen(k, r) {
  if (k === 'top') return `${r.skus} SKU · ${Math.round(r.totes)} totes`;
  if (k === 'capacidad') return `${r.lineas} rack lines · ${r.occupied} de ${r.positions} posiciones ocupadas`;
  return `${r.fecha} · ${r.vacios} totes vacíos de ${r.filas}`;
}

// ---- revisión automática (mismo esquema que las demás actualizaciones) ----
const BLOQUEO = 7741320;
let ocupado = false;
async function ejecutar({ siVence, forzar = false }) {
  if (ocupado) throw Object.assign(new Error('Ya se están revisando las carpetas de KiSoft.'), { status: 409 });
  ocupado = true;
  const c = await pool.connect();
  try {
    const { rows: [cfg] } = await c.query('SELECT activo, cada_min, ultima_revision FROM kisoft_auto WHERE id = 1');
    if (siVence && (!cfg?.activo || (cfg.ultima_revision && Date.now() - new Date(cfg.ultima_revision).getTime() < cfg.cada_min * 60000 - 5000))) return null;
    const { rows: [l] } = await c.query('SELECT pg_try_advisory_lock($1) AS ok', [BLOQUEO]);
    if (!l.ok) return null;
    const t0 = Date.now();
    try {
      const r = await revisarCarpetas({ forzar });
      const err = r.filter((x) => x.estado === 'error');
      await c.query('UPDATE kisoft_auto SET ultima_revision = now(), ultimo = $1::jsonb WHERE id = 1',
        [JSON.stringify({ en: new Date().toISOString(), ok: !err.length, error: err.length ? err.map((x) => `${x.nombre}: ${x.error}`).join(' · ') : null, segundos: Math.round((Date.now() - t0) / 100) / 10, carpetas: r })]);
      return r;
    } finally { await c.query('SELECT pg_advisory_unlock($1)', [BLOQUEO]); }
  } finally { c.release(); ocupado = false; }
}
let reloj = null;
export function iniciarKisoftCarpetas() {
  if (reloj) return;
  const tic = () => ejecutar({ siVence: true }).catch((e) => console.error('KiSoft (carpetas):', e.message));
  reloj = setInterval(tic, 60000);
  setTimeout(tic, 40000);
}
export async function estadoKisoftCarpetas() {
  const { rows: [a] } = await q('SELECT activo, cada_min, cambiado_por, cambiado_en, ultima_revision, ultimo, cargados FROM kisoft_auto WHERE id = 1');
  const st = a || { activo: false, cada_min: 15, cargados: {} };
  const proxima = st.activo ? new Date((st.ultima_revision ? new Date(st.ultima_revision).getTime() : Date.now()) + st.cada_min * 60000).toISOString() : null;
  return { ...st, proxima, carpeta: BASE, carpetas: CARPETAS.map((C) => ({ k: C.k, nombre: C.nombre, carpeta: path.join(BASE, C.carpeta), ultimo: st.cargados?.[C.k] || null })),
    conexion: { lista: fs.existsSync(BASE), falta: fs.existsSync(BASE) ? [] : [BASE], vista: BASE }, leyendo: ocupado };
}
export async function configurarKisoftCarpetas({ activo, cadaMin } = {}, usuario) {
  const m = Math.min(1440, Math.max(5, Math.round(Number(cadaMin) || 15)));
  await q('UPDATE kisoft_auto SET activo = $1, cada_min = $2, cambiado_por = $3, cambiado_en = now() WHERE id = 1', [!!activo, m, usuario]);
  return estadoKisoftCarpetas();
}
/** Revisar ahora (botón): vuelve a cargar el archivo más nuevo de cada carpeta aunque ya se haya cargado. */
export async function actualizarKisoftCarpetas() {
  const r = await ejecutar({ siVence: false, forzar: true });
  return { ...(await estadoKisoftCarpetas()), resultado: r };
}
