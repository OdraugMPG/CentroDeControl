// Sloting · Sim_Traspaso: cruce de la Base de traspasos (Base_Traspasos.xlsx, hoja BASE) con la Base de stock vigente.
// La cantidad solicitada es la columna V (Disp CD100); el origen del traspaso se elige con la columna N (Tienda) combinada
// con la O (Tda). Por cada SKU: cuánto se puede cubrir con el stock de la Base, qué falta y de qué ubicaciones sacarlo
// (primero las ubicaciones con más unidades, para visitar menos). La base cargada se guarda en parametros (JSON).
import XLSX from 'xlsx';
import { q } from '../db.js';
import { baseVigente } from './slow.js';
import { up, num, cmp, hoyIso } from '../engine/util.js';
import { skuKey } from './participacionCd.js';
import { clasificacionActual } from './abcXyz.js';
import { TODOS } from '../engine/abcXyz.js';
import ExcelJS from 'exceljs';
const N = (v) => Math.round(v || 0).toLocaleString('es-CL');

const CLAVE = 'simTraspaso';
const err = (m) => Object.assign(new Error(m), { status: 400 });
// columnas fijas del archivo (A = 0): K Item, L Desc Sku, M Temporada, N Tienda, O Tda, U Stock unid. hoy, V cantidad solicitada
const C = { dpto: 3, item: 10, desc: 11, temporada: 12, tienda: 13, tda: 14, marca: 17, antig: 19, stockTienda: 20, solicitado: 21 };
export const ESTADOS = { TODO: 'Cubre todo', PARCIAL: 'Cubre una parte', SIN: 'Sin stock en la Base' };
const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toUpperCase();
const txt = (v) => String(v ?? '').trim();
const llaveTienda = (t, n) => `${t || '(sin tienda)'} · ${n || '(sin Tda)'}`;

/** Lee la hoja BASE (o la primera si no existe) y guarda una fila por línea con SKU. */
export async function cargarTraspasos(buffer, archivo) {
  const wb = XLSX.read(buffer, { type: 'buffer', dense: true, sheets: ['BASE'] });
  let hoja = wb.SheetNames.find((n) => norm(n) === 'BASE' && wb.Sheets[n]);
  let ws = hoja && wb.Sheets[hoja];
  if (!ws) {   // sin hoja BASE: la primera hoja del libro
    const wb2 = XLSX.read(buffer, { type: 'buffer', dense: true, sheetRows: 0, sheets: 0 });
    hoja = wb2.SheetNames[0]; ws = wb2.Sheets[hoja];
  }
  const m = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' });
  // fila de encabezados: la primera que trae «Item» en la columna K
  const f = m.slice(0, 15).findIndex((r) => norm(r[C.item]) === 'ITEM');
  if (f < 0) throw err('No se encontró el encabezado: la columna K debe ser «Item» (el SKU), la N «Tienda», la O «Tda» y la V la cantidad solicitada.');
  const h = m[f];
  const col = (nombre) => h.findIndex((x) => norm(x) === norm(nombre));
  const cEstado = col('Estado'), cProp = col('PROPUESTA REMATE'), cRev = col('REVISION'), cRango = col('Rango'), cCosto = col('Stock costo hoy'), cTop = col('Marca TOP/NO ENVIAR');
  const filas = [];
  for (const r of m.slice(f + 1)) {
    const sku = skuKey(r[C.item]);
    if (!sku || !/\d/.test(sku)) continue;
    const st = num(r[C.stockTienda]), costo = cCosto >= 0 ? num(r[cCosto]) : 0;
    filas.push({ t: txt(r[C.tienda]), n: txt(r[C.tda]), sku, d: txt(r[C.desc]), dp: txt(r[C.dpto]), te: txt(r[C.temporada]), m: txt(r[C.marca]),
      an: num(r[C.antig]), st, s: Math.max(0, num(r[C.solicitado])), cu: st > 0 ? costo / st : 0,
      es: cEstado >= 0 ? txt(r[cEstado]) : '', pr: cProp >= 0 ? txt(r[cProp]) : '', rv: cRev >= 0 ? txt(r[cRev]) : '', rg: cRango >= 0 ? txt(r[cRango]) : '', top: cTop >= 0 ? txt(r[cTop]) : '' });
  }
  if (!filas.length) throw err('La base no trae líneas con SKU en la columna K (Item).');
  const valor = { archivo, hoja, cargado: hoyIso(), nomSolicitado: txt(h[C.solicitado]) || 'Columna V', filas };
  await q('INSERT INTO parametros (clave, valor) VALUES ($1,$2) ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor', [CLAVE, JSON.stringify(valor)]);
  const tiendas = new Set(filas.map((x) => llaveTienda(x.t, x.n)));
  return { archivo, hoja, filas: filas.length, skus: new Set(filas.map((x) => x.sku)).size, solicitado: filas.reduce((s, x) => s + x.s, 0), nomSolicitado: valor.nomSolicitado, tiendas: tiendas.size };
}

