// Dashboard gerencial: nivel de servicio.
// - Fill rate: del Picking por CD (venta_cd_fill), por día de salida. Por líneas = líneas no canceladas ÷ líneas cerradas
//   (pickeadas + canceladas); por unidades = QTY_PICKING ÷ QTY de esas líneas (si el archivo trae QTY); por pedidos =
//   pedidos sin ninguna línea cancelada ÷ pedidos.
// - OTIF por reclamos (percibido por el cliente): pedidos despachados (LOAD en Active, por día del primer LOAD) sin reclamo de
//   Despacho de atraso (On time) ni de despacho incompleto, equivocado o dañado (In full). Desconocimiento de entrega se informa
//   aparte y no entra. Un atraso es atribuible al CD si el cartón reclamado se cargó el día comprometido o después.
//   Los reclamos llegan días después del despacho: los días despachados dentro de MADURA días antes de la última carga de
//   reclamos quedan «en maduración» (el indicador se ve mejor de lo que es) y no entran en el total.
import { q } from '../db.js';
import { q as qg } from '../gestion/db.js';
import { addDias } from '../lib/turnos.js';

export const MADURA = 12;   // días: el 90% de los reclamos llega dentro de 12 días desde el despacho
export const SUB_TIME = ['Atraso Fecha Compromiso'];
export const SUB_FULL = ['Despacho Incompleto', 'Despacho Equivocado', 'Despacho Danado'];
const SUB_DESC = 'Desconocimiento De Entrega';
const div = (a, b) => (b > 0 ? a / b : null);
const semana = (f) => { const d = new Date(`${f}T12:00:00`); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d.toISOString().slice(0, 10); };

async function fillRate(desde, hasta, antDesde, antHasta) {
  const { rows } = await qg(`SELECT fecha::text AS fecha, sum(lineas)::int AS l, sum(lineas_anul)::int AS la, sum(u_pedida)::float AS up, sum(u_pick)::float AS uk,
      sum(u_anul)::float AS ua, sum(pedidos)::int AS p, sum(pedidos_incompletos)::int AS pi, bool_and(con_qty) AS qty
    FROM venta_cd_fill WHERE fecha BETWEEN $1 AND $2 GROUP BY 1 ORDER BY 1`, [antDesde, hasta]).catch(() => ({ rows: [] }));
  const tasas = (x) => ({ frLineas: div(x.l - x.la, x.l), frUnidades: x.qty && x.up > 0 ? Math.min(1, x.uk / x.up) : null, frPedidos: div(x.p - x.pi, x.p) });
  const sumar = (l) => l.reduce((a, x) => ({ l: a.l + x.l, la: a.la + x.la, up: a.up + x.up, uk: a.uk + x.uk, ua: a.ua + x.ua, p: a.p + x.p, pi: a.pi + x.pi, qty: a.qty && x.qty }),
    { l: 0, la: 0, up: 0, uk: 0, ua: 0, p: 0, pi: 0, qty: true });
  const act = rows.filter((x) => x.fecha >= desde), ant = rows.filter((x) => x.fecha <= antHasta);
  const T = sumar(act), TA = sumar(ant);
  return {
    dias: act.length, lineas: T.l, lineasAnul: T.la, uPedida: T.up, uPick: T.uk, uAnul: T.ua, pedidos: T.p, pedidosIncompletos: T.pi, conQty: act.length > 0 && T.qty,
    ...tasas(T), ant: ant.length ? tasas(TA) : null,
    porDia: act.map((x) => ({ fecha: x.fecha, ...tasas(x), lineas: x.l, anul: x.la })),
  };
}

