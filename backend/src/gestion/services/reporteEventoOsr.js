// Reporte gerencial del evento en el OSR (Dashboard gerencial → Evento OSR): por depto y SKU, en unidades.
// Sale de los mismos cálculos que las tarjetas del evento del dashboard, así las cifras no se cruzan:
//  1. Ingreso vs proyección: stock de la proyección = meta OSR por SKU del Reabasto por proyección del evento (Pro_Evt activo,
//     mismos parámetros de Configuración que esa pantalla), stock en el OSR al inicio del evento (Base del inicio), stock
//     actual (última Base) y unidades ingresadas al OSR en la preparación (eventoSlowOsr).
//  2. Slow moving: SKU ingresados sin venta en ningún CD durante el evento; unidades = su stock en el OSR hoy.
//  3. Quebrado y pickeado en otro CD: SKU ingresados que se agotaron en el OSR durante el evento y cuya venta, desde ese
//     día, se atendió desde otro CD; unidades = lo pickeado en otros CD desde que se agotó.
//  4. Riesgo de quiebre: SKU cuyo stock en el OSR no alcanza su ritmo de venta hasta el fin del evento (proyección sin
//     reabastecer, proyeccionOsrEvento); unidades = lo que faltaría.
//  5. Más vendidos: SKU ingresados con venta desde el OSR durante el evento, de más a menos vendido.
import ExcelJS from 'exceljs';
import { slowEventoOsr } from './eventoSlowOsr.js';
import { proyeccionOsrEvento } from './proyeccionOsrEvento.js';
import { configEventos } from './eventosOsr.js';
import { reabastoProyeccion } from './abastecimientoOsr.js';
import { filasDeCarga } from './stock.js';
import { stockOsrBase } from './historiaOsr.js';
import { agregarGraficos } from '../../lib/xlsxGraficos.js';
import { up, hoyIso } from '../engine/util.js';
import { q } from '../db.js';

const sum = (l, k) => l.reduce((s, x) => s + (Number(x[k]) || 0), 0);
const dep = (x) => x.depto || 'Sin depto';
const r0 = (v) => Math.round(Number(v) || 0);
const dmy = (f) => (f ? `${f.slice(8, 10)}-${f.slice(5, 7)}-${f.slice(0, 4)}` : '');
const dm = (f) => (f ? `${f.slice(8, 10)}-${f.slice(5, 7)}` : '');

/** Agrupa por depto con las sumas pedidas; ordena por la primera */
function porDepto(lista, campos) {
  const m = new Map();
  for (const x of lista) {
    const o = m.get(dep(x)) || m.set(dep(x), { depto: dep(x), skus: 0, ...Object.fromEntries(campos.map((c) => [c, 0])) }).get(dep(x));
    o.skus++;
    for (const c of campos) o[c] += Number(x[c]) || 0;
  }
  return [...m.values()].map((o) => ({ ...o, ...Object.fromEntries(campos.map((c) => [c, r0(o[c])])) })).sort((a, b) => b[campos[0]] - a[campos[0]] || b.skus - a.skus);
}

