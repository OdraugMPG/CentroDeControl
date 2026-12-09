// Recorrido de picking en el Layout (Sloting): el mismo trabajo de un picker (los SKU que pickeó en Active, vuelta por vuelta)
// hecho con el almacenamiento actual y con el almacenamiento mejorado que simula el Layout.
// - Picks comparables: los de SKU que siguen en el CD con el layout mejorado (y siempre los de pasillos de seguridad, que no se
//   mueven). Los SKU que la simulación saca del CD se
//   pickearían en otro CD: se informan aparte y no entran en la comparación (los dos escenarios hacen el mismo trabajo).
// - Actual: cada pick en su ubicación real y en el orden real de Active.
// - Mejorado: cada SKU en la ubicación que le da la simulación del Layout, recorriendo los picks de la vuelta en serpentina.
//   Además se informa el actual ordenado (mismas ubicaciones de hoy, en serpentina) para separar cuánto aporta ordenar el
//   picking y cuánto el almacenamiento.
// - Distancia: la del Recorrido de picking (metros con las medidas de cada CD; para cambiar de pasillo, por la cabecera más corta).
// - Tiempo, igual para los dos escenarios: a segundos por pick + b segundos por metro caminado. b es un parámetro (por
//   defecto 1 s por metro, caminando con el carro) y a se calibra para que el escenario actual reproduzca el tiempo activo
//   real de todas las vueltas del CD en ese día y turno.
import { up } from '../engine/util.js';
import { ubicacionesSimuladas } from './layout.js';
import { parametros, picksPorUsuario, medir, ordenar, tramo } from './recorridoPicking.js';

const RE = /^([A-Z]+)(\d{2})(\d{3})(\d{2})/;
const pos = (u) => { const m = RE.exec(String(u || '').toUpperCase()); return m ? { z: m[1], p: +m[2], b: +m[3], n: m[4] } : null; };
const r1 = (x) => Math.round(x * 10) / 10;
const num = (v, d) => (v !== '' && v !== null && v !== undefined && Number.isFinite(Number(v)) ? Number(v) : d);

