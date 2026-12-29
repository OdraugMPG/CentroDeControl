// Base de stock desde SQL Server: vista LOGISTICA_V2.mart.vw_StockActual (servidor 10.107.226.241, usuario propio STOCK_SQL_* en
// backend/.env). Trae las mismas columnas que el Excel de la Base de stock, así que se procesa igual que el archivo (leerBase) y queda
// como Base de inicio del día (Gestión diaria, Sloting, Log_OSR, ABC/XYZ, Stock general, inventario…).
// Se lee cada 30 min: cada lectura es la Base vigente del día. Para no llenar la base de datos, de las lecturas automáticas del día solo
// se conservan la primera Base de inicio del día y la más reciente; las intermedias se borran salvo que las use una asignación, la
// clasificación ABC/XYZ o una conciliación.
import sql from 'mssql';
import { q, pool } from '../db.js';
import { q as qg } from '../gestion/db.js';
import { enColaSql } from './pedidosSql.js';
import { baseDesdeMatriz } from '../gestion/engine/base.js';
import { guardarCarga, inicioTurno1 } from '../gestion/services/stock.js';
import { leerParametros } from '../gestion/services/parametros.js';

const env = (k) => (process.env[k] || '').trim();
const VISTA = 'mart.vw_StockActual';
// solo las columnas que usa la Base de stock (la vista trae ~50; leerlas todas ocupa ~800 MB de memoria)
const COLUMNAS = ['SKU', 'CD', 'DESCRIPCION', 'MARCA', 'DESC_DEPTO', 'PISO', 'ZONA_PASILLO', 'PASILLO', 'BAHIA', 'LVL', 'UBICACION', 'QTY',
  'FECHA_ULT_ALMACENAMIENTO', 'VENTAS_DESDE_2026', 'TEMPORADA', 'COSTO', 'LOGISTICA_OSR', 'TIPO_PRODUCTO', 'DESC_SUBDEPTO', 'DESC_FAMILIA',
  'CUBICADO', 'FULL', 'STOCK_EN_OSR', 'IMAGE_URL'];
const PREFIJO = `SQL ${VISTA}`;

export function conexion() {
  const server = env('STOCK_SQL_SERVER'), database = env('STOCK_SQL_DATABASE'), user = env('STOCK_SQL_USER');
  const falta = [['STOCK_SQL_SERVER', server], ['STOCK_SQL_DATABASE', database], ['STOCK_SQL_USER', user], ['STOCK_SQL_PASSWORD', env('STOCK_SQL_PASSWORD')]]
    .filter(([, v]) => !v).map(([k]) => k);
  return { lista: !falta.length, falta, server, database, vista: VISTA, user };
}

async function leerVista() {
  const c = conexion();
  if (!c.lista) throw Object.assign(new Error(`Falta configurar en backend/.env: ${c.falta.join(', ')}.`), { status: 400 });
  const [server, instanceName] = c.server.split('\\');
  const cn = new sql.ConnectionPool({
    server, database: c.database, user: c.user, password: process.env.STOCK_SQL_PASSWORD,
    connectionTimeout: 20000, requestTimeout: 600000, pool: { max: 1, min: 0, idleTimeoutMillis: 1000 },
    options: { ...(instanceName ? { instanceName } : {}), encrypt: false, trustServerCertificate: true, useUTC: false, readOnlyIntent: true, appName: 'Centro de control CD' },
  });
  await cn.connect();
  try {
    const r = await cn.request().query(`SELECT ${COLUMNAS.map((k) => `[${k}]`).join(', ')} FROM ${VISTA}`);
    return r.recordset;
  } finally { await cn.close().catch(() => {}); }
}

const hoy = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

/** Borra las lecturas automáticas intermedias del día (deja la primera Base de inicio del día y la recién cargada). */
async function podar(fecha, nuevaId) {
  const { rowCount } = await qg(`DELETE FROM cargas c WHERE c.tipo = 'INICIO' AND c.fecha = $1 AND c.archivo LIKE $2 AND c.id <> $3
      AND c.id <> (SELECT min(id) FROM cargas WHERE tipo = 'INICIO' AND fecha = $1)
      AND c.id <> COALESCE((SELECT id FROM cargas WHERE tipo = 'INICIO' AND fecha = $1 AND creado_en <= $4 ORDER BY creado_en DESC LIMIT 1), -1)
      AND NOT EXISTS (SELECT 1 FROM asignaciones a WHERE a.carga_id = c.id)
      AND NOT EXISTS (SELECT 1 FROM abc_xyz x WHERE x.carga_id = c.id)
      AND NOT EXISTS (SELECT 1 FROM conciliaciones k WHERE k.carga_id = c.id)`, [fecha, `${PREFIJO}%`, nuevaId, await inicioTurno1(fecha)]);
  return rowCount;
}

