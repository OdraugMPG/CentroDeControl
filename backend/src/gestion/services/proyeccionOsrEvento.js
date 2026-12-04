// Proyección de la participación del OSR al final del evento del calendario (Dashboard gerencial, bloque OSR).
// Universo = el de Participación por CD que muestra el dashboard: tipo TAREA, Logística OSR = Y, deptos OSR y temporada
// AUTO. La participación real sale del mismo módulo, con la misma fecha (picking; los días cargados antes de traer
// FECHA_PICKING usan su fecha de salida), así no hay cifras cruzadas.
// El archivo de picking por CD solo trae líneas ya pickeadas (QTY_PICKING > 0): no hay demanda pendiente en él. Por eso:
//   · Real: lo pickeado cada día del evento hasta hoy (hoy puede estar incompleto).
//   · Días que faltan: los días después de hoy hasta el fin del evento (y hasta el fin + días de cobertura), al ritmo diario
//     de cada SKU en los días completos del evento ya transcurridos.
// Sin reabastecer, el OSR entrega cada día hasta el stock que le queda: el de la última Base menos lo que el OSR ya pickeó
// desde esa Base, descontado día a día; lo que pase de eso sale de otro CD o se pierde. Reabasteciendo, entrega lo de su ritmo.
// Comparativo (proyección vs real): la misma proyección se recalcula con corte en cada día ya pasado del evento (Base vigente
// ese día y picking con fecha anterior al corte) y cada día proyectado que ya ocurrió se compara con su participación real.
import { q } from '../db.js';
import { participacion, temporadaDe, skuKey, colFecha } from './participacionCd.js';
import { baseSku, deptosPrioritarios, digitos, pctNum } from './abastecimientoOsr.js';
import { leerParametros } from './parametros.js';
import { filasDeCarga, ultimaCargaInicio, cargaHasta } from './stock.js';
import { configEventos } from './eventosOsr.js';
import { up, hoyIso, sumarDias } from '../engine/util.js';

const iso = (d) => (d instanceof Date ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : String(d || '').slice(0, 10));
const div = (a, b) => (b > 0 ? a / b : null);
const dias = (a, b) => { const out = []; for (let d = a; d <= b; d = sumarDias(d, 1)) out.push(d); return out; };
const esFecha = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
const FILTRO = { tipo: 'TAREA', temporada: 'AUTO', logOsr: 'Y', soloOsr: true, modo: 'total' };

/** Evento elegido (por clave) o el que está en curso / el último que empezó a la fecha dada */
function eventoDe(cfg, clave, hoy) {
  const eventos = [...cfg.eventos].sort((a, b) => a.inicio.localeCompare(b.inicio));
  return (clave && eventos.find((e) => up(e.clave) === up(clave))) || [...eventos].reverse().find((e) => e.inicio <= hoy) || eventos[0] || null;
}

