// Totes vacíos del OSR (Sloting → Evolución OSR). Archivo de KiSoft con una fila por tote vacío: Load unit number, Stock
// location type, Size, Owner, Container flow type, Preferred zone, Zone, Owner, Load carriers e IS_TRAY_EMPTY. Se guarda una foto por
// día (la fecha que se elige al cargar): volver a cargar la misma fecha la reemplaza.
// Con las fotos se ve, día a día: cuántos totes vacíos hay, cuántos se usaron (estaban vacíos en la foto anterior y ya no)
// y cuántos quedaron vacíos de nuevo, cuántos días lleva vacío cada tote y qué parte de la capacidad del OSR ocupan.
// Colchón: los vacíos que conviene tener para el ingreso = consumo diario promedio × días de colchón. Lo que pasa de ahí son
// posiciones del OSR ocupadas sin stock: se pueden liberar (primero los que llevan más días vacíos).
import XLSX from 'xlsx';
import { q, tx } from '../db.js';
import { buscarCol } from '../engine/base.js';
import { txt, hoyIso } from '../engine/util.js';
import { capacidadOsr } from './totesOsr.js';
import ExcelJS from 'exceljs';
import { agregarGraficos } from '../../lib/xlsxGraficos.js';

const err = (m) => Object.assign(new Error(m), { status: 400 });
const LIM = 500;
const DIA_MS = 86400000;
const COLS = {
  lu: 'LOAD UNIT NUMBER|LOAD UNIT NUM|LOAD_UNIT_NUMBER|LOAD UNIT|LOAD_UNIT|LOADUNIT|LOAD UNIT NO',
  tipo: 'STOCK LOCATION TYPE|STOCK_LOCATION_TYPE|STOCK LOCATION|TIPO UBICACION',
  tam: 'SIZE|TAMANO', owner: 'OWNER', flujo: 'CONTAINER FLOW TYPE|CONTAINER_FLOW_TYPE|CONTAINER FLOW|CONTAINER_FLOW', zpref: 'PREFERRED ZONE|PREFERRED_ZONE',
  zona: 'ZONE|ZONA', carriers: 'LOAD CARRIERS|LOAD_CARRIERS', vacio: 'IS_TRAY_EMPTY|IS TRAY EMPTY|TRAY EMPTY|VACIO',
};
const SI = new Set(['TRUE', 'VERDADERO', '1', 'Y', 'YES', 'S', 'SI', 'X', '-1']);
const NO = new Set(['FALSE', 'FALSO', '0', 'N', 'NO']);
const vacioDe = (v) => { if (v === true) return true; if (v === false) return false; const t = txt(v).toUpperCase(); return SI.has(t) ? true : NO.has(t) ? false : null; };
// Stock location type: 111 Full, 121 Half, 141 Quarter (los mismos tipos de la foto de KiSoft por compartimento); otro valor
// queda tal cual. Size se muestra tal cual viene.
const TIPO = { 111: 'Full', 121: 'Half', 141: 'Quarter' };
export const nomTipo = (t) => { const g = txt(t).match(/^\D*(\d+)\D*$/); return g && TIPO[g[1]] ? `${TIPO[g[1]]} (${g[1]})` : txt(t) || '(sin tipo)'; };
const nomSize = (t) => txt(t) || '(sin size)';
const fechaTxt = (s) => {
  const t = txt(s);
  let g = t.match(/(20\d{2})[_\-./]?(\d{2})[_\-./]?(\d{2})/);
  if (g) return `${g[1]}-${g[2]}-${g[3]}`;
  g = t.match(/(\d{2})[_\-./](\d{2})[_\-./](20\d{2})/);
  return g ? `${g[3]}-${g[2]}-${g[1]}` : null;
};
const valida = (iso) => (iso && /^\d{4}-\d{2}-\d{2}$/.test(iso) && !Number.isNaN(Date.parse(iso + 'T00:00:00Z')) ? iso : null);
const diasEntre = (a, b) => Math.round((Date.parse(b + 'T12:00:00Z') - Date.parse(a + 'T12:00:00Z')) / DIA_MS);
const luKey = (v) => txt(v).replace(/^0+(?=\d)/, '');

