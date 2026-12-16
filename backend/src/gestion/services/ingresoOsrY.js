// Ingreso al OSR de todos los SKU con Logística OSR = "Y" y simulación de los días de cobertura.
// Parte de la misma participación de Participación por CD (solo SKU «Y») y toma los SKU que hoy venden desde otros CD:
// 1) aptos que no están en OSR (ingresar) y 2) los que ya están en OSR pero parte de su venta sale de otros CD (ampliar).
// Cada SKU necesita en OSR su venta diaria x días de cobertura, limitado por el stock que tiene fuera del OSR; se guarda en
// compartimentos de tote (half / quarter / entero, capacidad por depto). Más días de cobertura piden más totes: si no caben
// en las posiciones libres del OSR (hasta la ocupación máxima + lo que libera el reempaque), entran primero los SKU que más
// participación suman por tote y la participación alcanzable baja. Menos días piden reabastecer más seguido.
// Recall: con los mismos días de cobertura, todo SKU que está en el OSR con más stock que su venta diaria x días (todos
// los tipos de picking y todos los CD, en el período) devuelve el exceso; reempacando lo que queda se liberan totes que
// pueden usarse para el ingreso.
import { q } from '../db.js';
import { calcularParticipacion, ESTADOS, colFecha, skuKey } from './participacionCd.js';
import { baseSku } from './abastecimientoOsr.js';
import { capacidades } from './sugerenciaOsr.js';
import { empaque } from './potencialOsr.js';
import { capacidadOsr } from './totesOsr.js';
import { leerParametros } from './parametros.js';
import { diasPeriodo } from './pickingOsr.js';
import { up, hoyIso } from '../engine/util.js';
import { libro } from './tareas.js';
import { factoresEvento } from './eventosOsr.js';

const LIMITE = 400;
const COBS = [3, 5, 7, 10, 14, 21, 30];
const OLA_DE = { [ESTADOS.CAND]: 1, [ESTADOS.SIN_VAL]: 1, [ESTADOS.EN]: 2 };
const NOM_OLA = { 1: 'Ingresar', 2: 'Ampliar' };
const num0 = (v, d) => (v === undefined || v === null || v === '' || !(Number(v) >= 0) ? d : Number(v));

// la participación y la capacidad de totes no dependen de los días de cobertura: se guardan unos minutos para que mover
// los días, el almacenamiento o la ocupación responda rápido
const CACHE = new Map();
const TTL = 3 * 60 * 1000;
async function guardado(clave, fn) {
  const c = CACHE.get(clave);
  if (c && Date.now() - c.t < TTL) return c.v;
  const v = await fn();
  CACHE.set(clave, { t: Date.now(), v });
  if (CACHE.size > 20) CACHE.delete(CACHE.keys().next().value);
  return v;
}

