// Stock general (Sloting): vista del stock de todos los CD con la Base de stock del día (carga de INICIO, una por día):
// unidades, SKU, ubicaciones y valor por CD, variación contra la Base anterior, stock sin venta (VENTAS de la Base = 0) y
// antiguo (última fecha de almacenamiento hace más de N días), apertura por depto y CD, por piso, temporada y Logística OSR,
// evolución por CD con todas las Bases cargadas y el stock de cada SKU por CD.
// La columna VENTAS es la venta del SKU de los últimos 2 meses (a nivel SKU, repetida en cada ubicación): se toma una vez por SKU.
// Se calcula en memoria con las filas de la Base (filasDeCarga, que las guarda); la evolución entre Bases va por SQL y se guarda.
import { q } from '../db.js';
import { filasDeCarga } from './stock.js';
import { up, fmtFecha } from '../engine/util.js';
import { libro } from './tareas.js';
import { DIAS_VENTAS } from './abastecimientoOsr.js';
import { leerParametros } from './parametros.js';
import { capacidadOsr } from './totesOsr.js';
import { dispersionInterna } from './dispersionInterna.js';

const LIMITE = 500;
const EVO = new Map(); // evolución por filtros (las Bases cargadas no cambian)
const txt = (v) => String(v ?? '').trim();
const iso = (d) => (!d ? '' : d instanceof Date ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : String(d).slice(0, 10));
const menosDias = (f, n) => { const d = new Date(`${f}T12:00:00`); d.setDate(d.getDate() - n); return iso(d); };
const nTemp = (t) => txt(t) || 'SIN';
const nLog = (l) => up(l) || 'SIN DATO';

// OSR: la Base del WMS trae una ubicación virtual por SKU (OSR0000001…), no los totes. Los totes salen del stock de KiSoft
// por compartimento (osr_slots: LOAD_UNIT, SLOT, tipo 111 Full / 121 Half / 141 Quarter) del mismo día o el anterior más
// cercano, y la ocupación de posiciones del archivo de capacidad por rack line.
const TIPO_TOTE = { 111: 'Full', 121: 'Half', 141: 'Quarter' };
const KISOFT = new Map(); // filas de KiSoft por fecha (no cambian)
async function kisoft(fecha) {
  const { rows: [c] } = await q('SELECT fecha::text AS fecha, archivo FROM osr_slots_carga WHERE fecha <= $1::date ORDER BY fecha DESC LIMIT 1', [fecha]);
  if (!c) return null;
  if (!KISOFT.has(c.fecha)) {
    if (KISOFT.size > 3) KISOFT.clear();
    const { rows } = await q('SELECT load_unit AS lu, tipo::text AS tipo, sku, qty::float AS qty FROM osr_slots WHERE fecha = $1 AND qty > 0', [c.fecha]);
    KISOFT.set(c.fecha, rows);
  }
  return { ...c, filas: KISOFT.get(c.fecha) };
}
/** Totes y compartimentos de OSR (de los SKU dados, o todos) */
function totesDe(k, skus) {
  const L = skus ? k.filas.filter((x) => skus.has(x.sku)) : k.filas;
  const lus = new Set(), m = new Map(), sk = new Set();
  let u = 0;
  for (const x of L) {
    lus.add(x.lu); sk.add(x.sku); u += x.qty;
    const t = m.get(x.tipo) || m.set(x.tipo, { tipo: x.tipo, nom: TIPO_TOTE[x.tipo] || x.tipo, totes: new Set(), compart: 0, u: 0 }).get(x.tipo);
    t.totes.add(x.lu); t.compart++; t.u += x.qty;
  }
  return { fecha: k.fecha, archivo: k.archivo, totes: lus.size, compart: L.length, skus: sk.size, u,
    porTipo: [...m.values()].sort((a, b) => a.tipo.localeCompare(b.tipo)).map((t) => ({ tipo: t.tipo, nom: t.nom, totes: t.totes.size, compart: t.compart, u: t.u })) };
}