export async function borrarTraspasos() {
  await q('DELETE FROM parametros WHERE clave = $1', [CLAVE]);
  return { ok: true };
}

async function leer() {
  const { rows } = await q('SELECT valor FROM parametros WHERE clave = $1', [CLAVE]);
  if (!rows.length) return null;
  return typeof rows[0].valor === 'string' ? JSON.parse(rows[0].valor) : rows[0].valor;
}

/** Cruce con la Base de stock. p = { tiendas: ['P574_100 · Cd Omnicanal'], cds: ['CD1'] } (vacío = todas). */
async function calcular(p = {}) {
  const b = await leer();
  if (!b) return null;
  const d = await baseVigente();
  const tiendasSel = new Set(Array.isArray(p.tiendas) ? p.tiendas : []);
  const cdsSel = new Set(Array.isArray(p.cds) ? p.cds : []);
  // opciones del filtro de origen: Tienda (N) combinada con Tda (O)
  const opc = new Map();
  for (const x of b.filas) {
    const k = llaveTienda(x.t, x.n);
    const o = opc.get(k) || opc.set(k, { k, tienda: x.t, tda: x.n, lineas: 0, solicitado: 0, skus: 0 }).get(k);
    o.lineas++; o.solicitado += x.s; if (x.s > 0) o.skus++;
  }
  const filas = b.filas.filter((x) => !tiendasSel.size || tiendasSel.has(llaveTienda(x.t, x.n)));
  // stock de la Base por SKU (solo los CD elegidos)
  const porSku = new Map();
  for (const x of d.detalle) {
    if (cdsSel.size && !cdsSel.has(x.cd)) continue;
    const k = skuKey(x.sku);
    (porSku.get(k) || porSku.set(k, []).get(k)).push(x);
  }
  const cdsBase = [...new Set(d.detalle.map((x) => x.cd))].sort(cmp);
  // con un solo CD elegido, la clasificación ABC/XYZ es la de ese CD (si el SKU no está en él, la consolidada); si no, la consolidada
  const cdUnico = cdsSel.size === 1 ? [...cdsSel][0] : null;
  const modoOsr = cdUnico === 'OSR';
  // «sale»: ver solo los SKU que en el plan de extracción salen de ese CD (clic en «CD de donde sale»), con la clase de ese CD
  const sale = !cdsSel.size && typeof p.sale === 'string' && p.sale ? p.sale : null;
  const vistaOsr = modoOsr || sale === 'OSR';
  const abcDe = await clasesAbc(cdUnico || sale);
  // OSR: última fecha de almacenamiento, totes y compartimentos según la última foto de KiSoft
  const osr = vistaOsr ? await fotoOsr() : null;
  const corte = d.carga.fecha instanceof Date ? d.carga.fecha.toISOString().slice(0, 10) : String(d.carga.fecha).slice(0, 10);
  const menosDias = (iso, n) => { const t = new Date(`${iso}T12:00:00Z`); t.setUTCDate(t.getUTCDate() - n); return t.toISOString().slice(0, 10); };
  const diasEntre = (a, b) => Math.round((new Date(`${b}T12:00:00Z`) - new Date(`${a}T12:00:00Z`)) / 86400000);
  // solicitado por SKU (sumando las líneas de las tiendas elegidas)
  const sol = new Map();
  for (const x of filas) {
    const o = sol.get(x.sku) || sol.set(x.sku, { sku: x.sku, desc: x.d, depto: x.dp, temporada: x.te, marca: x.m, qty: 0, stockTienda: 0, costo: 0, origenes: new Set(), estadoBase: x.es, propuesta: x.pr, revision: x.rv, rango: x.rg, antig: x.an, top: x.top }).get(x.sku);
    o.qty += x.s; o.stockTienda += x.st; o.costo += x.s * x.cu;
    if (x.s > 0) o.origenes.add(llaveTienda(x.t, x.n));
  }
  const lista = [...sol.values()].filter((x) => x.qty > 0).map((x) => {
    const enCd = porSku.get(x.sku) || [];
    const stock = enCd.reduce((s, c) => s + c.uni, 0);
    const cubre = Math.min(x.qty, stock), falta = x.qty - cubre;
    // plan de extracción: ubicaciones con más unidades primero, hasta cubrir lo solicitado
    const ubics = enCd.flatMap((c) => c.filas.map((u) => ({ cd: c.cd, piso: u.piso || '', zp: u.zp || '', ubic: u.ubic, qty: u.qty }))).filter((u) => u.qty > 0).sort((a, z) => z.qty - a.qty || cmp(a.ubic, z.ubic));
    const plan = [];
    let resta = cubre;
    for (const u of ubics) { if (resta <= 0) break; const t = Math.min(resta, u.qty); plan.push({ ...u, tomar: t }); resta -= t; }
    const mayor = [...enCd].sort((a, z) => z.uni - a.uni)[0];
    // último almacenamiento: en OSR la fecha de KiSoft; si no, la Base (menos días desde el último almacenamiento de sus ubicaciones)
    const dias = enCd.reduce((m, c) => (c.dias !== null && c.dias !== undefined && (m === null || c.dias < m) ? c.dias : m), null);
    const k = osr?.porSku.get(x.sku);
    const ultAlm = k?.ult || (dias !== null ? menosDias(corte, dias) : null);
    const cl = abcDe(x.sku);
    const toma = {};
    for (const u of plan) toma[u.cd] = (toma[u.cd] || 0) + u.tomar;
    return {
      toma,
      abc: cl?.abc || null, xyz: cl?.xyz || null, matriz: cl?.matriz || null, rot: cl?.rot ?? null, ambitoAbc: cl?.ambito || null,
      ultAlm, diasAlm: ultAlm ? diasEntre(ultAlm, k ? osr.fecha : corte) : null, fuenteAlm: k ? 'KiSoft' : ultAlm ? 'Base' : null,
      totesOsr: k?.totes || 0, compOsr: k?.comp || 0, qtyOsr: k?.qty || 0, primAlm: k?.prim || null,
      sku: x.sku, desc: x.desc || mayor?.desc || '', depto: x.depto || mayor?.depto || '', temporada: x.temporada, marca: x.marca, qty: x.qty, stockTienda: x.stockTienda,
      costo: x.costo, origenes: [...x.origenes], estadoBase: x.estadoBase, propuesta: x.propuesta, revision: x.revision, rango: x.rango, antig: x.antig, top: x.top,
      stock, cubre, falta, sobra: stock - cubre, unidades: Object.fromEntries(enCd.map((c) => [c.cd, c.uni])), nUbic: ubics.length, plan, nPlan: plan.length,
      estado: !stock ? ESTADOS.SIN : stock >= x.qty ? ESTADOS.TODO : ESTADOS.PARCIAL,
    };
  });
  const sum = (l, k) => l.reduce((s, x) => s + (x[k] || 0), 0);
  // solo OSR (filtro de CD = OSR): las tablas muestran solo los SKU que tienen stock en el OSR
  const vistos = sale ? lista.filter((y) => y.toma[sale]) : modoOsr ? lista.filter((y) => y.stock > 0) : lista;
  const porEstado = Object.values(ESTADOS).map((estado) => { const l = vistos.filter((x) => x.estado === estado); return { estado, skus: l.length, qty: sum(l, 'qty'), cubre: sum(l, 'cubre'), falta: sum(l, 'falta') }; });
  // de qué CD sale lo que se cubre (según el plan de extracción)
  const cdMap = new Map();
  for (const x of lista) for (const u of x.plan) {
    const o = cdMap.get(u.cd) || cdMap.set(u.cd, { cd: u.cd, skus: new Set(), unidades: 0, ubicaciones: 0, pisos: {} }).get(u.cd);
    o.skus.add(x.sku); o.unidades += u.tomar; o.ubicaciones++; o.pisos[u.piso || '—'] = (o.pisos[u.piso || '—'] || 0) + u.tomar;
  }
  const porCd = [...cdMap.values()].map((o) => ({ ...o, skus: o.skus.size, pisos: Object.entries(o.pisos).sort((a, z) => z[1] - a[1]).map(([piso, u]) => ({ piso, u })) })).sort((a, z) => z.unidades - a.unidades);
  const dMap = new Map();
  for (const x of lista) {
    const o = dMap.get(x.depto || '(sin depto)') || dMap.set(x.depto || '(sin depto)', { k: x.depto || '(sin depto)', skus: 0, qty: 0, cubre: 0, falta: 0 }).get(x.depto || '(sin depto)');
    o.skus++; o.qty += x.qty; o.cubre += x.cubre; o.falta += x.falta;
  }
  const porDepto = [...dMap.values()].sort((a, z) => z.qty - a.qty);
  // por clase ABC-XYZ (matriz) y por antigüedad del último almacenamiento
  const agr = (key, orden) => {
    const m = new Map();
    for (const x of vistos) {
      const kk = key(x);
      const o = m.get(kk) || m.set(kk, { k: kk, skus: 0, qty: 0, cubre: 0, falta: 0, stock: 0 }).get(kk);
      o.skus++; o.qty += x.qty; o.cubre += x.cubre; o.falta += x.falta; o.stock += x.stock;
    }
    return [...m.values()].sort((a, z) => orden(a.k) - orden(z.k) || cmp(a.k, z.k));
  };
  const porAbc = agr((x) => x.matriz || 'Sin clase', (k) => (k === 'Sin clase' ? 99 : 'ABC'.indexOf(k[0]) * 3 + 'XYZ'.indexOf(k[1])));
  for (const x of lista) x.tramoAlm = TRAMOS_ALM.find(([, h]) => x.diasAlm !== null && x.diasAlm <= h)?.[0] || 'Sin fecha';
  const porAntig = agr((x) => x.tramoAlm, (k) => { const i = TRAMOS_ALM.findIndex(([n]) => n === k); return i < 0 ? 99 : i; });
  const tot = { lineas: filas.length, skus: lista.length, qty: sum(lista, 'qty'), stock: sum(lista, 'stock'), cubre: sum(lista, 'cubre'), falta: sum(lista, 'falta'),
    costo: sum(lista, 'costo'), conStock: lista.filter((x) => x.stock > 0).length, ubicPlan: sum(lista, 'nPlan'), sinSolicitud: new Set(filas.filter((x) => !x.s).map((x) => x.sku)).size,
    sinOsr: modoOsr ? lista.filter((x) => !x.stock).length : 0 };
  return { carga: d.carga, archivo: b.archivo, hoja: b.hoja, cargado: b.cargado, nomSolicitado: b.nomSolicitado, tiendas: [...opc.values()].sort((a, z) => z.solicitado - a.solicitado || cmp(a.k, z.k)),
    cdsBase, lista, porEstado, porCd, porDepto, porAbc, porAntig, tot, modoOsr, vistaOsr, sale, cdUnico, fotoOsr: osr ? osr.fecha : null };
}

