// Layout (Sloting): simulación de almacenamiento en un CD destino (por defecto SHELVING 3).
// Espacio: las ubicaciones del CD en el maestro de ubicaciones (con los ESTADO elegidos como utilizables); si el CD no está
// en el maestro, las del cronograma de inventario (inv_programa). Cada ubicación tiene un cupo de SKU y una capacidad de
// unidades (por defecto la "observada": lo máximo que tuvo en las Bases cargadas; sin historia, la mediana).
// Qué entra: los SKU de las clases ABC / XYZ elegidas (clasificación consolidada guardada en ABC / XYZ), desde los CD de
// origen elegidos, salvo los departamentos excluidos (por seguridad no se mueven de su CD actual).
// Modo "reordenar": el CD se arma de nuevo (lo que no es de las clases elegidas sale); modo "mantener": lo actual se queda
// en su ubicación y solo se agrega en el espacio libre. Es solo simulación: no genera tareas.
import { q } from '../db.js';
import { q as qp } from '../../db.js';
import { leerParametros, guardarParametros } from './parametros.js';
import { filasDeCarga } from './stock.js';
import { clasificacionActual } from './abcXyz.js';
import { ubicacionesMaestro, infoMaestro } from './ubicMaestro.js';
import { TODOS } from '../engine/abcXyz.js';
import { cmp, up } from '../engine/util.js';
import { libro } from './tareas.js';

export const CD_LAYOUT = 'SHELVING 3';
// prioridad de las clases: de AX a CZ (primero la clase ABC, luego XYZ)
const ORDEN = ['AX', 'AY', 'AZ', 'BX', 'BY', 'BZ', 'CX', 'CY', 'CZ'];
const CLASES_DEF = ['AX', 'BX', 'AY', 'BY'];
const lista = (s) => String(s || '').split('|').map((x) => x.trim()).filter(Boolean);
// líneas transportadoras de cada CD: SH3, después de SHELVING 3B hacia el 2.º nivel; CD2, por el medio del pasillo 06 de
// cada zona (más ancho) en todos los pisos, hacia la zona de empaque
export const LINEAS = { 'SHELVING 3': { tipo: 'fin', nombre: 'línea de transporte al 2.º nivel' }, CD2: { tipo: 'pasillo', pasillo: 6, nombre: 'línea transportadora a empaque (pasillo 06)' } };
const numPasillo = (p) => { const m = String(p || '').match(/(\d+)\s*$/); return m ? Number(m[1]) : null; };
const num = (v) => { const m = String(v ?? '').match(/\d+/); return m ? Number(m[0]) : null; };
// estados que por defecto no se usan (bloqueadas, inactivas…)
const NO_USAR = /BLOQ|INACT|DESHAB|ELIMIN|NO DISP|DANAD|DAÑAD|CERRAD|FUERA/i;

/** Espacio del CD destino: maestro de ubicaciones (con los estados elegidos) o, si el CD no está en el maestro, el cronograma. */
// altura física de cada CD: en SHELVING 3 los racks llegan al 4.º nivel (el maestro trae hasta el 8, que no existen físicamente)
export const NIVEL_MAX = { 'SHELVING 3': 4 };
const dentroDeAltura = (dest, lvl) => !NIVEL_MAX[dest] || lvl === null || lvl === undefined || Number.isNaN(lvl) || lvl <= NIVEL_MAX[dest];

async function ubicacionesDestino(dest, estados) {
  const todas = (await ubicacionesMaestro(dest, null)).filter((r) => dentroDeAltura(dest, num(r.lvl)));
  if (todas.length) {
    const ok = estados ? new Set(estados) : null;
    const rows = todas.filter((r) => !ok || ok.has(r.estado || '(sin estado)')).map((r) => {
      const z = r.zona || '', p = r.pasillo || '';
      return { ubicacion: r.ubicacion, piso: r.piso || z || '', zona: z, pasillo: p ? (z && !p.toUpperCase().startsWith(z.toUpperCase()) ? `${z}${p}` : p) : z || '(sin pasillo)',
        bahia: num(r.bahia), lvl: num(r.lvl), posn: num(r.posn), estado: r.estado || '(sin estado)' };
    });
    return { fuente: 'maestro', rows, total: todas.length };
  }
  const { rows } = await qp(`SELECT ubicacion, max(piso) AS piso, max(zona) AS zona, max(pasillo) AS pasillo FROM inv_programa
    WHERE upper(cd_op) = $1 GROUP BY ubicacion`, [dest]);
  const filas = rows.map((r) => {
    const mt = /^([A-Z]+)(\d{2})(\d{3})(\d{2})(\d{2})?/.exec(r.ubicacion);
    return { ...r, piso: r.piso || '', bahia: mt ? +mt[3] : null, lvl: mt ? +mt[4] : null, posn: mt && mt[5] ? +mt[5] : 1 };
  }).filter((r) => dentroDeAltura(dest, r.lvl));
  return { fuente: filas.length ? 'cronograma' : null, total: filas.length, rows: filas };
}

