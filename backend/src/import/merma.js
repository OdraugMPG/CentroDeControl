// Base de merma (BASE_MERMA.xlsx, hoja con ID_REGISTRO, FECHA_ACTA, LPN, SKU, MOTIVO…): carga manual desde Datos o lectura
// automática del archivo en una ruta del equipo donde corre el servidor (cuando cambia su fecha de modificación).
// El archivo es acumulado: cada carga reemplaza la base completa.
import fs from 'fs/promises';
import path from 'path';
import XLSX from 'xlsx';
import { q, pool } from '../db.js';

const err = (m) => Object.assign(new Error(m), { status: 400 });
const EMPRESAS = [['ACTAPARIS', 'Paris'], ['ACTATIANEL', 'Tianel'], ['ACTAMP', 'Manpower'], ['ACTAALS', 'Alcansa'], ['ACTAECR', 'ECR'], ['ACTADECCO', 'Decco'], ['OTRO', 'Otro']];
const si = (v) => v === true || /^(verdadero|true|1|x|si|sí)$/i.test(String(v ?? '').trim());
const t = (v) => { const s = String(v ?? '').trim(); return s === '' || s === '-' ? null : s; };
// «2026/12/14 09:56:26», «14-12-2026 9:56» o fecha de Excel → 'YYYY-MM-DD HH:MM:SS'
function fechaHora(v) {
  if (v instanceof Date) { const d = new Date(v.getTime() - v.getTimezoneOffset() * 60000); return d.toISOString().slice(0, 19).replace('T', ' '); }
  const s = String(v ?? '').trim();
  let m = s.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')} ${(m[4] || '0').padStart(2, '0')}:${m[5] || '00'}:${m[6] || '00'}`;
  m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')} ${(m[4] || '0').padStart(2, '0')}:${m[5] || '00'}:${m[6] || '00'}` : null;
}

export function leerMerma(buffer) {
  let wb;
  try { wb = XLSX.read(buffer, { dense: true, raw: false }); } catch { throw err('No se pudo leer el archivo: debe ser el Excel de la base de merma.'); }
  for (const nombre of [...wb.SheetNames].sort((a) => (a === 'BASE' ? -1 : 1))) {
    const l = XLSX.utils.sheet_to_json(wb.Sheets[nombre], { defval: null, raw: false });
    if (!l.length || !['ID_REGISTRO', 'LPN', 'SKU', 'MOTIVO'].every((c) => c in l[0])) continue;
    const vistos = new Set();
    const R = [];
    for (const x of l) {
      const id = t(x.ID_REGISTRO);
      if (!id || vistos.has(id) || !(t(x.LPN) || t(x.SKU))) continue;
      vistos.add(id);
      R.push({
        id_registro: id, fecha: fechaHora(x.FECHA_ACTA), lpn: t(x.LPN)?.toUpperCase() ?? null, carton: t(x.CARTON)?.toUpperCase() ?? null, sku: t(x.SKU),
        descripcion: t(x.DESCRIPCION), motivo: t(x.MOTIVO), zona: t(x.ZONA), area: t(x.AREA), cantidad: Number(x.CANT) || 0, ubicacion: t(x.UBIC),
        estado: t(x.ESTADO), impreso: si(x.IMPRESO), empresa: EMPRESAS.filter(([c]) => si(x[c])).map(([, nom]) => nom).join(' + ') || 'Sin empresa',
        generador: t(x.GENERADOR), supervisor: t(x.SUPERVISOR), ingresador: t(x.INGRESADOR), num_acta: t(x.NUM_ACTA), tote: t(x.TOTE),
      });
    }
    if (R.length) return R;
  }
  throw err('No se encontró una hoja con las columnas ID_REGISTRO, LPN, SKU y MOTIVO.');
}

