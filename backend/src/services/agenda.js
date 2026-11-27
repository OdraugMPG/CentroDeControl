// Agendamiento de recepción: la agenda de una versión (carga), su variación contra otra versión y el cumplimiento contra lo
// almacenado (extracción ALM_USER). El lote de una línea es LOTE CORREGIDO o, si viene vacío, Lote.
import { q } from '../db.js';

const bad = (m, status = 400) => Object.assign(new Error(m), { status });
const LOTE_K = "coalesce(nullif(trim(a.lote_corregido), ''), a.lote)";
// orden de compra: la unidad del análisis (agenda, cumplimiento y variación)
const MAX_SKUS = 8000; // tope de filas de SKU esperados
const OC_K = "coalesce(nullif(trim(a.oc), ''), '(sin OC)')";
// depto: código y descripción juntos (Dpto + Departamento), como "620 CORSETERIA"
const DEP = "nullif(trim(concat_ws(' ', a.dpto, a.departamento)), '')";
const soloFecha = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null);
const lista = (v) => (Array.isArray(v) ? v : String(v || '').split('|')).map((x) => String(x).trim()).filter(Boolean);

/** Versiones cargadas (la más reciente primero). */
export async function versionesAgenda() {
  const { rows } = await q("SELECT id, archivo, filas, corte, cargado_en, cargado_por, resumen FROM cargas WHERE tipo = 'agenda' ORDER BY id DESC LIMIT 60");
  return rows;
}

async function cargaDe(id) {
  const { rows } = id
    ? await q("SELECT id, archivo, corte, resumen FROM cargas WHERE tipo = 'agenda' AND id = $1", [Number(id)])
    : await q("SELECT id, archivo, corte, resumen FROM cargas WHERE tipo = 'agenda' ORDER BY id DESC LIMIT 1");
  return rows[0] || null;
}

/** Filtro común: rango de fecha de cita, tipo de flujo, origen, local de destino, depto y texto (proveedor, OC, lote o SKU). */
function filtro(p, desde = 2) {
  const w = [], args = [];
  const add = (sql, v) => { args.push(v); w.push(sql.replaceAll('$?', `$${desde + args.length - 1}`)); };
  if (soloFecha(p.desde)) add('a.fecha_cita >= $?', p.desde);
  if (soloFecha(p.hasta)) add('a.fecha_cita <= $?', p.hasta);
  if (lista(p.flujo).length) add('a.tipo_flujo = ANY($?)', lista(p.flujo));
  if (lista(p.origen).length) add('a.origen = ANY($?)', lista(p.origen));
  if (lista(p.local).length) add("coalesce(a.local, a.cod_local) = ANY($?)", lista(p.local));
  if (lista(p.depto).length) add(`${DEP} = ANY($?)`, lista(p.depto));
  if (String(p.buscar || '').trim()) add(`(upper(coalesce(a.proveedor,'')) LIKE $? OR upper(coalesce(a.oc,'')) LIKE $? OR upper(coalesce(${LOTE_K},'')) LIKE $? OR upper(a.sku) LIKE $?)`, `%${String(p.buscar).trim().toUpperCase()}%`);
  return { sql: w.length ? ' AND ' + w.join(' AND ') : '', args };
}

