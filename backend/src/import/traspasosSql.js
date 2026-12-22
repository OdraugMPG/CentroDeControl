// Traspasos desde SQL Server: lee la tabla TRASPASOS_100 de la base 100 del servidor de reportes (la misma del Excel de
// traspasos) y reemplaza la foto del flujo (tabla traspaso_linea). Solo lectura, con la conexión CCT_SQL_* de backend/.env;
// la base y la tabla se pueden cambiar con TRASP_SQL_DB y TRASP_SQL_VISTA. La tabla tarda ~1,5 min en responder.
// Actualización automática: si está encendida (tabla traspaso_auto), el servidor revisa cada minuto y lee la tabla cuando
// pasaron «cada_min» minutos desde la última lectura. Un bloqueo de Postgres evita que dos servidores la lean a la vez.
import { q, pool, tx } from '../db.js';
import { normHeader, txt, num, fechaHora, soloFecha } from './excel.js';
import { conexion as conexionCct, leerVistaCct } from './pedidosSql.js';

const baseTr = () => (process.env.TRASP_SQL_DB || '').trim() || '100';
const vistaTr = () => (process.env.TRASP_SQL_VISTA || '').trim() || 'dbo.TRASPASOS_100';
export const conexion = () => ({ ...conexionCct(), database: baseTr(), vista: vistaTr() });

const COLS = ['area', 'cd', 'operacion', 'zona', 'pasillo', 'ub_picking', 'depto', 'item', 'descripcion', 'qty', 'instalacion', 'direccion', 'orden',
  'ord_eom', 'carton', 'tarea', 'ola', 'detalle_ola', 'tipo_ola', 'flujo', 'status', 'usuario', 'f_mod', 'f_compromiso', 'fecha_venta', 'responsable',
  'nro_carga', 'pallet_id', 'ubic_actual'];
const TIPO = { qty: 'int', f_mod: 'timestamp', f_compromiso: 'date', fecha_venta: 'date' };
const LOTE = 4000;
// los textos de SQL vienen con espacios de relleno (CD «OSR       ») y los números como texto con decimales («22.0»)
const t = (v) => { const s = txt(v); return s ? s.trim() || null : null; };
const id = (v) => { const s = t(v); return s && /^\d+\.0+$/.test(s) ? s.replace(/\.0+$/, '') : s; };

export async function cargarTraspasosSql() {
  const t0 = Date.now();
  const { filas: crudas, vista } = await leerVistaCct(vistaTr(), '', baseTr());
  if (!crudas.length) throw new Error(`La tabla ${vista} no trajo filas.`);
  const filas = crudas.map((r0) => {
    const r = Object.fromEntries(Object.entries(r0).map(([k, v]) => [normHeader(k), v]));
    const fm = fechaHora(r.F_MOD);
    return {
      area: t(r.AREA), cd: t(r.CD), operacion: t(r.OPERACION), zona: t(r.ZONA), pasillo: t(r.PASILLO), ub_picking: t(r.UB_PICKING),
      depto: id(r.DEPTO), item: id(r.ITEM), descripcion: t(r.DESCRIPCION), qty: Math.round(num(r.QTY)), instalacion: id(r.INSTALACION),
      direccion: t(r.DIRECCION), orden: id(r.ORDEN), ord_eom: id(r.ORD_EOM), carton: t(r.CARTON), tarea: t(r.TAREA), ola: t(r.OLA),
      detalle_ola: t(r.DETALLE_OLA), tipo_ola: t(r.TIPO_OLA), flujo: t(r.FLUJO), status: t(r.STATUS), usuario: t(r.USUARIO),
      f_mod: fm, f_compromiso: soloFecha(r.F_COMPROMISO), fecha_venta: soloFecha(r.FECHA_VENTA), responsable: t(r.RESPONSABLE),
      nro_carga: id(r.NRO_CARGA), pallet_id: t(r.PALLET_ID), ubic_actual: t(r.UBIC_ACTUAL),
    };
  });
  const unidades = filas.reduce((s, f) => s + (f.qty || 0), 0);
  await tx(async (c) => {
    await c.query('DELETE FROM traspaso_linea');
    const sql = `INSERT INTO traspaso_linea (${COLS.join(', ')}) SELECT * FROM unnest(${COLS.map((k, i) => `$${i + 1}::${TIPO[k] || 'text'}[]`).join(', ')})`;
    for (let i = 0; i < filas.length; i += LOTE) {
      const l = filas.slice(i, i + LOTE);
      await c.query(sql, COLS.map((k) => l.map((f) => f[k])));
    }
    await c.query('UPDATE traspaso_auto SET cargado_en = now() WHERE id = 1');
  });
  const pick = await cargarPickTraspasos();
  return { lineas: filas.length, unidades, tiendas: new Set(filas.map((f) => f.instalacion).filter(Boolean)).size, picks: pick.filas, segundos: Math.round((Date.now() - t0) / 100) / 10 };
}

// ---- histórico: picking de traspasos (vista REPORTE_PKT_TRASPASOS_PICKING de la base Reports) ----
const basePick = () => (process.env.TRASP_PICK_SQL_DB || '').trim() || 'Reports';
const vistaPick = () => (process.env.TRASP_PICK_SQL_VISTA || '').trim() || 'dbo.REPORTE_PKT_TRASPASOS_PICKING';
const COLS_P = ['od', 'solicitud', 'sku', 'descripcion', 'qty', 'qty_picking', 'dpto', 'tienda', 'city', 'fecha_salida', 'dia_venta', 'fecha_picking',
  'cd_picking', 'ubicacion', 'estado', 'tipo_ola', 'nro_carga'];
