// Sloting → Stock general: dispersión de los SKU dentro de cada CD (CD1, CD2 y SHELVING 3) y lo que se podría consolidar.
// Cada SKU se clasifica en su CD según dónde está repartido: en pisos distintos, en pasillos distintos del mismo piso
// (pasillo = ZONA_PASILLO), en varias ubicaciones del mismo pasillo o en una ubicación única.
//  · Liberables hoy: lo que encuentra el mismo motor de Consolidación dentro del CD (tareasConsolidacion): ubicación mono-SKU
//    completa a otra mono-SKU del mismo SKU, en la misma zona y con espacio (capacidad de referencia = la ubicación con más
//    unidades del SKU). Las ubicaciones no están cubicadas: la sugerencia es aproximada.
//  · Potencial: SKU repartidos que tienen ubicaciones mono-SKU, sin exigir misma zona ni espacio (lo que se liberaría
//    cambiando esas reglas o haciendo espacio): hasta todas sus ubicaciones mono-SKU menos la que queda.
// Respeta los filtros de Stock general (CD, depto, piso, temporada, Logística OSR y búsqueda).
import { q } from '../db.js';
import { filasDeCarga, cargaHasta } from './stock.js';
import { up } from '../engine/util.js';
import { tareasConsolidacion } from '../engine/consolidacion.js';

export const CDS_DISPERSION = ['CD1', 'CD2', 'SHELVING 3'];
export const NIVELES = [['pisos', 'Pisos distintos'], ['pasillos', 'Pasillos distintos'], ['pasillo', 'Mismo pasillo'], ['unica', 'Ubicación única']];
const txt = (v) => String(v ?? '').trim();
const CACHE = new Map();

function filtroSku(params) {
  const deptos = new Set(txt(params.deptos).split('|').map((x) => x.trim()).filter(Boolean));
  const temp = txt(params.temporada), log = up(params.logOsr), b = up(params.buscar);
  return (x) => (!deptos.size || deptos.has(x.depto)) && (!temp || (txt(x.temp) || 'SIN') === temp)
    && (!log || (up(x.logOsr) || 'SIN DATO') === log) && (!b || up(x.sku).includes(b) || up(x.desc).includes(b));
}
const vacio = () => ({ skus: 0, ubic: 0, libSkus: 0, libUbic: 0, potSkus: 0, potUbic: 0, uni: 0 });
/** Nivel de dispersión de un SKU según sus ubicaciones ({ piso, zp }). */
const nivelDe = (ub) => (ub.length === 1 ? 'unica' : new Set(ub.map((u) => u.piso)).size > 1 ? 'pisos' : new Set(ub.map((u) => u.zp)).size > 1 ? 'pasillos' : 'pasillo');
/** Actual contra mejora por nivel: SKU y ubicaciones antes, después de los liberables de hoy y después del potencial. */
const comparar = (act, hoy, pot) => NIVELES.map(([k, nombre]) => ({ k, nombre, skus: act[k].skus, ubic: act[k].ubic, skusHoy: hoy[k].skus, ubicHoy: hoy[k].ubic, skusPot: pot[k].skus, ubicPot: pot[k].ubic }));