/** La agenda de una versión: totales, por día, por tipo de flujo, origen, local, depto y proveedor, y las OC. */
export async function agenda(p = {}) {
  const carga = await cargaDe(p.carga);
  if (!carga) return { sinDatos: true, versiones: [] };
  const f = filtro(p);
  const base = `FROM agenda_linea a WHERE a.carga_id = $1${f.sql}`;
  const args = [carga.id, ...f.args];
  const agrup = (col, lim = 200) => q(`SELECT ${col} AS k, count(DISTINCT a.oc)::int AS ocs, count(DISTINCT coalesce(a.rut, a.proveedor))::int AS proveedores,
      count(DISTINCT a.sku)::int AS skus, sum(a.unidades)::float AS unidades, sum(a.monto)::float AS monto ${base} GROUP BY 1 ORDER BY unidades DESC NULLS LAST LIMIT ${lim}`, args);
  const [tot, dia, flujo, origen, local, depto, skusDep, ordenes, opc, versiones] = await Promise.all([
    q(`SELECT count(DISTINCT coalesce(a.rut, a.proveedor))::int AS proveedores, count(DISTINCT a.oc)::int AS ocs,
        count(DISTINCT a.sku)::int AS skus, coalesce(sum(a.unidades), 0)::float AS unidades, coalesce(sum(a.monto), 0)::float AS monto,
        min(a.fecha_cita)::text AS desde, max(a.fecha_cita)::text AS hasta ${base}`, args),
    q(`SELECT a.fecha_cita::text AS fecha, count(DISTINCT coalesce(a.rut, a.proveedor))::int AS proveedores, count(DISTINCT a.oc)::int AS ocs,
        sum(a.unidades)::float AS unidades, sum(a.monto)::float AS monto ${base} GROUP BY 1 ORDER BY 1`, args),
    agrup("coalesce(a.tipo_flujo, '(sin flujo)')"), agrup("coalesce(a.origen, '(sin origen)')"), agrup("coalesce(a.local, a.cod_local, '(sin local)')"),
    agrup(`coalesce(${DEP}, '(sin depto)')`),
    // SKU esperados (de todos los deptos o del elegido), con los mismos filtros
    q(`SELECT a.sku, string_agg(DISTINCT ${DEP}, ' · ') AS depto, min(a.fecha_cita)::text AS primera, max(a.fecha_cita)::text AS ultima, count(DISTINCT a.fecha_cita)::int AS citas,
        string_agg(DISTINCT a.proveedor, ' · ') AS proveedor, count(DISTINCT a.oc)::int AS ocs, string_agg(DISTINCT a.oc, ' · ') AS oc_lista,
        string_agg(DISTINCT coalesce(a.local, a.cod_local), ' · ') AS local, sum(a.unidades)::float AS unidades, sum(a.monto)::float AS monto
      ${base} GROUP BY 1 ORDER BY unidades DESC LIMIT ${MAX_SKUS}`, args),
    q(`SELECT ${OC_K} AS oc, min(a.fecha_cita)::text AS fecha, max(a.fecha_cita)::text AS hasta, count(DISTINCT a.fecha_cita)::int AS citas, max(a.proveedor) AS proveedor, max(a.rut) AS rut,
        max(a.tipo_flujo) AS flujo, max(a.origen) AS origen, string_agg(DISTINCT coalesce(a.local, a.cod_local), ' · ') AS local,
        string_agg(DISTINCT ${DEP}, ' · ') AS depto, count(DISTINCT a.sku)::int AS skus, sum(a.unidades)::float AS unidades, sum(a.monto)::float AS monto
      ${base} GROUP BY 1 ORDER BY 2, unidades DESC LIMIT 3000`, args),
    q(`SELECT array_agg(DISTINCT a.tipo_flujo) FILTER (WHERE a.tipo_flujo IS NOT NULL) AS flujos, array_agg(DISTINCT a.origen) FILTER (WHERE a.origen IS NOT NULL) AS origenes,
        array_agg(DISTINCT coalesce(a.local, a.cod_local)) FILTER (WHERE coalesce(a.local, a.cod_local) IS NOT NULL) AS locales,
        array_agg(DISTINCT ${DEP}) FILTER (WHERE ${DEP} IS NOT NULL) AS deptos
      FROM agenda_linea a WHERE a.carga_id = $1`, [carga.id]),
    versionesAgenda(),
  ]);
  // unidades por día y tipo de flujo (para el gráfico apilado)
  const { rows: df } = await q(`SELECT a.fecha_cita::text AS fecha, coalesce(a.tipo_flujo, '(sin flujo)') AS flujo, sum(a.unidades)::float AS u ${base} GROUP BY 1, 2`, args);
  const porDiaFlujo = {};
  for (const r of df) (porDiaFlujo[r.fecha] ??= {})[r.flujo] = r.u;
  const o = opc.rows[0] || {};
  // SKU esperados: si hoy están almacenados (en qué CD y cuánto, según la última Base de stock), si no tienen stock hoy pero
  // aparecieron antes (en otra Base o en lo almacenado) o si son nuevos (nunca vistos)
  let skus = skusDep.rows, resumenSkus = null;
  if (skus?.length) {
    const lst = skus.map((x) => x.sku);
    const [st, hist, alm] = await Promise.all([
      q(`SELECT s.sku, s.cd, max(s.descripcion) AS descripcion, sum(s.qty)::float AS u FROM gestion.stock s
        WHERE s.carga_id = (SELECT id FROM gestion.cargas WHERE tipo = 'INICIO' ORDER BY fecha DESC, id DESC LIMIT 1) AND s.sku = ANY($1) AND s.qty > 0 GROUP BY 1, 2`, [lst]).catch(() => ({ rows: [] })),
      q(`SELECT s.sku, max(c.fecha)::text AS ultima, max(s.descripcion) AS descripcion FROM gestion.stock s JOIN gestion.cargas c ON c.id = s.carga_id
        WHERE s.sku = ANY($1) AND s.qty > 0 GROUP BY 1`, [lst]).catch(() => ({ rows: [] })),
      q('SELECT sku, max(dia)::text AS ultima, max(descripcion) AS descripcion FROM recepcion_almacenado WHERE sku = ANY($1) GROUP BY 1', [lst]).catch(() => ({ rows: [] })),
    ]);
    const hoy = new Map();
    for (const r of st.rows) { const x = hoy.get(r.sku) || { u: 0, cds: [], descripcion: r.descripcion }; x.u += r.u; x.cds.push([r.cd, r.u]); hoy.set(r.sku, x); }
    const H = new Map(hist.rows.map((r) => [r.sku, r])), A = new Map(alm.rows.map((r) => [r.sku, r]));
    resumenSkus = {};
    skus = skus.map((x) => {
      const h = hoy.get(x.sku), hi = H.get(x.sku), al = A.get(x.sku);
      const estado = h ? 'Almacenado' : hi || al ? 'Sin stock hoy' : 'Nuevo';
      const ultima = [hi?.ultima, al?.ultima].filter(Boolean).sort().pop() || null;
      const r = (resumenSkus[estado] ??= { skus: 0, unidades: 0 }); r.skus++; r.unidades += x.unidades;
      return { ...x, estado, stock: h ? h.u : 0, cds: h ? h.cds.sort((a, b) => b[1] - a[1]).map(([cd, u]) => `${cd} ${Math.round(u)}`).join(' · ') : '',
        ultimaVez: h ? null : ultima, descripcion: h?.descripcion || hi?.descripcion || al?.descripcion || null };
    });
  }
  return {
    maxSkus: MAX_SKUS, carga, versiones, tot: tot.rows[0], porDia: dia.rows.map((x) => ({ ...x, flujos: porDiaFlujo[x.fecha] || {} })),
    porFlujo: flujo.rows, porOrigen: origen.rows, porLocal: local.rows, porDepto: depto.rows, skus, resumenSkus, ordenes: ordenes.rows,
    opciones: { flujos: (o.flujos || []).sort(), origenes: (o.origenes || []).sort(), locales: (o.locales || []).sort(), deptos: (o.deptos || []).sort() },
  };
}