async function armar(p = {}) {
  const E = await slowEventoOsr(p);
  if (E.sinDatos) return { sinDatos: true, motivo: E.motivo, evento: E.evento };
  let P = null;
  try { P = await proyeccionOsrEvento({ clave: E.clave }); } catch (e) { P = { sinDatos: true, motivo: e.message }; }
  const okP = P && !P.sinDatos && P.clave === E.clave;
  const osr = E.osr, L = E.lista;

  // stock en el OSR por SKU y por depto en la Base del inicio del evento (stock inicial) y en la última Base (stock actual):
  // del mismo resumen que Evolución OSR. De la Base actual se toman además la descripción, la Logística OSR y el stock fuera
  // del OSR por CD (fuera = total − OSR, como en Reabasto por proyección).
  const stockOsr = async (b, conDetalle) => {
    const sku = new Map(), depto = new Map(), info = new Map(), qty = new Map(), cds = new Map();
    let total = 0;
    for (const x of await stockOsrBase(b?.id)) {
      sku.set(x.sku, (sku.get(x.sku) || 0) + x.u); depto.set(dep(x), (depto.get(dep(x)) || 0) + x.u); total += x.u;
    }
    if (conDetalle && b?.id) for (const x of await filasDeCarga(b.id)) {
      if (!x.sku) continue;
      if (!info.has(x.sku)) info.set(x.sku, { desc: x.desc, depto: x.depto, log: up(x.logOsr) });
      qty.set(x.sku, (qty.get(x.sku) || 0) + (Number(x.qty) || 0));
      if (up(x.cd) !== osr && x.qty > 0) { const m = cds.get(x.sku) || cds.set(x.sku, new Map()).get(x.sku); m.set(up(x.cd), (m.get(up(x.cd)) || 0) + Number(x.qty)); }
    }
    const fuera = (k) => Math.max(0, (qty.get(k) || 0) - (sku.get(k) || 0));
    const cdsFuera = (k) => [...(cds.get(k) || new Map())].sort((a, c) => c[1] - a[1]).map(([cd, u]) => `${cd} ${Math.round(u)}`).join(' · ');
    return { sku, depto, info, total, fuera, cdsFuera, skus: [...sku.values()].filter((u) => u > 0).length };
  };
  const [SI, SA] = await Promise.all([stockOsr(E.bases.det?.inicio, false), stockOsr(E.bases.det?.actual, true)]);

  // proyección del evento (Pro_Evt): meta OSR por depto y por SKU, como en Reabasto OSR según proyección del evento
  let RP = null;
  try { RP = await reabastoProyeccion({}); } catch (e) { RP = { error: e.message }; }
  const hayPro = RP && !RP.error && !RP.sinProyeccion;
  const metaSku = new Map(), depOsr = [];
  if (hayPro) {
    for (const x of RP.detalle) if (x.meta > 0) metaSku.set(x.sku, { meta: x.meta, desc: x.desc, depto: x.depto });
    for (const c of RP.deptos) if (c.osr && c.meta > 0) depOsr.push({ depto: c.nom, meta: c.meta });
  }
  const metaDep = new Map(depOsr.map((d) => [d.depto, d.meta]));
  const sumaDep = (mapa) => depOsr.reduce((a, d) => a + (mapa.get(d.depto) || 0), 0);
  const stocks = {
    fuente: hayPro ? { archivo: RP.proy.archivo, evento: RP.proy.evento, hoja: RP.proy.hoja || '', cargado: RP.proy.cargado, pct: RP.conf.pctG, colchon: RP.conf.colchon } : null,
    motivo: hayPro ? null : RP?.error || 'No hay una proyección del evento (Pro_Evt) cargada.',
    deptos: depOsr.length, minSku: hayPro ? RP.conf.minPri : 0, proy: r0(sum(depOsr, 'meta')), proySku: r0([...metaSku.values()].reduce((a, x) => a + x.meta, 0)),
    // stock en el OSR de los deptos OSR de la proyección (lo que se compara con la meta) y del OSR completo
    ini: r0(sumaDep(SI.depto)), act: r0(sumaDep(SA.depto)), iniTotal: r0(SI.total), actTotal: r0(SA.total), skuIni: SI.skus, skuAct: SA.skus,
    // unidades proyectadas del Pro_Evt, como en Reabasto OSR según proyección del evento
    uProy: hayPro ? r0(RP.g.tP) : 0, uProyOsr: hayPro ? r0(RP.g.tPO) : 0, uProyOtros: hayPro ? r0(RP.g.tPF) : 0, deptosProy: hayPro ? RP.g.nDO + RP.g.nDF : 0, deptosOtros: hayPro ? RP.g.nDF : 0,
  };
  // cobertura de la meta al inicio del evento: por depto, todo su stock en el OSR cuenta para su meta (hasta la meta)
  stocks.cobIni = stocks.proy ? depOsr.reduce((a, d) => a + Math.min(d.meta, SI.depto.get(d.depto) || 0), 0) / stocks.proy : null;
  stocks.cobAct = stocks.proy ? depOsr.reduce((a, d) => a + Math.min(d.meta, SA.depto.get(d.depto) || 0), 0) / stocks.proy : null;

  // Universo del reporte: SKU dentro del OSR (con stock en el OSR al inicio, hoy o ingresados para el evento) o con
  // Logística OSR = Y. Logística OSR: la de la última Base (o la del inicio si el SKU ya no está).
  const ingM = new Map(L.map((x) => [x.sku, x]));
  const logDe = (sku) => SA.info.get(sku)?.log || SI.info.get(sku)?.log || '';
  const enUniverso = (sku) => logDe(sku) === 'Y' || (SI.sku.get(sku) || 0) > 0 || (SA.sku.get(sku) || 0) > 0 || ingM.has(sku);

  // 1. ingreso vs proyección: SKU con meta en la proyección + SKU ingresados al OSR para el evento
  const ingreso = [...new Set([...metaSku.keys(), ...ingM.keys()])].filter(enUniverso).map((sku) => {
    const x = ingM.get(sku), mt = metaSku.get(sku), inf = x || mt || SI.info.get(sku) || {};
    const proy = mt?.meta || 0, uIni = SI.sku.get(sku) || 0, uAct = SA.sku.get(sku) || 0, ingresadas = x?.ingresadas || 0;
    const estado = proy && ingresadas ? 'Proyectado e ingresado' : proy ? (uIni >= proy ? 'Proyectado, ya cubierto en el OSR' : 'Proyectado sin ingreso') : 'Ingresado sin proyección';
    return { sku, desc: inf.desc, depto: inf.depto, log: logDe(sku), proy, uIni, uAct, ingresadas, difIni: uIni - proy, cobIni: proy ? Math.min(uIni, proy) / proy : null, estado };
  }).sort((a, b) => b.proy - a.proy || b.ingresadas - a.ingresadas);
  // 2. slow moving
  const slow = L.filter((x) => x.estado === 'Sin venta').map((x) => ({ sku: x.sku, desc: x.desc, depto: x.depto, log: logDe(x.sku), ingresadas: x.ingresadas, uIni: x.uIni, uHoy: x.uHoy, meta: metaSku.get(x.sku)?.meta || 0,
    ingDurante: r0(x.ingDurante), fechasIng: x.fechasIng, bajaDurante: r0(x.bajaDurante), revisar: x.ingDurante > 0 || x.bajaDurante > 0 ? 'Sí' : '' }))
    .sort((a, b) => b.uHoy - a.uHoy);
  // 3. quebrados en el OSR atendidos desde otro CD
  const quiebre = L.filter((x) => x.agotado && x.uOtroCd > 0).map((x) => ({ sku: x.sku, desc: x.desc, depto: x.depto, log: logDe(x.sku), uAct: SA.sku.get(x.sku) || 0, fuera: SA.fuera(x.sku), cdsFuera: SA.cdsFuera(x.sku), ingresadas: x.ingresadas, uIni: x.uIni, antes: x.antes,
    agotado: x.agotado, ventaOsr: x.ventaOsr, uOtroCd: x.uOtroCd, reabastecido: x.reabastecido })).sort((a, b) => b.uOtroCd - a.uOtroCd);
  // 4. riesgo de quiebre (proyección sin reabastecer)
  const riesgo = okP ? (P.riesgoSku || []).filter((x) => enUniverso(x.sku)).map((x) => ({ sku: x.sku, desc: x.desc, depto: x.depto, log: logDe(x.sku), uIni: SI.sku.get(x.sku) || 0, uAct: SA.sku.get(x.sku) || 0, fuera: SA.fuera(x.sku), cdsFuera: SA.cdsFuera(x.sku), stock: r0(x.stock), ritmoOsr: x.ritmoOsr, cobertura: x.cobertura,
    quiebre: x.quiebre, falta: r0(x.falta), ventaOsr: r0(x.ventaOsr), ventaEvento: r0(x.ventaEvento) })) : [];
  // 5. más vendidos desde el OSR (de lo ingresado)
  const vendidos = L.filter((x) => x.ventaOsr > 0).map((x) => ({ sku: x.sku, desc: x.desc, depto: x.depto, log: logDe(x.sku), ingresadas: x.ingresadas, uIni: x.uIni, ventaOsr: x.ventaOsr, venta: x.venta, ventaOtros: Math.max(0, x.venta - x.ventaOsr), pctOsr: x.venta > 0 ? x.ventaOsr / x.venta : null, pctOtros: x.venta > 0 ? Math.max(0, x.venta - x.ventaOsr) / x.venta : null,
    // sell-through del OSR: lo vendido sobre lo vendido + lo que queda (no pasa de 100%, aunque el SKU se haya repuesto en el evento)
    uHoy: x.uHoy, ingDurante: r0(x.ingDurante), sellThrough: x.ventaOsr + x.uHoy > 0 ? x.ventaOsr / (x.ventaOsr + x.uHoy) : null, agotado: x.agotado })).sort((a, b) => b.ventaOsr - a.ventaOsr);

  const secciones = [
    { k: 'ingreso', titulo: 'Stock ingresado para el evento vs proyección', corto: 'Ingreso vs proyección', unidad: 'proy',
      que: hayPro ? `Stock de la proyección: meta OSR por SKU del Reabasto OSR según proyección del evento (${RP.proy.archivo}; % OSR ${Math.round(RP.conf.pctG * 100)}%${RP.conf.colchon ? ` + colchón ${Math.round(RP.conf.colchon * 100)}%` : ''}). `
        + `Stock inicial: ${osr} en la Base del ${dmy(E.bases.inicio)}; stock actual: ${osr} en la Base del ${dmy(E.bases.actual)}; ingresado: subida del stock en el ${osr} entre la Base del ${dmy(E.bases.prep)} y la del ${dmy(E.bases.inicio)}.`
        : `Sin proyección del evento: ${stocks.motivo}`,
      kpis: [['Stock de la proyección (meta OSR)', stocks.proy], ['Stock inicial en el OSR (completo)', stocks.iniTotal], ['Stock actual en el OSR (completo)', stocks.actTotal], ['Unidades ingresadas', r0(sum(L, 'ingresadas'))],
        ['SKU con meta en la proyección', metaSku.size], ['SKU ingresados', L.length], ['Meta cubierta al inicio (%)', stocks.cobIni]],
      porDepto: porDepto(ingreso, ['proy', 'uIni', 'uAct', 'ingresadas']), skus: ingreso },
    { k: 'slow', titulo: 'Slow moving del ingreso para el evento', corto: 'Slow moving', unidad: 'uHoy',
      que: `SKU ingresados al ${osr} para el evento sin ninguna venta, en ningún CD, entre el ${dmy(E.inicio)} y el ${dmy(E.finVenta)} (fin + cobertura). Unidades: su stock en el ${osr} en la última actualización (Base del ${dmy(E.bases.actual)}). «Ingresado después del inicio»: subidas del stock en el ${osr} entre Bases diarias del evento sin haber venta (stock que entró al ${osr} durante el evento: revisar con la operación); «bajó sin venta»: bajadas del stock sin venta (salidas del ${osr}).`,
      kpis: [['SKU sin venta', slow.length], [`Unidades en el ${osr}`, r0(sum(slow, 'uHoy'))], ['% de los SKU ingresados', L.length ? slow.length / L.length : null], ['Unidades ingresadas de esos SKU', r0(sum(slow, 'ingresadas'))],
        [`Stock ${osr} inicial de esos SKU`, r0(sum(slow, 'uIni'))], ['SKU con ingreso al OSR después del inicio', slow.filter((x) => x.ingDurante > 0).length], ['Unidades ingresadas después del inicio', r0(sum(slow, 'ingDurante'))],
        ['SKU que bajaron sin venta', slow.filter((x) => x.bajaDurante > 0).length], ['Unidades que bajaron sin venta', r0(sum(slow, 'bajaDurante'))]],
      porDepto: porDepto(slow, ['uHoy', 'ingresadas']), skus: slow },
    { k: 'quiebre', titulo: `Quebrado en el ${osr} y pickeado desde otro CD`, corto: 'Quebrado → otro CD', unidad: 'uOtroCd',
      que: `SKU ingresados que se agotaron en el ${osr} durante el evento (stock 0 en una Base diaria) y cuya venta, desde ese día, se pickeó en otro CD. Unidades: lo pickeado en otros CD desde que se agotó.`,
      kpis: [['SKU quebrados atendidos por otro CD', quiebre.length], ['Unidades pickeadas en otro CD', r0(sum(quiebre, 'uOtroCd'))], ['SKU agotados en total', E.abasto.agotados], ['Agotados sin cubrir', E.abasto.sinCubrir]],
      porDepto: porDepto(quiebre, ['uOtroCd', 'ventaOsr']), skus: quiebre },
    { k: 'riesgo', titulo: 'Stock en riesgo de quiebre', corto: 'Riesgo de quiebre', unidad: 'falta',
      que: okP ? `SKU del universo OSR (Tarea, Logística «Y», deptos OSR) cuyo stock en el ${osr} (Base del ${dmy(P.base)} menos lo ya pickeado) no alcanza su ritmo de venta desde el ${osr} hasta el ${dmy(P.escenarios[0]?.dias?.slice(-1)[0])}, sin reabastecer. Unidades: lo que faltaría.`
        : `Sin proyección del evento: ${P?.motivo || 'no disponible'}.`,
      kpis: [['SKU en riesgo', riesgo.length], ['Unidades que faltarían', r0(sum(riesgo, 'falta'))], [`Stock en el ${osr} de esos SKU`, r0(sum(riesgo, 'stock'))]],
      porDepto: porDepto(riesgo, ['falta', 'stock']), skus: riesgo },
    { k: 'vendidos', titulo: `Stock más vendido desde el ${osr}`, corto: 'Más vendidos', unidad: 'ventaOsr',
      que: `SKU ingresados para el evento con venta desde el ${osr} entre el ${dmy(E.inicio)} y el ${dmy(E.finVenta)}, de más a menos vendido. Venta del SKU separada en lo pickeado en el ${osr} y lo pickeado en otros CD, con el % de cada uno sobre su venta total. «Ingresado durante el evento»: subidas del stock en el ${osr} entre Bases diarias (la reposición que entra y se vende el mismo día no alcanza a verse en la Base, por eso lo vendido puede superar al stock inicial + lo ingresado). «Sell-through ${osr}»: vendido desde el ${osr} ÷ (vendido desde el ${osr} + stock actual en el ${osr}).`,
      kpis: [['SKU con venta en el OSR', vendidos.length], [`Unidades vendidas desde el ${osr}`, r0(sum(vendidos, 'ventaOsr'))], ['Unidades vendidas desde otros CD', r0(sum(vendidos, 'ventaOtros'))],
        ['Top 20% de los SKU = % de la venta', (() => { const n = Math.max(1, Math.ceil(vendidos.length * 0.2)), t = sum(vendidos, 'ventaOsr'); return t ? sum(vendidos.slice(0, n), 'ventaOsr') / t : null; })()],
        [`% vendido desde el ${osr}`, sum(vendidos, 'venta') ? sum(vendidos, 'ventaOsr') / sum(vendidos, 'venta') : null], ['% vendido desde otros CD', sum(vendidos, 'venta') ? sum(vendidos, 'ventaOtros') / sum(vendidos, 'venta') : null]],
      porDepto: porDepto(vendidos, ['ventaOsr', 'ventaOtros', 'venta', 'ingresadas']).map((o) => ({ ...o, pctOsr: o.venta ? o.ventaOsr / o.venta : null })), skus: vendidos },
  ];

  // quiebres (Excel): quebrados atendidos por otro CD + SKU en riesgo de quiebre, una fila por SKU, con el stock actual
  const qM = new Map();
  for (const x of quiebre) qM.set(x.sku, { ...x, situacion: 'Quebrado → otro CD' });
  for (const x of riesgo) {
    const o = qM.get(x.sku);
    if (o) Object.assign(o, { situacion: 'Quebrado → otro CD y en riesgo', stock: x.stock, ritmoOsr: x.ritmoOsr, cobertura: x.cobertura, quiebre: x.quiebre, falta: x.falta });
    else qM.set(x.sku, { ...x, ventaOsr: x.ventaOsr, situacion: 'En riesgo de quiebre' });
  }
  const quiebres = [...qM.values()].sort((a, b) => (b.uOtroCd || 0) + (b.falta || 0) - (a.uOtroCd || 0) - (a.falta || 0));

  // matriz por depto (resumen): una fila por depto con la cifra principal de cada sección
  const m = new Map();
  const fila = (d) => m.get(d) || m.set(d, { depto: d, proy: 0, uIni: 0, uAct: 0, ingresadas: 0, ventaOsr: 0, slow: 0, quiebre: 0, riesgo: 0 }).get(d);
  // proyección y stock por depto: meta del depto y todo su stock en el OSR (como en el Reabasto por proyección)
  for (const d of depOsr) fila(d.depto).proy = d.meta;
  for (const x of L) { const o = fila(dep(x)); o.ingresadas += x.ingresadas; o.ventaOsr += x.ventaOsr; }
  for (const x of slow) fila(dep(x)).slow += x.uHoy;
  for (const x of quiebre) fila(dep(x)).quiebre += x.uOtroCd;
  for (const x of riesgo) fila(dep(x)).riesgo += x.falta;
  for (const o of m.values()) { o.uIni = SI.depto.get(o.depto) || 0; o.uAct = SA.depto.get(o.depto) || 0; }
  const matriz = [...m.values()].map((o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, k === 'depto' ? v : r0(v)])))
    .sort((a, b) => b.proy - a.proy || b.ingresadas - a.ingresadas || b.riesgo - a.riesgo);
  // ingreso vs proyección por depto: la meta del depto (no la suma por SKU, que lleva el mínimo por SKU) y todo su stock en el
  // OSR, igual que el Resumen y el Reabasto por proyección
  const nIng = new Map(); for (const x of ingreso) nIng.set(dep(x), (nIng.get(dep(x)) || 0) + 1);
  secciones[0].porDepto = matriz.filter((o) => o.proy > 0 || o.ingresadas > 0)
    .map((o) => ({ depto: o.depto, skus: nIng.get(o.depto) || 0, proy: o.proy, uIni: o.uIni, uAct: o.uAct, ingresadas: o.ingresadas }));

  return {
    evento: E.evento, clave: E.clave, inicio: E.inicio, fin: E.fin, inicioPrep: E.inicioPrep, finVenta: E.finVenta, enCurso: E.enCurso, osr, ventaHasta: E.ventaHasta,
    bases: E.bases, proyeccion: okP ? { base: P.base, hasta: P.escenarios[0]?.dias?.slice(-1)[0] || null, pctCierre: P.escenarios[0]?.sin?.pctAcum ?? null } : null,
    hayProyeccion: hayPro, stocks, secciones, matriz, quiebres,
  };
}

