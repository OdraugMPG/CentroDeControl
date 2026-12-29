// Flujo de pedidos desde SQL Server: lee la vista CCT_LITE_A (la misma que trae la hoja BASE3 de «CCTrabajo 100.xlsx») y
// la carga como una extracción nueva, igual que al subir el archivo. Solo lectura. La conexión va en backend/.env:
//   CCT_SQL_SERVER=servidor\instancia   CCT_SQL_DB=100   CCT_SQL_VISTA=dbo.CCT_LITE_A (opcional)
//   CCT_SQL_USER / CCT_SQL_PASSWORD (usuario de SQL Server)
// Actualización automática: si está encendida (tabla pedidos_auto), el servidor revisa cada minuto y lee la vista cuando
// pasaron «cada_min» minutos desde la última lectura. Un bloqueo de Postgres evita que dos servidores la lean a la vez.
import sql from 'mssql';
import { q, pool } from '../db.js';
import { normHeader } from './excel.js';
import { guardarPedidos } from './pedidos.js';

const env = (k) => (process.env[k] || '').trim();
const VISTA_OK = /^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+)?$/;

/** Configuración de la conexión (sin la clave) y si está completa. */
export function conexion() {
  const vista = env('CCT_SQL_VISTA') || 'dbo.CCT_LITE_A';
  const c = { server: env('CCT_SQL_SERVER'), database: env('CCT_SQL_DB'), user: env('CCT_SQL_USER'), vista };
  const falta = [!c.server && 'CCT_SQL_SERVER', !c.database && 'CCT_SQL_DB', !c.user && 'CCT_SQL_USER', !env('CCT_SQL_PASSWORD') && 'CCT_SQL_PASSWORD',
    !VISTA_OK.test(vista) && 'CCT_SQL_VISTA (nombre inválido)'].filter(Boolean);
  return { ...c, lista: !falta.length, falta };
}

/** Lee la vista de Flujo de pedidos completa. */
const leerVista = () => leerVistaCct(conexion().vista);

/** Lee una vista del servidor de reportes (conexión CCT_SQL_*), con un filtro opcional fijo del código (no del usuario) y,
 *  si se indican, solo esas columnas. Las fechas de SQL Server se toman como hora local (useUTC: false), como las del Excel.
 *  Las lecturas van de a una (cola): al iniciar el servidor todas las automáticas están vencidas y, leídas a la vez,
 *  juntaban en memoria varias tablas grandes hasta agotar la memoria del proceso. */
let colaSql = Promise.resolve();
export function leerVistaCct(vista, donde = '', base = null, columnas = null) {
  return enColaSql(() => leerVistaCctAhora(vista, donde, base, columnas));
}
/** Pone una lectura de SQL Server (de cualquier servidor) en la misma cola, para no leer dos tablas grandes a la vez. */
export function enColaSql(fn) {
  const turno = colaSql.then(fn);
  colaSql = turno.catch(() => {});
  return turno;
}
const COLUMNA_OK = /^[A-Za-z0-9_ ]+$/;
async function leerVistaCctAhora(vista, donde = '', base = null, columnas = null) {
  const c = { ...conexion(), vista, ...(base ? { database: base } : {}) };   // otra base del mismo servidor (p. ej. Reports)
  if (!c.lista) throw Object.assign(new Error(`Falta configurar en backend/.env: ${c.falta.join(', ')}.`), { status: 400 });
  if (!VISTA_OK.test(vista)) throw Object.assign(new Error(`Nombre de vista inválido: ${vista}.`), { status: 400 });
  const [server, instanceName] = c.server.split('\\');     // «servidor\instancia» (instancia con nombre)
  const cfg = {
    server, database: c.database, user: c.user, password: env('CCT_SQL_PASSWORD'),
    connectionTimeout: 20000, requestTimeout: 300000, pool: { max: 1, min: 0, idleTimeoutMillis: 1000 },
    options: { ...(instanceName ? { instanceName } : {}), encrypt: false, trustServerCertificate: true, useUTC: false, readOnlyIntent: true, appName: 'Centro de control CD' },
  };
  const cn = new sql.ConnectionPool(cfg);
  await cn.connect();
  try {
    const nombre = c.vista.split('.').map((x) => `[${x}]`).join('.');
    if (columnas && !columnas.every((x) => COLUMNA_OK.test(x))) throw Object.assign(new Error('Nombre de columna inválido.'), { status: 400 });
    const sel = columnas?.length ? columnas.map((x) => `[${x}]`).join(', ') : '*';
    const r = await cn.request().query(`SELECT ${sel} FROM ${nombre}${donde ? ` WHERE ${donde}` : ''}`);
    return { filas: r.recordset, vista: c.vista };
  } finally { await cn.close().catch(() => {}); }
}

