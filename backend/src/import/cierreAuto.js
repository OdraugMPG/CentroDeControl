// Gestión diaria · Conciliación: cierre automático de cada turno. Al terminar T1, T2 y T3 (horarioT1/T2/T3 de Gestión diaria) se lee la
// Base de stock desde SQL (LOGISTICA_V2.mart.vw_StockActual), se guarda como «Stock al cierre del turno N» y se concilia con la asignación
// del día (cierreConStock, la misma de la carga manual). El T3 que termina a la mañana siguiente se concilia con la jornada en que empezó.
// Si ya hay una conciliación de ese turno (por ejemplo, subida a mano), no se repite.
import { q } from '../db.js';
import { q as qg } from '../gestion/db.js';
import { leerParametros } from '../gestion/services/parametros.js';
import { cierreConStock } from '../gestion/services/tareas.js';
import { leerBaseSql, conexion } from './stockSql.js';

const VENTANA_H = 3;          // hasta cuántas horas después del fin del turno se intenta el cierre
const MAX_INTENTOS = 3, ESPERA_MIN = 20;
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const hm = (s) => { const m = /^(\d{1,2}):(\d{2})/.exec(String(s || '')); return m ? [+m[1], +m[2]] : null; };

/** Inicio y fin de cada turno de una jornada según los horarios de Gestión diaria. */
async function turnosDe(fecha) {
  const p = await leerParametros();
  return [1, 2, 3].map((n) => {
    const [a, b] = String(p[`horarioT${n}`] || '').split('-').map(hm);
    if (!a || !b) return null;
    const ini = new Date(`${fecha}T00:00:00`); ini.setHours(a[0], a[1], 0, 0);
    const fin = new Date(`${fecha}T00:00:00`); fin.setHours(b[0], b[1], 0, 0);
    if (fin <= ini) fin.setDate(fin.getDate() + 1);   // cruza la medianoche (T3)
    if (n > 1) { const t1 = hm(String(p.horarioT1 || '').split('-')[0]); if (t1 && (a[0] * 60 + a[1]) < (t1[0] * 60 + t1[1])) { ini.setDate(ini.getDate() + 1); fin.setDate(fin.getDate() + 1); } }
    return { n, ini, fin };
  }).filter(Boolean);
}

/** Cierra (lee el stock y concilia) un turno de una jornada. */
export async function cerrarTurno(fecha, turno, usuario = 'automático') {
  const { rows: a } = await qg('SELECT id FROM asignaciones WHERE fecha = $1 ORDER BY id DESC LIMIT 1', [fecha]);
  if (!a.length) throw Object.assign(new Error(`No hay asignación del ${fecha} para conciliar.`), { status: 400 });
  const t0 = Date.now();
  const { base, archivo, segLectura } = await leerBaseSql(`cierre T${turno}`);
  const r = await cierreConStock({ base, archivo, fecha, turno });
  const res = { fecha, turno, archivo, carga: r.carga.id, revisadas: r.revisadas, ejecutadas: r.ejecutadas, parciales: r.parciales, revisar: r.revisar, segLectura,
    segundos: Math.round((Date.now() - t0) / 100) / 10, usuario, en: new Date().toISOString() };
  await q('UPDATE cierre_auto SET ultimo = $1::jsonb WHERE id = 1', [JSON.stringify({ ok: true, ...res })]);
  return res;
}