async function calcular(params = {}) {
  const { tipo, fechaBase, desde, hasta, temporada, soloOsr, excluir, target } = params;
  const clave = JSON.stringify({ tipo, fechaBase, desde, hasta, temporada, soloOsr: !!soloOsr, excluir: Array.isArray(excluir) ? excluir.join(',') : excluir || '', target });
  const d = await guardado('p' + clave, () => calcularParticipacion({ ...params, cd: '', logOsr: 'Y', depto: '', estado: '' }));
  if (d.sinDatos) return { sinDatos: true, info: d.info };
  const p = await leerParametros();
  const osr = up(p.cdOsr);
  if (d.cdObj !== osr) return { aplica: false, cdObj: d.cdObj, osr };
  const cob = Math.min(90, Math.max(1, Math.round(num0(params.cob, 7) || 7)));
  const modo = ['AUTO', 'HALF', 'QUARTER'].includes(params.almac) ? params.almac : 'AUTO';
  let ocupMax = Number(params.ocupMax);
  if (!(ocupMax > 0)) ocupMax = 0.85;
  if (ocupMax > 1) ocupMax /= 100;
  const dias = await guardado('d' + clave, () => diasPeriodo(d, params));
  // ampliar: sumar también los SKU que ya están en OSR pero parte de su venta sale de otros CD
  const ampliar = params.ampliar === true || params.ampliar === '1' || params.ampliar === 'true';
  const { sim, cdObj } = d;

  const [caps, cap] = await Promise.all([guardado('caps', () => capacidades()), capacidadOsr({ target: ocupMax })]);
  const espacio = cap.cargada
    ? { cargada: true, positions: cap.tot.positions, occupied: cap.tot.occupied, ocup: cap.tot.ocup, libre: cap.tot.libre, hastaMeta: Math.max(0, cap.tot.hastaTarget), ocupMax }
    : { cargada: false, ocupMax };
  espacio.libera = caps.libera || 0;
  espacio.fuenteCap = caps.fuente;
  espacio.capGlobal = caps.global;
  // totes que se pueden usar: libres hasta la ocupación máxima + los que libera reempacar lo que ya está en OSR
  const disponible = espacio.cargada ? espacio.hastaMeta + espacio.libera : Infinity;
  espacio.disponible = espacio.cargada ? disponible : null;

  // stock del OSR por SKU (distribución en totes si está cargada; si no, la Base) y su venta en el período
  const R = await guardado('r' + clave, async () => {
    const F = colFecha(d.fechaBase), cond = [], val = [];
    if (params.desde) { val.push(params.desde); cond.push(`${F} >= $${val.length}`); }
    if (params.hasta) { val.push(params.hasta); cond.push(`${F} <= $${val.length}`); }
    const { rows: vt } = await q(`SELECT sku, sum(unidades)::float8 AS u FROM venta_cd ${cond.length ? 'WHERE ' + cond.join(' AND ') : ''} GROUP BY sku`, val);
    const venta = new Map();
    for (const v of vt) venta.set(skuKey(v.sku), (venta.get(skuKey(v.sku)) || 0) + v.u);
    const { rows: dv } = await q(`SELECT count(DISTINCT ${F})::int AS n FROM venta_cd ${cond.length ? 'WHERE ' + cond.join(' AND ') : ''}`, val);
    const b = await baseSku();
    const info = new Map(b.skus.map((x) => [skuKey(x.sku), x]));
    const { rows: dist } = await q('SELECT sku, stock::float8 AS stock, full_t, half_t, quarter_t FROM osr_totes');
    const items = dist.length
      ? dist.map((t) => ({ sku: t.sku, stock: t.stock, totesHoy: t.full_t + t.half_t / 2 + t.quarter_t / 4, c: { ENTERO: t.full_t, HALF: t.half_t, QUARTER: t.quarter_t } }))
      : b.skus.filter((x) => x.osr > 0).map((x) => ({ sku: x.sku, stock: x.osr, totesHoy: null }));
    return { venta, dias: Math.max(1, dv[0].n), fuente: dist.length ? 'DISTRIBUCION' : 'BASE',
      items: items.filter((t) => t.stock > 0).map((t) => ({ ...t, k: skuKey(t.sku), b: info.get(skuKey(t.sku)) })) };
  });
  // mínimo de unidades que se dejan en el OSR por SKU (aunque venda poco o nada)
  const minDejar = Math.max(0, Math.round(num0(params.minDejar, 0)));
  // mínimo de reabastecimiento: cada SKU que se lleva al OSR recibe al menos estas unidades (si hay stock fuera)
  const minReab = Math.max(0, Math.round(num0(params.minReab, 0)));
  // SKU que no deben estar en el OSR: Logística OSR = N (y REVISION si se pide) salen completos
  const si = (v, def) => (v === undefined || v === null || v === '' ? def : !(v === false || v === '0' || v === 'false'));
  const salidaN = si(params.salidaN, true), salidaRev = si(params.salidaRev, false);
  const marcaSale = (b) => (!b || b.apto ? '' : b.log === 'N' && salidaN ? 'N' : b.log === 'REVISION' && salidaRev ? 'REVISION' : '');
  /** Recall con N días de cobertura: exceso de stock en el OSR y totes que libera (con el reempaque de lo que queda). */
  const recall = (n) => {
    let liberaTotal = 0;
    // compartimentos que ocupa hoy el stock del OSR y los que ocupa lo que queda después del recall (reempacado)
    const compsHoy = { ENTERO: 0, HALF: 0, QUARTER: 0 }, compsQueda = { ENTERO: 0, HALF: 0, QUARTER: 0 }, compsRep = { ENTERO: 0, HALF: 0, QUARTER: 0 };
    const l = [];
    for (const t of R.items) {
      const u = R.venta.get(t.k) || 0, ventaDia = u / R.dias;
      const capBase = Math.max(1, caps.porDepto.get(t.b?.depto) || caps.global);
      const cap = t.totesHoy ? Math.max(capBase, Math.ceil(t.stock / t.totesHoy)) : capBase;
      const totesHoy = t.totesHoy ?? empaque(t.stock, cap, 'AUTO').totes;
      const marca = marcaSale(t.b);
      const objetivo = marca ? 0 : Math.max(Math.ceil(ventaDia * n), minDejar);
      const saca = marca ? true : t.stock > objetivo;
      const queda = saca ? objetivo : t.stock;
      const totesDesp = queda > 0 ? empaque(queda, cap, saca ? modo : 'AUTO').totes : 0;
      const libera = Math.max(0, totesHoy - totesDesp);
      liberaTotal += libera;
      const cr = empaque(t.stock, cap, 'AUTO').comps;
      const ch = t.c || cr;
      const cq = queda > 0 ? empaque(queda, cap, 'AUTO').comps : null;
      for (const k of Object.keys(compsHoy)) { compsHoy[k] += ch[k] || 0; compsRep[k] += cr[k]; if (cq) compsQueda[k] += cq[k]; }
      if (saca) l.push({ t, marca, motivo: marca ? `Logística OSR ${marca}` : 'Sobre la cobertura', u, ventaDia, objetivo, exceso: t.stock - objetivo, totesHoy, totesDesp, libera, sinVenta: u <= 0, diasCubre: ventaDia > 0 ? t.stock / ventaDia : null });
    }
    const suma = (f) => l.reduce((s, x) => s + f(x), 0);
    return { lista: l, res: { cob: n, skus: l.length, unidades: suma((x) => x.exceso), totes: Math.floor(suma((x) => x.libera)), sinVenta: l.filter((x) => x.sinVenta).length,
      uSinVenta: suma((x) => (x.sinVenta ? x.exceso : 0)), liberaTotal: Math.floor(liberaTotal),
      porMarca: Object.fromEntries(['N', 'REVISION'].map((m) => { const x = l.filter((y) => y.marca === m); return [m, { skus: x.length, unidades: x.reduce((a, y) => a + y.exceso, 0), totes: Math.floor(x.reduce((a, y) => a + y.libera, 0)), conVenta: x.filter((y) => y.u > 0).length }]; })),
      cobertura: (() => { const x = l.filter((y) => !y.marca); return { skus: x.length, unidades: x.reduce((a, y) => a + y.exceso, 0), totes: Math.floor(x.reduce((a, y) => a + y.libera, 0)) }; })(),
      stock: R.items.reduce((s, t) => s + t.stock, 0), compsHoy, compsQueda, compsRep } };
  };
  // con recall, el espacio para el ingreso = libres hasta la ocupación máxima + lo que libera recall + reempaque
  const conRecall = !(params.conRecall === false || params.conRecall === '0' || params.conRecall === 'false');
  const dispDe = (n) => (!espacio.cargada ? Infinity : espacio.hastaMeta + (conRecall ? Math.max(espacio.libera, recall(n).res.liberaTotal) : espacio.libera));

  const base = d.skus.filter((x) => OLA_DE[x.estado] && x.otros > 0 && (ampliar || OLA_DE[x.estado] === 1));
  // potencial: ingresar solo los «Y» que no están en OSR (el máximo alcanzable de Participación por CD) y además ampliar los que ya están
  const otrosDe = (o) => d.skus.filter((x) => OLA_DE[x.estado] === o && x.otros > 0).reduce((s, x) => s + x.otros, 0);
  const uIng = otrosDe(1), uAmp = otrosDe(2);
  const potencial = { ingresar: sim.u ? (sim.obj + uIng) / sim.u : 0, conAmpliar: sim.u ? (sim.obj + uIng + uAmp) / sim.u : 0, uIng, uAmp,
    skusIng: d.skus.filter((x) => OLA_DE[x.estado] === 1 && x.otros > 0).length, skusAmp: d.skus.filter((x) => OLA_DE[x.estado] === 2 && x.otros > 0).length };
  const nomDep = new Map(d.deptos.map((x) => [x.key, x.nom]));

  /** Plan con N días de cobertura: qué mover, cuántos totes y qué cabe en el OSR. */
  const plan = (n) => {
    const disponible = dispDe(n);
    const l = base.map((x) => {
      const ola = OLA_DE[x.estado];
      const ventaDia = x.u / dias;
      const necesita = Math.max(1, Math.ceil(ventaDia * n), minReab);
      const enOsr = Math.max(0, x.b?.osr || 0);
      const guardar = Math.max(0, necesita - enOsr);
      const fuera = x.b ? Math.max(0, x.b.fuera || 0) : null;
      const mover = fuera === null ? guardar : Math.min(guardar, fuera);
      const capT = Math.max(1, caps.porDepto.get(x.b?.depto) || caps.global);
      const e = mover > 0 ? empaque(mover, capT, modo) : { comps: { ENTERO: 0, HALF: 0, QUARTER: 0 }, totes: 0, almac: '' };
      // sin stock fuera ni en OSR no se puede ingresar hoy
      const sinStock = ola === 1 && mover <= 0;
      return { x, ola, ventaDia, necesita, enOsr, guardar, fuera, mover, limitado: mover < guardar, diasReales: ventaDia > 0 ? (enOsr + mover) / ventaDia : 0, cap: capT, e, sinStock };
    });
    const rinde = (c) => c.x.otros / Math.max(c.e.totes, 0.05);
    l.sort((a, b) => rinde(b) - rinde(a) || b.x.otros - a.x.otros);
    let usados = 0;
    for (const c of l) {
      if (c.sinStock) { c.cabe = false; continue; }
      c.cabe = usados + c.e.totes <= disponible + 1e-9;
      if (c.cabe) usados += c.e.totes;
    }
    const ing = l.filter((c) => !c.sinStock), ok = l.filter((c) => c.cabe);
    const suma = (lista, f) => lista.reduce((s, c) => s + f(c), 0);
    const comps = (lista) => ({ ENTERO: suma(lista, (c) => c.e.comps.ENTERO), HALF: suma(lista, (c) => c.e.comps.HALF), QUARTER: suma(lista, (c) => c.e.comps.QUARTER) });
    const pc = (v) => (sim.u ? v / sim.u : 0);
    const cT = comps(ing), cC = comps(ok);
    // lo que ingresa, en compartimentos sin forzar half / quarter (la mezcla de totes decide dónde va)
    const compsIng = { ENTERO: 0, HALF: 0, QUARTER: 0 };
    for (const c of ing) if (c.mover > 0) { const e = empaque(c.mover, c.cap, 'AUTO').comps; for (const k of Object.keys(compsIng)) compsIng[k] += e[k]; }
    const totes = Math.ceil(suma(ing, (c) => c.e.totes));
    return {
      lista: l,
      res: {
        cob: n, skus: ing.length, porOla: [1, 2].map((o) => ing.filter((c) => c.ola === o).length), sinStock: l.length - ing.length,
        limitados: ing.filter((c) => c.limitado).length, unidades: suma(ing, (c) => c.mover), totes, comps: cT, ubicaciones: cT.ENTERO + cT.HALF + cT.QUARTER,
        skusCabe: ok.length, totesCabe: Math.ceil(suma(ok, (c) => c.e.totes)), unidadesCabe: suma(ok, (c) => c.mover), compsCabe: cC,
        pctTodos: pc(sim.obj + suma(l, (c) => c.x.otros)), pctStock: pc(sim.obj + suma(ing, (c) => c.x.otros)), pctCabe: pc(sim.obj + suma(ok, (c) => c.x.otros)),
        uDia: suma(ok, (c) => c.x.otros) / dias,
        // cada SKU se repone cuando se acaba lo que se llevó: cada N días, antes si el stock fuera no alcanzó y después si el
        // mínimo de reabastecimiento cubre más días
        reposDia: suma(ok, (c) => 1 / Math.max(1, c.diasReales || n)),
        cabeTodo: totes <= disponible + 1e-9, faltan: espacio.cargada ? Math.max(0, totes - disponible) : null, disponible: espacio.cargada ? disponible : null, compsIng,
      },
    };
  };

  // mezcla de totes del OSR (% de las posiciones en quarter, half y full)
  let mz = { QUARTER: num0(params.mezQ, 50), HALF: num0(params.mezH, 25), ENTERO: num0(params.mezF, 25) };
  const sMz = mz.QUARTER + mz.HALF + mz.ENTERO;
  mz = sMz > 0 ? { QUARTER: mz.QUARTER / sMz, HALF: mz.HALF / sMz, ENTERO: mz.ENTERO / sMz } : { QUARTER: 0.5, HALF: 0.25, ENTERO: 0.25 };
  const suma3 = (...l) => ({ ENTERO: l.reduce((s, c) => s + c.ENTERO, 0), HALF: l.reduce((s, c) => s + c.HALF, 0), QUARTER: l.reduce((s, c) => s + c.QUARTER, 0) });
  /**
   * Totes que pide un conjunto de compartimentos con la mezcla fija: un compartimento puede ir en uno más grande (quarter en
   * half o full, half en full), nunca al revés; sin totes full, un entero ocupa 2 half (o 4 quarter si tampoco hay half).
   */
  const mezcla = (c0) => {
    let nQ = c0.QUARTER, nH = c0.HALF, nF = c0.ENTERO;
    const pQ = mz.QUARTER, pH = mz.HALF, pF = mz.ENTERO;
    if (!(pF > 0)) { nH += 2 * nF; nF = 0; if (!(pH > 0)) { nQ += 2 * nH; nH = 0; } }
    const lim = [['ENTERO', pF > 0 ? nF / pF : 0], ['HALF', 2 * pH + pF > 0 ? (nH + nF) / (2 * pH + pF) : 0], ['QUARTER', (nQ + nH + nF) / (4 * pQ + 2 * pH + pF)]];
    const [limita, t] = lim.reduce((a, b) => (b[1] > a[1] ? b : a));
    const T = Math.ceil(t);
    // uso de cada tipo de tote: los compartimentos de su tamaño primero; lo que no cabe baja al tipo más grande que tenga libre
    const sF = T * pF, sH = 2 * T * pH, sQ = 4 * T * pQ;
    const hEnH = Math.min(nH, sH), hEnF = nH - hEnH;
    const qEnQ = Math.min(nQ, sQ), qEnH = Math.min(nQ - qEnQ, Math.max(0, sH - hEnH)), qEnF = nQ - qEnQ - qEnH;
    const uso = { QUARTER: sQ ? qEnQ / sQ : null, HALF: sH ? (hEnH + qEnH) / sH : null, ENTERO: sF ? (nF + hEnF + qEnF) / sF : null };
    return { uso, totes: T, porTipo: { QUARTER: Math.round(T * pQ), HALF: Math.round(T * pH), ENTERO: Math.round(T * pF) }, comps: c0, limita,
      ubicaciones: c0.QUARTER + c0.HALF + c0.ENTERO, slots: Math.round(T * (4 * pQ + 2 * pH + pF)),
      ocup: espacio.cargada && espacio.positions ? T / espacio.positions : null };
  };
  // sin recall, lo que ya está en el OSR se reempaca para entrar en la mezcla
  const finalDe = (rc, pl) => suma3(conRecall ? rc.compsQueda : rc.compsRep, pl.compsIng);

  const cobs = [...new Set([...COBS, cob])].sort((a, b) => a - b);
  const escenarios = cobs.map((n) => {
    const pl = plan(n).res, rc = recall(n).res, fin = mezcla(finalDe(rc, pl));
    return { ...pl, recall: rc, mezcla: { totes: fin.totes, ocup: fin.ocup, recall: mezcla(rc.compsQueda).ocup } };
  });
  const RC = recall(cob);
  espacio.disponible = espacio.cargada ? dispDe(cob) : null;
  espacio.conRecall = conRecall;
  espacio.fuenteRecall = R.fuente;
  const { lista, res } = plan(cob);
  // ocupación del OSR: hoy (real), hoy con la mezcla, después del recall y después del recall + el ingreso
  const totesReal = { ENTERO: RC.res.compsHoy.ENTERO, HALF: RC.res.compsHoy.HALF / 2, QUARTER: RC.res.compsHoy.QUARTER / 4 };
  const tReal = totesReal.ENTERO + totesReal.HALF + totesReal.QUARTER;
  const ocupacion = {
    mezcla: mz, positions: espacio.cargada ? espacio.positions : null, ocupMax,
    real: { totes: espacio.cargada ? espacio.occupied : Math.ceil(tReal), ocup: espacio.cargada ? espacio.ocup : null,
      mezcla: tReal ? { QUARTER: totesReal.QUARTER / tReal, HALF: totesReal.HALF / tReal, ENTERO: totesReal.ENTERO / tReal } : null, comps: RC.res.compsHoy },
    hoy: mezcla(RC.res.compsRep), recall: mezcla(RC.res.compsQueda), ingreso: mezcla(res.compsIng),
    final: mezcla(finalDe(RC.res, res)), sinRecall: mezcla(suma3(RC.res.compsRep, res.compsIng)),
  };
  const ok = lista.filter((c) => c.cabe);

  // participación por CD hoy y con el ingreso que cabe
  const sale = {};
  for (const c of ok) for (const [cd, v] of Object.entries(c.x.porCd)) if (cd !== cdObj) sale[cd] = (sale[cd] || 0) + v;
  const mueve = ok.reduce((s, c) => s + c.x.otros, 0);
  const porCd = d.porCd.map((c) => {
    const s = c.obj ? -mueve : sale[c.cd] || 0;
    return { cd: c.cd, obj: c.obj, u: c.u, pct: c.pct, uNuevo: c.u - s, pctNuevo: sim.u ? (c.u - s) / sim.u : 0 };
  });

  // por depto
  const dM = new Map();
  const dep = (x) => { let a = dM.get(x.dkey); if (!a) dM.set(x.dkey, a = { key: x.dkey, nom: nomDep.get(x.dkey) || x.dkey, u: 0, uObj: 0, mueve: 0, skus: 0, totes: 0, unidades: 0, noCabe: 0 }); return a; };
  for (const x of d.skus) { const a = dep(x); a.u += x.u; a.uObj += x.uObj; }
  for (const c of lista) {
    const a = dep(c.x);
    if (c.cabe) { a.mueve += c.x.otros; a.skus++; a.totes += c.e.totes; a.unidades += c.mover; } else if (!c.sinStock) a.noCabe++;
  }
  const porDepto = [...dM.values()].filter((a) => a.u > 0).map((a) => ({ ...a, totes: Math.ceil(a.totes), pct: a.uObj / a.u, pctNuevo: (a.uObj + a.mueve) / a.u }))
    .sort((a, b) => b.mueve - a.mueve || b.u - a.u);

  // por día: la venta de otros CD de los SKU que entran pasa al OSR
  const F = colFecha(d.fechaBase);
  const cond = [], val = [];
  if (d.tipo !== 'TODOS') { val.push(d.tipo); cond.push(`tipo = $${val.length}`); }
  if (params.desde) { val.push(params.desde); cond.push(`${F} >= $${val.length}`); }
  if (params.hasta) { val.push(params.hasta); cond.push(`${F} <= $${val.length}`); }
  if (d.excluir.length) { val.push(d.excluir); cond.push(`NOT (cd = ANY($${val.length}::text[]))`); }
  val.push(d.skus.map((x) => x.sku)); cond.push(`sku = ANY($${val.length}::text[])`);
  val.push(ok.map((c) => c.x.sku));
  const { rows } = await q(`SELECT ${F}::text AS fecha, cd, (sku = ANY($${val.length}::text[])) AS sel, sum(unidades)::float8 AS u
    FROM venta_cd WHERE ${cond.join(' AND ')} GROUP BY 1, 2, 3 ORDER BY 1`, val);
  const diaM = new Map();
  for (const r of rows) {
    if (!r.fecha) continue;
    let x = diaM.get(r.fecha);
    if (!x) diaM.set(r.fecha, x = { fecha: r.fecha, u: 0, obj: 0, mueve: 0 });
    x.u += r.u;
    if (r.cd === cdObj) x.obj += r.u; else if (r.sel) x.mueve += r.u;
  }
  const porDia = [...diaM.values()].map((x) => ({ ...x, pct: x.u ? x.obj / x.u : 0, pctNuevo: x.u ? (x.obj + x.mueve) / x.u : 0 }));

  const fila = (c) => ({ ola: c.ola, accion: NOM_OLA[c.ola], sku: c.x.sku, desc: c.x.desc, depto: nomDep.get(c.x.dkey) || c.x.dkey, deptoBase: c.x.b?.depto || '', matriz: c.x.b?.matriz || '', temp: c.x.temp,
    u: c.x.u, otros: c.x.otros, cdPrincipal: c.x.cdPrincipal, ventaDia: c.ventaDia, necesita: c.necesita, stockOsr: c.x.b ? c.x.b.osr : null, stockFuera: c.fuera,
    mover: c.mover, diasReales: c.diasReales, limitado: c.limitado, almac: c.e.almac, totes: c.e.totes,
    estado: c.sinStock ? 'SIN STOCK' : c.cabe ? 'ENTRA' : 'NO CABE' });
  const skus = [...lista].sort((a, b) => b.x.otros - a.x.otros);
  const filaR = (x) => ({ motivo: x.motivo, sku: x.t.sku, desc: x.t.b?.desc || '', depto: x.t.b?.depto || '', log: x.t.b?.apto ? 'Y' : x.t.b?.log || '', matriz: x.t.b?.matriz || '',
    stock: x.t.stock, venta: x.u, ventaDia: x.ventaDia, diasCubre: x.diasCubre, objetivo: x.objetivo, exceso: x.exceso, totesHoy: x.totesHoy, totesDesp: x.totesDesp, libera: x.libera, sinVenta: x.sinVenta });
  const rec = RC.lista.sort((a, b) => (b.marca ? 1 : 0) - (a.marca ? 1 : 0) || b.libera - a.libera || b.exceso - a.exceso);
  const dM2 = new Map();
  for (const x of rec) {
    const k = x.t.b?.depto || '(sin Base)';
    const a = dM2.get(k) || { nom: k, skus: 0, unidades: 0, totes: 0 };
    a.skus++; a.unidades += x.exceso; a.totes += x.libera; dM2.set(k, a);
  }

  return {
    aplica: true, cdObj, target: d.target, dias, info: d.info, fechaBase: d.fechaBase, tipo: d.tipo, temporada: d.temporada, hayBase: d.hayBase,
    conf: { cob, almac: modo, ocupMax, ampliar, minDejar, minReab, conRecall, salidaN, salidaRev }, potencial,
    hoy: { u: sim.u, obj: sim.obj, pct: sim.pct, skusY: d.skus.length },
    espacio, escenarios, plan: res, ocupacion, porCd, porDepto, porDia,
    nSkus: skus.length, skus: skus.slice(0, LIMITE).map(fila), todos: skus.map(fila),
    recall: { ...RC.res, diasVenta: R.dias, porDepto: [...dM2.values()].map((a) => ({ ...a, totes: Math.floor(a.totes) })).sort((a, b) => b.totes - a.totes),
      lista: rec.slice(0, LIMITE).map(filaR) }, recallTodos: rec.map(filaR),
    // para el dashboard por categoría (no se envían a la vista): stock del OSR por SKU y venta por SKU (total y desde el OSR)
    stockOsr: R.items.map((t) => ({ k: t.k, stock: t.stock, matriz: t.b?.matriz || '', depto: t.b?.depto || '' })),
    partSkus: d.skus.map((x) => ({ k: skuKey(x.sku), u: x.u, uObj: x.uObj, matriz: x.b?.matriz || '', depto: x.b?.depto || '' })),
  };
}