export async function dispersionInterna(params = {}) {
  const carga = await cargaHasta(params.fecha);
  if (!carga) return { sinDatos: true };
  const cdSel = up(params.cd);
  const cds = CDS_DISPERSION.filter((c) => !cdSel || c === cdSel);
  const fecha = carga.fecha instanceof Date ? `${carga.fecha.getFullYear()}-${String(carga.fecha.getMonth() + 1).padStart(2, '0')}-${String(carga.fecha.getDate()).padStart(2, '0')}` : String(carga.fecha).slice(0, 10);
  const base = { fecha, archivo: carga.archivo };
  if (!cds.length) return { aplica: false, cds: CDS_DISPERSION, base };
  const clave = JSON.stringify([carga.id, cds, params.deptos || '', params.piso || '', params.temporada || '', params.logOsr || '', up(params.buscar)]);
  const c0 = CACHE.get(clave);
  if (c0 && Date.now() - c0.t < 10 * 60000) return c0.r;

  const filas = (await filasDeCarga(carga.id)).filter((r) => r.cd && r.sku && r.ubic && r.qty > 0);
  const { rows: resv } = await q('SELECT ubicacion FROM ubic_reservadas');
  const reservadas = new Set(resv.map((r) => up(r.ubicacion)));
  const pasa = filtroSku(params), piso = txt(params.piso);
  const tot = Object.fromEntries(NIVELES.map(([k]) => [k, vacio()]));
  const totHoy = Object.fromEntries(NIVELES.map(([k]) => [k, { skus: 0, ubic: 0 }]));
  const totPot = Object.fromEntries(NIVELES.map(([k]) => [k, { skus: 0, ubic: 0 }]));
  const porCd = [];

  for (const cd of cds) {
    const filasCd = filas.filter((r) => up(r.cd) === cd && !reservadas.has(r.ubic));
    if (!filasCd.length) continue;
    const cdReal = filasCd[0].cd;
    // SKU con sus ubicaciones en el CD y cuántos SKU distintos guarda cada ubicación
    const sk = new Map(), skuEnUb = new Map();
    for (const r of filasCd) {
      let x = sk.get(r.sku);
      if (!x) sk.set(r.sku, (x = { fila: r, ubic: new Map() }));
      if (!x.ubic.has(r.ubic)) x.ubic.set(r.ubic, { piso: r.piso || '(sin piso)', zp: `${r.piso || ''}|${r.zp || ''}`, qty: 0 });
      x.ubic.get(r.ubic).qty += r.qty;
      if (!skuEnUb.has(r.ubic)) skuEnUb.set(r.ubic, new Set());
      skuEnUb.get(r.ubic).add(r.sku);
    }
    // movimientos del motor de Consolidación dentro del CD, con todo el CD como ámbito
    const zonas = new Set(filasCd.map((r) => up(r.piso) + '|' + up(r.zp)));
    // ubicaciones de origen que vacía el motor (se liberan hoy)
    const libera = new Map(tareasConsolidacion({ filas, cd: cdReal, reservadas, zonasTurno: zonas })
      .map((g) => [g.sku, new Set(g.lineas.filter((l) => l.accion === 'MOVER').map((l) => l.ori))]));
    const n = Object.fromEntries(NIVELES.map(([k]) => [k, vacio()]));
    // mejora: cómo queda cada SKU después de los liberables de hoy y después de todo el potencial (nivel y ubicaciones)
    const nHoy = Object.fromEntries(NIVELES.map(([k]) => [k, { skus: 0, ubic: 0 }]));
    const nPot = Object.fromEntries(NIVELES.map(([k]) => [k, { skus: 0, ubic: 0 }]));
    const sumar = (m, l) => { const k = nivelDe(l); m[k].skus++; m[k].ubic += l.length; };
    for (const [sku, x] of sk) {
      if (!pasa(x.fila)) continue;
      const ents = [...x.ubic.entries()];
      const ub = ents.map(([, u]) => u);
      if (piso && !ub.some((u) => u.piso === piso)) continue;
      const nUb = ub.length;
      const k = nivelDe(ub);
      const a = n[k];
      a.skus++; a.ubic += nUb; a.uni += ub.reduce((s, u) => s + u.qty, 0);
      const ori = libera.get(sku) || new Set();
      const lib = nUb < 2 ? 0 : ori.size;
      // potencial: se vacían las ubicaciones mono-SKU y queda la de más unidades si todas lo son
      const mono = ents.filter(([u]) => skuEnUb.get(u).size === 1);
      let quedaPot = ents.filter(([u]) => skuEnUb.get(u).size > 1).map(([, u]) => u);
      if (!quedaPot.length) quedaPot = [mono.reduce((m, e) => (e[1].qty > m[1].qty ? e : m))[1]];
      const pot = nUb - quedaPot.length;
      const quedaHoy = ents.filter(([u]) => !ori.has(u)).map(([, u]) => u);
      sumar(nHoy, quedaHoy.length ? quedaHoy : [ub[0]]);
      sumar(nPot, pot >= lib ? quedaPot : quedaHoy);
      if (nUb < 2) continue;
      if (lib) { a.libSkus++; a.libUbic += lib; }
      if (pot > 0 || lib) { a.potSkus++; a.potUbic += Math.max(pot, lib); }
    }
    for (const [k] of NIVELES) for (const c of Object.keys(tot[k])) tot[k][c] += n[k][c];
    for (const [k] of NIVELES) { totHoy[k].skus += nHoy[k].skus; totHoy[k].ubic += nHoy[k].ubic; totPot[k].skus += nPot[k].skus; totPot[k].ubic += nPot[k].ubic; }
    porCd.push({ cd, niveles: n, hoy: nHoy, pot: nPot });
  }
  const sum = (c) => NIVELES.reduce((s, [k]) => s + tot[k][c], 0);
  const r = {
    aplica: true, base, cds: porCd.map((x) => x.cd), reservadas: reservadas.size,
    niveles: NIVELES.map(([k, nombre]) => ({ k, nombre, ...tot[k] })),
    total: { skus: sum('skus'), ubic: sum('ubic'), libSkus: sum('libSkus'), libUbic: sum('libUbic'), potSkus: sum('potSkus'), potUbic: sum('potUbic') },
    porCd: porCd.map((x) => ({ cd: x.cd, niveles: NIVELES.map(([k, nombre]) => ({ k, nombre, ...x.niveles[k] })), mejora: comparar(x.niveles, x.hoy, x.pot) })),
    mejora: comparar(tot, totHoy, totPot),
  };
  if (CACHE.size > 20) CACHE.clear();
  CACHE.set(clave, { t: Date.now(), r });
  return r;
}