let ocupado = false;
async function tic() {
  if (ocupado) return;
  const { rows: [cfg] } = await q('SELECT activo, intentos FROM cierre_auto WHERE id = 1');
  if (!cfg?.activo || !conexion().lista) return;
  ocupado = true;
  try {
    const ahora = new Date();
    const intentos = cfg.intentos || {};
    for (const d of [-1, 0]) {
      const f = new Date(ahora); f.setDate(f.getDate() + d); const fecha = ymd(f);
      for (const t of await turnosDe(fecha)) {
        if (ahora < t.fin || ahora - t.fin > VENTANA_H * 3600e3) continue;
        const k = `${fecha}|${t.n}`, it = intentos[k] || { n: 0 };
        if (it.ok || it.n >= MAX_INTENTOS || (it.en && ahora - new Date(it.en) < ESPERA_MIN * 60e3)) continue;
        const { rows: ya } = await qg('SELECT 1 FROM conciliaciones WHERE fecha = $1 AND turno = $2 LIMIT 1', [fecha, t.n]);
        const { rows: asig } = await qg('SELECT 1 FROM asignaciones WHERE fecha = $1 LIMIT 1', [fecha]);
        if (ya.length || !asig.length) { intentos[k] = { ...it, ok: true, omitido: ya.length ? 'ya conciliado' : 'sin asignación' }; continue; }
        try { await cerrarTurno(fecha, t.n); intentos[k] = { n: it.n + 1, ok: true, en: new Date().toISOString() }; }
        catch (e) {
          intentos[k] = { n: it.n + 1, en: new Date().toISOString(), error: e.message };
          await q('UPDATE cierre_auto SET ultimo = $1::jsonb WHERE id = 1', [JSON.stringify({ ok: false, fecha, turno: t.n, error: e.message, en: new Date().toISOString() })]);
          console.error(`Cierre automático T${t.n} ${fecha}:`, e.message);
        }
      }
    }
    // se guardan solo los intentos de los últimos días
    const limite = ymd(new Date(ahora.getTime() - 4 * 86400e3));
    for (const k of Object.keys(intentos)) if (k.split('|')[0] < limite) delete intentos[k];
    await q('UPDATE cierre_auto SET intentos = $1::jsonb WHERE id = 1', [JSON.stringify(intentos)]);
  } finally { ocupado = false; }
}
let reloj = null;
export function iniciarCierreAuto() {
  if (reloj) return;
  reloj = setInterval(() => tic().catch((e) => console.error('Cierre automático:', e.message)), 60000);
  setTimeout(() => tic().catch(() => {}), 60000);
}

/** Próximo fin de turno (para el panel de Actualizaciones). */
async function proximoCierre() {
  const ahora = new Date();
  for (const d of [-1, 0, 1]) { const f = new Date(ahora); f.setDate(f.getDate() + d); for (const t of await turnosDe(ymd(f))) if (t.fin > ahora) return t.fin.toISOString(); }
  return null;
}
export async function estadoCierreAuto() {
  const { rows: [a] } = await q('SELECT activo, cambiado_por, cambiado_en, ultimo FROM cierre_auto WHERE id = 1');
  const st = a || { activo: false };
  const c = conexion();
  return { ...st, proxima: st.activo ? await proximoCierre() : null, conexion: { lista: c.lista, falta: c.falta, server: c.server, vista: `${c.vista} (cierre de turno)` },
    leyendo: ocupado, ultimo: st.ultimo ? { ...st.ultimo, segundos: st.ultimo.segundos ?? null } : null };
}
export async function configurarCierreAuto({ activo } = {}, usuario) {
  await q('UPDATE cierre_auto SET activo = $1, cambiado_por = $2, cambiado_en = now() WHERE id = 1', [!!activo, usuario]);
  return estadoCierreAuto();
}
/** «Leer ahora» del panel: cierra el último turno terminado de hoy (o de ayer) que aún no tenga conciliación. */
export async function cierreAhora(usuario) {
  const ahora = new Date();
  for (const d of [0, -1]) {
    const f = new Date(ahora); f.setDate(f.getDate() + d); const fecha = ymd(f);
    const ts = (await turnosDe(fecha)).filter((t) => t.fin <= ahora).reverse();
    for (const t of ts) {
      const { rows: ya } = await qg('SELECT 1 FROM conciliaciones WHERE fecha = $1 AND turno = $2 LIMIT 1', [fecha, t.n]);
      if (!ya.length) return { ...(await estadoCierreAuto()), resultado: await cerrarTurno(fecha, t.n, usuario) };
    }
  }
  throw Object.assign(new Error('No hay turnos terminados sin conciliar (hoy ni ayer).'), { status: 400 });
}