/** Variación entre dos versiones (por defecto, la elegida contra la anterior): por día, por OC y la evolución de la proyección. */
export async function variacionAgenda(p = {}) {
  const carga = await cargaDe(p.carga);
  if (!carga) return { sinDatos: true };
  const { rows: [b] } = p.base
    ? await q("SELECT id, archivo, corte FROM cargas WHERE tipo = 'agenda' AND id = $1", [Number(p.base)])
    : await q("SELECT id, archivo, corte FROM cargas WHERE tipo = 'agenda' AND id < $1 ORDER BY id DESC LIMIT 1", [carga.id]);
  const f = filtro(p, 2);
  const por = (col) => `SELECT ${col}, sum(a.unidades)::float AS u, sum(a.monto)::float AS m, count(DISTINCT a.oc)::int AS ocs FROM agenda_linea a WHERE a.carga_id = $1${f.sql}`;
  // evolución: las últimas versiones hasta la elegida, unidades por fecha de cita
  const { rows: vers } = await q("SELECT id, archivo, corte FROM cargas WHERE tipo = 'agenda' AND id <= $1 ORDER BY id DESC LIMIT $2", [carga.id, Math.min(12, Number(p.versiones) || 8)]);
  const fe = filtro(p, 2);
  const { rows: evo } = await q(`SELECT a.carga_id AS id, a.fecha_cita::text AS fecha, sum(a.unidades)::float AS u, count(DISTINCT a.oc)::int AS ocs
    FROM agenda_linea a WHERE a.carga_id = ANY($1::int[])${fe.sql} GROUP BY 1, 2`, [vers.map((v) => v.id), ...fe.args]);
  const evolucion = { versiones: vers.reverse(), filas: [] };
  const fechas = [...new Set(evo.map((r) => r.fecha))].sort();
  for (const fe2 of fechas) evolucion.filas.push({ fecha: fe2, porVersion: Object.fromEntries(evo.filter((r) => r.fecha === fe2).map((r) => [r.id, { u: r.u, ocs: r.ocs }])) });
  if (!b) return { carga, base: null, evolucion };

  const [da, db, la, lb] = await Promise.all([
    q(`${por('a.fecha_cita::text AS fecha')} GROUP BY 1`, [carga.id, ...f.args]),
    q(`${por('a.fecha_cita::text AS fecha')} GROUP BY 1`, [b.id, ...f.args]),
    q(`SELECT ${OC_K} AS oc, min(a.fecha_cita)::text AS fecha, max(a.proveedor) AS proveedor, max(a.tipo_flujo) AS flujo,
        string_agg(DISTINCT coalesce(a.local, a.cod_local), ' · ') AS local, sum(a.unidades)::float AS u, count(DISTINCT a.sku)::int AS skus FROM agenda_linea a WHERE a.carga_id = $1${f.sql} GROUP BY 1`, [carga.id, ...f.args]),
    q(`SELECT ${OC_K} AS oc, min(a.fecha_cita)::text AS fecha, max(a.proveedor) AS proveedor, max(a.tipo_flujo) AS flujo,
        string_agg(DISTINCT coalesce(a.local, a.cod_local), ' · ') AS local, sum(a.unidades)::float AS u, count(DISTINCT a.sku)::int AS skus FROM agenda_linea a WHERE a.carga_id = $1${f.sql} GROUP BY 1`, [b.id, ...f.args]),
  ]);
  const mapa = (rows) => new Map(rows.map((r) => [r.fecha, r]));
  const ma = mapa(da.rows), mb = mapa(db.rows);
  const porDia = [...new Set([...ma.keys(), ...mb.keys()])].sort().map((fecha) => {
    const x = ma.get(fecha), y = mb.get(fecha);
    return { fecha, u: x?.u || 0, uBase: y?.u || 0, dif: (x?.u || 0) - (y?.u || 0), ocs: x?.ocs || 0, ocsBase: y?.ocs || 0 };
  });
  // OC: nuevas, eliminadas, reagendadas (cambia la primera fecha de cita) y con cambio de unidades
  const LA = new Map(la.rows.map((r) => [r.oc, r])), LB = new Map(lb.rows.map((r) => [r.oc, r]));
  const cambios = [];
  for (const [k, x] of LA) {
    const y = LB.get(k);
    if (!y) cambios.push({ tipo: 'Nueva', oc: k, fecha: x.fecha, fechaBase: null, proveedor: x.proveedor, flujo: x.flujo, local: x.local, u: x.u, uBase: 0, dif: x.u });
    else if (x.fecha !== y.fecha) cambios.push({ tipo: 'Reagendada', oc: k, fecha: x.fecha, fechaBase: y.fecha, proveedor: x.proveedor, flujo: x.flujo, local: x.local, u: x.u, uBase: y.u, dif: x.u - y.u });
    else if (Math.round(x.u) !== Math.round(y.u)) cambios.push({ tipo: 'Cambio de unidades', oc: k, fecha: x.fecha, fechaBase: y.fecha, proveedor: x.proveedor, flujo: x.flujo, local: x.local, u: x.u, uBase: y.u, dif: x.u - y.u });
  }
  for (const [k, y] of LB) if (!LA.has(k)) cambios.push({ tipo: 'Eliminada', oc: k, fecha: null, fechaBase: y.fecha, proveedor: y.proveedor, flujo: y.flujo, local: y.local, u: 0, uBase: y.u, dif: -y.u });
  const resumen = {};
  for (const c of cambios) { const r = (resumen[c.tipo] ??= { ocs: 0, u: 0 }); r.ocs++; r.u += c.dif; }
  const sinCambio = [...LA.keys()].filter((k) => LB.has(k)).length - (resumen.Reagendada?.ocs || 0) - (resumen['Cambio de unidades']?.ocs || 0);
  cambios.sort((x, y) => Math.abs(y.dif) - Math.abs(x.dif) || String(x.oc).localeCompare(String(y.oc)));
  return {
    carga, base: b, evolucion, porDia, resumen, sinCambio,
    tot: { u: porDia.reduce((s, d) => s + d.u, 0), uBase: porDia.reduce((s, d) => s + d.uBase, 0), ocs: LA.size, ocsBase: LB.size },
    cambios: cambios.slice(0, 1500), nCambios: cambios.length,
  };
}

