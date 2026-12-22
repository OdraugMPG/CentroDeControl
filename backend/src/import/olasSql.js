// Simulador de olas desde SQL Server: lee la vista VIEW_WAVE_SIMULATION (la misma que trae el Excel por Power Query) y
// reemplaza la carga, igual que al subir el archivo. Solo lectura. La conexión va en backend/.env:
//   OLAS_SQL_SERVER=10.107.226.241   OLAS_SQL_DB=100   OLAS_SQL_VISTA=dbo.VIEW_WAVE_SIMULATION (opcional)
//   OLAS_SQL_USER / OLAS_SQL_PASSWORD (usuario de SQL Server) y, si es una cuenta de Windows del dominio, OLAS_SQL_DOMAIN.
// Carga automática: si está encendida (tabla olas_auto), el servidor revisa cada minuto y lee la vista cuando pasaron
// «cada_min» minutos desde la última lectura. Un bloqueo de Postgres evita que dos servidores la lean a la vez.
import sql from 'mssql';
import { q, pool } from '../db.js';
import { normHeader } from './excel.js';
import { normalizarFila, guardarOlas } from './olas.js';
import { conexion as conexionCct, leerVistaCct } from './pedidosSql.js';

const env = (k) => (process.env[k] || '').trim();
const VISTA_OK = /^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+)?$/;

/** Sin OLAS_SQL_SERVER se usa el servidor de reportes (conexión CCT_SQL_*), que tiene la misma vista en la base 100. */
const usaReportes = () => !env('OLAS_SQL_SERVER');

/** Configuración de la conexión (sin la clave) y si está completa. */
export function conexion() {
  const vista = env('OLAS_SQL_VISTA') || 'dbo.VIEW_WAVE_SIMULATION';
  if (usaReportes()) {
    const r = conexionCct();
    return { ...r, database: env('OLAS_SQL_DB') || '100', vista, domain: '', lista: r.lista && VISTA_OK.test(vista), falta: [...r.falta, ...(VISTA_OK.test(vista) ? [] : ['OLAS_SQL_VISTA (nombre inválido)'])] };
  }
  const c = { server: env('OLAS_SQL_SERVER'), database: env('OLAS_SQL_DB'), user: env('OLAS_SQL_USER'), domain: env('OLAS_SQL_DOMAIN'), vista };
  const falta = [!c.server && 'OLAS_SQL_SERVER', !c.database && 'OLAS_SQL_DB', !c.user && 'OLAS_SQL_USER', !env('OLAS_SQL_PASSWORD') && 'OLAS_SQL_PASSWORD',
    !VISTA_OK.test(vista) && 'OLAS_SQL_VISTA (nombre inválido)'].filter(Boolean);
  return { ...c, lista: !falta.length, falta };
}

/** Lee la vista completa. Las fechas de SQL Server se toman como hora local (useUTC: false), como las del Excel. */
async function leerVista() {
  const c = conexion();
  if (!c.lista) throw Object.assign(new Error(`Falta configurar en backend/.env: ${c.falta.join(', ')}.`), { status: 400 });
  if (usaReportes()) return leerVistaCct(c.vista, '', c.database);
  const cfg = {
    server: c.server, database: c.database, user: c.user, password: env('OLAS_SQL_PASSWORD'),
    ...(c.domain ? { domain: c.domain } : {}),
    connectionTimeout: 20000, requestTimeout: 180000, pool: { max: 1, min: 0, idleTimeoutMillis: 1000 },
    options: { encrypt: false, trustServerCertificate: true, useUTC: false, readOnlyIntent: true, appName: 'Centro de control CD' },
  };
  const cn = new sql.ConnectionPool(cfg);
  await cn.connect();
  try {
    const nombre = c.vista.split('.').map((x) => `[${x}]`).join('.');
    const r = await cn.request().query(`SELECT * FROM ${nombre}`);
    return { filas: r.recordset, vista: c.vista };
  } finally { await cn.close().catch(() => {}); }
}

