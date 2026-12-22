// Operación · Traspasos: dashboard del flujo de traspasos a tiendas (foto de TRASPASOS_100, ver import/traspasosSql.js).
// CD de salida del picking y su participación, etapa del flujo, departamento, tienda solicitante y fecha de compromiso.
// Filtros (listas separadas por coma): cd, area (etapa), depto, tienda (instalación), compromiso (AAAA-MM-DD), responsable.
import { q } from '../db.js';

export const SIN_CD = 'Sin asignar';
const CARGADO = `(area LIKE '12%')`;               // 12_Cargado en Camion: ya salió del CD
const SIN_PICK = `(area LIKE '00%' OR area LIKE '01%')`; // sin ola o picking pendiente
const FILTROS = {
  cd: `coalesce(cd, '${SIN_CD}')`, area: `coalesce(area, '(sin etapa)')`, depto: `coalesce(depto, '(sin depto)')`,
  tienda: `coalesce(instalacion, '(sin tienda)')`, compromiso: `coalesce(f_compromiso::text, '(sin fecha)')`, responsable: `coalesce(responsable, '(sin responsable)')`,
};
// rango de fechas: sobre la fecha elegida (compromiso con la tienda, venta o último movimiento)
export const FECHAS = { compromiso: ['f_compromiso', 'Fecha de compromiso'], venta: ['fecha_venta', 'Fecha de venta'], mov: ['f_mod::date', 'Último movimiento'] };
const fechaOk = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : null);
/** «11_En_DAT» → «En DAT» */
export const nombreEtapa = (a) => (a ? a.replace(/^\d+_/, '').replace(/_/g, ' ') : '(sin etapa)');