const TIPO_P = { qty: 'int', qty_picking: 'int', fecha_salida: 'date', dia_venta: 'date', fecha_picking: 'timestamp' };

/** Lee la vista de picking de traspasos y reemplaza el histórico (una fila por pick). */
export async function cargarPickTraspasos() {
  const { filas: crudas, vista } = await leerVistaCct(vistaPick(), '', basePick());
  if (!crudas.length) throw new Error(`La vista ${vista} no trajo filas.`);
  const filas = crudas.map((r0) => {
    const r = Object.fromEntries(Object.entries(r0).map(([k, v]) => [normHeader(k), v]));
    const qp = r.QTY_PICKING;
    return {
      od: id(r.OD), solicitud: id(r.SOLICITUD), sku: id(r.SKU), descripcion: t(r.DESCRIPCION), qty: Math.round(num(r.QTY)),
      qty_picking: qp === null || qp === undefined || qp === '' ? null : Math.round(num(qp)), dpto: id(r.DPTO), tienda: id(r.DEST), city: t(r.CITY),
      fecha_salida: soloFecha(r.FECHA_SALIDA), dia_venta: soloFecha(r.DIA_VENTA) || soloFecha(r.FECHA_VENTA), fecha_picking: fechaHora(r.FECHA_PICKING),
      cd_picking: t(r.CD_PICKING), ubicacion: t(r.WORKING_LOCATION_ID), estado: t(r.DESC_ESTADO), tipo_ola: t(r.TIPO_OLA), nro_carga: id(r.NRO_CARGA),
    };
  });
  await tx(async (c) => {
    await c.query('DELETE FROM traspaso_pick');
    const sql = `INSERT INTO traspaso_pick (${COLS_P.join(', ')}) SELECT * FROM unnest(${COLS_P.map((k, i) => `$${i + 1}::${TIPO_P[k] || 'text'}[]`).join(', ')})`;
    for (let i = 0; i < filas.length; i += LOTE) {
      const l = filas.slice(i, i + LOTE);
      await c.query(sql, COLS_P.map((k) => l.map((f) => f[k])));
    }
    await c.query('UPDATE traspaso_auto SET pick_cargado_en = now() WHERE id = 1');
  });
  return { filas: filas.length };
}

// ---- actualización automática ----
const BLOQUEO = 7741317;
let ocupado = false;
async function registrar(c, ultimo) {
  await c.query('UPDATE traspaso_auto SET ultima_revision = now(), ultimo = $1::jsonb WHERE id = 1', [JSON.stringify({ en: new Date().toISOString(), ...ultimo })]);
}
async function ejecutar({ siVence }) {
  if (ocupado) throw Object.assign(new Error('Ya se está leyendo la tabla de traspasos.'), { status: 409 });
  ocupado = true;
  const c = await pool.connect();
  try {
    const { rows: [cfg] } = await c.query('SELECT activo, cada_min, ultima_revision FROM traspaso_auto WHERE id = 1');
    if (siVence && (!cfg?.activo || !conexion().lista || (cfg.ultima_revision && Date.now() - new Date(cfg.ultima_revision).getTime() < cfg.cada_min * 60000 - 5000))) return null;
    const { rows: [l] } = await c.query('SELECT pg_try_advisory_lock($1) AS ok', [BLOQUEO]);
    if (!l.ok) return null;
    try {
      const r = await cargarTraspasosSql();
      await registrar(c, { ok: true, ...r });
      return r;
    } catch (e) {
      await registrar(c, { ok: false, error: e.message });
      throw e;
    } finally { await c.query('SELECT pg_advisory_unlock($1)', [BLOQUEO]); }
  } finally { c.release(); ocupado = false; }
}
let reloj = null;
export function iniciarTraspasosSql() {
  if (reloj) return;
  const tic = () => ejecutar({ siVence: true }).catch((e) => console.error('Traspasos desde SQL:', e.message));
  reloj = setInterval(tic, 60000);
  setTimeout(tic, 50000);
}
export async function estadoTraspasosSql() {
  const { rows: [a] } = await q('SELECT activo, cada_min, cambiado_por, cambiado_en, ultima_revision, ultimo, cargado_en FROM traspaso_auto WHERE id = 1');
  const { lista, falta, server, database, vista, user } = conexion();
  const st = a || { activo: false, cada_min: 60 };
  const proxima = st.activo && lista ? new Date((st.ultima_revision ? new Date(st.ultima_revision).getTime() : Date.now()) + st.cada_min * 60000).toISOString() : null;
  return { ...st, proxima, conexion: { lista, falta, server, database, vista, usuario: user || null }, leyendo: ocupado };
}
export async function configurarTraspasosSql({ activo, cadaMin } = {}, usuario) {
  const m = Math.min(1440, Math.max(5, Math.round(Number(cadaMin) || 60)));
  await q('UPDATE traspaso_auto SET activo = $1, cada_min = $2, cambiado_por = $3, cambiado_en = now() WHERE id = 1', [!!activo, m, usuario]);
  return estadoTraspasosSql();
}
export async function actualizarTraspasosSql() {
  const r = await ejecutar({ siVence: false });
  return { ...(await estadoTraspasosSql()), resultado: r };
}