let cargando = false;
export async function importarMerma(buffer, archivo, { usuario = null, origen = 'manual', modificado = null } = {}) {
  if (cargando) throw err('Ya se está cargando la base de merma; espera a que termine.');
  cargando = true;
  const t0 = Date.now();
  try {
    const R = leerMerma(buffer);
    const fechas = R.map((x) => x.fecha).filter(Boolean).sort();
    const cols = Object.keys(R[0]);
    const tipos = { fecha: 'timestamp', cantidad: 'numeric', impreso: 'boolean' };
    const cn = await pool.connect();
    try {
      await cn.query('BEGIN');
      await cn.query('DELETE FROM merma');
      for (let i = 0; i < R.length; i += 5000) {
        await cn.query(`INSERT INTO merma (${cols.join(', ')}) SELECT ${cols.join(', ')} FROM jsonb_to_recordset($1::jsonb) AS x(${cols.map((c) => `${c} ${tipos[c] || 'text'}`).join(', ')})`,
          [JSON.stringify(R.slice(i, i + 5000))]);
      }
      const seg = Math.round((Date.now() - t0) / 100) / 10;
      const { rows: [c] } = await cn.query(`INSERT INTO merma_carga (archivo, origen, modificado, cargado_por, filas, desde, hasta, segundos) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
        [archivo, origen, modificado, usuario, R.length, fechas[0] || null, fechas[fechas.length - 1] || null, seg]);
      await cn.query('COMMIT');
      return { ...c, motivos: Object.entries(R.reduce((m, x) => { m[x.motivo || '—'] = (m[x.motivo || '—'] || 0) + 1; return m; }, {})).sort((a, b) => b[1] - a[1]).slice(0, 6) };
    } catch (e) {
      await cn.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      cn.release();
    }
  } finally {
    cargando = false;
  }
}

// ---------- lectura automática desde la ruta ----------
export async function estadoMerma() {
  const [{ rows: [cfg] }, { rows: cargas }] = await Promise.all([
    q('SELECT ruta, activo, cada_min, ultimo, cambiado_por, cambiado_en FROM merma_config WHERE id = 1'),
    q('SELECT id, archivo, origen, modificado, cargado_por, cargado_en, filas, desde, hasta, segundos FROM merma_carga ORDER BY id DESC LIMIT 10'),
  ]);
  let archivo = null;
  if (cfg?.ruta) { try { const s = await fs.stat(cfg.ruta); archivo = { existe: true, modificado: s.mtime, mb: Math.round(s.size / 1e5) / 10 }; } catch { archivo = { existe: false }; } }
  return { ...cfg, archivo, cargando, cargas };
}

export async function configurarMerma({ ruta, activo, cadaMin }, usuario = null) {
  const r = ruta === undefined ? undefined : String(ruta || '').trim() || null;
  if (r && !/\.xls[xmb]?$/i.test(r)) throw err('La ruta debe apuntar a un archivo Excel (.xlsx).');
  const cada = cadaMin === undefined ? undefined : Math.min(1440, Math.max(5, Math.round(Number(cadaMin) || 30)));
  await q(`UPDATE merma_config SET ruta = COALESCE($1, ruta), activo = COALESCE($2, activo), cada_min = COALESCE($3, cada_min), cambiado_por = $4, cambiado_en = now() WHERE id = 1`,
    [r === undefined ? null : r, activo === undefined ? null : !!activo, cada ?? null, usuario]);
  if (r === null && ruta !== undefined) await q('UPDATE merma_config SET ruta = NULL, activo = false WHERE id = 1');
  return estadoMerma();
}

/** Lee el archivo de la ruta. forzar: aunque no haya cambiado desde la última carga. */
export async function actualizarMerma({ forzar = false, usuario = null } = {}) {
  const { rows: [cfg] } = await q('SELECT ruta FROM merma_config WHERE id = 1');
  if (!cfg?.ruta) throw err('Configura primero la ruta del archivo.');
  let s;
  try { s = await fs.stat(cfg.ruta); } catch { throw err(`No se encontró el archivo ${cfg.ruta} en el equipo del servidor.`); }
  const { rows: [ult] } = await q(`SELECT modificado FROM merma_carga WHERE origen = 'ruta' ORDER BY id DESC LIMIT 1`);
  if (!forzar && ult?.modificado && new Date(ult.modificado).getTime() >= s.mtime.getTime()) return { sinCambios: true, modificado: s.mtime };
  try {
    const c = await importarMerma(await fs.readFile(cfg.ruta), path.basename(cfg.ruta), { usuario: usuario || 'Automático', origen: 'ruta', modificado: s.mtime });
    await q('UPDATE merma_config SET ultimo = $1 WHERE id = 1', [{ ok: true, en: new Date(), filas: c.filas, segundos: Number(c.segundos), modificado: s.mtime }]);
    return { carga: c };
  } catch (e) {
    await q('UPDATE merma_config SET ultimo = $1 WHERE id = 1', [{ ok: false, en: new Date(), error: e.message }]);
    throw e;
  }
}

let ultimaRevision = 0;
/** Cada minuto revisa si toca leer el archivo (según cada_min) y lo carga solo si cambió. */
export function iniciarMerma() {
  const tick = async () => {
    try {
      const { rows: [cfg] } = await q('SELECT ruta, activo, cada_min FROM merma_config WHERE id = 1');
      if (!cfg?.activo || !cfg.ruta || cargando || Date.now() - ultimaRevision < cfg.cada_min * 60000) return;
      ultimaRevision = Date.now();
      const r = await actualizarMerma();
      if (r.carga) console.log(`Base de merma actualizada desde la ruta: ${r.carga.filas} registros.`);
    } catch (e) { console.error('Base de merma (lectura automática):', e.message); }
  };
  setTimeout(tick, 20000);
  setInterval(tick, 60000);
}