/** Proyección con corte: hoy (por defecto) o un día ya pasado del evento, con la Base vigente ese día */
async function calcular({ clave, corte } = {}) {
  const conCorte = esFecha(corte);
  const hoy = conCorte ? corte : hoyIso();
  const [p, cfg] = await Promise.all([leerParametros(), configEventos()]);
  const osr = up(p.cdOsr) || 'OSR';
  const ev = eventoDe(cfg, clave, hoy);
  if (!ev) return { sinDatos: true, motivo: 'No hay eventos en el calendario.' };
  const finCob = sumarDias(ev.fin, Number(ev.cob) || 0);
  if (hoy > finCob) return { sinDatos: true, motivo: `El evento ${ev.evento} ya terminó (${ev.fin}).`, evento: ev.evento };
  if (hoy < ev.inicio) return { sinDatos: true, motivo: `El evento ${ev.evento} aún no empieza (${ev.inicio}).`, evento: ev.evento };
  const finReal = hoy < finCob ? hoy : finCob;

  // participación real: el mismo módulo y filtros del dashboard (fecha de picking)
  const real = await participacion({ desde: ev.inicio, hasta: finReal, ...FILTRO });
  if (real.sinDatos) return { sinDatos: true, motivo: 'Sin picking cargado para el evento.', evento: ev.evento };
  const F = colFecha(real.fechaBase);

  // universo por SKU con las mismas reglas (deptos OSR, Logística Y, temporada AUTO)
  const base = await baseSku();
  const bMap = new Map(base.skus.map((x) => [skuKey(x.sku), x]));
  const lista = deptosPrioritarios(p.deptosOsr);
  const temps = new Set(['T', temporadaDe(finReal, p.mesesVerano), 'SIN']);
  const bHoy = conCorte ? await cargaHasta(hoy) : await ultimaCargaInicio();
  if (!bHoy) return { sinDatos: true, motivo: 'No hay una Base de stock vigente a esa fecha.', evento: ev.evento };
  const fBase = iso(bHoy.fecha);
  const desdeQ = fBase < ev.inicio ? fBase : ev.inicio;
  const { rows } = await q(`SELECT ${F}::text AS f, upper(trim(cd)) AS cd, sku, max(dpto) AS dpto, sum(unidades)::float8 AS u FROM venta_cd
    WHERE tipo = 'TAREA' AND ${F} BETWEEN $1::date AND $2::date GROUP BY 1, 2, 3`, [desdeQ, finReal]);
  const enUniverso = (r) => {
    const b = bMap.get(skuKey(r.sku));
    if (!b || b.log !== 'Y') return false;
    const cod = digitos(r.dpto) || b.cod;
    const temp = ['T', 'V', 'I'].includes(b.temp) ? b.temp : 'SIN';
    return lista.has(cod) && temps.has(temp);
  };
  const stock = new Map(), info = new Map();
  for (const x of await filasDeCarga(bHoy.id)) {
    const k = skuKey(x.sku);
    if (!info.has(k)) info.set(k, { sku: x.sku, desc: x.desc, depto: x.depto });
    if (up(x.cd) === osr && x.qty > 0) stock.set(k, (stock.get(k) || 0) + Number(x.qty));
  }

  const sk = new Map();
  const g = (s) => sk.get(s) || sk.set(s, { real: 0, realO: 0, rit: 0, ritO: 0, osrDesdeBase: 0 }).get(s);
  const diasCompletos = new Set();
  for (const r of rows) {
    if (!enUniverso(r)) continue;
    const x = g(skuKey(r.sku));
    // por fecha de picking: lo que el OSR pickeó desde la Base ya no está disponible (por fecha de salida la Base ya lo refleja)
    if (real.fechaBase === 'picking' && r.cd === osr && r.f >= fBase) x.osrDesdeBase += r.u;
    if (r.f < ev.inicio) continue;
    x.real += r.u; if (r.cd === osr) x.realO += r.u;
    if (r.f < hoy) { x.rit += r.u; if (r.cd === osr) x.ritO += r.u; diasCompletos.add(r.f); }
  }
  let rT = 0, rO = 0;
  for (const x of sk.values()) { rT += x.real; rO += x.realO; }
  const nDias = diasCompletos.size;
  if (!nDias) return { sinDatos: true, motivo: 'Aún no hay un día completo del evento para proyectar el ritmo.', evento: ev.evento };
  const futFin = dias(sumarDias(hoy, 1), ev.fin), futCob = dias(sumarDias(hoy, 1), finCob);

  /** Escenario al ritmo del evento; sin reabastecer el stock del OSR se descuenta día a día */
  function escenario(diasF, detalle = false) {
    const porDia = diasF.map((d) => ({ fecha: d, t: 0, oCon: 0, oSin: 0 }));
    let agotan = 0, desv = 0;
    const riesgo = [];
    for (const [k, x] of sk) {
      const st0 = Math.max(0, (stock.get(k) || 0) - x.osrDesdeBase);
      let st = st0, falta = 0, quiebre = null;
      const dT = x.rit / nDias, dO = x.ritO / nDias;
      porDia.forEach((d) => { const o = Math.min(dO, st); st -= o; falta += dO - o; if (!quiebre && dO - o > 0.0001) quiebre = d.fecha; d.t += dT; d.oCon += dO; d.oSin += o; });
      if (falta > 0.0001) {
        agotan++; desv += falta;
        // detalle por SKU (solo para el reporte): stock disponible, ritmo diario desde el OSR, día en que no alcanza y lo que faltaría
        if (detalle) riesgo.push({ ...(info.get(k) || { sku: k }), stock: st0, ritmoOsr: dO, ritmoTotal: dT, ventaEvento: x.real, ventaOsr: x.realO, cobertura: dO > 0 ? st0 / dO : null, quiebre, falta });
      }
    }
    const t = porDia.reduce((s, x) => s + x.t, 0), oCon = porDia.reduce((s, x) => s + x.oCon, 0), oSin = porDia.reduce((s, x) => s + x.oSin, 0);
    return {
      dias: diasF, demanda: t, asignadoOsr: oCon, entregaSin: oSin, agotan, desvio: desv,
      sin: { pctDias: div(oSin, t), pctAcum: div(rO + oSin, rT + t) }, con: { pctDias: div(oCon, t), pctAcum: div(rO + oCon, rT + t) },
      porDia: porDia.map((x) => ({ fecha: x.fecha, demanda: x.t, sin: div(x.oSin, x.t), con: div(x.oCon, x.t) })),
      ...(detalle ? { riesgo: riesgo.sort((a, b) => b.falta - a.falta) } : {}),
    };
  }
  const esc = [];
  // el escenario principal (el del dashboard: hasta el fin del evento, o hasta fin + cobertura si ya pasó el fin) trae el
  // detalle de los SKU en riesgo de quiebre; no se calcula en los cortes del comparativo
  const conDetalle = !conCorte;
  if (futFin.length) esc.push({ k: 'fin', nombre: 'Al ritmo del evento, hasta el fin del evento', ...escenario(futFin, conDetalle) });
  if (futCob.length > futFin.length) esc.push({ k: 'cob', nombre: 'Al ritmo del evento, hasta fin + cobertura', ...escenario(futCob, conDetalle && !futFin.length) });
  const riesgoSku = esc[0]?.riesgo || [];
  for (const e of esc) delete e.riesgo;
  return {
    evento: ev.evento, clave: ev.clave, inicio: ev.inicio, fin: ev.fin, finCob, hoy, osr, base: fBase, fechaBase: real.fechaBase,
    target: pctNum(p.partTargetOsr), targetProy: pctNum(p.partTargetOsrProy),
    real: { pct: real.sim.pct, u: real.sim.u, uOsr: real.sim.obj, hasta: finReal, diasRitmo: nDias, porDia: (real.porDia || []).filter((d) => d.fecha).map((d) => ({ fecha: d.fecha, pct: d.pct, u: d.u })) },
    control: { pct: div(rO, rT) },   // mismo universo calculado aquí: debe coincidir con real.pct
    escenarios: esc, riesgoSku,
  };
}

