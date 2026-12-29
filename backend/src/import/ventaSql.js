// Picking por CD desde SQL Server: lee la tabla REPORTE_PKT_PICKING de la base Reports (la misma del archivo de Picking por
// CD) en el servidor de reportes y guarda los días de salida que trae, igual que al subir el archivo. Solo lectura, con la
// conexión CCT_SQL_* de backend/.env; la base y la tabla se pueden cambiar con PICK_SQL_DB y PICK_SQL_VISTA.
// La tabla es una ventana móvil por FECHA_SALIDA y su día más antiguo pierde líneas: un día ya pasado que viene con menos
// unidades que las ya cargadas no se reemplaza (se informa como omitido).
// Actualización automática: si está encendida (tabla venta_auto), el servidor revisa cada minuto y lee la tabla cuando
// pasaron «cada_min» minutos desde la última lectura. Un bloqueo de Postgres evita que dos servidores la lean a la vez.
import { q, pool } from '../db.js';
import { cargarVentaCdFilas } from '../gestion/services/participacionCd.js';
import { conexion as conexionCct, leerVistaCct } from './pedidosSql.js';

const basePick = () => (process.env.PICK_SQL_DB || '').trim() || 'Reports';
const vistaPick = () => (process.env.PICK_SQL_VISTA || '').trim() || 'dbo.REPORTE_PKT_PICKING';
export const conexion = () => ({ ...conexionCct(), database: basePick(), vista: vistaPick() });
// La tabla ahora guarda un mes completo (más de un millón de filas, 50 columnas): se leen solo los últimos días de salida
// (los anteriores ya están cargados y protegidos) y solo las columnas que usa la carga. PICK_SQL_DIAS cambia los días (4 por defecto).
const diasPick = () => Math.min(31, Math.max(1, Number(process.env.PICK_SQL_DIAS) || 4));
const COLS_PICK = ['SKU', 'DESCRIPCION', 'QTY_PICKING', 'QTY', 'DPTO', 'CD_PICKING', 'FACILITY', 'TIPO_PICKING', 'DESC_ESTADO', 'ESTADO', 'SOLICITUD', 'FECHA_SALIDA', 'FECHA_PICKING'];

export async function cargarVentaSql() {
  const t0 = Date.now();
  const { filas, vista } = await leerVistaCct(vistaPick(), `[FECHA_SALIDA] >= DATEADD(day, -${diasPick()}, CAST(GETDATE() AS date))`, basePick(), COLS_PICK);
  if (!filas.length) throw new Error(`La tabla ${vista} no trajo filas.`);
  const ahora = new Date().toLocaleString('es-CL', { dateStyle: 'short', timeStyle: 'short', hourCycle: 'h23' });
  const r = await cargarVentaCdFilas(filas, `SQL ${basePick()}.${vista} (${ahora})`, { proteger: true });
  return { lineas: r.filas, leidas: filas.length, dias: r.dias, desde: r.desde, hasta: r.hasta, anuladas: r.anuladas, omitidos: r.omitidos, segundos: Math.round((Date.now() - t0) / 100) / 10 };
}

// ---- actualización automática ----
const BLOQUEO = 7741315;
let ocupado = false;
async function registrar(c, ultimo) {
  await c.query('UPDATE venta_auto SET ultima_revision = now(), ultimo = $1::jsonb WHERE id = 1', [JSON.stringify({ en: new Date().toISOString(), ...ultimo })]);
}
async function ejecutar({ siVence }) {
  if (ocupado) throw Object.assign(new Error('Ya se está leyendo la tabla de Picking por CD.'), { status: 409 });
  ocupado = true;
  const c = await pool.connect();
  try {
    const { rows: [cfg] } = await c.query('SELECT activo, cada_min, ultima_revision FROM venta_auto WHERE id = 1');
    if (siVence && (!cfg?.activo || !conexion().lista || (cfg.ultima_revision && Date.now() - new Date(cfg.ultima_revision).getTime() < cfg.cada_min * 60000 - 5000))) return null;
    const { rows: [l] } = await c.query('SELECT pg_try_advisory_lock($1) AS ok', [BLOQUEO]);
    if (!l.ok) return null;
    try {
      const r = await cargarVentaSql();
      await registrar(c, { ok: true, ...r });
      return r;
    } catch (e) {
      await registrar(c, { ok: false, error: e.message });
      throw e;
    } finally { await c.query('SELECT pg_advisory_unlock($1)', [BLOQUEO]); }
  } finally { c.release(); ocupado = false; }
}
let reloj = null;
export function iniciarVentaSql() {
  if (reloj) return;
  const tic = () => ejecutar({ siVence: true }).catch((e) => console.error('Picking por CD desde SQL:', e.message));
  reloj = setInterval(tic, 60000);
  setTimeout(tic, 40000);
}
export async function estadoVentaSql() {
  const { rows: [a] } = await q('SELECT activo, cada_min, cambiado_por, cambiado_en, ultima_revision, ultimo FROM venta_auto WHERE id = 1');
  const { lista, falta, server, database, vista, user } = conexion();
  const st = a || { activo: false, cada_min: 60 };
  const proxima = st.activo && lista ? new Date((st.ultima_revision ? new Date(st.ultima_revision).getTime() : Date.now()) + st.cada_min * 60000).toISOString() : null;
  return { ...st, proxima, conexion: { lista, falta, server, database, vista, usuario: user || null }, leyendo: ocupado };
}
export async function configurarVentaSql({ activo, cadaMin } = {}, usuario) {
  const m = Math.min(1440, Math.max(5, Math.round(Number(cadaMin) || 60)));
  await q('UPDATE venta_auto SET activo = $1, cada_min = $2, cambiado_por = $3, cambiado_en = now() WHERE id = 1', [!!activo, m, usuario]);
  return estadoVentaSql();
}
export async function actualizarVentaSql() {
  const r = await ejecutar({ siVence: false });
  return { ...(await estadoVentaSql()), resultado: r };
}