/** Capacidad observada: máximo de unidades que tuvo cada ubicación del CD en las Bases cargadas (y la mediana). */
const capCache = new Map();
async function capacidadObservada(cargaId, dest) {
  const k = cargaId + '|' + dest;
  if (capCache.has(k)) return capCache.get(k);
  const { rows } = await q(`WITH c AS (SELECT DISTINCT ON (fecha) id FROM cargas WHERE tipo = 'INICIO' ORDER BY fecha, id DESC),
      u AS (SELECT s.carga_id, s.ubicacion, sum(s.qty) AS uni FROM stock s JOIN c ON c.id = s.carga_id WHERE upper(s.cd) = $1 AND s.qty > 0 GROUP BY 1, 2)
    SELECT ubicacion, max(uni)::float AS mx FROM u GROUP BY 1`, [dest]);
  const m = new Map(rows.map((r) => [r.ubicacion, r.mx]));
  const v = rows.map((r) => r.mx).sort((a, b) => a - b);
  const r = { m, mediana: v.length ? v[Math.floor(v.length / 2)] : 30 };
  if (capCache.size > 6) capCache.clear();
  capCache.set(k, r);
  return r;
}

export async function opcionesLayout(cdDestino) {
  const dest = up(cdDestino || CD_LAYOUT);
  const [d, p, info] = await Promise.all([clasificacionActual(), leerParametros(), infoMaestro()]);
  const filas = await filasDeCarga(d.carga.id);
  const deptos = new Map();
  for (const r of filas) if (r.qty > 0 && r.sku) { const k = r.depto || '(sin depto)'; if (!deptos.has(k)) deptos.set(k, new Set()); deptos.get(k).add(r.sku); }
  const cds = [...new Set(filas.filter((r) => r.qty > 0 && r.cd).map((r) => r.cd))].sort(cmp);
  const enMaestro = info?.cds.find((c) => c.cd === dest);
  const estados = enMaestro ? Object.entries(enMaestro.estados).map(([estado, n]) => ({ estado, n })).sort((a, b) => b.n - a.n) : [];
  const estadosDef = estados.filter((e) => !NO_USAR.test(e.estado)).map((e) => e.estado);
  const esp = await ubicacionesDestino(dest, enMaestro ? estadosDef : null);
  const destinos = [...new Set([CD_LAYOUT, ...(info?.cds || []).map((c) => c.cd)])].map((cd) => ({ cd, ubicaciones: info?.cds.find((c) => c.cd === cd)?.ubicaciones || null }));
  return {
    carga: d.carga, metodo: d.metodo, fuente: d.fuente, cdLayout: dest, cdDestino: dest, linea: LINEAS[dest] || null, destinos, maestro: info && { archivo: info.archivo, cargado: info.cargado, filas: info.filas },
    espacio: esp.fuente, ubicacionesTotal: esp.total, estados, estadosDef, enBase: cds.some((c) => up(c) === dest),
    cds: cds.filter((c) => up(c) !== dest), cdOsr: up(p.cdOsr || 'OSR'), buffers: lista(p.cdsBuffer).map(up),
    capMediana: (await capacidadObservada(d.carga.id, dest)).mediana,
    pisos: [...new Set(esp.rows.map((u) => u.piso).filter(Boolean))].sort(cmp), ubicaciones: esp.rows.length,
    deptos: [...deptos].map(([depto, s]) => ({ depto, skus: s.size })).sort((a, b) => cmp(a.depto, b.depto)),
    excluidos: lista(p.layoutDeptosExcluidos), clases: ORDEN, clasesDef: CLASES_DEF,
  };
}

/** Guarda la lista de departamentos que no se pueden mover al CD destino (vale para todos los usuarios). */
export async function guardarExcluidos(deptos) {
  const l = (Array.isArray(deptos) ? deptos : []).map((x) => String(x).trim()).filter(Boolean);
  await guardarParametros({ layoutDeptosExcluidos: l.join('|') });
  return { excluidos: l };
}