let cache = { k: '', t: 0, r: null };
async function datos(p = {}) {
  const { rows: [u] } = await q(`SELECT max(id) AS id FROM cargas WHERE tipo = 'INICIO'`);
  const k = `${up(p.clave)}|${u?.id || ''}`;
  if (cache.r && cache.k === k && Date.now() - cache.t < 600000) return cache.r;
  const r = await armar(p);
  cache = { k, t: Date.now(), r };
  return r;
}

/** Para la vista: por sección, todos los deptos y los primeros 300 SKU; y los eventos del calendario para elegir */
export async function reporteEventoOsr(p = {}) {
  const [r, cfg] = await Promise.all([datos(p), configEventos()]);
  const eventos = [...cfg.eventos].sort((a, b) => b.inicio.localeCompare(a.inicio)).map((e) => ({ clave: e.clave, evento: e.evento, inicio: e.inicio, fin: e.fin }));
  if (r.sinDatos) return { ...r, eventos };
  const { quiebres, ...v } = r;
  return { ...v, eventos, secciones: r.secciones.map((s) => ({ ...s, nSkus: s.skus.length, skus: s.skus.slice(0, 300) })) };
}

// ---------------------------------------------------------------------------------------------
// Excel: Resumen (indicadores + matriz por depto + gráficos), una hoja por sección (depto con gráfico + detalle por SKU)
// y la metodología.
// ---------------------------------------------------------------------------------------------
const AZUL = '1F3A5F', GRIS = 'F2F4F7', BORDE = 'D0D5DD';
const COLOR = { ingreso: '2563EB', slow: 'D97706', quiebre: 'DC2626', riesgo: '7C3AED', vendidos: '059669' };
const F_N = '#,##0', F_P = '0.0%', F_D = '#,##0.0';

