// Resultado de la toma de inventario desde SQL Server: lee la vista VW_REPORTE_INVENTARIO_HISTORICO de la base Proyectos
// (la misma del archivo Historico_APP_INVE) en el servidor de reportes y guarda los días que trae, igual que al subir el
// archivo. Solo lectura, con la conexión CCT_SQL_* de backend/.env; la base y la vista se pueden cambiar con INV_SQL_DB e
// INV_SQL_VISTA. La vista guarda todo el historial: en cada lectura solo se toman los últimos DIAS días de toma (FECHA),
// completos, para que sea liviana; los días anteriores ya cargados quedan como están.
// Actualización automática: si está encendida (tabla inventario_auto), el servidor revisa cada minuto y lee la vista cuando
// pasaron «cada_min» minutos desde la última lectura. Un bloqueo de Postgres evita que dos servidores la lean a la vez.
import { q, pool } from '../db.js';
import { normHeader } from './excel.js';
import { cargarResultadoFilas } from '../services/inventarioCe.js';
import { conexion as conexionCct, leerVistaCct } from './pedidosSql.js';

const DIAS = 45;
const baseInv = () => (process.env.INV_SQL_DB || '').trim() || 'Proyectos';
const vistaInv = () => (process.env.INV_SQL_VISTA || '').trim() || 'VW_REPORTE_INVENTARIO_HISTORICO';
export const conexion = () => ({ ...conexionCct(), database: baseInv(), vista: vistaInv() });

export async function cargarInventarioSql() {
  const t0 = Date.now();
  // FECHA viene como texto dd-mm-aaaa (estilo 105 de SQL Server)
  const { filas: crudas, vista } = await leerVistaCct(vistaInv(), `TRY_CONVERT(date, [FECHA], 105) >= DATEADD(day, -${DIAS}, CAST(GETDATE() AS date))`, baseInv());
  const segundos = () => Math.round((Date.now() - t0) / 100) / 10;
  if (!crudas.length) return { filas: 0, sinTomas: true, dias: DIAS, segundos: segundos() };
  const filas = crudas.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [normHeader(k), v])));
  const faltan = ['UBICACION', 'CD', 'CONTADO', 'SISTEMA', 'FECHA'].filter((k) => !(k in filas[0]));
  if (faltan.length) throw new Error(`La vista ${vista} no trae las columnas ${faltan.join(', ')}.`);
  const ahora = new Date().toLocaleString('es-CL', { dateStyle: 'short', timeStyle: 'short', hourCycle: 'h23' });
  const r = await cargarResultadoFilas(filas, `SQL ${baseInv()}.${vista} (${ahora})`);
  return { filas: r.filas, ubicaciones: r.ubicaciones, desde: r.desde, hasta: r.hasta, tareas: r.tareas, segundos: segundos() };
}

// ---- actualización automática ----
const BLOQUEO = 7741316;
let ocupado = false;
async function registrar(c, ultimo) {
  await c.query('UPDATE inventario_auto SET ultima_revision = now(), ultimo = $1::jsonb WHERE id = 1', [JSON.stringify({ en: new Date().toISOString(), ...ultimo })]);
}
async function ejecutar({ siVence }) {
  if (ocupado) throw Object.assign(new Error('Ya se está leyendo la vista del resultado de inventario.'), { status: 409 });
  ocupado = true;
  const c = await pool.connect();
  try {
    const { rows: [cfg] } = await c.query('SELECT activo, cada_min, ultima_revision FROM inventario_auto WHERE id = 1');
    if (siVence && (!cfg?.activo || !conexion().lista || (cfg.ultima_revision && Date.now() - new Date(cfg.ultima_revision).getTime() < cfg.cada_min * 60000 - 5000))) return null;
    const { rows: [l] } = await c.query('SELECT pg_try_advisory_lock($1) AS ok', [BLOQUEO]);
    if (!l.ok) return null;
    try {
      const r = await cargarInventarioSql();
      await registrar(c, { ok: true, ...r });
      return r;
    } catch (e) {
      await registrar(c, { ok: false, error: e.message });
      throw e;
    } finally { await c.query('SELECT pg_advisory_unlock($1)', [BLOQUEO]); }
  } finally { c.release(); ocupado = false; }
}
let reloj = null;
export function iniciarInventarioSql() {
  if (reloj) return;
  const tic = () => ejecutar({ siVence: true }).catch((e) => console.error('Resultado de inventario desde SQL:', e.message));
  reloj = setInterval(tic, 60000);
  setTimeout(tic, 45000);
}
export async function estadoInventarioSql() {
  const { rows: [a] } = await q('SELECT activo, cada_min, cambiado_por, cambiado_en, ultima_revision, ultimo FROM inventario_auto WHERE id = 1');
  const { lista, falta, server, database, vista, user } = conexion();
  const st = a || { activo: false, cada_min: 60 };
  const proxima = st.activo && lista ? new Date((st.ultima_revision ? new Date(st.ultima_revision).getTime() : Date.now()) + st.cada_min * 60000).toISOString() : null;
  return { ...st, proxima, dias: DIAS, conexion: { lista, falta, server, database, vista, usuario: user || null }, leyendo: ocupado };
}
export async function configurarInventarioSql({ activo, cadaMin } = {}, usuario) {
  const m = Math.min(1440, Math.max(5, Math.round(Number(cadaMin) || 60)));
  await q('UPDATE inventario_auto SET activo = $1, cada_min = $2, cambiado_por = $3, cambiado_en = now() WHERE id = 1', [!!activo, m, usuario]);
  return estadoInventarioSql();
}
export async function actualizarInventarioSql() {
  const r = await ejecutar({ siVence: false });
  return { ...(await estadoInventarioSql()), resultado: r };
}
