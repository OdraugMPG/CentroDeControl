// Almacenado desde SQL Server: lee la tabla ALMACENADOS de la base Reports (la misma del archivo ALM_, seguimiento del
// almacenamiento) en el servidor de reportes. Solo lectura, con la conexión CCT_SQL_* de backend/.env; la base y la tabla se
// pueden cambiar con ALM_SQL_DB (por defecto Reports) y ALM_SQL_VISTA (por defecto dbo.ALMACENADOS).
// La tabla es una ventana móvil de unos 3 días y su día más antiguo viene cortado: en cada día se reemplaza solo desde la
// primera hora que trae, así lo anterior ya cargado no se pierde.
// Actualización automática: si está encendida (tabla almacenado_auto), el servidor revisa cada minuto y lee la tabla cuando
// pasaron «cada_min» minutos desde la última lectura. Un bloqueo de Postgres evita que dos servidores la lean a la vez.
import { q, pool } from '../db.js';
import { normHeader } from './excel.js';
import { guardarAlmacenado } from './almacenado.js';
import { conexion as conexionCct, leerVistaCct } from './pedidosSql.js';

const baseAlm = () => (process.env.ALM_SQL_DB || '').trim() || 'Reports';
const vistaAlm = () => (process.env.ALM_SQL_VISTA || '').trim() || 'dbo.ALMACENADOS';
export const conexion = () => ({ ...conexionCct(), database: baseAlm(), vista: vistaAlm() });

/** Lee la tabla y guarda lo almacenado de los días que trae (cada día desde su primera hora). */
export async function cargarAlmacenadoSql({ usuario = null } = {}) {
  const t0 = Date.now();
  const { filas: crudas, vista } = await leerVistaCct(vistaAlm(), '', baseAlm());
  if (!crudas.length) throw new Error(`La tabla ${vista} no trajo filas.`);
  const filas = crudas.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [normHeader(k), v])));
  const faltan = ['QUANTITY', 'ITEM_ID', 'F_MOD'].filter((k) => !(k in filas[0]));
  if (faltan.length) throw new Error(`La tabla ${vista} no trae las columnas ${faltan.join(', ')}.`);
  const ahora = new Date().toLocaleString('es-CL', { dateStyle: 'short', timeStyle: 'short', hourCycle: 'h23' });
  const carga = await guardarAlmacenado(filas, `SQL ${baseAlm()}.${vista} (${ahora})`, usuario, { desdeHora: true });
  const R = carga.resumen || {};
  return { filas: carga.filas, lpns: R.lpns ?? null, unidades: R.unidades ?? null, desde: R.desde, hasta: R.hasta, segundos: Math.round((Date.now() - t0) / 100) / 10 };
}

// ---- actualización automática ----
const BLOQUEO = 7741314;
let ocupado = false;
async function registrar(c, ultimo) {
  await c.query('UPDATE almacenado_auto SET ultima_revision = now(), ultimo = $1::jsonb WHERE id = 1', [JSON.stringify({ en: new Date().toISOString(), ...ultimo })]);
}
async function ejecutar({ usuario, siVence }) {
  if (ocupado) throw Object.assign(new Error('Ya se está leyendo la tabla de Almacenado.'), { status: 409 });
  ocupado = true;
  const c = await pool.connect();
  try {
    const { rows: [cfg] } = await c.query('SELECT activo, cada_min, ultima_revision FROM almacenado_auto WHERE id = 1');
    if (siVence && (!cfg?.activo || !conexion().lista || (cfg.ultima_revision && Date.now() - new Date(cfg.ultima_revision).getTime() < cfg.cada_min * 60000 - 5000))) return null;
    const { rows: [l] } = await c.query('SELECT pg_try_advisory_lock($1) AS ok', [BLOQUEO]);
    if (!l.ok) return null;
    try {
      const r = await cargarAlmacenadoSql({ usuario });
      await registrar(c, { ok: true, ...r });
      return r;
    } catch (e) {
      await registrar(c, { ok: false, error: e.message });
      throw e;
    } finally { await c.query('SELECT pg_advisory_unlock($1)', [BLOQUEO]); }
  } finally { c.release(); ocupado = false; }
}
let reloj = null;
export function iniciarAlmacenadoSql() {
  if (reloj) return;
  const tic = () => ejecutar({ usuario: 'actualización automática (SQL)', siVence: true }).catch((e) => console.error('Almacenado desde SQL:', e.message));
  reloj = setInterval(tic, 60000);
  setTimeout(tic, 35000);
}
export async function estadoAlmacenadoSql() {
  const { rows: [a] } = await q('SELECT activo, cada_min, cambiado_por, cambiado_en, ultima_revision, ultimo FROM almacenado_auto WHERE id = 1');
  const { lista, falta, server, database, vista, user } = conexion();
  const st = a || { activo: false, cada_min: 60 };
  const proxima = st.activo && lista ? new Date((st.ultima_revision ? new Date(st.ultima_revision).getTime() : Date.now()) + st.cada_min * 60000).toISOString() : null;
  return { ...st, proxima, conexion: { lista, falta, server, database, vista, usuario: user || null }, leyendo: ocupado };
}
export async function configurarAlmacenadoSql({ activo, cadaMin } = {}, usuario) {
  const m = Math.min(1440, Math.max(5, Math.round(Number(cadaMin) || 60)));
  await q('UPDATE almacenado_auto SET activo = $1, cada_min = $2, cambiado_por = $3, cambiado_en = now() WHERE id = 1', [!!activo, m, usuario]);
  return estadoAlmacenadoSql();
}
export async function actualizarAlmacenadoSql(usuario) {
  const r = await ejecutar({ usuario, siVence: false });
  return { ...(await estadoAlmacenadoSql()), resultado: r };
}