async function otif(desde, hasta, antDesde) {
  const [{ rows }, { rows: [uc] }, { rows: sub }] = await Promise.all([
    q(`WITH ped AS (SELECT orden, min(f_load)::date AS dia FROM actividad_carton WHERE f_load >= $1::date AND f_load < $2::date + 1 GROUP BY 1),
        rc AS (SELECT c.orden, bool_or(r.subtipo = ANY($3)) AS atr, bool_or(r.subtipo = ANY($3) AND c.f_load::date >= r.fecha_compromiso) AS atr_cd,
                 bool_or(r.subtipo = ANY($4)) AS inc, bool_or(r.subtipo = $5) AS des
               FROM reclamo r CROSS JOIN LATERAL unnest(r.cartones) x(ct) JOIN actividad_carton c ON c.contenedor = x.ct AND c.f_load IS NOT NULL
               WHERE r.tipo = 'Despacho' GROUP BY 1)
      SELECT p.dia::text AS fecha, count(*)::int AS ped, count(*) FILTER (WHERE rc.atr)::int AS atr, count(*) FILTER (WHERE rc.atr_cd)::int AS atr_cd,
        count(*) FILTER (WHERE rc.inc)::int AS inc, count(*) FILTER (WHERE rc.atr OR rc.inc)::int AS falla, count(*) FILTER (WHERE rc.des)::int AS des
      FROM ped p LEFT JOIN rc USING (orden) GROUP BY 1 ORDER BY 1`, [antDesde, hasta, SUB_TIME, SUB_FULL, SUB_DESC]),
    q(`SELECT (SELECT max(cargado_en)::date::text FROM reclamo_carga) AS ult, (SELECT max(fecha_reclamo)::text FROM reclamo) AS ult_reclamo`),
    q(`WITH ped AS (SELECT orden FROM actividad_carton WHERE f_load >= $1::date AND f_load < $2::date + 1 GROUP BY 1)
      SELECT r.subtipo, count(DISTINCT c.orden)::int AS pedidos, count(DISTINCT c.orden) FILTER (WHERE c.f_load::date >= r.fecha_compromiso)::int AS cd
      FROM reclamo r CROSS JOIN LATERAL unnest(r.cartones) x(ct) JOIN actividad_carton c ON c.contenedor = x.ct AND c.f_load IS NOT NULL
      WHERE r.tipo = 'Despacho' AND c.orden IN (SELECT orden FROM ped) GROUP BY 1 ORDER BY 2 DESC`, [desde, hasta]),
  ]);
  // días maduros: despachados al menos MADURA días antes de la última carga de reclamos
  const corte = uc?.ult ? addDias(uc.ult, -MADURA) : null;
  const maduro = (f) => corte !== null && f <= corte;
  const tasas = (x) => ({ otif: div(x.ped - x.falla, x.ped), onTime: div(x.ped - x.atr, x.ped), inFull: div(x.ped - x.inc, x.ped) });
  const sumar = (l) => l.reduce((a, x) => ({ ped: a.ped + x.ped, atr: a.atr + x.atr, atr_cd: a.atr_cd + x.atr_cd, inc: a.inc + x.inc, falla: a.falla + x.falla, des: a.des + x.des }),
    { ped: 0, atr: 0, atr_cd: 0, inc: 0, falla: 0, des: 0 });
  const act = rows.filter((x) => x.fecha >= desde), ant = rows.filter((x) => x.fecha < desde);
  const actM = act.filter((x) => maduro(x.fecha)), antM = ant.filter((x) => maduro(x.fecha));
  const T = sumar(actM), TA = sumar(antM), TT = sumar(act);
  // por semana de despacho (lunes); una semana está madura si todos sus días lo están
  const sem = new Map();
  for (const x of act) {
    const k = semana(x.fecha), s = sem.get(k) || sem.set(k, { semana: k, ...sumar([]), madura: true }).get(k);
    for (const c of ['ped', 'atr', 'atr_cd', 'inc', 'falla', 'des']) s[c] += x[c];
    if (!maduro(x.fecha)) s.madura = false;
  }
  return {
    pedidos: T.ped, atraso: T.atr, atrasoCd: T.atr_cd, incompleto: T.inc, fallas: T.falla, desconoce: T.des, ...tasas(T),
    ant: antM.length ? tasas(TA) : null,
    diasMaduros: actM.length, diasMaduracion: act.length - actM.length, pedidosMaduracion: TT.ped - T.ped, ultimaCarga: uc?.ult || null, corte, madura: MADURA,
    porSemana: [...sem.values()].map((s) => ({ semana: s.semana, madura: s.madura, pedidos: s.ped, atraso: s.atr, atrasoCd: s.atr_cd, incompleto: s.inc, desconoce: s.des, ...tasas(s) })),
    porSubtipo: sub.map((s) => ({ subtipo: s.subtipo, pedidos: s.pedidos, cd: s.cd, cuenta: SUB_TIME.includes(s.subtipo) ? 'On time' : SUB_FULL.includes(s.subtipo) ? 'In full' : 'No entra' })),
  };
}

export async function servicio(desde, hasta, antDesde, antHasta) {
  const [fill, ot] = await Promise.all([
    fillRate(desde, hasta, antDesde, antHasta).catch((e) => ({ error: e.message })),
    otif(desde, hasta, antDesde).catch((e) => ({ error: e.message })),
  ]);
  return { fill, otif: ot };
}