export async function ingresoOsrY(params = {}) {
  const r = await calcular(params);
  for (const k of ['todos', 'recallTodos', 'stockOsr', 'partSkus']) delete r[k];
  return r;
}

export async function archivoIngresoOsrY(params = {}) {
  const r = await calcular(params);
  if (r.sinDatos) throw Object.assign(new Error('Carga primero el Picking por CD.'), { status: 400 });
  if (!r.aplica) throw Object.assign(new Error(`El CD objetivo (${r.cdObj}) no es el OSR (${r.osr}).`), { status: 400 });
  const r4 = (x) => Math.round(x * 10000) / 10000;
  const P = r.plan;
  const resumen = [
    [`INGRESO AL ${r.cdObj} DE LOS SKU CON LOGÍSTICA OSR = Y · ${r.conf.cob} días de cobertura`],
    [`Picking ${r.tipo === 'TODOS' ? 'TAREA + ETIQUETA' : r.tipo} · ${r.dias} días de venta · ocupación máx. ${Math.round(r.conf.ocupMax * 100)}% · ${r.conf.ampliar ? 'ingresar los Y y ampliar los que ya están en OSR' : 'solo ingresar los Y que no están en OSR'}`],
    [],
    [`% ${r.cdObj} hoy`, r4(r.hoy.pct)], ['% con todos los Y ingresados', r4(P.pctTodos)], ['% con los que tienen stock', r4(P.pctStock)], ['% con lo que cabe en el OSR', r4(P.pctCabe)],
    ['SKU a llevar (con stock)', P.skus], ['SKU que caben', P.skusCabe], ['SKU sin stock para ingresar', P.sinStock],
    ['Unidades a mover', P.unidades], ['Totes necesarios', P.totes], ['Totes disponibles', r.espacio.cargada ? r.espacio.disponible : 'sin capacidad cargada'],
    ['Reabastecimientos por día', Math.round(P.reposDia)],
    [`SKU con recall (stock en ${r.cdObj} sobre ${r.conf.cob} días)`, r.recall.skus], ['Unidades a sacar en recall', r.recall.unidades], ['Totes que libera el recall', r.recall.totes],
    ['SKU en recall sin venta en el período', r.recall.sinVenta],
    ['SKU con Logística OSR N que salen completos', r.recall.porMarca.N.skus], ['Unidades N a sacar', r.recall.porMarca.N.unidades], ['Totes que libera la salida de N', r.recall.porMarca.N.totes],
    ...(r.conf.salidaRev ? [['SKU REVISION que salen completos', r.recall.porMarca.REVISION.skus], ['Unidades REVISION a sacar', r.recall.porMarca.REVISION.unidades]] : []),
    [],
    [`OCUPACIÓN DEL ${r.cdObj} CON LA MEZCLA DE TOTES: quarter ${Math.round(r.ocupacion.mezcla.QUARTER * 100)}% · half ${Math.round(r.ocupacion.mezcla.HALF * 100)}% · full ${Math.round(r.ocupacion.mezcla.ENTERO * 100)}%   ·   posiciones ${r.ocupacion.positions ?? 'sin capacidad cargada'}`],
    ['Momento', 'Totes', 'Quarter', 'Half', 'Full', '% ocupación', 'Compartimentos usados', 'Compartimentos disponibles'],
    ['Hoy (real)', r.ocupacion.real.totes, '', '', '', r.ocupacion.real.ocup === null ? '' : r4(r.ocupacion.real.ocup), '', ''],
    ...[['Hoy con la mezcla', r.ocupacion.hoy], ['Después del recall', r.ocupacion.recall], [r.conf.conRecall ? 'Recall + ingreso' : 'Hoy + ingreso (sin recall)', r.ocupacion.final]]
      .map(([n, m]) => [n, m.totes, m.porTipo.QUARTER, m.porTipo.HALF, m.porTipo.ENTERO, m.ocup === null ? '' : r4(m.ocup), m.ubicaciones, m.slots]),
    [],
    ['Días de cobertura', 'SKU', 'Unidades a mover', 'Totes', 'Quarter', 'Half', 'Enteros', 'Totes disponibles', 'Cabe todo', 'SKU que caben', '% con lo que cabe', 'Reabastecimientos/día', 'SKU recall', 'Unid. recall', 'Totes que libera el recall'],
    ...r.escenarios.map((e) => [e.cob, e.skus, e.unidades, e.totes, e.comps.QUARTER, e.comps.HALF, e.comps.ENTERO, e.disponible ?? '', e.cabeTodo ? 'SI' : 'NO', e.skusCabe, r4(e.pctCabe), Math.round(e.reposDia), e.recall.skus, e.recall.unidades, e.recall.totes]),
  ];
  const sku = [['Acción', 'Estado', 'SKU', 'Descripción', 'Depto', 'Clase', 'Unid. vendidas', 'Unid. otros CD', 'CD principal', 'Venta/día', `Tener en OSR (${r.conf.cob} días${r.conf.minReab ? `, mín. ${r.conf.minReab} u.` : ''})`,
    'Stock OSR', 'Stock fuera', 'Unid. a mover', 'Días que cubre', 'Limitado por stock', 'Almacenamiento', 'Totes'],
  ...r.todos.map((x) => [x.accion, x.estado, x.sku, x.desc, x.depto, x.matriz, x.u, x.otros, x.cdPrincipal, Math.round(x.ventaDia * 100) / 100, x.necesita, x.stockOsr ?? '', x.stockFuera ?? '',
    x.mover, Math.round(x.diasReales * 10) / 10, x.limitado ? 'SI' : '', x.almac, Math.round(x.totes * 100) / 100])];
  const dep = [['Depto', 'Unidades', `% ${r.cdObj} hoy`, '% con ingreso', 'SKU que entran', 'Totes', 'Unid. a mover', 'SKU que no caben'],
    ...r.porDepto.map((x) => [x.nom, x.u, r4(x.pct), r4(x.pctNuevo), x.skus, x.totes, x.unidades, x.noCabe])];
  const recallH = [['Motivo', 'SKU', 'Descripción', 'Depto', 'Logística OSR', 'Clase', `Stock ${r.cdObj}`, 'Venta período', 'Venta/día', 'Días que cubre', `Dejar (${r.conf.cob} días)`, 'Unid. a sacar', 'Totes hoy', 'Totes después', 'Totes que libera', 'Sin venta'],
    ...r.recallTodos.map((x) => [x.motivo, x.sku, x.desc, x.depto, x.log, x.matriz, x.stock, x.venta, Math.round(x.ventaDia * 100) / 100, x.diasCubre === null ? '' : Math.round(x.diasCubre * 10) / 10, x.objetivo, x.exceso,
      Math.round(x.totesHoy * 100) / 100, Math.round(x.totesDesp * 100) / 100, Math.round(x.libera * 100) / 100, x.sinVenta ? 'SI' : ''])];
  const dia = [['Fecha', 'Unidades', `% ${r.cdObj} hoy`, '% con ingreso'], ...r.porDia.map((x) => [x.fecha, x.u, r4(x.pct), r4(x.pctNuevo)])];
  return {
    buffer: libro([['Resumen', resumen, [34, 12, 14, 10, 10, 10, 10, 10, 12, 14, 14]], ['SKU', sku, [10, 10, 12, 40, 24, 7, 11, 11, 12, 10, 12, 10, 10, 11, 10, 9, 22, 8]], ['Recall', recallH, [18, 12, 40, 24, 9, 7, 10, 11, 10, 10, 11, 11, 9, 9, 10, 8]], ['Deptos', dep, [30, 12]], ['Por dia', dia, [12, 12]]]),
    nombre: `Ingreso_OSR_Y_${r.conf.cob}dias_${hoyIso()}.xlsx`,
  };
}