function donde(p, sin = null) {
  const cond = [], params = [];
  const [col] = FECHAS[p.fecha] || FECHAS.compromiso;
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

export async function dashboardTraspasos(p = {}) {
  const { rows: [info] } = await q('SELECT cargado_en, ultimo FROM traspaso_auto WHERE id = 1');
  const { rows: [n] } = await q('SELECT count(*)::int AS n FROM traspaso_linea');
  if (!n.n) return { cargado: false, info };
  const { w, params } = donde(p);
  const Q = (sql) => q(sql.replace('{W}', w), params).then((r) => r.rows);
  const [[tot], porCd, porCdEtapa, porEtapa, porDepto, porDeptoCd, porTienda, porTiendaCd, porComp, nombres] = await Promise.all([
    Q(`SELECT coalesce(sum(qty), 0)::int AS unidades, count(*)::int AS lineas, count(DISTINCT ord_eom)::int AS ordenes,
        count(DISTINCT instalacion)::int AS tiendas, count(DISTINCT item)::int AS skus, count(DISTINCT carton)::int AS cartones,
        coalesce(sum(qty) FILTER (WHERE ${CARGADO}), 0)::int AS cargadas, coalesce(sum(qty) FILTER (WHERE ${SIN_PICK}), 0)::int AS sin_pick,
        coalesce(sum(qty) FILTER (WHERE f_compromiso < current_date AND NOT ${CARGADO}), 0)::int AS atrasadas,
        min(f_compromiso) FILTER (WHERE NOT ${CARGADO})::text AS compromiso_min, max(f_mod)::text AS ultimo_mov
      FROM traspaso_linea {W}`),
    Q(`SELECT ${FILTROS.cd} AS cd, sum(qty)::int AS unidades, count(*)::int AS lineas, count(DISTINCT ord_eom)::int AS ordenes,
        count(DISTINCT instalacion)::int AS tiendas, count(DISTINCT item)::int AS skus, coalesce(sum(qty) FILTER (WHERE ${CARGADO}), 0)::int AS cargadas
      FROM traspaso_linea {W} GROUP BY 1 ORDER BY 2 DESC`),
    Q(`SELECT ${FILTROS.cd} AS cd, ${FILTROS.area} AS area, sum(qty)::int AS unidades FROM traspaso_linea {W} GROUP BY 1, 2`),
    Q(`SELECT ${FILTROS.area} AS area, sum(qty)::int AS unidades, count(*)::int AS lineas, count(DISTINCT ord_eom)::int AS ordenes FROM traspaso_linea {W} GROUP BY 1 ORDER BY 1`),
    Q(`SELECT ${FILTROS.depto} AS depto, sum(qty)::int AS unidades, count(DISTINCT item)::int AS skus, count(DISTINCT instalacion)::int AS tiendas FROM traspaso_linea {W} GROUP BY 1`),
    Q(`SELECT ${FILTROS.depto} AS depto, ${FILTROS.cd} AS cd, sum(qty)::int AS unidades FROM traspaso_linea {W} GROUP BY 1, 2`),
    Q(`SELECT ${FILTROS.tienda} AS tienda, max(direccion) AS direccion, sum(qty)::int AS unidades, count(*)::int AS lineas,
        count(DISTINCT ord_eom)::int AS ordenes, coalesce(sum(qty) FILTER (WHERE ${CARGADO}), 0)::int AS cargadas,
        coalesce(sum(qty) FILTER (WHERE ${SIN_PICK}), 0)::int AS sin_pick,
        coalesce(sum(qty) FILTER (WHERE f_compromiso < current_date AND NOT ${CARGADO}), 0)::int AS atrasadas,
        min(f_compromiso) FILTER (WHERE NOT ${CARGADO})::text AS compromiso
      FROM traspaso_linea {W} GROUP BY 1`),
    Q(`SELECT ${FILTROS.tienda} AS tienda, ${FILTROS.cd} AS cd, sum(qty)::int AS unidades FROM traspaso_linea {W} GROUP BY 1, 2`),
    Q(`SELECT ${FILTROS.compromiso} AS compromiso, sum(qty)::int AS unidades, coalesce(sum(qty) FILTER (WHERE ${CARGADO}), 0)::int AS cargadas FROM traspaso_linea {W} GROUP BY 1 ORDER BY 1`),
    // nombre del depto desde la última foto de Por almacenar (DESC_DEPTO «662 SPORT HOMBRES»)
    q(`SELECT DISTINCT ON (depto) depto, desc_depto FROM alm_pendiente WHERE depto IS NOT NULL AND desc_depto IS NOT NULL ORDER BY depto`).then((r) => r.rows).catch(() => []),
  ]);
  const nomDepto = Object.fromEntries(nombres.map((x) => [x.depto, x.desc_depto]));
  const cds = porCd.map((x) => x.cd);

  // departamento y tienda, con su reparto por CD de salida
  const dep = new Map(porDepto.map((x) => [x.depto, { ...x, nombre: nomDepto[x.depto] || null, cd: {} }]));
  for (const x of porDeptoCd) { const o = dep.get(x.depto); if (o) o.cd[x.cd] = x.unidades; }
  const tie = new Map(porTienda.map((x) => [x.tienda, { ...x, cd: {} }]));
  for (const x of porTiendaCd) { const o = tie.get(x.tienda); if (o) o.cd[x.cd] = x.unidades; }

  // opciones de cada filtro (con los demás filtros aplicados)
  const opciones = Object.fromEntries(await Promise.all(Object.entries(FILTROS).map(async ([k, expr]) => {
    const d = donde(p, k);
    const extra = k === 'tienda' ? ', max(direccion) AS det' : '';
    const { rows } = await q(`SELECT ${expr} AS v, sum(qty)::int AS unidades${extra} FROM traspaso_linea ${d.w} GROUP BY 1 ORDER BY 1`, d.params);
    return [k, rows.map((r) => ({ v: r.v, unidades: r.unidades, ...(k === 'depto' && nomDepto[r.v] ? { det: nomDepto[r.v] } : {}), ...(r.det ? { det: r.det } : {}) }))];
  })));

  return {
    cargado: true, info, tot, cds, fechas: Object.entries(FECHAS).map(([k, [, l]]) => [k, l]), rango: { fecha: FECHAS[p.fecha] ? p.fecha : 'compromiso', desde: fechaOk(p.desde), hasta: fechaOk(p.hasta) }, filtros: Object.fromEntries(Object.keys(FILTROS).map((k) => [k, String(p[k] || '')])),
    porCd, porCdEtapa, porEtapa: porEtapa.map((x) => ({ ...x, nombre: nombreEtapa(x.area) })),
    porDepto: [...dep.values()].sort((a, b) => b.unidades - a.unidades),
    porTienda: [...tie.values()].sort((a, b) => b.unidades - a.unidades),
    porCompromiso: porComp, opciones,
  };
}
