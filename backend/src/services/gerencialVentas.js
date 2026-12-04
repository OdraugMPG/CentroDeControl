// Dashboard gerencial: bloques de Ventas y OSR.
// - Ventas: el Picking por CD (venta_cd, sin líneas CANCELLED) por día, tipo de picking (TAREA / ETIQUETA) y CD, en el rango y en el
//   período anterior, y los deptos con más venta con el % que sale del OSR.
// - OSR: por cada Base de stock del rango, unidades y SKU en el OSR y su peso en el stock (Evolución OSR); totes y ocupación de cada
//   foto de KiSoft (osr_slots_carga); y la participación del OSR en la venta de cada día, para verlas en la misma línea de tiempo.
import { q as qg } from '../gestion/db.js';
import { historiaOsr } from '../gestion/services/historiaOsr.js';
import { capacidadOsr } from '../gestion/services/totesOsr.js';
import { leerParametros } from '../gestion/services/parametros.js';
import { calcularParticipacion, fechaBaseDe, colFecha } from '../gestion/services/participacionCd.js';

const up = (v) => String(v ?? '').trim().toUpperCase();

// la venta se cuenta por la misma fecha que la participación (picking o salida, parámetro partFechaBase)
async function venta(desde, hasta, F = 'fecha') {
  const { rows } = await qg(`SELECT ${F}::text AS fecha, tipo, upper(cd) AS cd, sum(unidades)::float AS u FROM venta_cd WHERE ${F} BETWEEN $1 AND $2 GROUP BY 1, 2, 3 ORDER BY 1`, [desde, hasta]);
  return rows;
}