// ---------------------------------------------------------------------------------------------
// Camino al 85 %: cuánta venta hay que traer al OSR para llegar a la meta de participación, con qué SKU (filtros y orden
// del potencial OSR: clases, deptos, evento), si caben y en cuántos días según la capacidad diaria de ingreso y de recall.
// - Candidatos: los «Y» que hoy venden desde otros CD (ingresar) y, si se pide, los que ya están en el OSR pero parte de su
//   venta sale de otros CD (ampliar = reabastecer a tiempo). Cada uno suma a la participación su venta desde otros CD.
// - Curva: participación acumulada a medida que se ingresan en el orden elegido; el primero que cruza la meta da el mínimo.
// - Simulación por día: el recall saca `capRecall` u./día y va liberando totes (proporcional a lo sacado); el ingreso mueve
//   `capDia` u./día. Un SKU empieza solo si tiene totes; si no, espera el recall (o se salta si el recall ya terminó).
// ---------------------------------------------------------------------------------------------
export const ORDENES_CAMINO = { CLASE: 'Clase ABC (A primero) y más venta', VENTA: 'Más venta desde otros CD', TOTE: 'Más participación por tote' };
const CLASES_9 = ['AX', 'AY', 'AZ', 'BX', 'BY', 'BZ', 'CX', 'CY', 'CZ'];
const lista = (v) => (Array.isArray(v) ? v : String(v ?? '').split(/[|,]/)).map((x) => String(x).trim()).filter(Boolean);
const masDiasIso = (iso, n) => { const t = new Date(`${iso}T12:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const diasHasta = (a, b) => Math.round((new Date(`${b}T12:00:00Z`) - new Date(`${a}T12:00:00Z`)) / 86400000);
const MAX_DIAS = 365;

export async function caminoOsr(params = {}, interno = false) {
  const ampliar = !(params.ampliar === false || params.ampliar === '0' || params.ampliar === 'false');
  const r = await calcular({ ...params, ampliar });
  if (r.sinDatos || !r.aplica) { for (const k of ['todos', 'recallTodos', 'stockOsr', 'partSkus']) delete r[k]; return interno ? { out: r } : r; }
  const target = r.target, U = r.hoy.u, OBJ = r.hoy.obj, HOY = hoyIso();
  const evt = await factoresEvento(params.evento || '');
  const conEvt = !!evt.evento;
  const evtModo = params.evtModo === 'SOLO' ? 'SOLO' : 'PRIORIZAR';
  const evtMin = num0(params.evtMin, 0);
  const potenciado = (f) => (evtMin > 0 ? f >= evtMin : f > evt.general);
  const clases = new Set(lista(params.clases).filter((c) => CLASES_9.includes(c) || c === 'SIN'));
  const deptos = new Set(lista(params.deptos));
  const minVenta = num0(params.minVenta, 0), maxSkus = Math.floor(num0(params.maxSkus, 0));
  const orden = params.orden in ORDENES_CAMINO ? params.orden : 'CLASE';
  const capDia = Math.min(100000, Math.max(50, num0(params.capDia, 2000) || 2000));
  const conRecall = r.conf.conRecall;
  const capRecall = Math.min(100000, Math.max(50, num0(params.capRecall, 3000) || 3000));

  // universo: los que se pueden llevar (con stock fuera) y suman venta; los filtros del potencial (salvo la clase) lo acotan
  const sinStock = r.todos.filter((x) => x.estado === 'SIN STOCK' && x.otros > 0);
  const universo = r.todos.filter((x) => x.estado !== 'SIN STOCK' && x.otros > 0 && x.mover > 0).map((x) => {
    const fe = conEvt ? evt.deDepto(x.deptoBase || x.depto) : { factor: 1, categoria: '' };
    return { ...x, clase: CLASES_9.includes(x.matriz) ? x.matriz : 'SIN', abc: CLASES_9.includes(x.matriz) ? x.matriz[0] : '—', factor: fe.factor, categoria: fe.categoria };
  }).filter((x) => (!deptos.size || deptos.has(x.depto)) && x.ventaDia >= minVenta && (!conEvt || evtModo !== 'SOLO' || potenciado(x.factor)));
  const matriz = Object.fromEntries([...CLASES_9, 'SIN'].map((c) => [c, { skus: 0, gana: 0 }]));
  for (const x of universo) { matriz[x.clase].skus++; matriz[x.clase].gana += x.otros; }
  const rango = { A: 0, B: 1, C: 2, '—': 3 };
  let cand = universo.filter((x) => !clases.size || clases.has(x.clase)).sort((a, b) => (conEvt ? b.factor - a.factor : 0)
    || (orden === 'CLASE' ? rango[a.abc] - rango[b.abc] : 0)
    || (orden === 'TOTE' ? b.otros / Math.max(b.totes, 0.05) - a.otros / Math.max(a.totes, 0.05) : 0)
    || b.otros - a.otros || String(a.sku).localeCompare(String(b.sku)));
  const fuera = maxSkus > 0 ? cand.length - Math.min(cand.length, maxSkus) : 0;
  if (maxSkus > 0) cand = cand.slice(0, maxSkus);

  // curva: participación acumulada en el orden de ingreso y el mínimo para la meta
  const brecha = Math.max(0, target * U - OBJ);
  let g = 0, t = 0, u = 0, meta = OBJ / U >= target ? { skus: 0, unidades: 0, totes: 0, gana: 0, i: -1 } : null;
  cand.forEach((x, i) => {
    g += x.otros; t += x.totes; u += x.mover;
    x.pctAcum = U ? (OBJ + g) / U : 0; x.totesAcum = t; x.uAcum = u;
    if (!meta && x.pctAcum >= target - 1e-12) meta = { i, skus: i + 1, unidades: u, totes: t, gana: g };
  });
  const paso = Math.max(1, Math.ceil(cand.length / 300));
  const curva = [{ n: 0, pct: U ? OBJ / U : 0, totes: 0, u: 0 }];
  cand.forEach((x, i) => { if ((i + 1) % paso === 0 || i === cand.length - 1 || (meta && i === meta.i)) curva.push({ n: i + 1, pct: x.pctAcum, totes: x.totesAcum, u: x.uAcum }); });
  // aporte por clase ABC: de todos los candidatos y de los que hacen falta para la meta
  const porClase = ['A', 'B', 'C', '—'].map((k) => {
    const l = cand.filter((x) => x.abc === k), lm = meta ? cand.slice(0, meta.i + 1).filter((x) => x.abc === k) : l;
    const s2 = (a, f) => a.reduce((z, x) => z + f(x), 0);
    return { k, skus: l.length, gana: s2(l, (x) => x.otros), unidades: s2(l, (x) => x.mover), totes: s2(l, (x) => x.totes),
      meta: { skus: lm.length, gana: s2(lm, (x) => x.otros), unidades: s2(lm, (x) => x.mover), totes: s2(lm, (x) => x.totes) } };
  }).filter((x) => x.skus);
  // las dos palancas: ingresar SKU nuevos (mover stock) y ampliar los que ya están en el OSR (su venta sale de otros CD aunque
  // tengan stock: reabastecer a tiempo / asignación del picking), en el total y en lo que hace falta para la meta
  const porAccion = ['Ingresar', 'Ampliar'].map((k) => {
    const l = cand.filter((x) => x.accion === k), lm = meta ? cand.slice(0, meta.i + 1).filter((x) => x.accion === k) : l;
    const s2 = (a2, f) => a2.reduce((z, x) => z + f(x), 0);
    return { k, skus: l.length, gana: s2(l, (x) => x.otros), unidades: s2(l, (x) => x.mover), totes: s2(l, (x) => x.totes),
      meta: { skus: lm.length, gana: s2(lm, (x) => x.otros), unidades: s2(lm, (x) => x.mover), totes: s2(lm, (x) => x.totes) } };
  });

  // espacio: libres hasta la ocupación máxima + reempaque; el recall libera el resto a medida que avanza
  const E = r.espacio;
  const disp0 = E.cargada ? E.hastaMeta + E.libera : Infinity;
  const recallU = conRecall ? r.recall.unidades : 0;
  const recallExtra = conRecall && E.cargada ? Math.max(0, r.recall.liberaTotal - E.libera) : 0;

  // simulación por día
  const serie = [];
  let idx = 0, resto = cand[0]?.mover || 0, usados = 0, gana = 0, uIng = 0, skusIng = 0, saltados = 0, diaMeta = OBJ / U >= target ? 0 : null, recDone = 0;
  for (let d = 1; d <= MAX_DIAS && (idx < cand.length || recDone < recallU); d++) {
    recDone = recallU ? Math.min(recallU, d * capRecall) : 0;
    const avail = disp0 + (recallU ? (recallExtra * recDone) / recallU : 0);
    let budget = capDia;
    while (budget > 0 && idx < cand.length) {
      const c = cand[idx];
      if (resto === c.mover) {   // empieza un SKU: necesita sus totes
        if (usados + c.totes > avail + 1e-9) {
          if (recDone < recallU) break;   // espera que el recall libere más
          c.dia = null; c.salta = true; saltados++; idx++; resto = cand[idx]?.mover || 0; continue;
        }
        usados += c.totes;
      }
      const q2 = Math.min(budget, resto);
      budget -= q2; resto -= q2; uIng += q2;
      if (resto <= 1e-9) { gana += c.otros; skusIng++; c.dia = d; idx++; resto = cand[idx]?.mover || 0; }
    }
    const pct = U ? (OBJ + gana) / U : 0;
    if (diaMeta === null && pct >= target - 1e-12) diaMeta = d;
    serie.push({ d, fecha: masDiasIso(HOY, d), pct, uIng, recall: recDone, totes: usados, disp: E.cargada ? avail : null, skus: skusIng });
  }
  const gTot = cand.reduce((z, x) => z + x.otros, 0);
  const evento = conEvt ? { evento: evt.evento.evento, clave: evt.evento.clave, inicio: evt.evento.inicio, fin: evt.evento.fin,
    diasHasta: evt.evento.inicio ? diasHasta(HOY, String(evt.evento.inicio).slice(0, 10)) : null } : null;
  if (evento && evento.diasHasta !== null) evento.llega = diaMeta !== null && diaMeta <= evento.diasHasta;
  const fila = (x, i) => ({ n: i + 1, sku: x.sku, desc: x.desc, depto: x.depto, clase: x.clase, accion: x.accion, factor: conEvt ? x.factor : null,
    gana: x.otros, ventaDia: x.ventaDia, mover: x.mover, totes: x.totes, pctAcum: x.pctAcum, dia: x.dia ?? null, salta: !!x.salta, enMeta: meta ? i <= meta.i : false });
  const out = {
    aplica: true, cdObj: r.cdObj, target, dias: r.dias, info: r.info, tipo: r.tipo, fechaBase: r.fechaBase,
    conf: { ...r.conf, capDia, capRecall, orden, evtModo, ampliar },
    hoy: r.hoy, brecha: { u: brecha, uDia: brecha / r.dias },
    potencial: { skus: cand.length, gana: gTot, pct: U ? (OBJ + gTot) / U : 0, unidades: cand.reduce((z, x) => z + x.mover, 0), totes: cand.reduce((z, x) => z + x.totes, 0),
      sinStock: sinStock.length, ganaSinStock: sinStock.reduce((z, x) => z + x.otros, 0), fueraMax: fuera, universo: universo.length },
    meta: meta && { ...meta, uDiaReab: meta.gana / r.dias }, curva, porClase, porAccion,
    espacio: { cargada: E.cargada, positions: E.positions ?? null, occupied: E.occupied ?? null, ocupMax: E.ocupMax, hastaMeta: E.hastaMeta ?? null, libera: E.libera,
      disp0: E.cargada ? disp0 : null, recallExtra, liberaTotal: conRecall ? r.recall.liberaTotal : E.libera, totesMeta: meta ? meta.totes : null,
      dispFinal: E.cargada ? disp0 + recallExtra : null },
    recall: { unidades: recallU, totes: conRecall ? r.recall.totes : 0, skus: conRecall ? r.recall.skus : 0, dias: recallU ? Math.ceil(recallU / capRecall) : 0 },
    sim: { diaMeta, fechaMeta: diaMeta !== null ? masDiasIso(HOY, diaMeta) : null, dias: serie.length, saltados, serie, final: serie[serie.length - 1] || null, hoy: HOY },
    evento, eventos: evt.eventos, matriz, opcDeptos: [...new Set(r.todos.map((x) => x.depto).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es')),
    porDia: r.porDia.filter((x) => x.fecha < HOY && x.u > 0).map((x) => ({ fecha: x.fecha, pct: x.pct, u: x.u })),   // real: solo días ya cerrados reposDia: r.plan.reposDia,
    skus: cand.slice(0, 400).map(fila), nSkus: cand.length,
  };
  return interno ? { out, cand, meta, r, conRecall } : out;
}

// ---------------------------------------------------------------------------------------------
// Dashboard por categoría (clase ABC, clase ABC-XYZ o depto): en cada una, la participación del OSR en el picking y el stock
// en el OSR hoy, cómo deben quedar con el plan del camino a la meta (SKU mínimos que la cierran + recall) y la brecha;
// y el seguimiento diario: stock en el OSR de cada foto de KiSoft y participación del OSR en el picking de cada día.
// ---------------------------------------------------------------------------------------------
const AGRUPAR = { abc: 'Clase ABC', matriz: 'Clase ABC-XYZ', depto: 'Depto' };
export async function caminoCategorias(params = {}) {
  const t0 = Date.now();
  const { out, cand, meta, r, conRecall } = await caminoOsr(params, true);
  const tCamino = Date.now() - t0;
  if (!out.aplica) return out;
  const agrupar = params.agrupar in AGRUPAR ? params.agrupar : 'abc';
  const CL = new Set(['AX', 'AY', 'AZ', 'BX', 'BY', 'BZ', 'CX', 'CY', 'CZ']);
  const grupoDe = (matriz, depto) => (agrupar === 'depto' ? depto || '(sin depto)' : !CL.has(matriz) ? 'Sin clase' : agrupar === 'abc' ? matriz[0] : matriz);
  const HOY = hoyIso();
  const G = new Map();
  const g = (k) => G.get(k) || G.set(k, { k, u: 0, uObj: 0, skus: 0, gana: 0, skusMeta: 0, ingreso: 0, recall: 0, skusRecall: 0, stockHoy: 0, stockCalc: 0 }).get(k);
  // venta (participación) por SKU «Y» del período
  const mapa = new Map();
  for (const x of r.partSkus) { const k = grupoDe(x.matriz, x.depto); mapa.set(x.k, k); const a = g(k); a.u += x.u; a.uObj += x.uObj; a.skus++; }
  // lo que entra para la meta (SKU mínimos en el orden elegido)
  const enMeta = meta ? cand.slice(0, meta.i + 1) : cand;
  for (const x of enMeta) { const a = g(grupoDe(x.matriz, x.deptoBase || x.depto)); a.gana += x.otros; a.ingreso += x.mover; a.skusMeta++; }
  // recall: lo que sale del OSR (exceso sobre la cobertura y Logística N)
  if (conRecall) for (const x of r.recallTodos) { const a = g(grupoDe(x.matriz, x.depto)); a.recall += x.exceso; a.skusRecall++; }
  // stock del OSR: última foto de KiSoft por SKU (si no hay fotos, la distribución / Base que usa el recall)
  const grupoSku = new Map(r.stockOsr.map((t) => [t.k, grupoDe(t.matriz, t.depto)]));
  for (const t of r.stockOsr) g(grupoSku.get(t.k)).stockCalc += t.stock;
  // la clase / depto de cada SKU sale de la Base (también los que ya no están en el OSR, para las fotos anteriores);
  // un SKU que no está en la Base queda «Sin clase»
  for (const [k, v] of mapa) if (!grupoSku.has(k)) grupoSku.set(k, v);
  const bs = await guardado('bs', () => baseSku());
  for (const x of bs.skus) { const k = skuKey(x.sku); if (!grupoSku.has(k)) grupoSku.set(k, grupoDe(x.matriz || '', x.depto || '')); }
  const desdeSeg = /^\d{4}-\d{2}-\d{2}$/.test(params.inicio || '') ? params.inicio : masDiasIso(HOY, -30);
  const skusM = [...grupoSku.keys()], grpM = skusM.map((k) => grupoSku.get(k));
  const sinGrupo = agrupar === 'depto' ? '(sin depto)' : 'Sin clase';
  const claveSeg = JSON.stringify([agrupar, desdeSeg, r.tipo, r.fechaBase, params.excluir || '', skusM.length]);
  const { rows: fotos } = await guardado('cf' + claveSeg, () => q(`WITH m AS (SELECT * FROM unnest($1::text[], $2::text[]) AS m(sku, g))
    SELECT s.fecha::text AS fecha, coalesce(m.g, $4) AS g, sum(s.qty)::float8 AS u, count(DISTINCT s.sku)::int AS skus FROM gestion.osr_slots s LEFT JOIN m ON m.sku = s.sku
    WHERE s.fecha >= $3::date - 1 GROUP BY 1, 2 ORDER BY 1`, [skusM, grpM, desdeSeg, sinGrupo]));
  const ultFoto = fotos.length ? fotos[fotos.length - 1].fecha : null;
  for (const f of fotos) if (f.fecha === ultFoto) g(f.g).stockHoy = f.u;
  if (!ultFoto) for (const a of G.values()) a.stockHoy = a.stockCalc;
  // participación diaria por grupo (mismos filtros del total: tipo de picking y CD que entran)
  const F = colFecha(r.fechaBase);
  const val = [[...mapa.keys()], [...mapa.values()], desdeSeg, HOY, r.cdObj];
  const cond = [`${F} >= $3::date`, `${F} < $4::date`];
  if (r.tipo !== 'TODOS') { val.push(r.tipo); cond.push(`v.tipo = $${val.length}`); }
  const excl = Array.isArray(params.excluir) ? params.excluir : String(params.excluir || '').split(',').filter(Boolean);
  if (excl.length) { val.push(excl); cond.push(`NOT (v.cd = ANY($${val.length}::text[]))`); }
  const { rows: vd } = await guardado('cv' + claveSeg, () => q(`WITH m AS (SELECT * FROM unnest($1::text[], $2::text[]) AS m(sku, g))
    SELECT (${F})::text AS fecha, m.g, sum(v.unidades)::float8 AS u, sum(v.unidades) FILTER (WHERE upper(trim(v.cd)) = $5)::float8 AS obj
    FROM venta_cd v JOIN m ON m.sku = v.sku WHERE ${cond.join(' AND ')} GROUP BY 1, 2 ORDER BY 1`, val));
  const fotoDe = new Map(fotos.map((x) => [`${x.fecha}|${x.g}`, x])), ventaDe = new Map(vd.map((x) => [`${x.fecha}|${x.g}`, x]));
  // armado por grupo con su serie diaria
  const fechasStock = [...new Set(fotos.map((f) => f.fecha))], fechasVenta = [...new Set(vd.map((x) => x.fecha))];
  const target = out.target;
  const grupos = [...G.values()].filter((a) => a.u > 0 || a.stockHoy > 0).map((a) => {
    const pctHoy = a.u ? a.uObj / a.u : 0, pctMeta = a.u ? (a.uObj + a.gana) / a.u : 0;
    const stockMeta = Math.max(0, a.stockHoy - a.recall + a.ingreso);
    const stock = fechasStock.map((f) => fotoDe.get(`${f}|${a.k}`)?.u || 0);
    const part = fechasVenta.map((f) => { const x = ventaDe.get(`${f}|${a.k}`); return x && x.u ? (x.obj || 0) / x.u : null; });
    const uDia = fechasVenta.map((f) => ventaDe.get(`${f}|${a.k}`)?.u || 0);
    // avance del stock hacia la meta desde la primera foto del seguimiento
    const s0 = stock.find((v) => v > 0) ?? a.stockHoy;
    const avanceStock = stockMeta !== s0 ? (a.stockHoy - s0) / (stockMeta - s0) : null;
    const ult7 = part.slice(-7).filter((v) => v !== null), u7 = uDia.slice(-7);
    const pct7 = u7.reduce((z, v) => z + v, 0) ? part.slice(-7).reduce((z, v, i) => z + (v || 0) * u7[i], 0) / u7.reduce((z, v) => z + v, 0) : null;
    return { k: a.k, u: a.u, uObj: a.uObj, skus: a.skus, pctHoy, pctMeta, brechaU: a.gana, brechaPts: pctMeta - pctHoy, skusMeta: a.skusMeta,
      stockHoy: a.stockHoy, recall: a.recall, skusRecall: a.skusRecall, ingreso: a.ingreso, stockMeta, brechaStock: stockMeta - a.stockHoy, stockIni: s0, avanceStock,
      pct7, cumple: pct7 !== null ? pct7 / Math.max(pctMeta, 1e-9) : null, sobreMeta: pct7 !== null && pct7 >= pctMeta - 1e-9, dias7: ult7.length,
      serie: { stock, part, uDia } };
  });
  const orden = agrupar === 'depto' ? (a, b) => b.u - a.u : (a, b) => (a.k === 'Sin clase') - (b.k === 'Sin clase') || a.k.localeCompare(b.k);
  grupos.sort(orden);
  const tot = grupos.reduce((t, a) => ({ u: t.u + a.u, uObj: t.uObj + a.uObj, gana: t.gana + a.brechaU, stockHoy: t.stockHoy + a.stockHoy, recall: t.recall + a.recall, ingreso: t.ingreso + a.ingreso, stockMeta: t.stockMeta + a.stockMeta }),
    { u: 0, uObj: 0, gana: 0, stockHoy: 0, recall: 0, ingreso: 0, stockMeta: 0 });
  // participación diaria total (todas las categorías) para el gráfico general
  const partTot = fechasVenta.map((f) => { const l = vd.filter((y) => y.fecha === f); const u = l.reduce((z, y) => z + y.u, 0); return u ? l.reduce((z, y) => z + (y.obj || 0), 0) / u : null; });
  const stockTot = fechasStock.map((f) => fotos.filter((x) => x.fecha === f).reduce((z, x) => z + x.u, 0));
  return {
    aplica: true, cdObj: out.cdObj, target, agrupar, nomAgrupar: AGRUPAR[agrupar], cds: out.info?.cds || [], dias: out.dias, hoy: out.hoy, brecha: out.brecha, meta: out.meta, sim: { diaMeta: out.sim.diaMeta, fechaMeta: out.sim.fechaMeta },
    conf: out.conf, inicio: desdeSeg, ms: { camino: tCamino, total: Date.now() - t0 }, ultFoto, fuenteStock: ultFoto ? 'KiSoft' : 'Distribución / Base', fechasStock, fechasVenta, partTot, stockTot,
    tot: { ...tot, pctHoy: tot.u ? tot.uObj / tot.u : 0, pctMeta: tot.u ? (tot.uObj + tot.gana) / tot.u : 0 }, grupos,
  };
}