/** Simula el layout del CD destino con los parámetros elegidos. */
async function calcular(o = {}) {
  const d = await clasificacionActual();
  const clase = new Map(d.grupos.get(TODOS).map((x) => [x.sku, x]));
  const clases = (Array.isArray(o.clases) && o.clases.length ? o.clases : CLASES_DEF).filter((c) => ORDEN.includes(c)).sort((a, b) => ORDEN.indexOf(a) - ORDEN.indexOf(b));
  const enClases = new Set(clases);
  const excluidos = new Set((Array.isArray(o.excluidos) ? o.excluidos : []).map(String));
  const dest = up(o.cdDestino || CD_LAYOUT);
  const opciones = await opcionesLayout(dest);
  const estados = Array.isArray(o.estados) ? o.estados : opciones.estadosDef;
  const origen = new Set((Array.isArray(o.cdsOrigen) ? o.cdsOrigen : opciones.cds.filter((c) => up(c) !== opciones.cdOsr && !opciones.buffers.includes(up(c)))).map(up).filter((c) => c !== dest));
  const cap = Math.max(1, Math.min(100, Math.round(Number(o.capacidad) || 6)));
  // capacidad de unidades: 'observada' (por ubicación), 'fija' (las mismas unidades en todas) o 'libre' (sin límite)
  const capModo = ['fija', 'libre'].includes(o.capModo) ? o.capModo : 'observada';
  const capFija = Math.max(1, Math.round(Number(o.capUnidades) || 40));
  const obs = await capacidadObservada(d.carga.id, dest);
  const unidadesModo = o.unidadesModo === 'todo' ? 'todo' : 'una';
  const capU = (u) => (capModo === 'libre' ? Infinity : capModo === 'fija' ? capFija : obs.m.get(u) || obs.mediana);
  const reordenar = o.modo !== 'mantener';
  const pisoPrimero = o.pisoPrimero && opciones.pisos.includes(o.pisoPrimero) ? o.pisoPrimero : opciones.pisos[0] || '';
  const esp = await ubicacionesDestino(dest, opciones.estados.length ? estados : null);
  const n0 = (v) => (v === null || v === undefined ? 1e9 : v);

  // orden de llenado. 'linea' (por defecto): por cercanía a la línea de transporte, que está después del último piso (en
  // SH3, después de SHELVING 3B, hacia el 2.º nivel): los pisos uno tras otro a lo largo de los pasillos y, en cada piso, las
  // bahías más altas son las más cercanas a la línea; luego los niveles más bajos. 'piso': el piso elegido primero, luego
  // pasillo, bahía, nivel y posición.
  // la línea de transporte (después de SHELVING 3B, hacia el 2.º nivel) existe solo en SH3: los demás CD se llenan por piso y pasillo
  const linea = LINEAS[dest] || null;
  const prioridad = o.prioridad === 'piso' || !linea ? 'piso' : 'linea';
  const pisosOrd = [...new Set(esp.rows.map((u) => u.piso || ''))].sort(cmp);
  const largo = new Map(pisosOrd.map((ps) => [ps, Math.max(1, ...esp.rows.filter((u) => (u.piso || '') === ps).map((u) => Math.ceil(n0(u.bahia) === 1e9 ? 1 : u.bahia / 2)))]));
  const offset = new Map();
  let acum = 0;
  for (const ps of pisosOrd) { offset.set(ps, acum); acum += largo.get(ps) + 6; }
  const xLinea = acum - 6 + 1;   // justo después del último piso
  for (const u of esp.rows) {
    if (linea?.tipo === 'pasillo') {
      // distancia en pasillos al pasillo de la línea (en cada zona)
      const n = numPasillo(u.pasillo);
      u.dist = n === null ? 1e6 : Math.abs(n - linea.pasillo);
    } else u.dist = xLinea - (offset.get(u.piso || '') + Math.ceil((u.bahia ?? 1) / 2) - 1);
  }
  const ubs = prioridad === 'linea'
    ? esp.rows.sort((a, b) => a.dist - b.dist || (linea?.tipo === 'pasillo' ? cmp(a.piso || '', b.piso || '') || cmp(a.pasillo || '', b.pasillo || '') || n0(a.bahia) - n0(b.bahia) || n0(a.lvl) - n0(b.lvl)
      : n0(a.lvl) - n0(b.lvl) || cmp(a.pasillo || '', b.pasillo || '') || n0(a.bahia) - n0(b.bahia)) || n0(a.posn) - n0(b.posn) || cmp(a.ubicacion, b.ubicacion))
    : esp.rows.sort((a, b) => (a.piso === pisoPrimero ? 0 : 1) - (b.piso === pisoPrimero ? 0 : 1) || cmp(a.piso || '', b.piso || '')
      || cmp(a.pasillo || '', b.pasillo || '') || n0(a.bahia) - n0(b.bahia) || n0(a.lvl) - n0(b.lvl) || n0(a.posn) - n0(b.posn) || cmp(a.ubicacion, b.ubicacion));
  // zonas de seguridad (OPERACION con «SEG»: SEGURIDAD, SEG. Sensible, VESTUARIO 2 Seg…): acceso restringido. Lo que está ahí no
  // se mueve y ningún otro SKU entra a esas ubicaciones.
  const SEG = /SEG/i;
  const { rows: segRows } = await q(`SELECT upper(cd) AS cd, ubicacion FROM ubic_maestro WHERE operacion ILIKE '%SEG%'`).catch(() => ({ rows: [] }));
  const ubicSeg = new Set(segRows.map((r) => r.cd + '|' + r.ubicacion));
  const slot = new Map(ubs.map((u, i) => [u.ubicacion, { ...u, i, usados: 0, fijos: 0, uni: 0, capU: capU(u.ubicacion), clases: {}, skus: [], seg: SEG.test(u.piso || '') || ubicSeg.has(dest + '|' + u.ubicacion) }]));

  // stock por SKU y CD, y SKU por ubicación (para saber qué ubicaciones de origen quedan vacías)
  const filas = (await filasDeCarga(d.carga.id)).filter((r) => r.cd && r.sku && r.ubic && r.qty > 0);
  const sku = new Map(), skuEnUb = new Map();
  for (const r of filas) {
    let s = sku.get(r.sku);
    if (!s) { s = { sku: r.sku, desc: r.desc, depto: r.depto || '(sin depto)', porCd: new Map() }; sku.set(r.sku, s); }
    const cdU = up(r.cd);
    let c = s.porCd.get(cdU);
    if (!c) { c = { cd: r.cd, uni: 0, ubic: new Map() }; s.porCd.set(cdU, c); }
    c.uni += r.qty;
    c.ubic.set(r.ubic, (c.ubic.get(r.ubic) || 0) + r.qty);
    const ku = cdU + '|' + r.ubic;
    if (!skuEnUb.has(ku)) skuEnUb.set(ku, new Set());
    skuEnUb.get(ku).add(r.sku);
  }
  const matrizDe = (s) => clase.get(s)?.matriz || 'CZ';

  // 1) lo que se queda fijo en el CD destino: departamentos excluidos (no se mueven) y, en modo mantener, todo lo actual
  const fijos = new Set(), salen = [];
  // SKU de seguridad: con stock en una ubicación de seguridad de cualquier CD
  const esSeg = (s) => [...s.porCd].some(([cdU, c]) => [...c.ubic.keys()].some((u) => ubicSeg.has(cdU + '|' + u)));
  const seg = { fijos: 0, retenidos: 0, uniRetenidos: 0 };
  for (const s of sku.values()) {
    const sh = s.porCd.get(dest);
    if (!sh) continue;
    const m = matrizDe(s.sku);
    const deSeg = esSeg(s);
    if (deSeg) seg.fijos++;
    if (excluidos.has(s.depto) || !reordenar || deSeg) {
      fijos.add(s.sku);
      for (const [u, qty] of sh.ubic) { const sl = slot.get(u); if (sl) { sl.usados++; sl.fijos++; sl.uni += qty; sl.clases[m] = (sl.clases[m] || 0) + 1; sl.skus.push([s.sku, qty]); } }
    } else if (!enClases.has(m)) {
      salen.push({ sku: s.sku, desc: s.desc, depto: s.depto, matriz: m, uni: sh.uni, ubic: [...sh.ubic.keys()] });
    }
  }

  // 2) candidatos: clases elegidas, sin depto excluido, con stock en un CD de origen o (al reordenar) ya en el CD destino
  const retenidos = { skus: 0, uni: 0, porDepto: new Map() };
  // mínimo de unidades del SKU en un CD de origen para extraerlo de ahí (lo que tiene menos se queda en su lugar)
  const minOrigen = Math.max(0, Math.round(Number(o.minOrigen) || 0));
  const bajoMin = { skus: new Set(), uni: 0, pos: 0 };
  const cand = [];
  for (const s of sku.values()) {
    const m = matrizDe(s.sku);
    if (!enClases.has(m) || fijos.has(s.sku)) continue;
    // de seguridad en otro CD: se queda en su zona de seguridad (no se lleva al CD destino)
    if (esSeg(s)) { seg.retenidos++; seg.uniRetenidos += [...s.porCd.values()].reduce((t, c) => t + c.uni, 0); continue; }
    const fuentes = [...s.porCd.entries()].filter(([cdU, c]) => {
      if (cdU === dest) return reordenar;
      if (!origen.has(cdU)) return false;
      if (minOrigen > 0 && c.uni < minOrigen && enClases.has(m) && !excluidos.has(s.depto)) { bajoMin.skus.add(s.sku); bajoMin.uni += c.uni; bajoMin.pos += c.ubic.size; return false; }
      return true;
    }).map(([, c]) => c);
    if (!fuentes.length) continue;
    if (excluidos.has(s.depto)) {
      const u = fuentes.filter((c) => up(c.cd) !== dest).reduce((t, c) => t + c.uni, 0);
      if (u > 0) { retenidos.skus++; retenidos.uni += u; retenidos.porDepto.set(s.depto, (retenidos.porDepto.get(s.depto) || 0) + 1); }
      continue;
    }
    cand.push({ s, m, ventas: clase.get(s.sku)?.ventas || 0, fuentes });
  }
  cand.sort((a, b) => ORDEN.indexOf(a.m) - ORDEN.indexOf(b.m) || b.ventas - a.ventas || cmp(a.s.sku, b.s.sku));

  // 3) asignación, en orden de prioridad. Modo 'una' (cara de picking): cada SKU en una ubicación con lo que cabe en su
  //    cupo (capacidad de la ubicación / SKU por ubicación); el resto queda de reserva en su CD de origen. Modo 'todo':
  //    todo el stock del SKU, siguiendo en las ubicaciones siguientes (ocupa un cupo en cada una).
  let ptr = 0;
  const lleno = (sl) => sl.seg || sl.usados >= cap || sl.uni >= sl.capU;   // en seguridad no entra nada nuevo
  const movs = [], noCaben = [], ubicados = [];
  const movido = new Set();   // cd|ubic|sku que queda vacío al mover
  let reserva = 0;
  for (const c of cand) {
    const uniSku = c.fuentes.reduce((t, f) => t + f.uni, 0);
    const asig = [];
    if (unidadesModo === 'una') {
      let j = ptr;
      while (j < ubs.length && lleno(slot.get(ubs[j].ubicacion))) j++;
      if (j < ubs.length) {
        const sl = slot.get(ubs[j].ubicacion);
        const cupo = Number.isFinite(sl.capU) ? Math.max(1, Math.floor(sl.capU / cap)) : uniSku;
        const n = Math.max(1, Math.min(uniSku, cupo, Number.isFinite(sl.capU) ? sl.capU - sl.uni : uniSku));
        sl.usados++; sl.uni += n; sl.clases[c.m] = (sl.clases[c.m] || 0) + 1; sl.skus.push([c.s.sku, n]);
        asig.push([sl, n]);
      }
    } else {
      let resto = uniSku, j = ptr;
      while (resto > 0 && j < ubs.length) {
        const sl = slot.get(ubs[j].ubicacion);
        if (lleno(sl)) { j++; continue; }
        const n = Math.min(resto, sl.capU - sl.uni);
        sl.usados++; sl.uni += n; sl.clases[c.m] = (sl.clases[c.m] || 0) + 1; sl.skus.push([c.s.sku, n]);
        asig.push([sl, n]); resto -= n;
        if (lleno(sl)) j++;
      }
      if (resto > 0) { for (const [sl, n] of asig) { sl.usados--; sl.uni -= n; sl.clases[c.m]--; sl.skus.pop(); } asig.length = 0; }
    }
    if (!asig.length) {
      noCaben.push({ sku: c.s.sku, desc: c.s.desc, depto: c.s.depto, matriz: c.m, ventas: c.ventas, uni: uniSku, cds: c.fuentes.map((f) => f.cd).join(' · ') });
      continue;
    }
    while (ptr < ubs.length && lleno(slot.get(ubs[ptr].ubicacion))) ptr++;
    const sl = asig[0][0];
    const destinos = asig.map(([x]) => x.ubicacion);
    let porMover = asig.reduce((t, [, n]) => t + n, 0);
    // de dónde salen las unidades: primero lo que ya está en el CD destino (lo que está en el destino no se mueve), luego el resto por cantidad
    const orígenes = c.fuentes.flatMap((f) => [...f.ubic].map(([u, qty]) => ({ cd: f.cd, u, qty, sh3: up(f.cd) === dest })))
      .sort((a, b) => (b.sh3 && destinos.includes(b.u)) - (a.sh3 && destinos.includes(a.u)) || b.sh3 - a.sh3 || b.qty - a.qty);
    let movidas = 0;
    for (const o2 of orígenes) {
      if (porMover <= 0) break;
      const k = Math.min(o2.qty, porMover);
      porMover -= k;
      if (o2.sh3 && destinos.includes(o2.u)) continue;   // ya está en su ubicación nueva
      if (k === o2.qty) movido.add(up(o2.cd) + '|' + o2.u + '|' + c.s.sku);
      movidas += k;
      movs.push({ tipo: o2.sh3 ? `Reubicación dentro de ${dest}` : `Ingreso a ${dest}`, sku: c.s.sku, desc: c.s.desc, depto: c.s.depto, matriz: c.m, ventas: c.ventas,
        origenCd: o2.cd, origen: o2.u, uni: k, total: o2.qty, destino: destinos.join(' · '), piso: sl.piso, zona: sl.zona, pasillo: sl.pasillo });
    }
    const enSh3 = asig.reduce((t, [, n]) => t + n, 0);
    reserva += uniSku - enSh3;
    ubicados.push({ c, sl, n: asig.length, uni: enSh3, movidas });
  }
  for (const x of salen) for (const u of x.ubic) movido.add(dest + '|' + u + '|' + x.sku);

  // resúmenes
  const porClase = clases.map((m) => {
    const cs = cand.filter((c) => c.m === m), ub = ubicados.filter((u) => u.c.m === m);
    const desde = {};
    for (const u of ub) for (const f of u.c.fuentes) desde[f.cd] = (desde[f.cd] || 0) + 1;
    return { matriz: m, candidatos: cs.length, ubicados: ub.length, noCaben: cs.length - ub.length,
      uni: ub.reduce((t, u) => t + u.uni, 0), desde };
  });
  const porOrigen = new Map();
  for (const mv of movs) {
    const k = mv.origenCd;
    const o2 = porOrigen.get(k) || { cd: k, skus: new Set(), uni: 0, movs: 0, ubic: new Set() };
    o2.skus.add(mv.sku); o2.uni += mv.uni; o2.movs++; o2.ubic.add(mv.origen);
    porOrigen.set(k, o2);
  }
  // ubicaciones de origen que quedan vacías: todos sus SKU se mueven
  const liberadas = new Map();
  for (const [ku, skus] of skuEnUb) {
    const [cdU, u] = [ku.slice(0, ku.indexOf('|')), ku.slice(ku.indexOf('|') + 1)];
    if ([...skus].every((s) => movido.has(cdU + '|' + u + '|' + s))) liberadas.set(cdU, (liberadas.get(cdU) || 0) + 1);
  }
  const pasillos = new Map();
  for (const u of ubs) {
    const sl = slot.get(u.ubicacion), k = `${u.piso || ''}|${u.zona || ''}|${u.pasillo || ''}`;
    const p2 = pasillos.get(k) || { piso: u.piso, zona: u.zona, pasillo: u.pasillo, ubic: 0, cupos: 0, usados: 0, fijos: 0, vacias: 0, uni: 0, capU: 0, clases: {} };
    p2.ubic++; p2.cupos += cap; p2.usados += sl.usados; p2.fijos += sl.fijos; p2.uni += sl.uni; p2.capU += Number.isFinite(sl.capU) ? sl.capU : 0; if (!sl.usados) p2.vacias++;
    for (const [m, n] of Object.entries(sl.clases)) p2.clases[m] = (p2.clases[m] || 0) + n;
    pasillos.set(k, p2);
  }
  const porDepto = new Map();
  for (const u of ubicados) { const k = u.c.s.depto; const x = porDepto.get(k) || { depto: k, skus: 0, uni: 0 }; x.skus++; x.uni += u.uni; porDepto.set(k, x); }
  // vista 3D: cada ubicación del CD destino con su posición (pasillo, bahía, nivel, posición), la clase simulada y la actual
  let vista = null, vistaSku = null;
  if (o.vista3d) {
    const mejor = (cl) => ORDEN.find((m) => cl[m] > 0) || null;
    const act = new Map();
    for (const s2 of sku.values()) {
      const sh = s2.porCd.get(dest);
      if (!sh) continue;
      const m = matrizDe(s2.sku);
      for (const [u, qty] of sh.ubic) { const a = act.get(u) || { cl: {}, n: 0, uni: 0, skus: [] }; a.cl[m] = (a.cl[m] || 0) + 1; a.n++; a.uni += qty; a.skus.push([s2.sku, qty]); act.set(u, a); }
    }
    // todas las ubicaciones del CD (también las de estados no utilizables, que no entran en la simulación)
    const todas = opciones.estados.length ? (await ubicacionesDestino(dest, null)).rows : ubs;
    vista = [];
    // SKU de cada ubicación (simulados y actuales, hasta 6) y un diccionario SKU → [descripción, clase] para el tooltip
    const MAXS = 6;
    vistaSku = {};
    // cada SKU como [sku, unidades], de más a menos unidades
    const dic = (l) => { for (const [k] of l) if (!vistaSku[k]) { const x = sku.get(k); vistaSku[k] = [x?.desc || '', matrizDe(k)]; } return l.map(([k, q]) => [k, Math.round(q)]); };
    for (const u of todas) {
      const sl = slot.get(u.ubicacion), a = act.get(u.ubicacion);
      // [ubicación, piso, pasillo, bahía, nivel, posición, clase sim., SKU sim., u. sim., capacidad, clase actual, SKU act., u. act., utilizable, estado]
      vista.push([u.ubicacion, u.piso || '', u.pasillo || '', u.bahia, u.lvl, u.posn, sl ? mejor(sl.clases) : null, sl ? sl.usados : 0, sl ? Math.round(sl.uni) : 0,
        sl && Number.isFinite(sl.capU) ? Math.round(sl.capU) : null, a ? mejor(a.cl) : null, a ? a.n : 0, a ? Math.round(a.uni) : 0, !!sl, u.estado || null,
        sl ? dic([...sl.skus].sort((x, y) => y[1] - x[1]).slice(0, MAXS)) : [], a ? dic([...a.skus].sort((x, y) => y[1] - x[1]).slice(0, MAXS)) : []]);
    }
  }
  // ubicación simulada de cada SKU en el CD destino (la de más unidades): la usa el recorrido de picking en el layout
  const skuSim = new Map();
  for (const sl of slot.values()) for (const [k, n] of sl.skus) { const x = skuSim.get(k); if (!x || n > x[1]) skuSim.set(k, [sl.ubicacion, n]); }
  // lo que se queda fijo (seguridad, deptos excluidos, modo mantener) sigue en su ubicación actual aunque esa ubicación no
  // entre en la simulación (estado no utilizable, p. ej. «Por Bloquear»)
  for (const k of fijos) {
    if (skuSim.has(k)) continue;
    const sh = sku.get(k)?.porCd.get(dest);
    if (sh) { let m = null; for (const [u, qty] of sh.ubic) if (!m || qty > m[1]) m = [u, qty]; if (m) skuSim.set(k, m); }
  }
  const usadas = ubs.filter((u) => slot.get(u.ubicacion).usados > 0).length;
  const totCupos = ubs.length * cap, cuposUsados = ubs.reduce((t, u) => t + slot.get(u.ubicacion).usados, 0);
  return {
    carga: d.carga, metodo: d.metodo, fuente: d.fuente, dest, espacio: esp.fuente, estados, prioridad, linea, lineaPiso: prioridad === 'linea' && linea?.tipo === 'fin' ? pisosOrd[pisosOrd.length - 1] || '' : '', clases, cap, unidadesModo, capModo, capFija, capMediana: obs.mediana, reordenar, pisoPrimero, origen: [...origen], excluidos: [...excluidos],
    total: { candidatos: cand.length, ubicados: ubicados.length, noCaben: noCaben.length, fijos: fijos.size,
      uni: ubicados.reduce((t, u) => t + u.uni, 0), uniMovidas: ubicados.reduce((t, u) => t + u.movidas, 0), reserva, movs: movs.length,
      ingresos: movs.filter((m) => m.tipo.startsWith('Ingreso')).length, reubic: movs.filter((m) => !m.tipo.startsWith('Ingreso')).length,
      ubicaciones: ubs.length, usadas, vacias: ubs.length - usadas, cupos: totCupos, cuposUsados,
      uniSh3: ubs.reduce((t, u) => t + slot.get(u.ubicacion).uni, 0), capUnidades: capModo === 'libre' ? null : ubs.reduce((t, u) => t + slot.get(u.ubicacion).capU, 0),
      multiUbic: ubicados.filter((u) => u.n > 1).length,
      salen: salen.length, uniSalen: salen.reduce((t, x) => t + x.uni, 0), retenidos: retenidos.skus, uniRetenidos: retenidos.uni,
      segFijos: seg.fijos, segRetenidos: seg.retenidos, uniSegRetenidos: seg.uniRetenidos, ubicSeg: ubs.filter((u) => slot.get(u.ubicacion).seg).length,
      minOrigen, bajoMinimo: bajoMin.skus.size, uniBajoMinimo: bajoMin.uni, ubicBajoMinimo: bajoMin.pos },
    porClase,
    porOrigen: [...porOrigen.values()].map((x) => ({ cd: x.cd, skus: x.skus.size, uni: x.uni, movs: x.movs, ubic: x.ubic.size, liberadas: liberadas.get(up(x.cd)) || 0 })).sort((a, b) => b.skus - a.skus),
    porPasillo: [...pasillos.values()],
    porDepto: [...porDepto.values()].sort((a, b) => b.skus - a.skus),
    retenidosDepto: [...retenidos.porDepto].map(([depto, skus]) => ({ depto, skus })).sort((a, b) => b.skus - a.skus),
    movs, noCaben, salen, vista, vistaSku, skuSim,
  };
}