/** Bases de stock disponibles: la última carga de INICIO de cada día */
async function bases() {
  const { rows } = await q(`SELECT DISTINCT ON (fecha) id, fecha::text AS fecha, archivo FROM cargas WHERE tipo = 'INICIO' ORDER BY fecha, id DESC`);
  return rows;
}

/** Filtro de una fila (sin el CD, que se aplica aparte para poder contar los SKU que están en otros CD) */
function filtro(params) {
  const deptos = new Set(txt(params.deptos).split('|').map((x) => x.trim()).filter(Boolean));
  const piso = txt(params.piso), temp = txt(params.temporada), log = up(params.logOsr), b = up(params.buscar);
  return (x) => x.qty > 0 && (!deptos.size || deptos.has(x.depto)) && (!piso || x.piso === piso) && (!temp || nTemp(x.temp) === temp)
    && (!log || nLog(x.logOsr) === log) && (!b || up(x.sku).includes(b) || up(x.desc).includes(b));
}

async function calcular(params = {}) {
  const B = await bases();
  if (!B.length) return { sinDatos: true };
  const i = params.fecha ? B.findIndex((x) => x.fecha === params.fecha) : -1;
  const base = B[i >= 0 ? i : B.length - 1], ant = B[B.indexOf(base) - 1] || null;
  const dAntiguo = Math.max(1, Number(params.antiguo) || 180);
  const corte = menosDias(base.fecha, dAntiguo);
  const cdSel = up(params.cd);
  const pasa = filtro(params);
  const enCd = (x) => !cdSel || up(x.cd) === cdSel;

  const [filas, filasAnt] = await Promise.all([filasDeCarga(base.id), ant ? filasDeCarga(ant.id) : []]);
  const porCdM = new Map(), porSku = new Map(), depM = new Map(), pisoM = new Map(), tempM = new Map(), logM = new Map(), cdsSku = new Map();
  const opCds = new Set(), opDep = new Set(), opPiso = new Set();
  const nuevoCd = () => ({ u: 0, valor: 0, antiguo: 0, ubic: new Set(), skus: new Set(), sinVenta: 0, skusSinVenta: new Set() });
  const piv = (m, k, cd, u) => { const x = m.get(k) || m.set(k, { k, u: 0, porCd: {} }).get(k); x.u += u; x.porCd[cd] = (x.porCd[cd] || 0) + u; };
  for (const x of filas) {
    if (!(x.qty > 0)) continue;
    opCds.add(x.cd); if (x.depto) opDep.add(x.depto); if (x.piso && enCd(x)) opPiso.add(x.piso);
    if (!pasa(x)) continue;
    (cdsSku.get(x.sku) || cdsSku.set(x.sku, new Set()).get(x.sku)).add(x.cd);
    if (!enCd(x)) continue;
    const u = Number(x.qty), venta = Number(x.ventas) || 0;
    const c = porCdM.get(x.cd) || porCdM.set(x.cd, nuevoCd()).get(x.cd);
    c.u += u; c.valor += u * (Number(x.costo) || 0); c.ubic.add(x.ubic); c.skus.add(x.sku);
    const fa = iso(x.falm);
    if (fa && fa < corte) c.antiguo += u;
    if (!(venta > 0)) { c.sinVenta += u; c.skusSinVenta.add(x.sku); }
    let s = porSku.get(x.sku);
    if (!s) porSku.set(x.sku, s = { sku: x.sku, descr: x.desc, depto: x.depto, marca: x.marca, temp: x.temp, log: x.logOsr, costo: Number(x.costo) || null, venta: 0, u: 0, ubic: 0, falm: '', porCd: {} });
    s.u += u; s.ubic++; s.venta = Math.max(s.venta, venta); s.porCd[x.cd] = (s.porCd[x.cd] || 0) + u;
    s.ubCd = s.ubCd || {}; s.ubCd[x.cd] = (s.ubCd[x.cd] || 0) + 1;
    if (fa && (!s.falm || fa < s.falm)) s.falm = fa;
    piv(depM, x.depto || '(sin depto)', x.cd, u);
    const kp = `${x.cd}|${x.piso || '(sin piso)'}`;
    const p = pisoM.get(kp) || pisoM.set(kp, { cd: x.cd, piso: x.piso || '(sin piso)', u: 0, ubic: new Set(), skus: new Set() }).get(kp);
    p.u += u; p.ubic.add(x.ubic); p.skus.add(x.sku);
    piv(tempM, nTemp(x.temp), x.cd, u);
    piv(logM, nLog(x.logOsr), x.cd, u);
  }
  const antM = new Map();
  for (const x of filasAnt) if (pasa(x) && enCd(x)) antM.set(x.cd, (antM.get(x.cd) || 0) + Number(x.qty));

  const T = [...porCdM.values()].reduce((t, c) => ({ u: t.u + c.u, valor: t.valor + c.valor, antiguo: t.antiguo + c.antiguo }), { u: 0, valor: 0, antiguo: 0 });
  // OSR: totes reales (KiSoft) en vez de las ubicaciones virtuales de la Base; con filtros, solo los totes de los SKU que pasan
  const pOsr = await leerParametros().catch(() => ({}));
  const osr = up(pOsr.cdOsr) || 'OSR';
  let osrTotes = null;
  if (porCdM.has(osr)) {
    const k = await kisoft(base.fecha).catch(() => null);
    if (k) {
      const filtrado = params.deptos || params.piso || params.temporada || params.logOsr || params.buscar;
      osrTotes = totesDe(k, filtrado ? porCdM.get(osr).skus : null);
      osrTotes.mismaFecha = k.fecha === base.fecha;
      osrTotes.filtrado = !!filtrado;
      const cap = await capacidadOsr({}).catch(() => ({ cargada: false }));
      if (cap.cargada && !filtrado) osrTotes.capacidad = { archivo: cap.archivo, cargado: cap.cargado, positions: cap.tot.positions, occupied: cap.tot.occupied, libre: cap.tot.libre, ocup: cap.tot.ocup };
      const c = porCdM.get(osr);
      c.ubic = { size: osrTotes.totes };
      // por piso: en OSR, por tipo de tote
      for (const kp of [...pisoM.keys()]) if (kp.startsWith(`${osr}|`)) pisoM.delete(kp);
      for (const t of osrTotes.porTipo) pisoM.set(`${osr}|${t.nom}`, { cd: osr, piso: `Tote ${t.nom} (${t.tipo})`, u: t.u, ubic: { size: t.totes }, skus: { size: t.compart }, compart: true });
      // ubicaciones de cada SKU: en OSR, sus compartimentos de KiSoft en vez de la ubicación virtual de la Base
      const compSku = new Map();
      for (const x of k.filas) compSku.set(x.sku, (compSku.get(x.sku) || 0) + 1);
      for (const s of porSku.values()) if (s.ubCd?.[osr]) { s.ubic += (compSku.get(s.sku) || 0) - s.ubCd[osr]; s.compOsr = compSku.get(s.sku) || 0; }
    }
  }
  for (const s of porSku.values()) delete s.ubCd;
  const cds = [...porCdM].map(([cd, c]) => ({
    cd, u: c.u, pct: T.u ? c.u / T.u : 0, skus: c.skus.size, ubic: c.ubic.size, uUbic: c.ubic.size ? c.u / c.ubic.size : 0, valor: c.valor, totes: cd === osr && !!osrTotes,
    uAnt: ant ? antM.get(cd) ?? 0 : null, dif: ant ? c.u - (antM.get(cd) ?? 0) : null, sinVenta: c.sinVenta, skusSinVenta: c.skusSinVenta.size, antiguo: c.antiguo,
  })).sort((a, b) => b.u - a.u);
  const orden = cds.map((c) => c.cd);
  // SKU con stock en 2 o más CD (con un CD elegido: los de ese CD que además están en otro)
  let multi = 0, uMulti = 0, venta = 0;
  for (const s of porSku.values()) {
    s.ncd = (cdsSku.get(s.sku) || new Set()).size;
    s.cob = s.venta > 0 ? s.u / (s.venta / DIAS_VENTAS) : null;
    venta += s.venta;
    if (s.ncd > 1) { multi++; uMulti += s.u; }
  }
  const uAnt = [...antM.values()].reduce((a, b) => a + b, 0);
  const tot = {
    u: T.u, valor: T.valor, skus: porSku.size, ubic: cds.reduce((s, c) => s + c.ubic, 0), uAnt: ant ? uAnt : null, dif: ant ? T.u - uAnt : null,
    sinVenta: cds.reduce((s, c) => s + c.sinVenta, 0), antiguo: T.antiguo, ventaDia: venta / DIAS_VENTAS, cobertura: venta > 0 ? T.u / (venta / DIAS_VENTAS) : null, multi, uMulti,
  };

  // evolución por CD con todas las Bases (SQL, guardada por filtros)
  const fechas = B.map((x) => x.fecha);
  const evoKey = JSON.stringify([B.map((x) => x.id), cdSel, params.deptos || '', params.piso || '', params.temporada || '', params.logOsr || '', up(params.buscar)]);
  if (!EVO.has(evoKey)) {
    if (EVO.size > 40) EVO.clear();
    const cond = ['s.qty > 0'], val = [B.map((x) => x.id), B.map((x) => x.fecha)];
    const add = (sql, v) => { val.push(v); cond.push(sql.split('$?').join(`$${val.length}`)); };
    if (cdSel) add('upper(s.cd) = $?', cdSel);
    const dl = txt(params.deptos).split('|').map((x) => x.trim()).filter(Boolean);
    if (dl.length) add('s.depto = ANY($?::text[])', dl);
    if (txt(params.piso)) add('s.piso = $?', txt(params.piso));
    if (txt(params.temporada)) add("coalesce(nullif(trim(s.temporada), ''), 'SIN') = $?", txt(params.temporada));
    if (up(params.logOsr)) add("coalesce(nullif(upper(trim(s.log_osr)), ''), 'SIN DATO') = $?", up(params.logOsr));
    if (up(params.buscar)) add("(upper(s.sku) LIKE '%' || $? || '%' OR upper(s.descripcion) LIKE '%' || $? || '%')", up(params.buscar));
    const { rows } = await q(`SELECT c.fecha, s.cd, sum(s.qty)::float AS u FROM stock s JOIN (SELECT unnest($1::int[]) AS id, unnest($2::text[]) AS fecha) c ON c.id = s.carga_id
      WHERE ${cond.join(' AND ')} GROUP BY 1, 2`, val);
    EVO.set(evoKey, rows);
  }
  const evM = new Map(fechas.map((fe) => [fe, {}]));
  for (const r of EVO.get(evoKey)) evM.get(r.fecha)[r.cd] = r.u;

  const deptos = [...depM.values()].map((d) => ({ depto: d.k, u: d.u, porCd: d.porCd })).sort((a, b) => b.u - a.u);
  return {
    base, anterior: ant, fechas, antiguo: dAntiguo, cd: cdSel, orden, tot, cds, deptos, osr, osrTotes,
    pisos: [...pisoM.values()].map((p) => ({ cd: p.cd, piso: p.piso, u: p.u, ubic: p.ubic.size, skus: p.skus.size, compart: !!p.compart })).sort((a, b) => orden.indexOf(a.cd) - orden.indexOf(b.cd) || b.u - a.u),
    temporada: [...tempM.values()].sort((a, b) => b.u - a.u), logOsr: [...logM.values()].sort((a, b) => b.u - a.u),
    evolucion: fechas.map((fe) => ({ fecha: fe, porCd: evM.get(fe) })),
    opciones: { cds: [...opCds].sort(), deptos: [...opDep].sort(), pisos: [...opPiso].sort() },
    porSku,
  };
}