/**
 * Cumplimiento por OC: la agenda de una versión contra lo almacenado (ALM_USER). Si el lote del agendamiento calza con el ASN
 * del almacenado (sin ceros a la izquierda), lo recibido de ese ASN; si casi ninguno calza, por SKU: lo almacenado de los SKU de
 * la OC entre la fecha de cita y `dias` días después (tope: lo agendado). Solo se evalúan las citas hasta el último día almacenado.
 */
export async function cumplimientoAgenda(p = {}) {
  const carga = await cargaDe(p.carga);
  if (!carga) return { sinDatos: true };
  const { rows: [rng] } = await q('SELECT min(dia)::text AS desde, max(dia)::text AS hasta FROM recepcion_almacenado');
  if (!rng?.hasta) return { carga, sinAlmacenado: true };
  const dias = Math.max(0, Math.min(10, Number(p.dias ?? 2) || 0));
  const f = filtro(p, 3);
  const args = [carga.id, rng.hasta, ...f.args];
  // lotes que calzan con un ASN (para elegir el método)
  const { rows: [m] } = await q(`WITH l AS (SELECT DISTINCT ltrim(upper(${LOTE_K}), '0') AS k FROM agenda_linea a WHERE a.carga_id = $1 AND a.fecha_cita <= $2${f.sql} AND ${LOTE_K} IS NOT NULL),
      r AS (SELECT DISTINCT ltrim(upper(asn), '0') AS k FROM recepcion_almacenado WHERE asn IS NOT NULL)
    SELECT count(*)::int AS lotes, count(r.k)::int AS calzan FROM l LEFT JOIN r USING (k)`, args);
  const metodo = p.metodo === 'sku' || p.metodo === 'asn' ? p.metodo : m.lotes && m.calzan / m.lotes >= 0.2 ? 'asn' : 'sku';
  let rows;
  if (metodo === 'asn') {
    ({ rows } = await q(`WITH ag AS (SELECT ${OC_K} AS oc, ${LOTE_K} AS lote, min(a.fecha_cita) AS fecha, max(a.proveedor) AS proveedor,
          max(a.tipo_flujo) AS flujo, max(coalesce(a.local, a.cod_local)) AS local, sum(a.unidades)::float AS agendado
        FROM agenda_linea a WHERE a.carga_id = $1 AND a.fecha_cita <= $2${f.sql} GROUP BY 1, 2),
      rec AS (SELECT ltrim(upper(asn), '0') AS k, min(dia) AS dia, sum(qty)::float AS u FROM recepcion_almacenado WHERE asn IS NOT NULL GROUP BY 1)
      SELECT ag.oc, min(ag.fecha)::text AS fecha, max(ag.proveedor) AS proveedor, max(ag.flujo) AS flujo, string_agg(DISTINCT ag.local, ' · ') AS local,
        sum(ag.agendado)::float AS agendado, sum(least(coalesce(rec.u, 0), ag.agendado))::float AS recibido, min(rec.dia)::text AS dia_rec
      FROM ag LEFT JOIN rec ON rec.k = ltrim(upper(ag.lote), '0') GROUP BY 1`, args));
  } else {
    ({ rows } = await q(`WITH ag AS (SELECT ${OC_K} AS oc, a.fecha_cita AS fecha, a.sku, sum(a.unidades)::float AS u, max(a.proveedor) AS proveedor,
          max(a.tipo_flujo) AS flujo, max(coalesce(a.local, a.cod_local)) AS local
        FROM agenda_linea a WHERE a.carga_id = $1 AND a.fecha_cita <= $2${f.sql} GROUP BY 1, 2, 3),
      rec AS (SELECT sku, dia, sum(qty)::float AS u FROM recepcion_almacenado GROUP BY 1, 2),
      x AS (SELECT ag.oc, ag.fecha, ag.sku, ag.u, max(ag.proveedor) AS proveedor, max(ag.flujo) AS flujo, max(ag.local) AS local,
          coalesce(sum(rec.u), 0) AS rec, min(rec.dia) AS dia
        FROM ag LEFT JOIN rec ON rec.sku = ag.sku AND rec.dia BETWEEN ag.fecha AND ag.fecha + ${dias} GROUP BY 1, 2, 3, 4)
      SELECT oc, min(fecha)::text AS fecha, max(proveedor) AS proveedor, max(flujo) AS flujo, string_agg(DISTINCT local, ' · ') AS local,
        sum(u)::float AS agendado, sum(least(u, rec))::float AS recibido, min(dia)::text AS dia_rec
      FROM x GROUP BY 1`, args));
  }
  const estado = (x) => (x.recibido >= x.agendado * 0.95 ? 'Cumplido' : x.recibido > 0 ? 'Parcial' : 'Sin recepción');
  const ocs = rows.map((x) => ({ ...x, pct: x.agendado ? x.recibido / x.agendado : null, estado: estado(x) }));
  const porDia = new Map();
  for (const x of ocs) {
    const d = porDia.get(x.fecha) || { fecha: x.fecha, ocs: 0, agendado: 0, recibido: 0, cumplidos: 0, parciales: 0, sin: 0 };
    d.ocs++; d.agendado += x.agendado; d.recibido += Math.min(x.recibido, x.agendado);
    if (x.estado === 'Cumplido') d.cumplidos++; else if (x.estado === 'Parcial') d.parciales++; else d.sin++;
    porDia.set(x.fecha, d);
  }
  // lo almacenado total por día (todo lo que se ubicó, agendado o no)
  const { rows: alm } = await q('SELECT dia::text AS fecha, sum(qty)::float AS u FROM recepcion_almacenado GROUP BY 1');
  const almDia = new Map(alm.map((r) => [r.fecha, r.u]));
  const dl = [...porDia.values()].sort((a, b2) => a.fecha.localeCompare(b2.fecha)).map((d) => ({ ...d, pct: d.agendado ? d.recibido / d.agendado : null, almacenadoDia: almDia.get(d.fecha) || 0 }));
  const sum = (k) => dl.reduce((s, d) => s + d[k], 0);
  ocs.sort((a, b2) => a.fecha.localeCompare(b2.fecha) || b2.agendado - a.agendado);
  return {
    carga, metodo, dias, calce: m, almacenado: rng,
    tot: { ocs: ocs.length, agendado: sum('agendado'), recibido: sum('recibido'), cumplidos: sum('cumplidos'), parciales: sum('parciales'), sin: sum('sin') },
    porDia: dl, ordenes: ocs.slice(0, 3000), nOcs: ocs.length,
  };
}
