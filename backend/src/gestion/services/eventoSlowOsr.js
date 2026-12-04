// Slow moving del evento en el OSR (Dashboard gerencial, bloque OSR): de los SKU que se ingresaron al OSR para el evento
// del calendario (Sloting → Abastecimiento OSR → eventos), cuántos no tuvieron venta durante el evento y cuántas unidades
// quedaron en el OSR.
//  · Evento: el del calendario que está en curso o el último que empezó (o el que se pida por su clave).
//  · Ingresados al OSR para el evento: SKU cuyo stock en el OSR subió entre la Base del inicio de la preparación
//    (inicio − días de preparación) y la Base del inicio del evento. «En la proyección»: SKU con meta OSR en el Pro_Evt
//    (Abastecimiento OSR → Reabasto por proyección).
//  · Sin venta durante el evento: sin venta (archivo de picking por CD, por fecha de salida) en ningún CD entre el inicio
//    del evento y el fin + los días de cobertura del calendario. Aparte: los que solo vendieron desde otros CD.
//  · Unidades: stock de esos SKU en el OSR en la última Base hasta el fin del periodo.
// Accuracy del abastecimiento (otra tarjeta del dashboard, mismos SKU):
//  · Uso: de las unidades ingresadas, las vendidas desde el OSR en el evento (por SKU, hasta lo ingresado).
//  · Agotados: SKU cuyo stock en el OSR llegó a 0 en alguna Base diaria del evento (después del inicio).
//  · De los agotados: reabastecidos (una Base posterior vuelve a tener stock en el OSR) y venta atendida desde otro CD
//    desde el día en que se agotó.
import { q } from '../db.js';
import { filasDeCarga } from './stock.js';
import { leerParametros } from './parametros.js';
import { configEventos } from './eventosOsr.js';
import { reabastoProyeccion } from './abastecimientoOsr.js';
import { up, hoyIso, sumarDias } from '../engine/util.js';

const iso = (d) => (d instanceof Date ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : String(d || '').slice(0, 10));

/** Stock en el OSR por SKU de una Base (con descripción, depto y Logística OSR) */
async function osrDe(carga, osr) {
  const m = new Map();
  if (!carga) return m;
  for (const x of await filasDeCarga(carga.id)) {
    if (up(x.cd) !== osr || !(x.qty > 0)) continue;
    const o = m.get(x.sku) || m.set(x.sku, { u: 0, desc: x.desc, depto: x.depto, log: up(x.logOsr) }).get(x.sku);
    o.u += Number(x.qty);
  }
  return m;
}