let cache = { k: '', t: 0, r: null };
export async function proyeccionOsrEvento(p = {}) {
  // se rehace al cargar una Base de stock nueva
  const { rows: [u] } = await q(`SELECT max(id) AS id FROM cargas WHERE tipo = 'INICIO'`);
  const k = `${up(p.clave)}|${u?.id || ''}`;
  if (cache.r && cache.k === k && Date.now() - cache.t < 600000) return cache.r;
  const r = await calcular(p);
  cache = { k, t: Date.now(), r };
  return r;
}

// ---------------------------------------------------------------------------------------------
// Proyección vs real: cada día ya pasado del evento se toma como corte, se proyecta como se hubiera proyectado ese día y
// cada día proyectado que ya cerró se compara con su participación real (mismo universo y fecha que el dashboard).
// Se recalcula con los archivos hoy cargados: mide el modelo, no lo que se alcanzó a ver en pantalla ese día.
// ---------------------------------------------------------------------------------------------
const nDiasEntre = (a, b) => Math.round((new Date(`${b}T12:00:00`) - new Date(`${a}T12:00:00`)) / 86400000);
const prom = (l) => (l.length ? l.reduce((s, x) => s + x, 0) / l.length : null);

async function comparar({ clave } = {}) {
  const hoy = hoyIso();
  const [p, cfg] = await Promise.all([leerParametros(), configEventos()]);
  const ev = eventoDe(cfg, clave, hoy);
  if (!ev || ev.inicio > hoy) return { sinDatos: true, motivo: 'No hay un evento iniciado en el calendario.' };
  const finCob = sumarDias(ev.fin, Number(ev.cob) || 0);
  // último día cerrado: ayer (hoy aún se está pickeando) o el fin + cobertura si el evento ya terminó
  const cerrado = hoy > finCob ? finCob : sumarDias(hoy, -1);
  // el gráfico llega hasta hoy: el día en curso se muestra como parcial y no entra en las métricas de error
  const hasta = hoy > finCob ? finCob : hoy;
  const base = { evento: ev.evento, clave: ev.clave, inicio: ev.inicio, fin: ev.fin, finCob, hoy, cerrado, hasta, osr: up(p.cdOsr) || 'OSR', target: pctNum(p.partTargetOsr) };
  if (hasta <= ev.inicio) return { ...base, sinDatos: true, motivo: 'Aún no hay un día del evento proyectado.' };

  const real = await participacion({ desde: ev.inicio, hasta, ...FILTRO });
  if (real.sinDatos) return { ...base, sinDatos: true, motivo: 'Sin picking cargado para el evento.' };
  const rDia = new Map((real.porDia || []).filter((d) => d.fecha).map((d) => [iso(d.fecha), { pct: d.pct, u: d.u }]));
  const acumReal = (hasta) => {
    let u = 0, o = 0;
    for (const [f, d] of rDia) if (f <= hasta) { u += d.u; o += d.u * d.pct; }
    return div(o, u);
  };

  // un corte por día: el primero con al menos un día completo del evento, el último el día anterior al último cerrado
  const filas = [], cortes = [];
  for (const c of dias(sumarDias(ev.inicio, 1), sumarDias(hasta, -1))) {
    const pr = await calcular({ clave: ev.clave, corte: c });
    if (pr.sinDatos || !pr.escenarios.length) continue;
    const fin = pr.escenarios.find((e) => e.k === 'fin'), cob = pr.escenarios.find((e) => e.k === 'cob') || fin;
    cortes.push({ corte: c, base: pr.base, diasRitmo: pr.real.diasRitmo, realAlCorte: pr.real.pct,
      finSin: fin ? fin.sin.pctAcum : null, finCon: fin ? fin.con.pctAcum : null, cobSin: cob.sin.pctAcum, cobCon: cob.con.pctAcum });
    for (const d of cob.porDia) {
      if (d.fecha > hasta) continue;
      const r = rDia.get(d.fecha);
      const v = r && r.u > 0 ? r.pct : null;
      const lo = Math.min(d.sin ?? 1, d.con ?? 1), hi = Math.max(d.sin ?? 0, d.con ?? 0);
      filas.push({ fecha: d.fecha, corte: c, horizonte: nDiasEntre(c, d.fecha), demProy: d.demanda, demReal: r ? r.u : 0, sin: d.sin, con: d.con, real: v,
        difCon: v === null || d.con === null ? null : v - d.con, difSin: v === null || d.sin === null ? null : v - d.sin,
        dentro: v === null ? null : v >= lo - 0.005 && v <= hi + 0.005, parcial: d.fecha > cerrado });
    }
  }
  if (!filas.length) return { ...base, sinDatos: true, motivo: 'Aún no hay días proyectados del evento.' };
  const cerradas = filas.filter((x) => !x.parcial);

  const resumen = (l) => {
    const c = l.filter((x) => x.real !== null);
    return { n: c.length, maeCon: prom(c.map((x) => Math.abs(x.difCon))), maeSin: prom(c.map((x) => Math.abs(x.difSin))), sesgoCon: prom(c.map((x) => x.difCon)),
      sesgoSin: prom(c.map((x) => x.difSin)), dentro: c.filter((x) => x.dentro).length, demProy: l.reduce((s, x) => s + x.demProy, 0), demReal: l.reduce((s, x) => s + x.demReal, 0) };
  };
  const hs = [...new Set(cerradas.map((x) => x.horizonte))].sort((a, b) => a - b);
  // al cierre: lo que cada corte proyectaba para el fin del evento y para el fin + cobertura, contra lo real (si ya cerró)
  const realFin = ev.fin <= cerrado ? acumReal(ev.fin) : null, realCob = finCob <= cerrado ? acumReal(finCob) : null;
  return {
    ...base, fechaBase: real.fechaBase,
    real: { porDia: [...rDia].map(([fecha, d]) => ({ fecha, pct: d.u > 0 ? d.pct : null, u: d.u })).sort((a, b) => a.fecha.localeCompare(b.fecha)), alFin: realFin, alCob: realCob },
    unDia: resumen(cerradas.filter((x) => x.horizonte === 1)),
    porHorizonte: hs.map((h) => ({ horizonte: h, ...resumen(cerradas.filter((x) => x.horizonte === h)) })),
    sinSalidas: [...new Set(cerradas.filter((x) => !(x.demReal > 0) && x.demProy > 0).map((x) => x.fecha))].sort(),
    cortes, filas: filas.sort((a, b) => a.fecha.localeCompare(b.fecha) || a.corte.localeCompare(b.corte)),
  };
}

let cacheCmp = { k: '', t: 0, r: null };
export async function comparativoProyeccionOsr(p = {}) {
  const k = `${up(p.clave)}|${hoyIso()}`;
  if (!p.fresco && cacheCmp.r && cacheCmp.k === k && Date.now() - cacheCmp.t < 600000) return cacheCmp.r;
  const r = await comparar(p);
  cacheCmp = { k, t: Date.now(), r };
  return r;
}