export async function recorridoLayout(o = {}) {
  const P = parametros({ ...o, cd: up(o.cdDestino || 'SHELVING 3') });
  const segBahia = Math.min(30, Math.max(0, num(o.segMetro, 1)));   // segundos por metro caminado
  const [sim, { desde, hasta, geo, vueltasDe, xDe }] = await Promise.all([ubicacionesSimuladas(o), picksPorUsuario(P)]);
  const posX = (u) => { const q = pos(u); return q ? { ...q, x: xDe(q.z, q.p, q.b, q.n) } : null; };
  const L = (z) => geo[z]?.L || 1;
  const largo = (seq) => medir(seq, geo, P.sep, P.zona).d;
  const enOrden = (seq) => ordenar(seq, geo, P.sep).map((k) => seq[k]);

  const todas = [];
  let spanTot = 0, interTot = 0, dTot = 0;
  for (const [usuario, vueltas] of vueltasDe) {
    vueltas.forEach((l) => {
      const todo = l.map((x) => ({ ...x, u: x.u.replace(/-/g, '') }));
      // para calibrar: la vuelta completa, como ocurrió
      if (todo.length > 1) { spanTot += todo[todo.length - 1].t - todo[0].t; interTot += todo.length - 1; dTot += largo(todo); }
      // un pick en un pasillo de seguridad se queda en esa misma ubicación (acceso restringido: el layout no la mueve)
      const act = todo.filter((x) => x.seg || (sim.skuSim.has(x.sku) && pos(sim.skuSim.get(x.sku))));
      // mejorado en el orden real (efecto de reubicar solo) y ordenado en serpentina (reubicar y ordenar)
      const mejR = act.map((x) => (x.seg ? { ...x, ua: x.u } : { ...x, ua: x.u, u: sim.skuSim.get(x.sku), ...posX(sim.skuSim.get(x.sku)) }));
      const mej = enOrden(mejR);
      todas.push({ usuario, todo, act, mej, mejR, n: act.length, fuera: todo.length - act.length,
        dReal: largo(act), dOrden: largo(enOrden(act)), dMejorReal: largo(mejR), dMejor: largo(mej), reubic: mej.filter((x) => x.u !== x.ua).length });
    });
  }
  const segPick = Math.max(0, interTot ? (spanTot - segBahia * dTot) / interTot : 0);
  const est = (n, d) => (n > 1 ? segPick * (n - 1) + segBahia * d : 0);
  const sum = (f) => todas.reduce((t, v) => t + f(v), 0);
  const picks = sum((v) => v.n);
  const tReal = sum((v) => est(v.n, v.dReal)), tOrden = sum((v) => est(v.n, v.dOrden)), tMejor = sum((v) => est(v.n, v.dMejor)), tMejorReal = sum((v) => est(v.n, v.dMejorReal));
  const total = {
    pickers: vueltasDe.size, vueltas: todas.length, picks, fuera: sum((v) => v.fuera), reubic: sum((v) => v.reubic),
    dReal: sum((v) => v.dReal), dOrden: sum((v) => v.dOrden), dMejorReal: sum((v) => v.dMejorReal), dMejor: sum((v) => v.dMejor), tReal, tOrden, tMejorReal, tMejor,
    picksHoraReal: tReal ? r1((picks / tReal) * 3600) : null, picksHoraOrden: tOrden ? r1((picks / tOrden) * 3600) : null, picksHoraMejor: tMejor ? r1((picks / tMejor) * 3600) : null,
  };

  const pickers = [...vueltasDe].map(([u, vs]) => ({ usuario: u, picks: vs.reduce((t, l) => t + l.length, 0), vueltas: vs.length })).sort((a, b) => b.picks - a.picks);
  const usuario = vueltasDe.has(o.usuario) ? o.usuario : pickers[0]?.usuario;
  const mias = todas.filter((v) => v.usuario === usuario);
  const out = { dest: sim.dest, base: sim.carga?.fecha || null, fecha: P.fecha, turno: P.turno, desde, hasta, sep: P.sep, zona: P.zona, corte: P.corte,
    segPick: r1(segPick), segMetro: segBahia, med: P.med, total, pickers, usuario };
  if (!mias.length) return out;

  // vuelta elegida (por defecto, la de más picks comparables)
  const iv = o.vuelta !== '' && o.vuelta != null && mias[Number(o.vuelta)] ? Number(o.vuelta) : mias.reduce((m, v, k) => (v.n > mias[m].n ? k : m), 0);
  const v = mias[iv];
  // segundos estimados acumulados a lo largo de una secuencia (a por pick + b por bahía de cada tramo)
  const reloj = (seq) => { let s = 0; return seq.map((x, j) => { if (j) s += segPick + segBahia * (tramo(seq[j - 1], x, L(seq[j - 1].z), P.sep)?.d ?? P.zona); return Math.round(s); }); };
  const sA = reloj(v.act), sM = reloj(v.mej), sMR = reloj(v.mejR);
  out.vuelta = iv;
  out.vueltas = mias.map((x) => ({ hIni: x.todo[0].f.slice(11, 16), hFin: x.todo[x.todo.length - 1].f.slice(11, 16), n: x.n, fuera: x.fuera,
    dReal: x.dReal, dOrden: x.dOrden, dMejorReal: x.dMejorReal, dMejor: x.dMejor, tReal: Math.round(est(x.n, x.dReal)), tOrden: Math.round(est(x.n, x.dOrden)),
    tMejorReal: Math.round(est(x.n, x.dMejorReal)), tMejor: Math.round(est(x.n, x.dMejor)), reubic: x.reubic }));
  out.detalle = {
    // [ubicación, SKU, unidades, hora real en Active, segundos estimados]
    actual: v.act.map((x, j) => [x.u, x.sku, x.c, x.f.slice(11), sA[j]]),
    // [ubicación simulada, SKU, unidades, ubicación actual, segundos estimados]
    mejor: v.mej.map((x, j) => [x.u, x.sku, x.c, x.ua, sM[j]]),
    // lo mismo en el orden real de Active (solo cambia la ubicación)
    mejorReal: v.mejR.map((x, j) => [x.u, x.sku, x.c, x.ua, sMR[j], x.f.slice(11)]),
    // picks de la vuelta con SKU que el layout mejorado saca del CD
    fuera: v.todo.filter((x) => !v.act.includes(x)).map((x) => [x.u, x.sku, x.c, x.f.slice(11)]),
  };
  return out;
}