// tramos de días desde el último almacenamiento
const TRAMOS_ALM = [['0-30 días', 30], ['31-90 días', 90], ['91-180 días', 180], ['181-365 días', 365], ['Más de 1 año', Infinity]];

/** Clase ABC/XYZ por SKU: la del CD elegido (o la consolidada si el SKU no está ahí). Sin clasificación devuelve siempre null. */
async function clasesAbc(cd) {
  let g;
  try { g = (await clasificacionActual()).grupos; } catch { return () => null; }
  const mapa = (l, ambito) => new Map((l || []).map((x) => [skuKey(x.sku), { abc: x.abc, xyz: x.xyz, matriz: x.matriz, rot: x.rot, ambito }]));
  const delCd = cd ? mapa(g.get(cd), cd) : new Map(), todos = mapa(g.get(TODOS), 'Consolidada');
  return (sku) => delCd.get(sku) || todos.get(sku) || null;
}

/** Última foto de KiSoft: por SKU la fecha de almacenamiento más reciente y la más antigua, totes, compartimentos y unidades. */
async function fotoOsr() {
  const { rows } = await q(`SELECT sku, max(f_almac)::text AS ult, min(f_almac)::text AS prim, count(DISTINCT load_unit)::int AS totes, count(*)::int AS comp, sum(qty)::float8 AS qty,
      max(fecha)::text AS fecha FROM gestion.osr_slots WHERE fecha = (SELECT max(fecha) FROM gestion.osr_slots) AND sku IS NOT NULL GROUP BY sku`);
  return { fecha: rows[0]?.fecha || null, porSku: new Map(rows.map((x) => [skuKey(x.sku), x])) };
}