export async function ventasYOsr(desde, hasta, antDesde, antHasta) {
  const p = await leerParametros().catch(() => ({}));
  const osr = up(p.cdOsr) || 'OSR';
  const fechaBase = fechaBaseDe({}, p), F = colFecha(fechaBase);
  const target = Number(p.partTargetOsr) > 0 ? (Number(p.partTargetOsr) > 1 ? Number(p.partTargetOsr) / 100 : Number(p.partTargetOsr)) : null;
  const targetProy = Number(p.partTargetOsrProy) > 0 ? (Number(p.partTargetOsrProy) > 1 ? Number(p.partTargetOsrProy) / 100 : Number(p.partTargetOsrProy)) : null;
  // participación del OSR como en Participación por CD: picking TAREA, solo SKU con Logística OSR = Y, deptos OSR, temporada según la fecha
  const filtrosPart = { tipo: 'TAREA', temporada: 'AUTO', logOsr: 'Y', soloOsr: true, modo: 'total' };
  const partDe = (a, b) => calcularParticipacion({ ...filtrosPart, desde: a, hasta: b }).catch(() => null);
  const [act, ant, dep, hist, kis, cap, pAct, pAnt] = await Promise.all([
    venta(desde, hasta, F), venta(antDesde, antHasta, F),
    qg(`SELECT dpto AS depto, sum(unidades)::float AS u, coalesce(sum(unidades) FILTER (WHERE upper(cd) = $3), 0)::float AS u_osr
        FROM venta_cd WHERE ${F} BETWEEN $1 AND $2 GROUP BY 1 ORDER BY 2 DESC LIMIT 10`, [desde, hasta, osr]).catch(() => ({ rows: [] })),
    historiaOsr({ desde, hasta }).catch(() => null),
    qg(`SELECT fecha::text AS fecha, resumen FROM osr_slots_carga WHERE fecha BETWEEN $1 AND $2 ORDER BY fecha`, [desde, hasta]).catch(() => ({ rows: [] })),
    capacidadOsr({}).catch(() => ({ cargada: false })),
    partDe(desde, hasta), partDe(antDesde, antHasta),
  ]);
  const okP = (x) => x && !x.sinDatos && x.cdObj === osr;
  const part = okP(pAct) ? { pct: pAct.sim.pct, obj: pAct.sim.obj, u: pAct.sim.u, porDia: (pAct.porDia || []).filter((d) => d.fecha).map((d) => ({ fecha: d.fecha, pct: d.pct, u: d.u })),
    ant: okP(pAnt) ? pAnt.sim.pct : null, filtros: 'picking Tarea, solo SKU «Y», deptos OSR, temporada según la fecha',
    // participación por CD y apertura por depto: los mismos de Participación por CD (no se recalculan aquí)
    porCd: pAct.porCd.map((c) => ({ cd: up(c.cd), u: c.u, pct: c.pct })),
    deptos: [...pAct.deptos].sort((a, b) => b.u - a.u).slice(0, 10).map((d) => ({ depto: d.nom, u: d.u, pctOsr: d.u ? (d.porCd[pAct.cdObj] || 0) / d.u : 0 })) } : null;

  // nombre del depto ("625" → "625 PERFUMERIA SELECTIVA") según la última Base de stock
  const { rows: dn } = await qg(`SELECT DISTINCT depto FROM stock WHERE carga_id = (SELECT id FROM cargas WHERE tipo = 'INICIO' ORDER BY fecha DESC, id DESC LIMIT 1) AND depto <> ''`).catch(() => ({ rows: [] }));
  const nomDep = new Map(dn.map((r) => [String(r.depto).match(/^\d+/)?.[0], r.depto]).filter(([k]) => k));
  // ventas por día, tipo y CD
  const dias = new Map(), cds = new Set(), tipos = new Set();
  const tot = { u: 0, porTipo: {}, porCd: {} };
  for (const r of act) {
    const d = dias.get(r.fecha) || dias.set(r.fecha, { fecha: r.fecha, u: 0, porTipo: {}, porCd: {} }).get(r.fecha);
    d.u += r.u; d.porTipo[r.tipo] = (d.porTipo[r.tipo] || 0) + r.u; d.porCd[r.cd] = (d.porCd[r.cd] || 0) + r.u;
    tot.u += r.u; tot.porTipo[r.tipo] = (tot.porTipo[r.tipo] || 0) + r.u; tot.porCd[r.cd] = (tot.porCd[r.cd] || 0) + r.u;
    cds.add(r.cd); tipos.add(r.tipo);
  }
  const porDia = [...dias.values()].map((d) => ({ ...d, pctOsr: d.u ? (d.porCd[osr] || 0) / d.u : null }));
  const totAnt = ant.reduce((a, r) => ({ u: a.u + r.u, osr: a.osr + (r.cd === osr ? r.u : 0) }), { u: 0, osr: 0 });
  const diasAnt = new Set(ant.map((r) => r.fecha)).size;
  const ventas = {
    osr, target, targetProy, part, dias: porDia.length, u: tot.u, porTipo: tot.porTipo, porCd: tot.porCd, tipos: [...tipos].sort(), cds: [...cds].sort((a, b) => (tot.porCd[b] || 0) - (tot.porCd[a] || 0)),
    pctOsr: tot.u ? (tot.porCd[osr] || 0) / tot.u : null, uDia: porDia.length ? tot.u / porDia.length : null, porDia,
    ant: { u: totAnt.u, dias: diasAnt, uDia: diasAnt ? totAnt.u / diasAnt : null, pctOsr: totAnt.u ? totAnt.osr / totAnt.u : null },
    deptos: dep.rows.map((d) => ({ depto: nomDep.get(String(d.depto).match(/^\d+/)?.[0]) || d.depto, u: d.u, pctOsr: d.u ? (d.u_osr || 0) / d.u : 0 })),
  };

  // OSR: Bases del rango (Evolución OSR), totes de KiSoft y participación del OSR en la venta del mismo día
  // la línea de "% de la venta" usa la misma participación de Participación por CD
  const vDia = new Map(part ? part.porDia.map((d) => [d.fecha, d.pct]) : porDia.map((d) => [d.fecha, d.pctOsr]));
  const fotos = hist && !hist.sinDatos ? hist.dias.filter((x) => x.fecha >= desde && x.fecha <= hasta) : [];
  const kM = new Map(kis.rows.map((r) => { const rs = typeof r.resumen === 'string' ? JSON.parse(r.resumen) : r.resumen; return [r.fecha, rs?.ocup?.tot || null]; }));
  const fechasOsr = [...new Set([...fotos.map((x) => x.fecha), ...kM.keys(), ...porDia.map((d) => d.fecha)])].sort();
  const fM = new Map(fotos.map((x) => [x.fecha, x]));
  const serie = fechasOsr.map((f) => {
    const b = fM.get(f), k = kM.get(f);
    return { fecha: f, uOsr: b ? b.uOsr : null, skusOsr: b ? b.skusOsr : null, pctStock: b ? b.pctU : null, totes: k ? (k.totes ?? k.lus ?? null) : null, pctVenta: vDia.has(f) ? vDia.get(f) : null };
  });
  const ult = [...fotos].pop() || null, pri = fotos[0] || null;
  const osrBloque = {
    osr, target, targetProy, serie,
    ultimo: ult ? { fecha: ult.fecha, uOsr: ult.uOsr, skusOsr: ult.skusOsr, pctStock: ult.pctU } : null,
    primero: pri ? { fecha: pri.fecha, uOsr: pri.uOsr, skusOsr: pri.skusOsr } : null,
    capacidad: cap.cargada ? { positions: cap.tot.positions, occupied: cap.tot.occupied, libre: cap.tot.libre, ocup: cap.tot.ocup, archivo: cap.archivo, cargado: cap.cargado } : null,
  };
  return { ventas, osrBloque };
}