// ---------------------------------------------------------------------------------------------
// Carga (una foto por día)
// ---------------------------------------------------------------------------------------------
export async function cargarVaciosOsr(buffer, archivo, fechaPedida) {
  const wb = XLSX.read(buffer, { type: 'buffer', dense: true });
  let m = null, f = -1, c = null, hoja = '';
  for (const n of wb.SheetNames) {
    m = XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: true, defval: '' });
    for (let i = 0; i < Math.min(15, m.length); i++) {
      const col = Object.fromEntries(Object.entries(COLS).map(([k, a]) => [k, buscarCol(m[i], a)]));
      if (col.lu >= 0 && (col.tipo >= 0 || col.vacio >= 0)) { f = i; c = col; break; }
    }
    if (f >= 0) { hoja = n; break; }
  }
  if (f < 0) throw err('No reconocí los encabezados: el archivo debe traer Load unit number y Stock location type o IS_TRAY_EMPTY (Size, Owner, Container flow type, Preferred zone, Zone y Load carriers son opcionales).');
  const v = (r, k) => (c[k] >= 0 ? r[c[k]] : '');
  const filas = new Map();
  let repetidas = 0;
  for (const r of m.slice(f + 1)) {
    const lu = txt(v(r, 'lu')), k = luKey(lu);
    if (!k) continue;
    if (filas.has(k)) { repetidas++; continue; }
    filas.set(k, { lu, tipo: txt(v(r, 'tipo')), tam: txt(v(r, 'tam')), owner: txt(v(r, 'owner')), flujo: txt(v(r, 'flujo')),
      zpref: txt(v(r, 'zpref')), zona: txt(v(r, 'zona')), carriers: txt(v(r, 'carriers')), vacio: c.vacio >= 0 ? vacioDe(v(r, 'vacio')) : null });
  }
  if (!filas.size) throw err('El archivo no trae filas con Load unit number.');
  const l = [...filas.values()];
  const fecha = valida(fechaPedida) || valida(fechaTxt(archivo)) || hoyIso();
  const { rows: prev } = await q('SELECT archivo FROM osr_vacios_carga WHERE fecha = $1', [fecha]);
  await tx(async (cn) => {
    await cn.query('DELETE FROM osr_vacios WHERE fecha = $1', [fecha]);
    for (let i = 0; i < l.length; i += 5000) {
      const b = l.slice(i, i + 5000);
      const col = (k) => b.map((x) => x[k]);
      await cn.query(`INSERT INTO osr_vacios (fecha, load_unit, tipo_ubic, tamano, owner, flujo, zona_pref, zona, carriers, vacio)
        SELECT $1::date, * FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::text[], $10::boolean[])`,
      [fecha, col('lu'), col('tipo'), col('tam'), col('owner'), col('flujo'), col('zpref'), col('zona'), col('carriers'), col('vacio')]);
    }
    await cn.query(`INSERT INTO osr_vacios_carga (fecha, archivo, cargado, filas) VALUES ($1, $2, now(), $3)
      ON CONFLICT (fecha) DO UPDATE SET archivo = EXCLUDED.archivo, cargado = now(), filas = EXCLUDED.filas`, [fecha, archivo, l.length]);
  });
  const vacios = l.filter((x) => x.vacio !== false).length;
  const porTam = new Map();
  for (const x of l) if (x.vacio !== false) porTam.set(nomTipo(x.tipo), (porTam.get(nomTipo(x.tipo)) || 0) + 1);
  return { archivo, hoja, fecha, origen: valida(fechaPedida) ? 'elegida' : 'otra', reemplazo: prev[0]?.archivo || null, filas: l.length, vacios,
    noVacios: l.length - vacios, sinMarca: c.vacio >= 0 ? l.filter((x) => x.vacio === null).length : null, repetidas,
    porTipo: [...porTam.entries()].map(([tipo, n]) => ({ tipo, n })).sort((a, b) => b.n - a.n) };
}

