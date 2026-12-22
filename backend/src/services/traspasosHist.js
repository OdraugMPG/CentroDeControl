// Operación · Traspasos, histórico del período: lo pedido y lo pickeado de los traspasos a tiendas en un rango de fechas
// (tabla traspaso_pick, copia de la vista REPORTE_PKT_TRASPASOS_PICKING). La vista trae una fila por pick y repite el QTY de
// la línea en cada una: lo pedido se cuenta una vez por línea (OD + SKU, el mayor QTY) y lo pickeado es la suma de QTY_PICKING.
// Filtros (listas separadas por coma): cd, depto, tienda, estado; rango: fecha (salida | picking | venta), desde, hasta.
import { q } from '../db.js';

export const SIN_CD = 'Sin asignar';
const FECHAS = { salida: ['fecha_salida', 'Fecha de salida'], picking: ['fecha_picking::date', 'Fecha de picking'], venta: ['dia_venta', 'Fecha de venta'] };
const FILTROS = {
  cd: `coalesce(cd_picking, '${SIN_CD}')`, depto: `coalesce(dpto, '(sin depto)')`, tienda: `coalesce(tienda, '(sin tienda)')`, estado: `coalesce(estado, '(sin estado)')`,
};
const fechaOk = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : null);
const hoy = () => new Date().toLocaleDateString('sv-SE');

function donde(p, sin = null) {
  const cond = [], params = [];
  const [col] = FECHAS[p.fecha] || FECHAS.salida;
  const desde = fechaOk(p.desde), hasta = fechaOk(p.hasta);
  if (desde) { params.push(desde); cond.push(`${col} >= $${params.length}::date`); }
  if (hasta) { params.push(hasta); cond.push(`${col} <= $${params.length}::date`); }
  for (const [k, expr] of Object.entries(FILTROS)) {
    if (k === sin) continue;
    const v = String(p[k] || '').split(',').map((x) => x.trim()).filter(Boolean);
    if (!v.length) continue;
    params.push(v);
    cond.push(`${expr} = ANY($${params.length}::text[])`);
  }
  return { w: cond.length ? `WHERE ${cond.join(' AND ')}` : '', params };
}