async function calcular({ clave } = {}) {
  const hoy = hoyIso();
  const [pa, cfg] = await Promise.all([leerParametros(), configEventos()]);
  const osr = up(pa.cdOsr) || 'OSR';
  const eventos = [...cfg.eventos].sort((a, b) => a.inicio.localeCompare(b.inicio));
  const ev = (clave && eventos.find((e) => up(e.clave) === up(clave))) || [...eventos].reverse().find((e) => e.inicio <= hoy) || eventos[0];
  if (!ev) return { sinDatos: true, motivo: 'No hay eventos en el calendario.' };
  const prep = Number(ev.prep) || 0, cob = Number(ev.cob) || 0;
  const inicioPrep = sumarDias(ev.inicio, -prep), finVenta = sumarDias(ev.fin, cob);
  // una Base por día: la última cargada (si se cargan varias en el día, la de la tarde reemplaza a la de la mañana)
  const { rows: B } = await q(`SELECT DISTINCT ON (fecha) id, fecha, archivo, creado_en FROM cargas WHERE tipo = 'INICIO' ORDER BY fecha, id DESC`);
  const bases = B.map((b) => ({ id: b.id, fecha: iso(b.fecha), archivo: b.archivo, cargada: b.creado_en }));
  const hasta = (f) => [...bases].reverse().find((b) => b.fecha <= f) || null;
  const bPrep = hasta(inicioPrep) || bases.find((b) => b.fecha <= ev.inicio) || null;
  const bIni = hasta(ev.inicio), bFin = hasta(finVenta);
  if (!bPrep || !bIni || bPrep.id === bIni.id) return { sinDatos: true, motivo: `Faltan Bases de stock entre el inicio de la preparación (${inicioPrep}) y el inicio del evento (${ev.inicio}).`, evento: ev.evento };

  const [mPrep, mIni, mFin] = await Promise.all([osrDe(bPrep, osr), osrDe(bIni, osr), osrDe(bFin, osr)]);
  // Bases diarias dentro del evento (después de la del inicio): para ver cuándo se agotó y si se reabasteció
  const bEvento = bases.filter((b) => b.fecha > bIni.fecha && b.fecha <= finVenta);
  const mEvento = [];
  for (const b of bEvento) mEvento.push({ fecha: b.fecha, m: b.id === bFin?.id ? mFin : await osrDe(b, osr) });
  // proyección del evento: SKU con sugerencia en la simulación (escenario Base, priorizados)
  // proyección del evento: la oficial es el Pro_Evt (Abastecimiento OSR → Reabasto por proyección): SKU con meta OSR y su meta
  const proyU = new Map();
  let proyectados = [];
  try {
    const rp = await reabastoProyeccion({});
    if (!rp.sinProyeccion) proyectados = rp.detalle.filter((x) => x.meta > 0).map((x) => ({ sku: x.sku, desc: x.desc, depto: x.depto, sug: x.meta }));
    for (const x of proyectados) proyU.set(x.sku, x.sug);
  } catch { /* sin Pro_Evt */ }
  const proy = { has: (k) => proyU.has(k), get size() { return proyU.size; } };

  // venta durante el evento por SKU: total y desde el OSR
  const { rows: V } = await q(`SELECT sku, sum(unidades)::float8 AS u, sum(unidades) FILTER (WHERE upper(trim(cd)) = $3)::float8 AS uosr
    FROM venta_cd WHERE fecha BETWEEN $1::date AND $2::date GROUP BY sku`, [ev.inicio, finVenta, osr]);
  const venta = new Map(V.map((v) => [v.sku, v]));
  const { rows: [vd] } = await q('SELECT max(fecha)::text AS hasta FROM venta_cd WHERE fecha BETWEEN $1::date AND $2::date', [ev.inicio, finVenta]);

  // venta por día desde otros CD (para los agotados: lo que se atendió fuera del OSR después de agotarse)
  const { rows: VO } = await q(`SELECT sku, fecha::text AS fecha, sum(unidades)::float8 AS u FROM venta_cd
    WHERE fecha BETWEEN $1::date AND $2::date AND upper(trim(cd)) <> $3 GROUP BY 1, 2`, [ev.inicio, finVenta, osr]);
  const ventaOtros = new Map();
  for (const v of VO) (ventaOtros.get(v.sku) || ventaOtros.set(v.sku, []).get(v.sku)).push(v);

  const lista = [];
  for (const [sku, b] of mIni) {
    const a = mPrep.get(sku)?.u || 0;
    if (b.u <= a) continue;                                  // no subió en la preparación: no se ingresó para el evento
    const v = venta.get(sku), vt = v?.u || 0, vo = v?.uosr || 0;
    const ingresadas = b.u - a;
    // recorrido del stock en el OSR por las Bases del evento
    const serie = mEvento.map((e) => ({ fecha: e.fecha, u: e.m.get(sku)?.u || 0 }));
    const iAg = serie.findIndex((x) => x.u <= 0);
    const agotado = iAg >= 0 ? serie[iAg].fecha : null;
    // stock en el OSR en la Base anterior a la que llegó a 0 (o la del inicio del evento)
    const antes = iAg > 0 ? serie[iAg - 1].u : iAg === 0 ? b.u : null;
    const reabastecido = iAg >= 0 && serie.slice(iAg + 1).some((x) => x.u > 0);
    const subio = serie.some((x, i) => x.u > (i ? serie[i - 1].u : b.u));       // recibió más stock durante el evento
    // movimientos del stock en el OSR después de la Base del inicio, Base a Base: subidas (ingresos al OSR durante el evento) y
    // bajadas (venta o salidas del OSR); con las fechas de las subidas para revisarlas con la operación
    let ingDurante = 0, bajaDurante = 0;
    const fechasIng = [];
    serie.forEach((x, i) => { const d = x.u - (i ? serie[i - 1].u : b.u); if (d > 0) { ingDurante += d; fechasIng.push(`${x.fecha.slice(8, 10)}-${x.fecha.slice(5, 7)} +${Math.round(d)}`); } else bajaDurante -= d; });
    const uOtroCd = agotado ? (ventaOtros.get(sku) || []).filter((x) => x.fecha >= agotado).reduce((s2, x) => s2 + x.u, 0) : 0;
    lista.push({ sku, desc: b.desc, depto: b.depto, log: b.log, uPrep: a, uIni: b.u, ingresadas, uHoy: mFin.get(sku)?.u || 0,
      venta: vt, ventaOsr: vo, usadas: Math.min(vo, ingresadas), enProy: proy.has(sku), proyU: proyU.get(sku) || 0,
      estado: vt <= 0 ? 'Sin venta' : vo <= 0 ? 'Vendió solo en otros CD' : 'Con venta en el OSR',
      agotado, antes, reabastecido, subio, uOtroCd, ingDurante, bajaDurante, fechasIng: fechasIng.join(' · '), recorrido: serie.map((x) => `${x.fecha.slice(8, 10)}-${x.fecha.slice(5, 7)}: ${Math.round(x.u)}`).join(' · ') });
  }
  const ag = lista.filter((x) => x.agotado);
  const ingU = lista.reduce((s2, x) => s2 + x.ingresadas, 0), usadas = lista.reduce((s2, x) => s2 + x.usadas, 0);
  const conVO = lista.filter((x) => x.ventaOsr > 0).length;
  const abasto = {
    skus: lista.length, ingresadas: ingU, usadas, pctUso: ingU ? usadas / ingU : null, noUsadas: ingU - usadas,
    skusConVenta: conVO, pctSkuAcierto: lista.length ? conVO / lista.length : null,
    agotados: ag.length, pctAgotados: lista.length ? ag.length / lista.length : null,
    reabastecidos: ag.filter((x) => x.reabastecido).length, noReabastecidos: ag.filter((x) => !x.reabastecido).length,
    conVentaOtroCd: ag.filter((x) => x.uOtroCd > 0).length, uOtroCd: ag.reduce((s2, x) => s2 + x.uOtroCd, 0),
    sinCubrir: ag.filter((x) => !x.reabastecido && !(x.uOtroCd > 0)).length,
    reabastecidosDurante: lista.filter((x) => x.subio).length,
    basesEvento: mEvento.map((e) => e.fecha),
    // los agotados: stock al inicio del evento, lo ingresado, el stock el día anterior a agotarse y la venta desde el OSR
    antesAgotar: {
      uIni: ag.reduce((s2, x) => s2 + x.uIni, 0), ingresadas: ag.reduce((s2, x) => s2 + x.ingresadas, 0),
      antes: ag.reduce((s2, x) => s2 + x.antes, 0), ventaOsr: ag.reduce((s2, x) => s2 + x.ventaOsr, 0),
      promedio: ag.length ? ag.reduce((s2, x) => s2 + x.antes, 0) / ag.length : null,
      mediana: ag.length ? [...ag].map((x) => x.antes).sort((x, y) => x - y)[Math.floor(ag.length / 2)] : null,
      rangos: [[1, 5], [6, 20], [21, 50], [51, 100], [101, null]].map(([d, h]) => {
        const L = ag.filter((x) => x.antes >= d && (h === null || x.antes <= h));
        return { rango: h === null ? `más de ${d - 1} u.` : `${d} a ${h} u.`, skus: L.length, u: L.reduce((s2, x) => s2 + x.antes, 0) };
      }),
      porDia: mEvento.map((e) => ({ fecha: e.fecha, skus: ag.filter((x) => x.agotado === e.fecha).length })),
    },
    topAgotados: [...ag].sort((x, y) => y.ventaOsr - x.ventaOsr).slice(0, 8).map((x) => ({ sku: x.sku, desc: x.desc, depto: x.depto, uIni: x.uIni, antes: x.antes, ingresadas: x.ingresadas, ventaOsr: x.ventaOsr, agotado: x.agotado, reabastecido: x.reabastecido, uOtroCd: x.uOtroCd })),
  };
  const suma = (L) => ({ skus: L.length, ingresadas: L.reduce((s, x) => s + x.ingresadas, 0), uHoy: L.reduce((s, x) => s + x.uHoy, 0) });
  const sinV = lista.filter((x) => x.estado === 'Sin venta'), soloOtros = lista.filter((x) => x.estado === 'Vendió solo en otros CD');
  const dep = new Map();
  for (const x of sinV) { const o = dep.get(x.depto || 'Sin depto') || dep.set(x.depto || 'Sin depto', { depto: x.depto || 'Sin depto', skus: 0, uHoy: 0 }).get(x.depto || 'Sin depto'); o.skus++; o.uHoy += x.uHoy; }
  lista.sort((a, b) => (a.estado === 'Sin venta' ? 0 : a.estado === 'Vendió solo en otros CD' ? 1 : 2) - (b.estado === 'Sin venta' ? 0 : b.estado === 'Vendió solo en otros CD' ? 1 : 2) || b.uHoy - a.uHoy);
  return {
    evento: ev.evento, clave: ev.clave, inicio: ev.inicio, fin: ev.fin, inicioPrep, finVenta, ventaHasta: vd?.hasta || null, enCurso: hoy <= finVenta, osr,
    bases: { prep: bPrep.fecha, inicio: bIni.fecha, actual: bFin?.fecha || null,
      // archivo y hora de carga de cada Base usada (stock de la preparación, stock inicial y stock actual)
      det: Object.fromEntries([['prep', bPrep], ['inicio', bIni], ['actual', bFin]].map(([k, b]) => [k, b ? { id: b.id, fecha: b.fecha, archivo: b.archivo, cargada: b.cargada } : null])) },
    hayProyeccion: proy.size > 0,
    ingresados: suma(lista), sinVenta: { ...suma(sinV), enProy: sinV.filter((x) => x.enProy).length }, soloOtrosCd: suma(soloOtros),
    conVentaOsr: suma(lista.filter((x) => x.estado === 'Con venta en el OSR')), ingresadosEnProy: lista.filter((x) => x.enProy).length,
    porDepto: [...dep.values()].sort((a, b) => b.uHoy - a.uHoy), abasto, lista, proyectados,
  };
}

let cache = { k: '', t: 0, r: null };
/** Con caché de 10 minutos (el dashboard se refresca seguido y el cálculo lee tres Bases de stock); se rehace al cargar una Base */
export async function slowEventoOsr(p = {}) {
  const { rows: [u] } = await q(`SELECT max(id) AS id FROM cargas WHERE tipo = 'INICIO'`);
  const k = `${up(p.clave)}|${u?.id || ''}`;
  if (cache.r && cache.k === k && Date.now() - cache.t < 600000) return cache.r;
  const r = await calcular(p);
  cache = { k, t: Date.now(), r };
  return r;
}

/** Resumen para el Dashboard gerencial (sin la lista completa) */
export async function slowEventoDashboard(p = {}) {
  const { lista, proyectados, ...r } = await slowEventoOsr(p);
  return { ...r, top: (lista || []).filter((x) => x.estado === 'Sin venta').slice(0, 8), porDepto: (r.porDepto || []).slice(0, 8) };
}