/** Lee la vista y reemplaza la carga del Simulador de olas. */
export async function cargarOlasSql({ usuario = null } = {}) {
  const t0 = Date.now();
  const { filas: crudas, vista } = await leerVista();
  // columnas con el mismo nombre normalizado que en el Excel (FECHA_SALIDA, TIPO_PICKING, QTY…)
  const filas = crudas.map((r) => normalizarFila(Object.fromEntries(Object.entries(r).map(([k, v]) => [normHeader(k), v])))).filter((f) => f.qty);
  if (!crudas.length) throw new Error(`La vista ${vista} no trajo filas.`);
  const columnas = Object.keys(crudas[0]).map(normHeader);
  const faltan = ['FECHA_SALIDA', 'TIPO_PICKING', 'QTY'].filter((k) => !columnas.includes(k));
  if (faltan.length) throw new Error(`La vista ${vista} no trae las columnas ${faltan.join(', ')}.`);
  const c = conexion();
  const carga = await guardarOlas(filas, `SQL ${vista} (${new Date().toLocaleString("es-CL", { dateStyle: "short", timeStyle: "short", hourCycle: "h23" })})`, { usuario });
  return { filas: filas.length, leidas: crudas.length, pedidos: carga.resumen?.ods ?? null, unidades: carga.resumen?.unidades ?? null, corte: carga.corte, segundos: Math.round((Date.now() - t0) / 100) / 10 };
}

// ---- carga automática ----
const BLOQUEO = 7741311;
let ocupado = false;
async function registrar(c, ultimo) {
  await c.query('UPDATE olas_auto SET ultima_revision = now(), ultimo = $1::jsonb WHERE id = 1', [JSON.stringify({ en: new Date().toISOString(), ...ultimo })]);
}
/** Lee la vista ahora (o, si «siVence», solo cuando ya pasó el intervalo). Devuelve el resultado o null si no tocaba. */
async function ejecutar({ usuario, siVence }) {
  if (ocupado) throw Object.assign(new Error('Ya se está leyendo la vista del Simulador de olas.'), { status: 409 });
  ocupado = true;
  const c = await pool.connect();
  try {
    const { rows: [cfg] } = await c.query('SELECT activo, cada_min, ultima_revision FROM olas_auto WHERE id = 1');
    if (siVence && (!cfg?.activo || (cfg.ultima_revision && Date.now() - new Date(cfg.ultima_revision).getTime() < cfg.cada_min * 60000 - 5000))) return null;
    const { rows: [l] } = await c.query('SELECT pg_try_advisory_lock($1) AS ok', [BLOQUEO]);
    if (!l.ok) return null;                                // otro servidor la está leyendo
    try {
      const r = await cargarOlasSql({ usuario });
      await registrar(c, { ok: true, ...r });
      return r;
    } catch (e) {
      await registrar(c, { ok: false, error: e.message });
      throw e;
    } finally { await c.query('SELECT pg_advisory_unlock($1)', [BLOQUEO]); }
  } finally { c.release(); ocupado = false; }
}
let reloj = null;
export function iniciarOlasSql() {
  if (reloj) return;
  const tic = () => ejecutar({ usuario: 'carga automática (SQL)', siVence: true }).catch((e) => console.error('Simulador de olas desde SQL:', e.message));
  reloj = setInterval(tic, 60000);
  setTimeout(tic, 20000);
}
export async function estadoOlasSql() {
  const { rows: [a] } = await q('SELECT activo, cada_min, cambiado_por, cambiado_en, ultima_revision, ultimo FROM olas_auto WHERE id = 1');
  const { lista, falta, server, database, vista, user, domain } = conexion();
  return { ...(a || { activo: false, cada_min: 60 }), conexion: { lista, falta, server, database, vista, usuario: user ? (domain ? `${domain}\\${user}` : user) : null }, leyendo: ocupado };
}
export async function configurarOlasSql({ activo, cadaMin } = {}, usuario) {
  const m = Math.min(1440, Math.max(5, Math.round(Number(cadaMin) || 60)));
  await q('UPDATE olas_auto SET activo = $1, cada_min = $2, cambiado_por = $3, cambiado_en = now() WHERE id = 1', [!!activo, m, usuario]);
  return estadoOlasSql();
}
export async function actualizarOlasSql(usuario) {
  const r = await ejecutar({ usuario, siVence: false });
  return { ...(await estadoOlasSql()), resultado: r };
}