function estiloEnc(row, color = AZUL) {
  row.eachCell((c) => {
    c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${color}` } };
    c.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    c.border = { bottom: { style: 'thin', color: { argb: `FF${BORDE}` } } };
  });
  row.height = 30;
}
function tabla(ws, fila, cols, filas, { color, total } = {}) {
  // cols: [titulo, clave, formato, ancho]
  const enc = ws.getRow(fila);
  cols.forEach(([t], i) => { enc.getCell(i + 1).value = t; });
  estiloEnc(enc, color);
  filas.forEach((f, j) => {
    const row = ws.getRow(fila + 1 + j);
    cols.forEach(([, k, fmt], i) => {
      const c = row.getCell(i + 1), v = typeof k === 'function' ? k(f) : f[k];
      c.value = v === null || v === undefined || (typeof v === 'number' && !Number.isFinite(v)) ? null : v;
      if (fmt) c.numFmt = fmt;
      if (j % 2) c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${GRIS}` } };
    });
  });
  let fin = fila + filas.length;
  if (total) {
    fin++;
    const row = ws.getRow(fin);
    cols.forEach(([, k, fmt], i) => {
      const c = row.getCell(i + 1);
      if (i === 0) c.value = 'Total';
      else if (total.includes(k)) { c.value = filas.reduce((s, f) => s + (Number(typeof k === 'function' ? k(f) : f[k]) || 0), 0); c.numFmt = fmt || F_N; }
      c.font = { bold: true };
      c.border = { top: { style: 'thin', color: { argb: 'FF000000' } } };
    });
  }
  return fin;
}
const titulo = (ws, txt, sub, ancho = 10) => {
  ws.getCell('A1').value = txt; ws.getCell('A1').font = { bold: true, size: 16, color: { argb: `FF${AZUL}` } };
  if (sub) { ws.mergeCells(1 + 1, 1, 2, ancho); const c = ws.getCell('A2'); c.value = sub; c.font = { color: { argb: 'FF475467' }, size: 10 }; c.alignment = { wrapText: true, vertical: 'top' }; ws.getRow(2).height = 44; }
};
const hora = (t) => { if (!t) return ''; const d = new Date(t); return `${String(d.getDate()).padStart(2, '0')}-${String(d.getMonth() + 1).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const baseTxt = (b) => (b ? `Base del ${dmy(b.fecha)} · archivo ${b.archivo} · cargada el ${hora(b.cargada)}` : 'sin Base');
const sinCod = (d) => String(d || '').replace(/^\d+\s*/, '') || String(d || '');

export async function archivoReporteEvento(p = {}) {
  const r = await datos(p);
  if (r.sinDatos) throw Object.assign(new Error(r.motivo || 'Sin datos del evento.'), { status: 404 });
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Centro de Control'; wb.created = new Date();
  const graficos = [];
  const S = Object.fromEntries(r.secciones.map((s) => [s.k, s]));
  const stIni = `Stock ${r.osr} inicial (${dm(r.bases.inicio)})`, stAct = `Stock ${r.osr} actual (${dm(r.bases.actual)})`;
  const periodo = `${r.evento} · evento del ${dmy(r.inicio)} al ${dmy(r.fin)} · venta contada hasta el ${dmy(r.finVenta)}${r.enCurso ? ' (en curso)' : ''} · generado el ${dmy(hoyIso())}`;

  // ---- Resumen
  const R = wb.addWorksheet('Resumen', { views: [{ showGridLines: false }] });
  titulo(R, `Reporte del evento en el ${r.osr}`, periodo, 9);
  R.mergeCells(3, 1, 3, 9);
  R.getCell('A3').value = `Stock inicial: ${baseTxt(r.bases.det?.inicio)}   ·   Stock actual: ${baseTxt(r.bases.det?.actual)}`;
  R.getCell('A3').font = { bold: true, size: 10, color: { argb: `FF${AZUL}` } }; R.getCell('A3').alignment = { wrapText: true, vertical: 'top' }; R.getRow(3).height = 30;
  const F = r.stocks.fuente;
  R.mergeCells(4, 1, 4, 9);
  R.getCell('A4').value = F ? `Stock de la proyección: ${F.archivo}${F.hoja ? ` (hoja ${F.hoja})` : ''} · meta OSR = proyectado de los deptos OSR × ${Math.round(F.pct * 100)}%${F.colchon ? ` × (1 + ${Math.round(F.colchon * 100)}% colchón)` : ''}` : `Stock de la proyección: ${r.stocks.motivo}`;
  R.getCell('A4').font = { size: 10, color: { argb: 'FF475467' } };
  R.getCell('A6').value = 'Indicadores'; R.getCell('A6').font = { bold: true, size: 12, color: { argb: `FF${AZUL}` } };
  const n = (v) => (Number(v) || 0).toLocaleString('es-CL');
  const ind = [
    ['Unidades proyectadas del evento (Pro_Evt)', null, r.stocks.uProy, `${n(r.stocks.uProyOsr)} u. en ${r.stocks.deptos} deptos OSR · ${n(r.stocks.uProyOtros)} u. en ${r.stocks.deptosOtros} deptos de otros CD`, 'ingreso'],
    ['Stock de la proyección (meta OSR)', S.ingreso.kpis[4][1], r.stocks.proy, `Meta de ${r.stocks.deptos} deptos OSR del Pro_Evt (como en Reabasto por proyección). Por SKU suma ${n(r.stocks.proySku)} u.: cada SKU con meta recibe al menos ${n(r.stocks.minSku)} u.`, 'ingreso'],
    [`Stock inicial en el ${r.osr} (${dm(r.bases.inicio)})`, r.stocks.skuIni, r.stocks.iniTotal, `${r.osr} completo, como en Evolución OSR · de los deptos OSR de la proyección: ${n(r.stocks.ini)} u. (cubre el ${r.stocks.cobIni === null ? '—' : `${(r.stocks.cobIni * 100).toFixed(1).replace('.', ',')}%`} de la meta)`, 'ingreso'],
    [`Stock actual en el ${r.osr} (${dm(r.bases.actual)})`, r.stocks.skuAct, r.stocks.actTotal, `${r.osr} completo, como en Evolución OSR · de los deptos OSR de la proyección: ${n(r.stocks.act)} u.`, 'ingreso'],
    ['Stock ingresado para el evento', S.ingreso.kpis[5][1], S.ingreso.kpis[3][1], `Subida del stock en el ${r.osr} entre la Base del ${dm(r.bases.prep)} y la del ${dm(r.bases.inicio)}`, 'ingreso'],
    ['Slow moving del ingreso', S.slow.kpis[0][1], S.slow.kpis[1][1], `Stock en el ${r.osr} sin venta en el evento`, 'slow'],
    ['Quebrado y pickeado en otro CD', S.quiebre.kpis[0][1], S.quiebre.kpis[1][1], 'Unidades pickeadas en otro CD desde que se agotó', 'quiebre'],
    ['En riesgo de quiebre', S.riesgo.kpis[0][1], S.riesgo.kpis[1][1], r.proyeccion ? `Unidades que faltarían hasta el ${dmy(r.proyeccion.hasta)} sin reabastecer` : 'Sin proyección de la participación', 'riesgo'],
    [`Más vendido desde el ${r.osr}`, S.vendidos.kpis[0][1], S.vendidos.kpis[1][1], `Unidades vendidas desde el ${r.osr} de lo ingresado`, 'vendidos'],
  ];
  // indicadores: A indicador · B SKU · C unidades · D:G qué mide (celdas combinadas) · H enlace a la hoja
  const encI = R.getRow(7);
  ['Indicador', 'SKU', 'Unidades', 'Qué mide', '', '', '', 'Ver detalle'].forEach((t, i) => { encI.getCell(i + 1).value = t || null; });
  estiloEnc(encI); R.mergeCells(7, 4, 7, 7);
  ind.forEach((x, j) => {
    const f = 8 + j, row = R.getRow(f), nombre = ['quiebre', 'riesgo'].includes(x[4]) ? 'Quiebres' : S[x[4]].corto;
    row.getCell(1).value = x[0]; row.getCell(1).font = { bold: true };
    row.getCell(1).border = { left: { style: 'thick', color: { argb: `FF${COLOR[x[4]]}` } } };
    row.getCell(2).value = x[1]; row.getCell(2).numFmt = F_N;
    row.getCell(3).value = x[2]; row.getCell(3).numFmt = F_N; row.getCell(3).font = { bold: true, color: { argb: `FF${COLOR[x[4]]}` } };
    R.mergeCells(f, 4, f, 7); row.getCell(4).value = x[3]; row.getCell(4).font = { color: { argb: 'FF475467' } };
    row.getCell(8).value = { text: `→ ${nombre}`, hyperlink: `#'${nombre}'!A1` }; row.getCell(8).font = { color: { argb: 'FF2563EB' }, underline: true };
    if (j % 2) for (let c = 1; c <= 8; c++) row.getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${GRIS}` } };
    row.height = 20;
  });
  const fi = 7 + ind.length;
  R.getCell(`A${fi + 2}`).value = 'Por departamento (unidades)'; R.getCell(`A${fi + 2}`).font = { bold: true, size: 12, color: { argb: `FF${AZUL}` } };
  const f0 = fi + 3;
  const colsM = [['Departamento', 'depto'], ['Stock de la proyección', 'proy', F_N], [stIni, 'uIni', F_N], [stAct, 'uAct', F_N], ['Ingresado', 'ingresadas', F_N], [`Vendido desde ${r.osr}`, 'ventaOsr', F_N],
    ['Slow moving', 'slow', F_N], ['Quebrado → otro CD', 'quiebre', F_N], ['Riesgo de quiebre', 'riesgo', F_N]];
  tabla(R, f0, colsM, r.matriz, { total: ['proy', 'uIni', 'uAct', 'ingresadas', 'ventaOsr', 'slow', 'quiebre', 'riesgo'] });
  [[7, 'slow'], [8, 'quiebre'], [9, 'riesgo']].forEach(([c, k]) => { R.getRow(f0).getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${COLOR[k]}` } }; });
  [34, 13, 15, 15, 12, 13, 12, 15, 13, 3].forEach((w, i) => { R.getColumn(i + 1).width = w; });
  const top = Math.min(10, r.matriz.length), cat = { col: 1, desde: f0 + 1, hasta: f0 + top, valores: r.matriz.slice(0, top).map((x) => sinCod(x.depto)) };
  const ser = (l) => l.map(([nombre, col, k, color]) => ({ nombre, col, color, valores: r.matriz.slice(0, top).map((x) => x[k]) }));
  if (top) {
    graficos.push({ hoja: 'Resumen', titulo: `Stock de la proyección, stock inicial y stock actual en el ${r.osr} · top ${top} deptos (u.)`, horizontal: true, cat,
      series: ser([['Stock de la proyección', 2, 'proy', '93C5FD'], [stIni, 3, 'uIni', COLOR.ingreso], [stAct, 4, 'uAct', '1E3A8A']]),
      desde: { col: 11, fila: 5 }, hasta: { col: 20, fila: 27 } });
    graficos.push({ hoja: 'Resumen', titulo: `Slow moving, quebrado a otro CD y riesgo de quiebre · top ${top} deptos (u.)`, horizontal: true, cat,
      series: ser([['Slow moving', 7, 'slow', COLOR.slow], ['Quebrado → otro CD', 8, 'quiebre', COLOR.quiebre], ['Riesgo de quiebre', 9, 'riesgo', COLOR.riesgo]]),
      desde: { col: 11, fila: 28 }, hasta: { col: 20, fila: 50 } });
  }

  // ---- una hoja por sección: directo el detalle por SKU (la apertura por depto está en el Resumen)
  const DEF = {
    ingreso: {
      sku: [['SKU', 'sku'], ['Descripción', 'desc'], ['Departamento', 'depto'], ['Logística OSR', 'log'], ['Estado', 'estado'], ['Stock de la proyección (meta OSR)', 'proy', F_N], [stIni, 'uIni', F_N], [stAct, 'uAct', F_N],
        ['Ingresado en la preparación', 'ingresadas', F_N], ['Stock inicial − proyección', 'difIni', F_N], ['% de la meta cubierto al inicio', 'cobIni', F_P]],
      anchos: [13, 42, 30, 10, 28, 16, 15, 15, 12, 15, 15] },
    slow: {
      sku: [['SKU', 'sku'], ['Descripción', 'desc'], ['Departamento', 'depto'], ['Logística OSR', 'log'], ['Stock de la proyección (meta OSR)', 'meta', F_N], ['Ingresado en la preparación', 'ingresadas', F_N], [stIni, 'uIni', F_N], [stAct, 'uHoy', F_N],
        [`Ingresado al ${r.osr} después del inicio`, 'ingDurante', F_N], ['Fechas de esos ingresos (Base · u.)', 'fechasIng'], ['Bajó sin venta', 'bajaDurante', F_N], ['Revisar con operación', 'revisar']],
      anchos: [13, 42, 30, 10, 16, 14, 15, 15, 15, 26, 11, 12] },
    quiebre: {
      sku: [['SKU', 'sku'], ['Descripción', 'desc'], ['Departamento', 'depto'], ['Ingresado', 'ingresadas', F_N], [stIni, 'uIni', F_N], ['Stock antes de agotarse', 'antes', F_N],
        [`Se agotó en el ${r.osr}`, (x) => dmy(x.agotado)], [`Vendido desde ${r.osr}`, 'ventaOsr', F_N], ['Pickeado en otro CD', 'uOtroCd', F_N], ['Reabastecido después', (x) => (x.reabastecido ? 'Sí' : 'No')]],
      anchos: [13, 42, 30, 12, 15, 14, 14, 14, 14, 14] },
    riesgo: {
      sku: [['SKU', 'sku'], ['Descripción', 'desc'], ['Departamento', 'depto'], [`Stock ${r.osr} disponible (${dm(r.bases.actual)})`, 'stock', F_N], [`Venta diaria desde ${r.osr}`, 'ritmoOsr', F_D], ['Días de cobertura', 'cobertura', F_D],
        ['Se quiebra el', (x) => dmy(x.quiebre)], ['Unidades que faltarían', 'falta', F_N], [`Vendido desde ${r.osr} en el evento`, 'ventaOsr', F_N]],
      anchos: [13, 42, 30, 16, 14, 12, 12, 14, 16] },
    vendidos: {
      sku: [['Ranking', (x) => x.rank, F_N], ['SKU', 'sku'], ['Descripción', 'desc'], ['Departamento', 'depto'], ['Logística OSR', 'log'], [`Vendido desde ${r.osr}`, 'ventaOsr', F_N], ['Vendido desde otros CD', 'ventaOtros', F_N], [`% desde el ${r.osr}`, 'pctOsr', F_P], ['% desde otros CD', 'pctOtros', F_P], ['Ingresado en la preparación', 'ingresadas', F_N],
        [stIni, 'uIni', F_N], [`Ingresado al ${r.osr} durante el evento (entre Bases)`, 'ingDurante', F_N], [stAct, 'uHoy', F_N], [`Sell-through ${r.osr}`, 'sellThrough', F_P], [`Se agotó en el ${r.osr}`, (x) => dmy(x.agotado)]],
      anchos: [9, 13, 42, 30, 10, 14, 14, 12, 12, 12, 15, 16, 15, 13, 14] },
  };
  DEF.quiebres = {
    sku: [['SKU', 'sku'], ['Descripción', 'desc'], ['Departamento', 'depto'], ['Logística OSR', 'log'], ['Situación', 'situacion'], [stIni, 'uIni', F_N], [stAct, 'uAct', F_N],
      ['Stock antes de agotarse', 'antes', F_N], [`Se agotó en el ${r.osr}`, (x) => dmy(x.agotado)], ['Reabastecido después', (x) => (x.agotado ? (x.reabastecido ? 'Sí' : 'No') : '')],
      ['Pickeado en otro CD', 'uOtroCd', F_N], [`Stock fuera del ${r.osr} (${dm(r.bases.actual)})`, 'fuera', F_N], ['Stock fuera del OSR por CD', 'cdsFuera'], [`Venta diaria desde ${r.osr}`, 'ritmoOsr', F_D], ['Días de cobertura', 'cobertura', F_D],
      ['Se quiebra el', (x) => dmy(x.quiebre)], ['Unidades que faltarían', 'falta', F_N], [`Vendido desde ${r.osr} en el evento`, 'ventaOsr', F_N]],
    anchos: [13, 42, 30, 10, 26, 15, 15, 13, 13, 13, 13, 15, 28, 13, 12, 12, 13, 15] };
  const SQ = S.quiebre, SR = S.riesgo;
  const hojaQuiebres = {
    k: 'quiebres', corto: 'Quiebres', titulo: `Quiebres en el ${r.osr}: quebrados atendidos por otro CD y en riesgo de quiebre`,
    que: `${SQ.que} ${SR.que} Stock actual: ${r.osr} en la Base del ${dmy(r.bases.actual)}. «Stock fuera del ${r.osr}»: stock del SKU en los demás CD en esa Base (total − ${r.osr}, como en Reabasto por proyección), con su apertura por CD.`,
    kpis: [['SKU quebrados → otro CD', SQ.kpis[0][1]], ['Unidades pickeadas en otro CD', SQ.kpis[1][1]], ['SKU en riesgo de quiebre', SR.kpis[0][1]], ['Unidades que faltarían', SR.kpis[1][1]],
      [`Stock actual en el ${r.osr} de estos SKU`, r0(sum(r.quiebres, 'uAct'))], [`Stock fuera del ${r.osr} de estos SKU`, r0(sum(r.quiebres, 'fuera'))]],
    skus: r.quiebres,
  };
  COLOR.quiebres = COLOR.quiebre;
  const hojas = r.secciones.filter((s) => s.k !== 'riesgo').map((s) => (s.k === 'quiebre' ? hojaQuiebres : s));
  for (const s of hojas) {
    const d = DEF[s.k], ws = wb.addWorksheet(s.corto, { views: [{ state: 'frozen', ySplit: 7, showGridLines: false }] });
    titulo(ws, s.titulo, s.que, d.sku.length);
    // indicadores de la sección en una fila
    s.kpis.forEach(([t, v], i) => {
      const c1 = ws.getCell(4, 1 + i * 2), c2 = ws.getCell(5, 1 + i * 2);
      c1.value = t; c1.font = { size: 9, color: { argb: 'FF667085' } }; c1.alignment = { wrapText: true, vertical: 'bottom' };
      c2.value = v ?? null; c2.numFmt = typeof v === 'number' && v > 0 && v < 1 && /%/.test(t) ? F_P : F_N; c2.font = { bold: true, size: 14, color: { argb: `FF${COLOR[s.k]}` } }; c2.alignment = { horizontal: 'left' };
    });
    ws.getRow(4).height = 28;
    ws.getCell(6, 1).value = `Detalle por SKU (${s.skus.length.toLocaleString('es-CL')}) · con filtro en cada columna`; ws.getCell(6, 1).font = { bold: true, size: 12, color: { argb: `FF${AZUL}` } };
    const lista = s.k === 'vendidos' ? s.skus.map((x, i) => ({ ...x, rank: i + 1 })) : s.skus;
    const ff = tabla(ws, 7, d.sku, lista, { color: COLOR[s.k] });
    if (lista.length) ws.autoFilter = { from: { row: 7, column: 1 }, to: { row: ff, column: d.sku.length } };
    d.anchos.forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  }

  // ---- Metodología
  const M = wb.addWorksheet('Metodología', { views: [{ showGridLines: false }] });
  titulo(M, 'Cómo se calcula', periodo, 4);
  const met = [
    ['Evento', `${r.evento}: del ${dmy(r.inicio)} al ${dmy(r.fin)}; preparación desde el ${dmy(r.inicioPrep)}; la venta se cuenta hasta el ${dmy(r.finVenta)} (fin + días de cobertura del calendario). Venta cargada hasta el ${dmy(r.ventaHasta)}.`],
    ['Stock inicial', baseTxt(r.bases.det?.inicio) + '. Si en un día se cargan varias Bases, se usa la última del día (la de la tarde reemplaza a la de la mañana).'],
    ['Stock actual', baseTxt(r.bases.det?.actual) + ': la última actualización de stock cargada al generar el reporte.'],
    ['Stock al inicio de la preparación', baseTxt(r.bases.det?.prep) + ': base para medir lo ingresado al OSR para el evento.'],
    ['Universo', `SKU dentro del ${r.osr} (con stock en el ${r.osr} al inicio del evento, hoy o ingresados para el evento) y SKU con Logística OSR = Y. La columna «Logística OSR» es la marca de la última Base.`],
    ...r.secciones.map((s) => [s.titulo, s.que]),
    ['Stock de la proyección', r.stocks.fuente ? `Meta OSR del Reabasto OSR según proyección del evento con el Pro_Evt activo (${r.stocks.fuente.archivo}): por depto OSR, unidades proyectadas × % OSR (${Math.round(r.stocks.fuente.pct * 100)}%)${r.stocks.fuente.colchon ? ` × (1 + colchón ${Math.round(r.stocks.fuente.colchon * 100)}%)` : ''}; se reparte entre los SKU aptos según venta × confianza XYZ, con tope en el stock del SKU y mínimo por SKU (parámetros de Configuración, los mismos de esa pantalla). El reparto por SKU usa la Base de stock vigente.` : r.stocks.motivo],
    ['Fuente', 'Bases de stock por CD (cargas de inicio), archivo de picking por CD (venta) y calendario de eventos de Sloting → Abastecimiento OSR. Mismas cifras que el bloque del evento en el Dashboard gerencial.'],
  ];
  met.forEach(([a, b], i) => {
    const row = M.getRow(4 + i);
    row.getCell(1).value = a; row.getCell(1).font = { bold: true }; row.getCell(1).alignment = { vertical: 'top', wrapText: true };
    row.getCell(2).value = b; row.getCell(2).alignment = { vertical: 'top', wrapText: true };
    row.height = Math.max(20, Math.ceil(String(b).length / 95) * 15);
  });
  M.getColumn(1).width = 36; M.getColumn(2).width = 110;

  const buffer = await agregarGraficos(Buffer.from(await wb.xlsx.writeBuffer()), graficos);
  return { buffer, nombre: `Reporte_evento_${r.clave}_${hoyIso()}.xlsx` };
}