/** Resultado para la vista: totales, por estado, CD y depto, y los primeros 500 SKU (filtro por estado o texto). */
export async function simTraspaso(p = {}) {
  const r = await calcular(p);
  if (!r) return { sinBase: true };
  const bq = up(p.buscar || '');
 const sel = r.lista.filter((x) => (!r.sale || x.toma[r.sale]) && (!r.modoOsr || x.stock > 0) && (!p.estado || x.estado === p.estado) && (!p.matriz || (x.matriz || 'Sin clase') === p.matriz) && (!p.antig || x.tramoAlm === p.antig) && (!bq || x.sku.includes(bq) || up(x.desc).includes(bq)));
  sel.sort((a, z) => z.falta - a.falta || z.qty - a.qty || cmp(a.sku, z.sku));
  const { lista, ...resto } = r;
  return { ...resto, filtrados: sel.length, detalle: sel.slice(0, 500).map((x) => ({ ...x, plan: x.plan.slice(0, 12) })) };
}

// ---------------------------------------------------------------------------------------------
// Excel: Resumen para leer (conclusión, indicadores, de dónde sale, estados, deptos y SKU con faltante),
// Por SKU y Plan de extracción por ubicación, con los mismos filtros de la vista.
// ---------------------------------------------------------------------------------------------
const AZUL = '1F3A5F', GRIS = 'F2F4F7', BORDE = 'D0D5DD', TENUE = '475467';
const NIVEL = { good: ['D1FADF', '027A48'], warn: ['FEF0C7', 'B54708'], bad: ['FEE4E2', 'B42318'] };
const COLOR_ESTADO = { [ESTADOS.TODO]: '027A48', [ESTADOS.PARCIAL]: 'B54708', [ESTADOS.SIN]: 'B42318' };
const F_N = '#,##0', F_P = '0.0%', F_M = '"$"#,##0';
const relleno = (c) => ({ type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${c}` } });

function encabezado(row, n) {
  for (let i = 1; i <= n; i++) {
    const c = row.getCell(i);
    c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = relleno(AZUL);
    c.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
  }
  row.height = 30;
}
/** Tabla desde la fila dada: cols = [[título, campo o función, formato, color de texto (fn opcional)]]. Devuelve la última fila usada. */
function tabla(ws, fila, cols, filas, total) {
  const enc = ws.getRow(fila);
  cols.forEach(([t], i) => { enc.getCell(i + 1).value = t; });
  encabezado(enc, cols.length);
  filas.forEach((f, j) => {
    const row = ws.getRow(fila + 1 + j);
    cols.forEach(([, k, fmt, color], i) => {
      const c = row.getCell(i + 1), v = typeof k === 'function' ? k(f) : f[k];
      c.value = v === null || v === undefined || (typeof v === 'number' && !Number.isFinite(v)) ? null : v;
      if (fmt) c.numFmt = fmt;
      const col = typeof color === 'function' ? color(f) : color;
      if (col) c.font = { bold: true, color: { argb: `FF${col}` } };
      if (j % 2) c.fill = relleno(GRIS);
      c.border = { bottom: { style: 'hair', color: { argb: `FF${BORDE}` } } };
    });
  });
  let fin = fila + filas.length;
  if (total) {
    fin++;
    const row = ws.getRow(fin);
    cols.forEach(([, k, fmt], i) => {
      const c = row.getCell(i + 1);
      if (i === 0) c.value = 'Total';
      else if (total[k] !== undefined) { c.value = total[k]; c.numFmt = fmt || F_N; }
      c.font = { bold: true }; c.border = { top: { style: 'thin', color: { argb: 'FF000000' } } };
    });
  }
  return fin;
}
function seccion(ws, fila, titulo, nota) {
  const c = ws.getCell(fila, 1); c.value = titulo; c.font = { bold: true, size: 12, color: { argb: `FF${AZUL}` } };
  if (nota) { ws.mergeCells(fila + 1, 1, fila + 1, 8); const n = ws.getCell(fila + 1, 1); n.value = nota; n.font = { italic: true, size: 9.5, color: { argb: `FF${TENUE}` } }; return fila + 2; }
  return fila + 1;
}
/** Hoja de detalle: encabezado fijo, filtros y anchos. cols = [[título, ancho, formato]] */
function hojaDetalle(wb, nombre, titulo, cols, filas) {
  const ws = wb.addWorksheet(nombre, { views: [{ state: 'frozen', ySplit: 3, showGridLines: false }] });
  ws.getCell('A1').value = titulo; ws.getCell('A1').font = { bold: true, size: 13, color: { argb: `FF${AZUL}` } };
  const enc = ws.getRow(3);
  cols.forEach(([t, w], i) => { enc.getCell(i + 1).value = t; ws.getColumn(i + 1).width = w; });
  encabezado(enc, cols.length);
  filas.forEach((f, j) => {
    const row = ws.getRow(4 + j);
    f.forEach((v, i) => { const c = row.getCell(i + 1); c.value = v === '' ? null : v; if (v instanceof Date) c.numFmt = 'dd-mm-yyyy'; else if (cols[i][2]) c.numFmt = cols[i][2]; });
  });
  ws.autoFilter = { from: { row: 3, column: 1 }, to: { row: 3, column: cols.length } };
  return ws;
}

export async function archivoSimTraspaso(p = {}) {
  const r = await calcular(p);
  if (!r) throw err('Carga primero la Base de traspasos en Datos.');
  const fecha = r.carga.fecha instanceof Date ? r.carga.fecha.toISOString().slice(0, 10) : String(r.carga.fecha).slice(0, 10);
  const dmy = (iso) => (iso ? `${String(iso).slice(8, 10)}-${String(iso).slice(5, 7)}-${String(iso).slice(0, 4)}` : '');
  const orig = Array.isArray(p.tiendas) && p.tiendas.length ? p.tiendas.join(' | ') : 'Todos los orígenes';
  const cds = Array.isArray(p.cds) && p.cds.length ? p.cds.join(', ') : 'Todos los CD';
  const t = r.tot, cub = t.qty ? t.cubre / t.qty : 0;
  // mismos filtros de la tabla de la pantalla (estado, clase, antigüedad y búsqueda): se aplican a las hojas de detalle
  const bq = up(p.buscar || '');
  const filtroTabla = [p.estado && `Estado ${p.estado}`, p.matriz && `Clase ${p.matriz}`, p.antig && `Antigüedad ${p.antig}`, bq && `Búsqueda «${p.buscar}»`].filter(Boolean).join(' · ');
  const L = filtroTabla ? r.lista.filter((x) => (!r.modoOsr || x.stock > 0) && (!p.estado || x.estado === p.estado) && (!p.matriz || (x.matriz || 'Sin clase') === p.matriz)
    && (!p.antig || x.tramoAlm === p.antig) && (!bq || x.sku.includes(bq) || up(x.desc).includes(bq))) : r.lista;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Centro de Control'; wb.created = new Date();

  // ---- Resumen
  const R = wb.addWorksheet('Resumen', { views: [{ showGridLines: false }] });
  [26, 14, 14, 14, 14, 14, 30, 14].forEach((w, i) => { R.getColumn(i + 1).width = w; });
  R.getCell('A1').value = 'Simulación de traspaso · Base de traspasos vs Base de stock'; R.getCell('A1').font = { bold: true, size: 16, color: { argb: `FF${AZUL}` } };
  R.mergeCells(2, 1, 2, 8);
  R.getCell('A2').value = `Base de traspasos ${r.archivo} (hoja ${r.hoja}, cargada el ${dmy(r.cargado)}) · Base de stock del ${dmy(fecha)} · generado el ${dmy(hoyIso())}`;
  R.getCell('A2').font = { size: 10, color: { argb: `FF${TENUE}` } };
  // filtros aplicados
  let f = 4;
  for (const [k, v] of [['Origen (Tienda · Tda)', orig], ['CD de donde sale', cds], ...(filtroTabla ? [['Filtros de la tabla', `${filtroTabla} (hojas «Por SKU», plan y sin stock)`]] : []), ...(r.sale ? [['Vista', `Solo los SKU que en el plan salen de ${r.sale} (hoja «Por SKU» y tablas por clase y antigüedad)`]] : []), ['Cantidad solicitada', `Columna V «${r.nomSolicitado}»`]]) {
    R.getCell(f, 1).value = k; R.getCell(f, 1).font = { bold: true, color: { argb: `FF${TENUE}` } };
    R.mergeCells(f, 2, f, 8); R.getCell(f, 2).value = v; f++;
  }
  // conclusión
  f++;
  const nivel = !t.skus ? 'warn' : cub >= 0.98 ? 'good' : cub >= 0.85 ? 'warn' : 'bad';
  const [fondo, tinta] = NIVEL[nivel];
  const sinStock = r.porEstado.find((e) => e.estado === ESTADOS.SIN), parcial = r.porEstado.find((e) => e.estado === ESTADOS.PARCIAL);
  const cdTop = r.porCd[0];
  const texto = !t.skus ? `El origen elegido no tiene cantidad solicitada en la columna V (${r.nomSolicitado}).`
    : `La Base de stock cubre ${(cub * 100).toFixed(cub < 1 && cub >= 0.995 ? 2 : 1).replace('.', ',')}% de lo solicitado: ${N(t.cubre)} de ${N(t.qty)} unidades en ${N(t.skus)} SKU.`
      + (t.falta ? ` Faltan ${N(t.falta)} u.: ${N(sinStock?.skus || 0)} SKU sin stock y ${N(parcial?.skus || 0)} cubiertos en parte.` : ' No falta nada.')
      + (cdTop ? ` Para extraerlo hay que visitar ${N(t.ubicPlan)} ubicaciones; la mayor parte sale de ${cdTop.cd} (${N(cdTop.unidades)} u., ${((cdTop.unidades / (t.cubre || 1)) * 100).toFixed(0)}%).` : '');
  R.mergeCells(f, 1, f + 2, 8);
  const cc = R.getCell(f, 1);
  cc.value = texto; cc.font = { bold: true, size: 12, color: { argb: `FF${tinta}` } }; cc.fill = relleno(fondo);
  cc.alignment = { wrapText: true, vertical: 'middle' }; cc.border = { left: { style: 'thick', color: { argb: `FF${tinta}` } } };
  f += 4;
  // indicadores
  f = seccion(R, f, 'Indicadores');
  const ind = [
    ['SKU solicitados', t.skus, F_N, `${N(t.conStock)} con stock en la Base · ${N(t.skus - t.conStock)} sin stock`],
    ['Unidades solicitadas', t.qty, F_N, `Columna V «${r.nomSolicitado}»`],
    ['Unidades que cubre la Base', t.cubre, F_N, 'Lo que se puede extraer hoy'],
    ['% cubierto', cub, cub < 1 && cub >= 0.995 ? '0.00%' : F_P, 'Cubre / solicitado'],
    ['Faltante', t.falta, F_N, 'Unidades solicitadas sin stock en la Base'],
    ['Ubicaciones a visitar', t.ubicPlan, F_N, 'Plan de extracción: primero las ubicaciones con más unidades'],
    ['Costo solicitado', Math.round(t.costo), F_M, 'Solicitado × costo unitario (Stock costo hoy / Stock unid. hoy)'],
  ];
  ind.forEach(([k, v, fmt, nota], j) => {
    const row = R.getRow(f + j);
    row.getCell(1).value = k; row.getCell(1).font = { bold: true };
    const c = row.getCell(2); c.value = v; c.numFmt = fmt; c.alignment = { horizontal: 'right' };
    c.font = { bold: true, size: 12, color: { argb: `FF${k === 'Faltante' && v ? NIVEL.bad[1] : k === '% cubierto' ? tinta : AZUL}` } };
    R.mergeCells(f + j, 3, f + j, 8); row.getCell(3).value = nota; row.getCell(3).font = { color: { argb: `FF${TENUE}` } };
    if (j % 2) for (let k2 = 1; k2 <= 8; k2++) row.getCell(k2).fill = relleno(GRIS);
  });
  f += ind.length + 1;
  // de qué CD sale
  if (r.porCd.length) {
    f = seccion(R, f, 'De qué CD sale lo que se cubre', 'Según el plan de extracción. Pisos: las unidades que salen de cada piso.');
    f = tabla(R, f, [['CD', 'cd'], ['SKU', 'skus', F_N], ['Unidades', 'unidades', F_N], ['% de lo cubierto', (x) => (t.cubre ? x.unidades / t.cubre : 0), F_P], ['Ubicaciones', 'ubicaciones', F_N],
      ['Und. por ubicación', (x) => (x.ubicaciones ? Math.round((x.unidades / x.ubicaciones) * 10) / 10 : 0), '#,##0.0'], ['Pisos', (x) => x.pisos.slice(0, 4).map((q2) => `${q2.piso} ${N(q2.u)}`).join(' · ')]],
    r.porCd, { unidades: t.cubre, ubicaciones: t.ubicPlan }) + 2;
  }
  // estado
  f = seccion(R, f, 'Cobertura por SKU');
  f = tabla(R, f, [['Estado', 'estado', null, (x) => COLOR_ESTADO[x.estado]], ['SKU', 'skus', F_N], ['Solicitado', 'qty', F_N], ['Cubre', 'cubre', F_N], ['Falta', 'falta', F_N], ['% cubierto', (x) => (x.qty ? x.cubre / x.qty : 0), F_P]],
    r.porEstado.filter((e) => e.skus), { skus: t.skus, qty: t.qty, cubre: t.cubre, falta: t.falta }) + 2;
  // SKU con faltante
  const falt = r.lista.filter((x) => x.falta > 0).sort((a, z) => z.falta - a.falta).slice(0, 20);
  if (falt.length) {
    f = seccion(R, f, `SKU con faltante${falt.length === 20 ? ' (los 20 mayores)' : ''}`, 'El detalle completo está en la hoja «Por SKU».');
    f = tabla(R, f, [['SKU', 'sku'], ['Descripción', 'desc'], ['Solicitado', 'qty', F_N], ['Stock Base', 'stock', F_N], ['Falta', 'falta', F_N, NIVEL.bad[1]], ['Depto', 'depto']], falt) + 2;
  }
  // clase ABC-XYZ y antigüedad del último almacenamiento
  f = seccion(R, f, `Por clase ABC-XYZ${r.sale ? ` de los SKU que salen de ${r.sale}` : ''}${r.cdUnico || r.sale ? ` (clasificación de ${r.cdUnico || r.sale})` : ' (clasificación consolidada)'}`, 'Clasificación vigente de Sloting, ABC / XYZ. A = más venta; X = venta más estable.');
  f = tabla(R, f, [['ABC-XYZ', 'k'], ['SKU', 'skus', F_N], ['Solicitado', 'qty', F_N], ['Cubre', 'cubre', F_N], ['Falta', 'falta', F_N, (x) => (x.falta ? NIVEL.bad[1] : null)], ['% de lo solicitado', (x) => (t.qty ? x.qty / t.qty : 0), F_P]],
    r.porAbc, { skus: t.skus, qty: t.qty, cubre: t.cubre, falta: t.falta }) + 2;
  f = seccion(R, f, 'Antigüedad del último almacenamiento', r.vistaOsr ? `Fecha de almacenamiento más reciente del SKU en el OSR (KiSoft, foto del ${dmy(r.fotoOsr)}).` : 'Días desde el último almacenamiento del SKU según la Base de stock.');
  f = tabla(R, f, [['Desde el último almacenamiento', 'k'], ['SKU', 'skus', F_N], ['Solicitado', 'qty', F_N], ['Cubre', 'cubre', F_N], ['Falta', 'falta', F_N, (x) => (x.falta ? NIVEL.bad[1] : null)], ['% de lo solicitado', (x) => (t.qty ? x.qty / t.qty : 0), F_P]],
    r.porAntig, { skus: t.skus, qty: t.qty, cubre: t.cubre, falta: t.falta }) + 2;
  // deptos
  if (r.porDepto.length) {
    const top = r.porDepto.slice(0, 15);
    f = seccion(R, f, `Por depto${r.porDepto.length > 15 ? ' (los 15 con más unidades)' : ''}`);
    tabla(R, f, [['Depto', 'k'], ['SKU', 'skus', F_N], ['Solicitado', 'qty', F_N], ['Cubre', 'cubre', F_N], ['Falta', 'falta', F_N, (x) => (x.falta ? NIVEL.bad[1] : null)], ['% cubierto', (x) => (x.qty ? x.cubre / x.qty : 0), F_P]], top);
  }
  R.pageSetup = { orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0 };

  // ---- Por SKU
  hojaDetalle(wb, 'Por SKU', 'Cobertura por SKU (mayor faltante primero)', [
    ['SKU', 13], ['Descripción', 34], ['Depto', 22], ['Temporada', 13], ['Marca', 13], ['Origen (Tienda · Tda)', 28], [`Solicitado (${r.nomSolicitado})`, 12, F_N], ['Stock unid. hoy (tienda)', 12, F_N],
    ...r.cdsBase.map((cd) => [`Stock ${cd}`, 10, F_N]), ['Stock Base', 11, F_N], ['Cubre', 10, F_N], ['Falta', 10, F_N], ['Sobra en la Base', 11, F_N], ['Estado', 20],
    ['Ubicaciones a visitar', 11, F_N], ['Ubicaciones con stock', 11, F_N], ['Costo solicitado', 13, F_M], ['Antigüedad', 10, F_N], ['Rango', 10], ['Estado (base)', 10], ['Propuesta remate', 11], ['Revisión', 10], ['Marca TOP/NO ENVIAR', 12],
    [`ABC${r.cdUnico || r.sale ? ` (${r.cdUnico || r.sale})` : ''}`, 8], ['XYZ', 8], ['ABC-XYZ', 9], ['Ámbito de la clase', 13], ['Último almacenamiento', 13], ['Días desde el último almac.', 11, F_N], ['Fuente de la fecha', 10],
    ...(r.sale ? [[`Sale de ${r.sale} (u.)`, 11, F_N]] : []), ...(r.vistaOsr ? [['Totes OSR', 9, F_N], ['Compartimentos OSR', 11, F_N], ['Unidades OSR (KiSoft)', 11, F_N], ['Almacenamiento más antiguo OSR', 13]] : [])],
  L.filter((x) => !r.sale || x.toma[r.sale]).sort((a, z) => z.falta - a.falta || z.qty - a.qty).map((x) => [x.sku, x.desc, x.depto, x.temporada, x.marca, x.origenes.join(' | '), x.qty, x.stockTienda, ...r.cdsBase.map((cd) => x.unidades[cd] || 0),
    x.stock, x.cubre, x.falta, x.sobra, x.estado, x.nPlan, x.nUbic, Math.round(x.costo), x.antig, x.rango, x.estadoBase, x.propuesta, x.revision, x.top,
    x.abc, x.xyz, x.matriz, x.ambitoAbc, x.ultAlm ? new Date(`${x.ultAlm}T12:00:00Z`) : '', x.diasAlm ?? '', x.fuenteAlm,
    ...(r.sale ? [x.toma[r.sale] || 0] : []), ...(r.vistaOsr ? [x.totesOsr, x.compOsr, x.qtyOsr, x.primAlm ? new Date(`${x.primAlm}T12:00:00Z`) : ''] : [])]));
  // ---- Plan de extracción
  hojaDetalle(wb, 'Plan de extracción', 'Plan de extracción por ubicación (ordenado por CD, piso y ubicación para el recorrido)', [
    ['CD', 10], ['Piso', 10], ['Zona pasillo', 12], ['Ubicación', 18], ['SKU', 13], ['Descripción', 34], ['Tomar', 9, F_N], ['Unidades en la ubicación', 12, F_N], ['Solicitado del SKU', 11, F_N]],
  L.flatMap((x) => x.plan.map((u) => ({ ...u, sku: x.sku, desc: x.desc, sol: x.qty })))
    .sort((a, z) => cmp(a.cd, z.cd) || cmp(a.piso, z.piso) || cmp(a.zp, z.zp) || cmp(a.ubic, z.ubic))
    .map((u) => [u.cd, u.piso, u.zp, u.ubic, u.sku, u.desc, u.tomar, u.qty, u.sol]));
  const sinPlan = L.filter((x) => !x.plan.length);
  if (sinPlan.length) hojaDetalle(wb, 'Sin stock', 'SKU solicitados sin stock en la Base', [['SKU', 13], ['Descripción', 34], ['Depto', 22], ['Solicitado', 11, F_N], ['Origen (Tienda · Tda)', 28]],
    sinPlan.map((x) => [x.sku, x.desc, x.depto, x.qty, x.origenes.join(' | ')]));

  return { buffer: Buffer.from(await wb.xlsx.writeBuffer()), nombre: `Sim_Traspaso_${fecha}.xlsx` };
}