export async function borrarVaciosOsr(fecha) {
  if (fecha) { await q('DELETE FROM osr_vacios WHERE fecha = $1', [fecha]); await q('DELETE FROM osr_vacios_carga WHERE fecha = $1', [fecha]); } else {
    await q('DELETE FROM osr_vacios'); await q('DELETE FROM osr_vacios_carga');
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------
// Evolución de los totes vacíos y seguimiento del recall
// Arrastre = totes vacíos de una foto que siguen vacíos en la foto siguiente: si el recall de vacíos se hace, el arrastre
// es bajo (los vacíos salen del OSR o se usan); si no, los vacíos se acumulan día a día.
// El archivo trae dos flujos: goods-to-man (vacíos guardados en el OSR, a los que aplica el recall) y dispatch (totes del
// flujo de despacho, que rotan solos). Por defecto se analiza goods-to-man; el arrastre por flujo se muestra aparte.
// ---------------------------------------------------------------------------------------------
const contar = (l, f) => { const m = new Map(); for (const x of l) { const k = f(x); m.set(k, (m.get(k) || 0) + 1); } return [...m.entries()].map(([k, n]) => ({ k, n })).sort((a, b) => b.n - a.n); };
const TRAMOS = [['1', '1 día (vacío nuevo)', 1], ['2-3', '2 a 3 días', 3], ['4-7', '4 a 7 días', 7], ['8-14', '8 a 14 días', 14], ['15+', '15 días o más', Infinity]];
const FLUJO_RECALL = 'goods-to-man';
const TODOS = 'TODOS';
const nomFlujo = (f) => txt(f) || '(sin flujo)';
const horario = (archivo) => { const g = txt(archivo).toUpperCase().match(/(AM|PM)(?=\.[A-Z0-9]+$|$)/); return g ? g[1] : ''; };
const fmtN = (v, d = 0) => (Number(v) || 0).toLocaleString('es-CL', { maximumFractionDigits: d, minimumFractionDigits: d });
const fmtP = (v) => `${fmtN((v || 0) * 100, 1)}%`;
const dm = (iso) => (iso ? `${iso.slice(8, 10)}-${iso.slice(5, 7)}` : '');
const dmy = (iso) => (iso ? `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}` : '');

/** Evolución para la vista (el detalle de totes viene recortado; el Excel trae todos). */
export async function vaciosOsr(params = {}) {
  const r = await calcular(params);
  if (!r.cargada) return r;
  return { ...r, detalle: r.detalle.slice(0, LIM) };
}

async function calcular(params = {}) {
  const { rows: cargas } = await q('SELECT fecha::text AS fecha, archivo, cargado, filas FROM osr_vacios_carga ORDER BY fecha');
  if (!cargas.length) return { cargada: false };
  const fechas = cargas.map((x) => x.fecha);
  const archDe = new Map(cargas.map((x) => [x.fecha, x.archivo]));
  const fecha = fechas.includes(params.fecha) ? params.fecha : fechas[fechas.length - 1];
  let colchon = Number(params.colchon);
  if (!(colchon >= 0)) colchon = 2;

  // vacíos por foto (IS_TRAY_EMPTY falso no cuenta; sin la columna, todas las filas son vacíos)
  const { rows: V } = await q(`SELECT fecha::text AS fecha, load_unit AS lu, tipo_ubic, tamano, owner, flujo, zona_pref, zona, carriers
    FROM osr_vacios WHERE vacio IS NOT FALSE AND fecha <= $1 ORDER BY fecha`, [fecha]);
  const { rows: NV } = await q('SELECT fecha::text AS fecha, count(*)::int AS n FROM osr_vacios WHERE vacio IS FALSE GROUP BY 1');
  const nvM = new Map(NV.map((r) => [r.fecha, r.n]));
  const fs = fechas.filter((x) => x <= fecha);
  const todos = new Map(fs.map((x) => [x, new Map()]));
  for (const r of V) todos.get(r.fecha)?.set(luKey(r.lu), r);

  // flujos de la foto elegida y el que se analiza (por defecto goods-to-man, el de los vacíos guardados en el OSR)
  const flujos = contar([...todos.get(fecha).values()], (x) => nomFlujo(x.flujo)).map((x) => ({ flujo: x.k, n: x.n }));
  const hayFlujo = (f) => [...todos.values()].some((m) => [...m.values()].some((x) => nomFlujo(x.flujo) === f));
  const flujo = params.flujo === TODOS ? TODOS : params.flujo && hayFlujo(params.flujo) ? params.flujo : hayFlujo(FLUJO_RECALL) ? FLUJO_RECALL : TODOS;
  const porFecha = new Map(fs.map((f) => [f, flujo === TODOS ? todos.get(f) : new Map([...todos.get(f)].filter(([, x]) => nomFlujo(x.flujo) === flujo))]));

  // totes con stock el mismo día (foto de KiSoft por compartimento) y vacíos que KiSoft muestra con stock (dato a revisar)
  const { rows: S } = await q(`SELECT fecha::text AS fecha, count(DISTINCT load_unit)::int AS totes FROM osr_slots WHERE fecha = ANY($1::date[]) GROUP BY 1`, [fs]);
  const sM = new Map(S.map((r) => [r.fecha, r.totes]));
  const { rows: X } = await q(`SELECT v.fecha::text AS fecha, v.flujo, count(DISTINCT v.load_unit)::int AS n FROM osr_vacios v
    JOIN osr_slots s ON s.fecha = v.fecha AND regexp_replace(s.load_unit, '^0+(?=\\d)', '') = regexp_replace(v.load_unit, '^0+(?=\\d)', '') AND s.qty > 0
    WHERE v.vacio IS NOT FALSE AND v.fecha = ANY($1::date[]) GROUP BY 1, 2`, [fs]);
  const conStockDe = (f) => X.filter((r) => r.fecha === f && (flujo === TODOS || nomFlujo(r.flujo) === flujo)).reduce((a, r) => a + r.n, 0);

  const cap = await capacidadOsr({}).catch(() => ({ cargada: false }));
  const pos = cap.cargada ? cap.tot.positions : null;

  // serie diaria: vacíos, siguen vacíos desde la foto anterior (arrastre), salieron (estaban vacíos y ya no) y nuevos
  const serie = fs.map((f, i) => {
    const hoy = porFecha.get(f), ant = i ? porFecha.get(fs[i - 1]) : null;
    let nuevos = null, usados = null, siguen = null;
    if (ant) { siguen = 0; for (const k of ant.keys()) if (hoy.has(k)) siguen++; usados = ant.size - siguen; nuevos = hoy.size - siguen; }
    const dias = ant ? Math.max(1, diasEntre(fs[i - 1], f)) : null;
    const totesStock = sM.has(f) ? sM.get(f) : null;
    return { fecha: f, ant: i ? fs[i - 1] : null, archivo: archDe.get(f), horario: horario(archDe.get(f)), horarioAnt: i ? horario(archDe.get(fs[i - 1])) : '', vacios: hoy.size, vaciosAnt: ant ? ant.size : null,
      siguen, pctSiguen: ant && ant.size ? siguen / ant.size : null, nuevos, usados, dias, usadosDia: usados === null ? null : usados / dias,
      noVacios: nvM.get(f) || 0, totesStock, pctTotes: totesStock !== null && totesStock + hoy.size ? hoy.size / (totesStock + hoy.size) : null,
      pctPos: pos ? hoy.size / pos : null, conStock: conStockDe(f) };
  });
  const enRango = serie.filter((d) => (!params.desde || d.fecha >= params.desde) && (!params.hasta || d.fecha <= params.hasta));

  // arrastre de un día a otro por flujo (todos los flujos, para ver cuál rota y cuál se acumula)
  const arrastreFlujo = [];
  for (let i = 1; i < fs.length; i++) {
    const a = todos.get(fs[i - 1]), b = todos.get(fs[i]);
    if (params.desde && fs[i] < params.desde) continue;
    if (params.hasta && fs[i] > params.hasta) continue;
    const m = new Map();
    const de = (f) => { if (!m.has(f)) m.set(f, { a: fs[i - 1], b: fs[i], flujo: f, na: 0, siguen: 0, nb: 0, nuevos: 0 }); return m.get(f); };
    for (const [k, x] of a) { const g = de(nomFlujo(x.flujo)); g.na++; if (b.has(k)) g.siguen++; }
    for (const [k, x] of b) { const g = de(nomFlujo(x.flujo)); g.nb++; if (!a.has(k)) g.nuevos++; }
    for (const g of m.values()) arrastreFlujo.push({ ...g, salen: g.na - g.siguen, pct: g.na ? g.siguen / g.na : null });
  }

  // diagnóstico del recall en el rango (flujo analizado)
  const pares = enRango.filter((d) => d.siguen !== null);
  let diagnostico = null;
  if (pares.length) {
    const sumAnt = pares.reduce((a, d) => a + d.vaciosAnt, 0), sumSig = pares.reduce((a, d) => a + d.siguen, 0);
    const ini = pares[0].vaciosAnt, fin = pares[pares.length - 1].vacios;
    const dias = Math.max(1, diasEntre(pares[0].ant, pares[pares.length - 1].fecha));
    const arrastre = sumAnt ? sumSig / sumAnt : 0;
    const nivel = arrastre >= 0.9 ? 'bad' : arrastre >= 0.5 ? 'warn' : 'good';
    const estado = nivel === 'bad' ? 'No se está haciendo' : nivel === 'warn' ? 'Se hace en parte' : 'Se está haciendo';
    const salieron = sumAnt - sumSig;
    diagnostico = {
      nivel, estado, arrastre, salieron, ini, fin, acumulado: fin - ini, porDia: (fin - ini) / dias, desde: pares[0].ant, hasta: pares[pares.length - 1].fecha, dias, fotos: pares.length + 1,
      texto: `Recall de totes vacíos${flujo === TODOS ? '' : ` (${flujo})`}: ${estado.toLowerCase()}. Del ${dmy(pares[0].ant)} al ${dmy(pares[pares.length - 1].fecha)}, el ${fmtP(arrastre)} de los vacíos de un día siguieron vacíos al día siguiente; salieron ${fmtN(salieron)} y los vacíos pasaron de ${fmtN(ini)} a ${fmtN(fin)} (${fin - ini >= 0 ? '+' : '−'}${fmtN(Math.abs(fin - ini))}, ${fmtN(Math.abs((fin - ini) / dias))} por día).`,
      mixto: new Set(enRango.map((d) => d.horario).filter(Boolean)).size > 1,
    };
  }

  // racha de cada vacío de la foto elegida: desde qué foto está vacío sin interrupción
  const sel = porFecha.get(fecha);
  const idx = fs.indexOf(fecha);
  const detalle = [...sel.values()].map((r) => {
    let j = idx;
    while (j > 0 && porFecha.get(fs[j - 1]).has(luKey(r.lu))) j--;
    const desde = fs[j];
    return { lu: r.lu, tipo: nomTipo(r.tipo_ubic), tam: nomSize(r.tamano), owner: r.owner, flujo: nomFlujo(r.flujo), zonaPref: r.zona_pref, zona: r.zona, carriers: r.carriers,
      desde, fotos: idx - j + 1, dias: diasEntre(desde, fecha) + 1, desdePrimera: j === 0 && idx > 0 };
  }).sort((a, b) => b.dias - a.dias || a.lu.localeCompare(b.lu, 'es', { numeric: true }));
  const tramos = TRAMOS.map(([k, nom, hasta], i) => {
    const l = detalle.filter((x) => x.dias <= hasta && (i === 0 || x.dias > TRAMOS[i - 1][2]));
    return { k, nom, n: l.length };
  });

  // colchón para el ingreso: vacíos que se usan por día (los que dejan de estar vacíos) × días de colchón
  const conUso = enRango.filter((d) => d.usadosDia !== null && d.fecha <= fecha);
  const usoDia = conUso.length ? conUso.reduce((a, d) => a + d.usados, 0) / conUso.reduce((a, d) => a + d.dias, 0) : null;
  const recomendado = usoDia === null ? null : Math.ceil(usoDia * colchon);
  const exceso = recomendado === null ? null : Math.max(0, sel.size - recomendado);
  const liberables = exceso ? detalle.slice(0, exceso) : [];
  const impacto = cap.cargada ? {
    positions: cap.tot.positions, occupied: cap.tot.occupied, libre: cap.tot.libre, ocup: cap.tot.ocup, cargado: cap.cargado, archivo: cap.archivo,
    ocupSinExceso: exceso !== null && cap.tot.positions ? (cap.tot.occupied - exceso) / cap.tot.positions : null,
    ocupSinVacios: cap.tot.positions ? (cap.tot.occupied - sel.size) / cap.tot.positions : null,
  } : null;

  const dSel = serie.find((d) => d.fecha === fecha);
  return {
    cargada: true, fecha, fechas, archivo: archDe.get(fecha), cargado: cargas.find((x) => x.fecha === fecha).cargado, flujo, flujos, flujoRecall: FLUJO_RECALL,
    colchon, dia: dSel, serie: enRango, arrastreFlujo, diagnostico, tramos, usoDia, recomendado, exceso, liberadosDias: liberables.length ? liberables[liberables.length - 1].dias : null,
    impacto, porTipo: contar(detalle, (x) => x.tipo).map((x) => ({ tipo: x.k, n: x.n })), porTamano: contar(detalle, (x) => x.tam).map((x) => ({ tam: x.k, n: x.n })),
    porZona: contar(detalle, (x) => x.zona || x.zonaPref || '(sin zona)').map((x) => ({ zona: x.k, n: x.n })),
    detalle, total: detalle.length, fotos3: detalle.filter((x) => x.fotos >= 3).length, limite: LIM, primeraFoto: fs[0],
  };
}

// ---------------------------------------------------------------------------------------------
// Excel gerencial: Resumen (diagnóstico del recall, indicadores, arrastre día a día y gráficos), arrastre por flujo,
// detalle de totes vacíos y metodología.
// ---------------------------------------------------------------------------------------------
const AZUL = '1F3A5F', GRIS = 'F2F4F7', BORDE = 'D0D5DD';
const NIVEL = { bad: ['FEE4E2', 'B42318'], warn: ['FEF0C7', 'B54708'], good: ['D1FADF', '027A48'] };
const C_SIGUEN = 'DC2626', C_NUEVOS = 'F59E0B', C_SALEN = '059669', C_TRAMO = '2563EB';
const F_N = '#,##0', F_P = '0.0%', F_D = '#,##0.0';

function estiloEnc(row, n, color = AZUL) {
  for (let i = 1; i <= n; i++) {
    const c = row.getCell(i);
    c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${color}` } };
    c.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    c.border = { bottom: { style: 'thin', color: { argb: `FF${BORDE}` } } };
  }
  row.height = 32;
}
function tabla(ws, fila, cols, filas, { color, total } = {}) {
  const enc = ws.getRow(fila);
  cols.forEach(([t], i) => { enc.getCell(i + 1).value = t; });
  estiloEnc(enc, cols.length, color);
  filas.forEach((f, j) => {
    const row = ws.getRow(fila + 1 + j);
    cols.forEach(([, k, fmt, colorTxt], i) => {
      const c = row.getCell(i + 1), v = typeof k === 'function' ? k(f) : f[k];
      c.value = v === null || v === undefined || (typeof v === 'number' && !Number.isFinite(v)) ? null : v;
      if (fmt) c.numFmt = fmt;
      if (colorTxt) c.font = { bold: true, color: { argb: `FF${colorTxt}` } };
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
      else if (total[k] !== undefined) { c.value = total[k]; c.numFmt = fmt || F_N; }
      c.font = { bold: true };
      c.border = { top: { style: 'thin', color: { argb: 'FF000000' } } };
    });
  }
  return fin;
}
const seccion = (ws, fila, t) => { const c = ws.getCell(fila, 1); c.value = t; c.font = { bold: true, size: 12, color: { argb: `FF${AZUL}` } }; };

export async function archivoVaciosOsr(params = {}) {
  const r = await calcular(params);
  if (!r.cargada) throw err('No hay archivo de totes vacíos del OSR cargado.');
  const D = r.diagnostico, I = r.impacto, d = r.dia;
  const fl = r.flujo === TODOS ? 'todos los flujos' : `flujo ${r.flujo}`;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Centro de Control'; wb.created = new Date();
  const graficos = [];

  // ---- Resumen
  const R = wb.addWorksheet('Resumen', { views: [{ showGridLines: false }] });
  R.getCell('A1').value = 'Totes vacíos del OSR · seguimiento del recall'; R.getCell('A1').font = { bold: true, size: 16, color: { argb: `FF${AZUL}` } };
  R.mergeCells(2, 1, 2, 9);
  R.getCell('A2').value = `${r.serie.length} fotos de KiSoft, del ${dmy(r.serie[0]?.fecha)} al ${dmy(r.fecha)} · ${fl} · generado el ${dmy(hoyIso())}`;
  R.getCell('A2').font = { size: 10, color: { argb: 'FF475467' } };
  // diagnóstico
  R.mergeCells(4, 1, 6, 9);
  const cd = R.getCell('A4');
  const [fondo, tinta] = NIVEL[D?.nivel || 'warn'];
  cd.value = D ? D.texto : 'Se necesitan al menos dos fotos para medir si los vacíos de un día siguen vacíos al día siguiente.';
  cd.font = { bold: true, size: 12, color: { argb: `FF${tinta}` } };
  cd.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${fondo}` } };
  cd.alignment = { wrapText: true, vertical: 'middle' };
  cd.border = { left: { style: 'thick', color: { argb: `FF${tinta}` } } };
  R.getRow(4).height = 22; R.getRow(5).height = 22; R.getRow(6).height = 22;
  // indicadores
  seccion(R, 8, 'Indicadores');
  const viejos = r.fotos3;
  const ind = [
    ['Recall de totes vacíos', D ? D.estado : '—', null, D ? `Arrastre promedio del ${dmy(D.desde)} al ${dmy(D.hasta)}` : ''],
    ['Arrastre: vacíos que siguen vacíos al día siguiente', D ? D.arrastre : null, F_P, 'Si el recall se hace, este % baja (los vacíos salen del OSR o se usan).'],
    ['Totes vacíos salidos en el período (recall o uso)', D ? D.salieron : null, F_N, D ? `${D.fotos} fotos, ${D.dias} días` : ''],
    [`Totes vacíos al ${dmy(r.fecha)}`, d.vacios, F_N, D ? `Eran ${fmtN(D.ini)} el ${dmy(D.desde)}` : ''],
    ['Acumulación de vacíos por día', D ? D.porDia : null, F_D, D ? `${D.acumulado >= 0 ? '+' : '−'}${fmtN(Math.abs(D.acumulado))} totes en el período` : ''],
    ['Vacíos hace 3 fotos o más', viejos, F_N, `De los ${fmtN(d.vacios)} vacíos del ${dmy(r.fecha)}: vacíos sin interrupción en 3 fotos seguidas o más`],
    ['Posiciones del OSR ocupadas por vacíos', d.pctPos, F_P, I ? `${fmtN(d.vacios)} de ${fmtN(I.positions)} posiciones (capacidad cargada el ${dmy(I.cargado)})` : 'Sin archivo de capacidad del OSR'],
    ['Posiciones que se pueden liberar', r.exceso, F_N, r.recomendado !== null ? `Vacíos sobre el colchón de ${fmtN(r.recomendado)} (${fmtN(r.colchon, 1)} días × ${fmtN(r.usoDia, 1)} vacíos usados por día)` : ''],
    ['Ocupación del OSR: hoy → liberando esos vacíos', I ? I.ocup : null, F_P, I && I.ocupSinExceso !== null ? `Bajaría a ${fmtP(I.ocupSinExceso)}` : ''],
  ];
  const encI = R.getRow(9);
  ['Indicador', 'Valor', 'Detalle'].forEach((t, i) => { encI.getCell(i + 1).value = t; });
  estiloEnc(encI, 3); R.mergeCells(9, 3, 9, 9);
  ind.forEach(([t, v, fmt, n], j) => {
    const f = 10 + j, row = R.getRow(f);
    row.getCell(1).value = t; row.getCell(1).font = { bold: true };
    const c = row.getCell(2); c.value = v ?? null; if (fmt) c.numFmt = fmt;
    c.font = { bold: true, size: 12, color: { argb: `FF${j < 2 && D ? NIVEL[D.nivel][1] : AZUL}` } }; c.alignment = { horizontal: 'right' };
    R.mergeCells(f, 3, f, 9); row.getCell(3).value = n; row.getCell(3).font = { color: { argb: 'FF475467' } }; row.getCell(3).alignment = { wrapText: true, vertical: 'middle' };
    if (j % 2) for (let k = 1; k <= 9; k++) row.getCell(k).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${GRIS}` } };
    row.height = 20;
  });
  // arrastre día a día
  let f0 = 10 + ind.length + 1;
  seccion(R, f0, `Arrastre día a día · ${fl}`);
  const pares = r.serie.filter((x) => x.siguen !== null);
  const colsA = [['Hasta la foto del', (x) => `${dm(x.fecha)}${x.horario ? ` ${x.horario}` : ''}`], ['Desde la foto del', (x) => `${dm(x.ant)}${x.horarioAnt ? ` ${x.horarioAnt}` : ''}`], ['Vacíos al inicio', 'vaciosAnt', F_N], ['Siguen vacíos', 'siguen', F_N, C_SIGUEN],
    ['% arrastre', 'pctSiguen', F_P], ['Salieron (recall o uso)', 'usados', F_N, C_SALEN], ['Nuevos vacíos', 'nuevos', F_N, C_NUEVOS], ['Vacíos al final', 'vacios', F_N], ['% posiciones OSR', 'pctPos', F_P]];
  const sum = (k) => pares.reduce((a, x) => a + (x[k] || 0), 0);
  const fA = tabla(R, f0 + 1, colsA, pares, { total: { siguen: sum('siguen'), usados: sum('usados'), nuevos: sum('nuevos') } });
  [42, 16, 14, 14, 12, 16, 14, 14, 14].forEach((w, i) => { R.getColumn(i + 1).width = w; });
  if (pares.length) {
    graficos.push({ hoja: 'Resumen', titulo: `Totes vacíos por día: siguen vacíos desde el día anterior + nuevos vacíos · ${fl}`, apilado: true, etiquetas: true,
      cat: { col: 1, desde: f0 + 2, hasta: f0 + 1 + pares.length, valores: pares.map((x) => `${dm(x.fecha)}${x.horario ? ` ${x.horario}` : ''}`) },
      series: [{ nombre: 'Siguen vacíos', col: 4, color: C_SIGUEN, valores: pares.map((x) => x.siguen) }, { nombre: 'Nuevos vacíos', col: 7, color: C_NUEVOS, valores: pares.map((x) => x.nuevos) }],
      desde: { col: 10, fila: 7 }, hasta: { col: 19, fila: 27 } });
  }
  // antigüedad de los vacíos
  const fT = fA + 2;
  seccion(R, fT, `Cuánto llevan vacíos al ${dmy(r.fecha)}`);
  const colsT = [['Días vacío', 'nom'], ['Totes', 'n', F_N], ['%', (x) => (r.total ? x.n / r.total : null), F_P]];
  tabla(R, fT + 1, colsT, r.tramos, { total: { n: r.total } });
  graficos.push({ hoja: 'Resumen', titulo: `Antigüedad de los totes vacíos al ${dmy(r.fecha)} (totes)`, horizontal: true, etiquetas: true,
    cat: { col: 1, desde: fT + 2, hasta: fT + 1 + r.tramos.length, valores: r.tramos.map((x) => x.nom) },
    series: [{ nombre: 'Totes', col: 2, color: C_TRAMO, valores: r.tramos.map((x) => x.n) }],
    desde: { col: 10, fila: 28 }, hasta: { col: 19, fila: 44 } });
  if (D?.mixto) {
    const fm = fT + r.tramos.length + 4;
    R.mergeCells(fm, 1, fm, 9);
    R.getCell(fm, 1).value = 'Ojo: hay fotos de distinto horario (AM y PM). Entre una foto PM y una AM pasa medio día menos de operación, lo que puede subir el arrastre de ese tramo.';
    R.getCell(fm, 1).font = { italic: true, color: { argb: 'FFB54708' } }; R.getCell(fm, 1).alignment = { wrapText: true }; R.getRow(fm).height = 30;
  }

  // ---- Arrastre por flujo
  const A = wb.addWorksheet('Arrastre por flujo', { views: [{ state: 'frozen', ySplit: 4, showGridLines: false }] });
  A.getCell('A1').value = 'Arrastre de totes vacíos por flujo (Container flow type)'; A.getCell('A1').font = { bold: true, size: 14, color: { argb: `FF${AZUL}` } };
  A.mergeCells(2, 1, 2, 9);
  A.getCell('A2').value = 'goods-to-man = vacíos guardados en el OSR (a los que aplica el recall). dispatch = totes del flujo de despacho: rotan solos y no indican recall. Un arrastre cercano a 100% significa que los vacíos no salen.';
  A.getCell('A2').font = { size: 10, color: { argb: 'FF475467' } }; A.getCell('A2').alignment = { wrapText: true }; A.getRow(2).height = 30;
  const colsF = [['Desde', (x) => dmy(x.a)], ['Hasta', (x) => dmy(x.b)], ['Container flow type', 'flujo'], ['Vacíos al inicio', 'na', F_N], ['Siguen vacíos', 'siguen', F_N, C_SIGUEN], ['% arrastre', 'pct', F_P],
    ['Salieron', 'salen', F_N, C_SALEN], ['Nuevos vacíos', 'nuevos', F_N, C_NUEVOS], ['Vacíos al final', 'nb', F_N]];
  const fF = tabla(A, 4, colsF, r.arrastreFlujo);
  if (r.arrastreFlujo.length) A.autoFilter = { from: { row: 4, column: 1 }, to: { row: fF, column: colsF.length } };
  [12, 12, 20, 14, 14, 12, 12, 14, 14].forEach((w, i) => { A.getColumn(i + 1).width = w; });

  // ---- Detalle de totes vacíos
  const T = wb.addWorksheet('Totes vacíos', { views: [{ state: 'frozen', ySplit: 3, showGridLines: false }] });
  T.getCell('A1').value = `Totes vacíos al ${dmy(r.fecha)} · ${fl} · los que llevan más días primero`; T.getCell('A1').font = { bold: true, size: 14, color: { argb: `FF${AZUL}` } };
  T.getCell('A2').value = `${fmtN(r.total)} totes. «Liberar» marca los ${fmtN(r.exceso || 0)} vacíos sobre el colchón recomendado, empezando por los que llevan más días vacíos.`;
  T.getCell('A2').font = { size: 10, color: { argb: 'FF475467' } };
  const colsD = [['Prioridad', (x) => x.i, F_N], ['Load unit number', 'lu'], ['Stock location type', 'tipo'], ['Size', 'tam'], ['Owner', 'owner'], ['Container flow type', 'flujo'], ['Preferred zone', 'zonaPref'], ['Zone', 'zona'],
    ['Load carriers', 'carriers'], ['Vacío desde', (x) => `${dmy(x.desde)}${x.desdePrimera ? ' o antes' : ''}`], ['Días vacío', 'dias', F_N], ['Fotos seguidas vacío', 'fotos', F_N], ['Liberar', (x) => (r.exceso && x.i <= r.exceso ? 'Sí' : 'No')]];
  const fD = tabla(T, 3, colsD, r.detalle.map((x, i) => ({ ...x, i: i + 1 })));
  if (r.detalle.length) T.autoFilter = { from: { row: 3, column: 1 }, to: { row: fD, column: colsD.length } };
  [10, 16, 18, 8, 9, 18, 14, 26, 12, 16, 10, 12, 9].forEach((w, i) => { T.getColumn(i + 1).width = w; });

  // ---- Metodología
  const M = wb.addWorksheet('Metodología', { views: [{ showGridLines: false }] });
  M.getCell('A1').value = 'Cómo se calcula'; M.getCell('A1').font = { bold: true, size: 14, color: { argb: `FF${AZUL}` } };
  const met = [
    ['Fuente', `Archivo de totes vacíos de KiSoft (Load unit number, Stock location type, Size, Owner, Container flow type, Preferred zone, Zone, Load carriers, IS_TRAY_EMPTY), una foto por día cargada en Datos. Fotos: ${r.serie.map((x) => `${dm(x.fecha)} (${x.archivo})`).join(', ')}.`],
    ['Totes vacíos', 'Filas del archivo con IS_TRAY_EMPTY verdadero (o sin la columna). Un tote se identifica por su Load unit number (sin ceros a la izquierda).'],
    ['Flujo analizado', `${fl}. goods-to-man son los vacíos guardados en el OSR, a los que aplica el recall; dispatch son totes del flujo de despacho que rotan solos. La hoja «Arrastre por flujo» trae los dos.`],
    ['Arrastre', 'Totes vacíos de una foto que siguen vacíos en la foto siguiente ÷ vacíos de la foto anterior. Recall: arrastre ≥ 90% = no se está haciendo; 50% a 90% = se hace en parte; < 50% = se está haciendo.'],
    ['Salieron', 'Vacíos de la foto anterior que ya no están vacíos en la siguiente: salieron del OSR por recall o se usaron para ingresar stock.'],
    ['Nuevos vacíos', 'Vacíos que no estaban vacíos en la foto anterior (totes que se vaciaron).'],
    ['Días vacío', 'Desde la primera foto seguida en que el tote aparece vacío hasta la foto elegida. Los vacíos desde la primera foto cargada pueden llevar más días.'],
    ['Colchón y posiciones a liberar', `Colchón = vacíos usados por día × ${fmtN(r.colchon, 1)} días: los vacíos que conviene tener para el ingreso. Los vacíos sobre el colchón ocupan una posición del OSR sin stock y se pueden liberar (primero los que llevan más días vacíos).`],
    ['Capacidad del OSR', I ? `Archivo de capacidad por rack line (${I.archivo}, cargado el ${dmy(I.cargado)}): ${fmtN(I.positions)} posiciones en las rack lines que cuentan, ${fmtN(I.occupied)} ocupadas.` : 'Sin archivo de capacidad del OSR cargado.'],
  ];
  met.forEach(([a, b], i) => {
    const row = M.getRow(3 + i);
    row.getCell(1).value = a; row.getCell(1).font = { bold: true }; row.getCell(1).alignment = { vertical: 'top', wrapText: true };
    row.getCell(2).value = b; row.getCell(2).alignment = { vertical: 'top', wrapText: true };
    row.height = Math.max(20, Math.ceil(String(b).length / 95) * 15);
  });
  M.getColumn(1).width = 30; M.getColumn(2).width = 110;

  const buffer = await agregarGraficos(Buffer.from(await wb.xlsx.writeBuffer()), graficos);
  return { buffer, nombre: `Totes_vacios_OSR_recall_${r.fecha}.xlsx` };
}