/** Lee la vista y la guarda como extracción nueva. Si nada cambió desde la última (mismo corte), no carga nada. */
export async function cargarPedidosSql({ usuario = null } = {}) {
  const t0 = Date.now();
  const { filas: crudas, vista } = await leerVista();
  if (!crudas.length) throw new Error(`La vista ${vista} no trajo filas.`);
  const columnas = Object.keys(crudas[0]).map(normHeader);
  const faltan = ['AREA', 'QTY', 'F_MOD'].filter((k) => !columnas.includes(k));
  if (faltan.length) throw new Error(`La vista ${vista} no trae las columnas ${faltan.join(', ')}.`);
  // columnas con el mismo nombre normalizado que en el Excel (AREA, QTY, F_MOD, FECHA_COMPROMISO…)
  const filas = crudas.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [normHeader(k), v])));
  const segundos = () => Math.round((Date.now() - t0) / 100) / 10;
  try {
    const carga = await guardarPedidos(filas, `SQL ${vista} (${new Date().toLocaleString('es-CL', { dateStyle: 'short', timeStyle: 'short', hourCycle: 'h23' })})`, { usuario });
    return { filas: carga.filas, leidas: crudas.length, unidades: carga.resumen?.unidades ?? null, corte: carga.corte, segundos: segundos() };
  } catch (e) {
    // la vista no tiene tareas modificadas después de la última extracción: no es un error, no hay nada nuevo
    if (e.status === 409) return { sinCambios: true, leidas: crudas.length, segundos: segundos() };
    throw e;
  }
}

// ---- actualización automática ----
const BLOQUEO = 7741312;
let ocupado = false;
async function registrar(c, ultimo) {
  await c.query('UPDATE pedidos_auto SET ultima_revision = now(), ultimo = $1::jsonb WHERE id = 1', [JSON.stringify({ en: new Date().toISOString(), ...ultimo })]);
}
/** Lee la vista ahora (o, si «siVence», solo cuando ya pasó el intervalo). Devuelve el resultado o null si no tocaba. */
async function ejecutar({ usuario, siVence }) {
  if (ocupado) throw Object.assign(new Error('Ya se está leyendo la vista de Flujo de pedidos.'), { status: 409 });
  ocupado = true;
  const c = await pool.connect();
  try {
    const { rows: [cfg] } = await c.query('SELECT activo, cada_min, ultima_revision FROM pedidos_auto WHERE id = 1');
    if (siVence && (!cfg?.activo || !conexion().lista || (cfg.ultima_revision && Date.now() - new Date(cfg.ultima_revision).getTime() < cfg.cada_min * 60000 - 5000))) return null;
    const { rows: [l] } = await c.query('SELECT pg_try_advisory_lock($1) AS ok', [BLOQUEO]);
    if (!l.ok) return null;                                // otro servidor la está leyendo
    try {
      const r = await cargarPedidosSql({ usuario });
      await registrar(c, { ok: true, ...r });
      return r;
    } catch (e) {
      await registrar(c, { ok: false, error: e.message });
      throw e;
    } finally { await c.query('SELECT pg_advisory_unlock($1)', [BLOQUEO]); }
  } finally { c.release(); ocupado = false; }
}
let reloj = null;
export function iniciarPedidosSql() {
  if (reloj) return;
  const tic = () => ejecutar({ usuario: 'actualización automática (SQL)', siVence: true }).catch((e) => console.error('Flujo de pedidos desde SQL:', e.message));
  reloj = setInterval(tic, 60000);
  setTimeout(tic, 25000);
}
export async function estadoPedidosSql() {
  const { rows: [a] } = await q('SELECT activo, cada_min, cambiado_por, cambiado_en, ultima_revision, ultimo FROM pedidos_auto WHERE id = 1');
  const { lista, falta, server, database, vista, user } = conexion();
  const st = a || { activo: false, cada_min: 60 };
  const proxima = st.activo && lista ? new Date((st.ultima_revision ? new Date(st.ultima_revision).getTime() : Date.now()) + st.cada_min * 60000).toISOString() : null;
  return { ...st, proxima, conexion: { lista, falta, server, database, vista, usuario: user || null }, leyendo: ocupado };
}
export async function configurarPedidosSql({ activo, cadaMin } = {}, usuario) {
  const m = Math.min(1440, Math.max(5, Math.round(Number(cadaMin) || 60)));
  await q('UPDATE pedidos_auto SET activo = $1, cada_min = $2, cambiado_por = $3, cambiado_en = now() WHERE id = 1', [!!activo, m, usuario]);
  return estadoPedidosSql();
}
export async function actualizarPedidosSql(usuario) {
  const r = await ejecutar({ usuario, siVence: false });
  return { ...(await estadoPedidosSql()), resultado: r };
}