/** Lee la vista y la procesa como la Base de stock (sin guardarla). etiqueta = texto que se agrega al nombre (p. ej. «cierre T1»). */
export async function leerBaseSql(etiqueta = '') {
  const t0 = Date.now();
  const crudas = await enColaSql(leerVista);
  if (!crudas.length) throw new Error(`La vista ${VISTA} no trajo filas.`);
  // matriz igual a la hoja del Excel: encabezados y filas (CD y PISO vienen con espacios de relleno: leerBase los recorta)
  const matriz = [COLUMNAS, ...crudas.map((r) => COLUMNAS.map((k) => r[k] ?? ''))];
  crudas.length = 0;
  const archivo = `${PREFIJO}${etiqueta ? ' ' + etiqueta : ''} (${new Date().toLocaleString('es-CL', { dateStyle: 'short', timeStyle: 'short', hourCycle: 'h23' })})`;
  const p = await leerParametros();
  return { base: baseDesdeMatriz(matriz, 'SQL', archivo, { cdOsr: String(p.cdOsr || 'OSR').toUpperCase() }), archivo, segLectura: Math.round((Date.now() - t0) / 100) / 10 };
}

/** Lee la vista y la guarda como Base de stock de inicio del día. */
export async function cargarStockSql({ usuario = null } = {}) {
  const t0 = Date.now();
  const { base, archivo, segLectura } = await leerBaseSql();
  const fecha = hoy();
  const { carga } = await guardarCarga({ base, archivo, fecha, tipo: 'INICIO' });
  const borradas = await podar(fecha, carga.id).catch((e) => { console.error('Base de stock SQL (poda):', e.message); return 0; });
  return { carga: carga.id, filas: base.filas.length, skus: base.skus.length, unidades: Math.round(base.filas.reduce((s, f) => s + (f.qty || 0), 0)),
    borradas, segLectura, segundos: Math.round((Date.now() - t0) / 100) / 10, usuario };
}

// ---- actualización automática ----
const BLOQUEO = 7741318;
let ocupado = false;
async function registrar(c, ultimo) {
  await c.query('UPDATE stock_auto SET ultima_revision = now(), ultimo = $1::jsonb WHERE id = 1', [JSON.stringify({ en: new Date().toISOString(), ...ultimo })]);
}
async function ejecutar({ usuario, siVence }) {
  if (ocupado) throw Object.assign(new Error('Ya se está leyendo la Base de stock.'), { status: 409 });
  ocupado = true;
  const c = await pool.connect();
  try {
    const { rows: [cfg] } = await c.query('SELECT activo, cada_min, ultima_revision FROM stock_auto WHERE id = 1');
    if (siVence && (!cfg?.activo || !conexion().lista || (cfg.ultima_revision && Date.now() - new Date(cfg.ultima_revision).getTime() < cfg.cada_min * 60000 - 5000))) return null;
    const { rows: [l] } = await c.query('SELECT pg_try_advisory_lock($1) AS ok', [BLOQUEO]);
    if (!l.ok) return null;
    try {
      const r = await cargarStockSql({ usuario });
      await registrar(c, { ok: true, ...r });
      return r;
    } catch (e) {
      await registrar(c, { ok: false, error: e.message });
      throw e;
    } finally { await c.query('SELECT pg_advisory_unlock($1)', [BLOQUEO]); }
  } finally { c.release(); ocupado = false; }
}
let reloj = null;
export function iniciarStockSql() {
  if (reloj) return;
  const tic = () => ejecutar({ usuario: 'actualización automática (SQL)', siVence: true }).catch((e) => console.error('Base de stock desde SQL:', e.message));
  reloj = setInterval(tic, 60000);
  setTimeout(tic, 90000);
}
export async function estadoStockSql() {
  const { rows: [a] } = await q('SELECT activo, cada_min, cambiado_por, cambiado_en, ultima_revision, ultimo FROM stock_auto WHERE id = 1');
  const { lista, falta, server, database, vista, user } = conexion();
  const st = a || { activo: false, cada_min: 30 };
  const proxima = st.activo && lista ? new Date((st.ultima_revision ? new Date(st.ultima_revision).getTime() : Date.now()) + st.cada_min * 60000).toISOString() : null;
  return { ...st, proxima, conexion: { lista, falta, server, database, vista, usuario: user || null }, leyendo: ocupado };
}
export async function configurarStockSql({ activo, cadaMin } = {}, usuario) {
  const m = Math.min(1440, Math.max(30, Math.round(Number(cadaMin) || 30)));
  await q('UPDATE stock_auto SET activo = $1, cada_min = $2, cambiado_por = $3, cambiado_en = now() WHERE id = 1', [!!activo, m, usuario]);
  return estadoStockSql();
}
export async function actualizarStockSql(usuario) {
  const r = await ejecutar({ usuario, siVence: false });
  return { ...(await estadoStockSql()), resultado: r };
}