const ORDEN = {
  u: (a, b) => b.u - a.u, cds: (a, b) => b.ncd - a.ncd || b.u - a.u, ubic: (a, b) => b.ubic - a.ubic || b.u - a.u,
  sinVenta: (a, b) => a.venta - b.venta || b.u - a.u, antiguo: (a, b) => (a.falm || '9') .localeCompare(b.falm || '9') || b.u - a.u,
  cob: (a, b) => (b.cob ?? Infinity) - (a.cob ?? Infinity) || b.u - a.u,
};
const listaSkus = (r, params) => [...r.porSku.values()].sort((a, b) => (ORDEN[params.orden] || ORDEN.u)(a, b) || (a.sku < b.sku ? -1 : 1));

export async function stockGeneral(params = {}) {
  const r = await calcular(params);
  if (r.sinDatos) return r;
  const { porSku, ...x } = r;
  return { ...x, nSkus: porSku.size, skus: listaSkus(r, params).slice(0, LIMITE), limite: LIMITE };
}

export async function archivoStockGeneral(params = {}) {
  const r = await calcular(params);
  if (r.sinDatos) throw Object.assign(new Error('No hay Bases de stock cargadas.'), { status: 400 });
  const lista = listaSkus(r, params);
  const R = (v, n = 4) => Math.round(v * 10 ** n) / 10 ** n;
  const filtrosTxt = [r.cd && `CD ${r.cd}`, params.deptos && `Deptos: ${String(params.deptos).split('|').join(', ')}`, params.piso && `Piso ${params.piso}`,
    params.temporada && `Temporada ${params.temporada}`, params.logOsr && `Logística OSR ${params.logOsr}`, params.buscar && `Búsqueda "${params.buscar}"`].filter(Boolean).join(' · ') || 'sin filtros';
  const resumen = [
    [`STOCK GENERAL · Base del ${fmtFecha(r.base.fecha)} (${r.base.archivo})${r.anterior ? ` · comparada con la del ${fmtFecha(r.anterior.fecha)}` : ''}`], [filtrosTxt], [],
    ['CD', 'Unidades', '% del total', 'SKU', 'Ubicaciones', 'Unid. por ubicación', 'Valor (costo)', 'Unid. Base anterior', 'Variación', 'Unid. sin venta 2 meses', 'SKU sin venta', `Unid. sin almacenar hace +${r.antiguo} días`],
    ...r.cds.map((c) => [c.cd, c.u, R(c.pct), c.skus, c.ubic, R(c.uUbic, 1), Math.round(c.valor), c.uAnt ?? '', c.dif ?? '', c.sinVenta, c.skusSinVenta, c.antiguo]),
    ['TOTAL', r.tot.u, 1, r.tot.skus, r.tot.ubic, '', Math.round(r.tot.valor), r.tot.uAnt ?? '', r.tot.dif ?? '', r.tot.sinVenta, '', r.tot.antiguo], [],
    ['Venta diaria (VENTAS 2 meses / 60)', R(r.tot.ventaDia, 1)], ['Cobertura del stock (días)', r.tot.cobertura === null ? '' : R(r.tot.cobertura, 1)],
    ['SKU con stock en 2 o más CD', r.tot.multi], ['Unidades de esos SKU', r.tot.uMulti],
    ...(r.osrTotes ? [[], [`${r.osr}: la Base del WMS trae una ubicación virtual por SKU; los totes salen de KiSoft (${r.osrTotes.archivo}, ${fmtFecha(r.osrTotes.fecha)})`],
      [`Totes con stock en ${r.osr}`, r.osrTotes.totes], ['Compartimentos con stock', r.osrTotes.compart], ['SKU en KiSoft', r.osrTotes.skus], ['Unidades en KiSoft', r.osrTotes.u],
      ...r.osrTotes.porTipo.map((t) => [`Tote ${t.nom} (${t.tipo}): totes / compartimentos / unidades`, t.totes, t.compart, t.u]),
      ...(r.osrTotes.capacidad ? [[`Posiciones ocupadas (capacidad ${r.osrTotes.capacidad.archivo})`, r.osrTotes.capacidad.occupied, r.osrTotes.capacidad.positions, R(r.osrTotes.capacidad.ocup)]] : [])] : []),
  ];
  const dep = [['Depto', 'Unidades', ...r.orden.map((c) => `Unid. ${c}`), ...r.orden.map((c) => `% ${c}`)],
    ...r.deptos.map((d) => [d.depto, d.u, ...r.orden.map((c) => d.porCd[c] || 0), ...r.orden.map((c) => R(d.u ? (d.porCd[c] || 0) / d.u : 0))])];
  const pis = [['CD', 'Piso', 'Unidades', 'SKU', 'Ubicaciones'], ...r.pisos.map((p) => [p.cd, p.piso, p.u, p.skus, p.ubic])];
  const evo = [['Fecha Base', ...r.orden, 'Total'], ...r.evolucion.map((e) => [e.fecha, ...r.orden.map((c) => e.porCd[c] || 0), Object.values(e.porCd).reduce((a, b) => a + b, 0)])];
  const sk = [['SKU', 'Descripción', 'Depto', 'Marca', 'Temporada', 'Logística OSR', 'Unidades', ...r.orden.map((c) => `Unid. ${c}`), 'N° CD', 'Ubicaciones', 'Venta 2 meses', 'Cobertura (días)', 'Almac. más antiguo', 'Costo unitario'],
    ...lista.map((x) => [x.sku, x.descr, x.depto, x.marca, x.temp, x.log, x.u, ...r.orden.map((c) => x.porCd[c] || 0), x.ncd, x.ubic, x.venta, x.cob === null ? '' : R(x.cob, 1), x.falm || '', x.costo || ''])];
  // dispersión dentro de CD1, CD2 y SHELVING 3 con los mismos filtros (sugerencia aproximada: ubicaciones sin cubicar)
  const D = await dispersionInterna({ ...params, fecha: r.base.fecha }).catch(() => null);
  const fD = (cd, l, m = []) => l.map((x, i) => [cd, x.nombre, x.skus, x.ubic, x.libSkus, x.libUbic, x.potSkus, x.potUbic,
    m[i]?.skusHoy ?? '', m[i]?.ubicHoy ?? '', m[i]?.skusPot ?? '', m[i]?.ubicPot ?? '']);
  const disp = D?.aplica ? [[`Dispersión de SKU dentro del CD (${D.cds.join(', ')}) · Base del ${fmtFecha(D.base.fecha)} · ${filtrosTxt}`],
    ['Liberables hoy: movimientos del motor de Consolidación dentro del CD (ubicación mono-SKU a otra del mismo SKU, misma zona y con espacio). Potencial: SKU repartidos con ubicaciones mono-SKU, sin exigir zona ni espacio. Las ubicaciones no están cubicadas: es una sugerencia aproximada.'], [],
    ['CD', 'Nivel de dispersión', 'SKU', 'Ubicaciones', 'SKU liberables hoy', 'Ubicaciones liberables hoy', 'SKU potencial', 'Ubicaciones potencial',
      'SKU después de hoy', 'Ubicaciones después de hoy', 'SKU después del potencial', 'Ubicaciones después del potencial'],
    ...fD('TOTAL', D.niveles, D.mejora), ...D.porCd.flatMap((c) => fD(c.cd, c.niveles, c.mejora))] : null;
  return {
    buffer: libro([['Resumen', resumen, [34, 12, 10, 10, 11]], ['Deptos x CD', dep, [32, 12]], ['Pisos', pis, [12, 22, 12]], ['Evolucion', evo, [12]], ['SKU', sk, [12, 36, 26, 16]],
      ...(disp ? [['Dispersion', disp, [14, 22, 10, 12, 16, 18, 14, 16]]] : [])]),
    nombre: `stock_general_${r.base.fecha}.xlsx`,
  };
}