export async function simularLayout(o = {}) {
  const r = await calcular(o);
  const { movs, noCaben, salen, skuSim, ...resto } = r;
  return { ...resto, movimientos: movs.slice(0, 500), noCaben: noCaben.slice(0, 300), salen: salen.slice(0, 300).map((x) => ({ ...x, ubic: x.ubic.slice(0, 4) })) };
}

/** Ubicación simulada de cada SKU en el CD destino (Map SKU → ubicación), con los mismos parámetros del Layout. */
const simCache = new Map();
export async function ubicacionesSimuladas(o = {}) {
  const { vista3d, fecha, turno, usuario, vuelta, corte, sep, ...p } = o;
  const k = JSON.stringify(p);
  const c = simCache.get(k);
  if (c && Date.now() - c.t < 5 * 60000) return c.r;
  const r = await calcular(p);
  const out = { dest: r.dest, carga: r.carga, skuSim: new Map([...r.skuSim].map(([s, [u]]) => [s, u])) };
  simCache.set(k, { t: Date.now(), r: out });
  if (simCache.size > 4) simCache.delete(simCache.keys().next().value);
  return out;
}

/** Excel de la simulación: movimientos, SKU que no caben, SKU que salen del CD destino y ocupación por pasillo. */
export async function archivoLayout(o = {}) {
  const r = await calcular(o);
  const fecha = String(r.carga.fecha).slice(0, 10);
  const mov = [['Tipo', 'SKU', 'Descripción', 'Depto', 'Clase', 'Venta 2m', 'CD origen', 'Ubicación origen', 'Unidades a mover', 'Stock en origen', 'Queda de reserva', `Ubicación destino ${r.dest}`, 'Piso', 'Zona', 'Pasillo'],
    ...r.movs.map((m) => [m.tipo, m.sku, m.desc, m.depto, m.matriz, Math.round(m.ventas), m.origenCd, m.origen, m.uni, m.total, m.total - m.uni, m.destino, m.piso, m.zona, m.pasillo])];
  const nc = [['SKU', 'Descripción', 'Depto', 'Clase', 'Venta 2m', 'Unidades', 'CD'], ...r.noCaben.map((x) => [x.sku, x.desc, x.depto, x.matriz, Math.round(x.ventas), x.uni, x.cds])];
  const sal = [['SKU', 'Descripción', 'Depto', 'Clase', 'Unidades', `Ubicaciones ${r.dest}`], ...r.salen.map((x) => [x.sku, x.desc, x.depto, x.matriz, x.uni, x.ubic.join(', ')])];
  const pas = [['Piso', 'Zona', 'Pasillo', 'Ubicaciones', 'Cupos SKU', 'Cupos usados', '% cupos', 'Unidades', 'Capacidad unidades', '% unidades', 'Ubicaciones vacías', ...r.clases],
    ...r.porPasillo.map((p) => [p.piso, p.zona, p.pasillo, p.ubic, p.cupos, p.usados, p.cupos ? Math.round((1000 * p.usados) / p.cupos) / 10 : 0, Math.round(p.uni), Math.round(p.capU),
      p.capU ? Math.round((1000 * p.uni) / p.capU) / 10 : '', p.vacias, ...r.clases.map((m) => p.clases[m] || 0)])];
  return {
    buffer: libro([['Movimientos', mov, [26, 14, 36, 24, 8, 10, 12, 18, 10, 10, 10, 18, 14, 8, 10]], ['No caben', nc, [14, 36, 24, 8, 10, 10, 24]],
      [`Salen de ${r.dest}`.slice(0, 31), sal, [14, 36, 24, 8, 10, 40]], ['Por pasillo', pas, [14, 8, 10, 12, 10, 12, 10, 10, 12, 10, 14, ...r.clases.map(() => 8)]]]),
    nombre: `Layout_${r.dest.replace(/\W+/g, '_')}_${fecha}.xlsx`,
  };
}