export async function historicoTraspasos(p0 = {}) {
  const { rows: [info] } = await q('SELECT pick_cargado_en FROM traspaso_auto WHERE id = 1');
  const { rows: [rg] } = await q('SELECT count(*)::int AS n, min(fecha_salida)::text AS desde, max(fecha_salida)::text AS hasta FROM traspaso_pick');
  if (!rg.n) return { cargado: false, info };
  // por defecto: del 1 del mes en curso a hoy, por fecha de salida
  const p = { ...p0, fecha: FECHAS[p0.fecha] ? p0.fecha : 'salida' };
  if (!fechaOk(p.desde) && !fechaOk(p.hasta) && !p0.todo) { p.desde = `${hoy().slice(0, 8)}01`; p.hasta = hoy(); }
  const { w, params } = donde(p);
  // L: una fila por línea (OD + SKU) con lo pedido una vez y lo pickeado sumado, desde los picks que pasan los filtros
  const L = `WITH f AS (SELECT * FROM traspaso_pick ${w}),
    l AS (SELECT od, sku, max(qty) AS pedido, coalesce(sum(qty_picking), 0) AS pick, max(dpto) AS dpto, max(tienda) AS tienda, max(estado) AS estado FROM f GROUP BY od, sku)`;
  const Q = (sql) => q(`${L} ${sql}`, params).then((r) => r.rows);
  const [[tot], porCd, porDia, porDepto, porDeptoCd, porTienda, porTiendaCd, porEstado, nombres, direcciones] = await Promise.all([
    Q(`SELECT coalesce(sum(pedido), 0)::int AS pedidas, coalesce(sum(pick), 0)::int AS pickeadas, count(*)::int AS lineas, count(DISTINCT od)::int AS ordenes,
        count(DISTINCT tienda)::int AS tiendas, count(DISTINCT sku)::int AS skus,
        (SELECT coalesce(sum(qty), 0) FROM f)::bigint AS qty_repetido, (SELECT count(*) FROM f)::int AS picks FROM l`),
    Q(`SELECT ${FILTROS.cd} AS cd, coalesce(sum(qty_picking), 0)::int AS pickeadas, count(*)::int AS picks, count(DISTINCT od || '|' || sku)::int AS lineas,
        count(DISTINCT tienda)::int AS tiendas, count(DISTINCT sku)::int AS skus FROM f GROUP BY 1 ORDER BY 2 DESC`),
    Q(`SELECT ${(FECHAS[p.fecha] || FECHAS.salida)[0]}::text AS dia, ${FILTROS.cd} AS cd, coalesce(sum(qty_picking), 0)::int AS pickeadas FROM f GROUP BY 1, 2 ORDER BY 1`),
    Q(`SELECT coalesce(dpto, '(sin depto)') AS depto, sum(pedido)::int AS pedidas, sum(pick)::int AS pickeadas, count(*)::int AS lineas, count(DISTINCT tienda)::int AS tiendas FROM l GROUP BY 1`),
    Q(`SELECT coalesce(dpto, '(sin depto)') AS depto, ${FILTROS.cd} AS cd, coalesce(sum(qty_picking), 0)::int AS pickeadas FROM f GROUP BY 1, 2`),
    Q(`SELECT coalesce(tienda, '(sin tienda)') AS tienda, sum(pedido)::int AS pedidas, sum(pick)::int AS pickeadas, count(*)::int AS lineas, count(DISTINCT od)::int AS ordenes FROM l GROUP BY 1`),
    Q(`SELECT coalesce(tienda, '(sin tienda)') AS tienda, ${FILTROS.cd} AS cd, coalesce(sum(qty_picking), 0)::int AS pickeadas FROM f GROUP BY 1, 2`),
    Q(`SELECT coalesce(estado, '(sin estado)') AS estado, sum(pedido)::int AS pedidas, sum(pick)::int AS pickeadas, count(*)::int AS lineas FROM l GROUP BY 1 ORDER BY 2 DESC`),
    q(`SELECT DISTINCT ON (depto) depto, desc_depto FROM alm_pendiente WHERE depto IS NOT NULL AND desc_depto IS NOT NULL ORDER BY depto`).then((r) => r.rows).catch(() => []),
    // dirección de cada tienda: de la foto en curso (instalación) y, si no está, la ciudad del picking
    q(`SELECT instalacion AS tienda, max(direccion) AS direccion FROM traspaso_linea WHERE instalacion IS NOT NULL GROUP BY 1
        UNION ALL SELECT tienda, max(city) FROM traspaso_pick WHERE tienda IS NOT NULL GROUP BY 1`).then((r) => r.rows).catch(() => []),
  ]);
  const nomDepto = Object.fromEntries(nombres.map((x) => [x.depto, x.desc_depto]));
  const dir = {}; for (const x of direcciones) if (x.direccion && !dir[x.tienda]) dir[x.tienda] = x.direccion;
  const dep = new Map(porDepto.map((x) => [x.depto, { ...x, nombre: nomDepto[x.depto] || null, cd: {} }]));
  for (const x of porDeptoCd) { const o = dep.get(x.depto); if (o) o.cd[x.cd] = x.pickeadas; }
  const tie = new Map(porTienda.map((x) => [x.tienda, { ...x, direccion: dir[x.tienda] || null, cd: {} }]));
  for (const x of porTiendaCd) { const o = tie.get(x.tienda); if (o) o.cd[x.cd] = x.pickeadas; }

  const opciones = Object.fromEntries(await Promise.all(Object.entries(FILTROS).map(async ([k, expr]) => {
    const d = donde(p, k);
    const { rows } = await q(`SELECT ${expr} AS v, coalesce(sum(qty_picking), 0)::int AS unidades FROM traspaso_pick ${d.w} GROUP BY 1 ORDER BY 1`, d.params);
    return [k, rows.map((r) => ({ v: r.v, unidades: r.unidades, ...(k === 'depto' && nomDepto[r.v] ? { det: nomDepto[r.v] } : {}), ...(k === 'tienda' && dir[r.v] ? { det: dir[r.v] } : {}) }))];
  })));

  return {
    cargado: true, info, disponible: { desde: rg.desde, hasta: rg.hasta },
    rango: { fecha: p.fecha, desde: fechaOk(p.desde), hasta: fechaOk(p.hasta) }, fechas: Object.entries(FECHAS).map(([k, [, l]]) => [k, l]),
    tot: { ...tot, qty_repetido: Number(tot.qty_repetido) }, cds: porCd.map((x) => x.cd), porCd, porDia, porEstado,
    porDepto: [...dep.values()].sort((a, b) => b.pickeadas - a.pickeadas || b.pedidas - a.pedidas),
    porTienda: [...tie.values()].sort((a, b) => b.pickeadas - a.pickeadas || b.pedidas - a.pedidas),
    opciones,
  };
}
