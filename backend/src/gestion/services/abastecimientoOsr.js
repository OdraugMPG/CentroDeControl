// Reabasto y abastecimiento OSR por evento: pasos 5 y 6 del libro AnalisisABC_SegunEvento
// (MKT_ReabastoProyeccion del módulo modAnalisisEventos y AB_GenerarAbastecimiento de modAbastecimientoOSR).
//   Paso 5: meta OSR del depto = unidades proyectadas (Pro_Evt) x PCT_OSR x (1 + COLCHON). Participan los SKU
//           del depto aptos OSR (Logística OSR = Y o con stock en OSR) y con clase en CLASES_ABC / CLASES_XYZ.
//           Reparto proporcional a VENTAS x confianza XYZ (PESO_X/Y/Z), con tope en el stock del SKU; lo que no
//           cabe pasa a los demás. La meta se cubre en OLAS_REABASTO cargas (carga previa + reposiciones).
//   Paso 6: para cada SKU se toma el stock de las ubicaciones fuera de OSR, primero la ubicación con más unidades;
//           ola 1 = antes del evento, ola 2 = durante.
import XLSX from 'xlsx';
import { q } from '../db.js';
import { leerParametros } from './parametros.js';
import { filasDeCarga, ultimaCargaInicio } from './stock.js';
import { clasificacionActual } from './abcXyz.js';
import { TODOS } from '../engine/abcXyz.js';
import { buscarCol, esAptoOsr } from '../engine/base.js';
import { normTxt, txt, up, num, cmp, hoyIso, fmtFecha } from '../engine/util.js';
import { libro } from './tareas.js';
import { skuKey } from './participacionCd.js';

export const DIAS_VENTAS = 60; // la columna VENTAS de la Base es la venta de los últimos 2 meses
const CLAVE = 'proyEvento';     // la proyección cargada se guarda en parametros (JSON)

// Alias de la hoja Pro_Evt (los mismos del libro)
const AL_PCOD = 'DEPARTAMENTO|DEPTO|DPTO|COD DEPTO|COD DPTO|CODIGO DEPTO';
const AL_PCAT = 'DESC DPTO|DESC DEPTO|DESCRIPCION DPTO|DESCRIPCION DEPTO|DESC DEPARTAMENTO|CATEGORIA';
const AL_PUNI = 'UNIDADES PROYECTADAS|UNIDADES|UNIDADES ESPERADAS|PROYECCION|VENTA PROYECTADA|UNIDADES EVENTO|CANTIDAD';
const AL_PPCT = '% OSR|PCT OSR|PORCENTAJE OSR|PARTICIPACION OSR';

export const TIPOS = { APTO: 'APTO OSR', HABILITAR: 'REQUIERE HABILITAR OSR' };
export const ESTADOS_AB = { COMPLETO: 'ABASTECER COMPLETO', PARCIAL: 'PARCIAL - FALTA STOCK', SS: 'LIMITADO POR STOCK DE SEGURIDAD', MIN: 'BAJO EL MINIMO A TRASLADAR', SIN: 'SIN STOCK FUERA OSR' };
export const SS_FUERA = 200; // stock de seguridad por SKU que queda fuera de OSR (por defecto)
export const UMBRAL_RECALL = 0.45; // % del stock en OSR que el evento extrae para contar como espacio que se libera
const OLAS = ['1 ANTES DEL EVENTO', '2 DURANTE EVENTO'];
const CLASES9 = ['AX', 'AY', 'AZ', 'BX', 'BY', 'BZ', 'CX', 'CY', 'CZ'];

// ---------------------------------------------------------------------------------------------
// Utilidades del libro
// ---------------------------------------------------------------------------------------------
/** Primer grupo de dígitos de un texto, sin ceros a la izquierda ("0667 ZAPATILLAS" → "667"). */
export const digitos = (s) => { const m = txt(s).match(/\d+/); return m ? String(Number(m[0])) : ''; };
/** Acepta 0,8 / 80% / 80 → 0,8 */
export function pctNum(x) {
  const s = txt(x);
  let v = s.endsWith('%') ? num(s.slice(0, -1)) / 100 : num(s);
  if (v > 1) v /= 100;
  return v || 0;
}
const redArriba = (x) => (x > 0 ? Math.ceil(Math.round(x * 1e6) / 1e6) : 0);
/** Lista de deptos OSR: "601-605,620,625" (también acepta | o ;). */
export function deptosPrioritarios(s) {
  const d = new Set();
  for (const pz of String(s || '').replace(/\s/g, '').split(/[,;|]/)) {
    if (!pz) continue;
    const r = pz.split('-');
    if (r.length === 2 && /^\d+$/.test(r[0]) && /^\d+$/.test(r[1])) for (let j = Number(r[0]); j <= Number(r[1]); j++) d.add(String(j));
    else if (/^\d+$/.test(pz)) d.add(String(Number(pz)));
  }
  return d;
}
const listaClases = (s, todas) => {
  const d = new Set(String(s || '').toUpperCase().replace(/\s/g, '').split(/[,;]/).filter(Boolean).map((x) => x[0]));
  return d.size ? d : new Set(todas.split(''));
};
export const pesoXyz = (xyz, p) => (xyz === 'X' ? p.osrPesoX : xyz === 'Y' ? p.osrPesoY : p.osrPesoZ);

/** Reparto proporcional con tope (lo que no cabe en un SKU pasa a los demás), igual que RepartoConTope del libro. */
function repartoConTope(total, w, cp) {
  const n = w.length, al = new Array(n).fill(0), activo = w.map((x, k) => cp[k] > 0 && x > 0);
  let resto = total;
  for (let it = 0; it <= n; it++) {
    if (resto <= 1e-6) break;
    let sw = 0;
    for (let k = 0; k < n; k++) if (activo[k]) sw += w[k];
    if (sw <= 0) break;
    let hayTope = false;
    for (let k = 0; k < n; k++) if (activo[k] && al[k] + resto * w[k] / sw >= cp[k]) hayTope = true;
    if (!hayTope) { for (let k = 0; k < n; k++) if (activo[k]) al[k] += resto * w[k] / sw; break; }
    for (let k = 0; k < n; k++) if (activo[k] && al[k] + resto * w[k] / sw >= cp[k]) { al[k] = cp[k]; activo[k] = false; }
    resto = total - al.reduce((s, x) => s + x, 0);
  }
  return al;
}

// ---------------------------------------------------------------------------------------------
// Base agregada por SKU (LeerBaseSKU del libro): stock total, stock en OSR, venta, Logística OSR y clase ABC-XYZ
// ---------------------------------------------------------------------------------------------
export async function baseSku() {
  const carga = await ultimaCargaInicio();
  if (!carga) throw Object.assign(new Error('Carga primero una Base de stock en Asignación del día.'), { status: 400 });
  const p = await leerParametros();
  const osr = up(p.cdOsr);
  const d = await clasificacionActual();
  const clase = new Map(d.grupos.get(TODOS).map((x) => [x.sku, x]));
  const filas = (await filasDeCarga(carga.id)).filter((r) => r.sku);
  const hayCol = filas.some((r) => txt(r.logOsr) !== '');
  const sk = new Map();
  for (const r of filas) {
    let x = sk.get(r.sku);
    if (!x) {
      x = { sku: r.sku, desc: r.desc, depto: txt(r.depto) || '(SIN DEPTO)', qty: 0, vta: 0, osr: 0, apto: false, log: '', origen: [], temp: '' };
      sk.set(r.sku, x);
    }
    const qty = num(r.qty);
    if (!x.temp && txt(r.temp)) x.temp = up(r.temp); // temporada: T toda temporada, V verano, I invierno
    x.qty += qty;
    if (num(r.ventas) > x.vta) x.vta = num(r.ventas); // VENTAS es del SKU: se toma el mayor, no se suma
    if (esAptoOsr(r.logOsr)) x.apto = true; else if (!x.log && txt(r.logOsr)) x.log = up(r.logOsr);
    if (up(r.cd) === osr) x.osr += qty;
    else if (qty > 0) x.origen.push({ cd: r.cd, ubic: r.ubic || '', qty });
  }
  const skus = [...sk.values()];
  for (const x of skus) {
    const c = clase.get(x.sku);
    if (c && c.ventas > x.vta) x.vta = c.ventas;
    x.abc = c?.abc || 'C';
    x.xyz = c?.matriz?.[1] || (x.vta > 0 ? (x.vta >= x.qty ? 'X' : 'Y') : 'Z');
    x.matriz = x.abc + x.xyz;
    x.st = x.vta > 0 && x.qty + x.vta > 0 ? x.vta / (x.qty + x.vta) : 0; // sell-through = VENTAS / (stock + VENTAS)
    if (x.apto || !hayCol) x.log = 'Y';
    x.fuera = Math.max(0, x.qty - x.osr);
    x.depKey = normTxt(x.depto);
    x.cod = digitos(x.depto);
  }
  return { carga, p, osr, hayCol, skus };
}

// ---------------------------------------------------------------------------------------------
// Proyección del evento (Pro_Evt): Departamento | Desc Dpto | Unidades proyectadas | % OSR (opcional)
// ---------------------------------------------------------------------------------------------
// lee una hoja de proyección; null si no tiene los encabezados
function leerHojaProy(ws) {
  const m = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' });
  let f = -1, cCod = -1, cNom = -1, cUni = -1, cPct = -1;
  for (let i = 0; i < Math.min(15, m.length); i++) {
    cCod = buscarCol(m[i], AL_PCOD); cNom = buscarCol(m[i], AL_PCAT); cUni = buscarCol(m[i], AL_PUNI);
    if ((cCod >= 0 || cNom >= 0) && cUni >= 0) { f = i; cPct = buscarCol(m[i], AL_PPCT); break; }
  }
  if (f < 0) return null;
  const filas = [];
  for (const r of m.slice(f + 1)) {
    const cod = cCod >= 0 ? txt(r[cCod]) : '', nom = cNom >= 0 ? txt(r[cNom]) : '', uni = num(r[cUni]);
    if (!(uni > 0) || (!cod && !nom)) continue;
    filas.push({ cod, nom, uni, pct: cPct >= 0 && txt(r[cPct]) !== '' ? pctNum(r[cPct]) : null });
  }
  return filas;
}

// fecha en el nombre de la hoja (ddmmaa o ddmmaaaa, ej. Pro_Black031126) como AAAAMMDD para ordenar; '' si no trae
function fechaHoja(n) {
  const g = String(n).match(/(\d{2})(\d{2})(\d{4}|\d{2})(?!\d)/);
  if (!g) return '';
  const [, d, mes, a] = g;
  return (a.length === 2 ? '20' + a : a) + mes + d;
}

const CLAVE_VER = 'proyEventoVersiones'; // historial de proyecciones cargadas (para comparar versiones)
const MAX_VER = 30;

async function leerVersiones() {
  const { rows } = await q('SELECT valor FROM parametros WHERE clave = $1', [CLAVE_VER]);
  try { return rows[0] ? JSON.parse(rows[0].valor) : []; } catch { return []; }
}
async function guardarVersiones(l) {
  await q('INSERT INTO parametros (clave, valor) VALUES ($1,$2) ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor', [CLAVE_VER, JSON.stringify(l.slice(-MAX_VER))]);
}
async function activar(v) {
  const valor = { archivo: v.archivo, hoja: v.hoja, evento: v.evento, cargado: v.cargado, version: v.id, filas: v.filas };
  await q('INSERT INTO parametros (clave, valor) VALUES ($1,$2) ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor', [CLAVE, JSON.stringify(valor)]);
  return valor;
}
const totalProy = (filas) => filas.reduce((s, x) => s + x.uni, 0);
const firma = (filas) => filas.map((x) => `${x.cod}|${x.nom}|${x.uni}`).join(';');

/** Carga la proyección. Si el libro trae varias hojas de proyección (una por versión, con fecha en el nombre), queda activa
 *  la hoja "Pro_Evt" o la de fecha más reciente (sin fecha, la última del libro), y todas pasan al historial de versiones.
 *  Con `anterior`, las hojas solo se guardan como versiones más antiguas que las ya cargadas y la proyección activa no cambia. */
export async function cargarProyeccion(buffer, archivo, evento, anterior = false) {
  const wb = XLSX.read(buffer, { type: 'buffer', dense: true });
  const hojas = wb.SheetNames.map((n, i) => ({ n, i, filas: leerHojaProy(wb.Sheets[n]) })).filter((h) => h.filas?.length);
  if (!hojas.length) throw Object.assign(new Error(`No reconocí ninguna hoja de proyección en el libro (hojas: ${wb.SheetNames.join(', ')}): debe tener Departamento (o Desc Dpto) y Unidades proyectadas, con al menos un depto con unidades.`), { status: 400 });
  hojas.sort((x, y) => (fechaHoja(x.n) || '0').localeCompare(fechaHoja(y.n) || '0') || x.i - y.i);
  const activa = hojas.find((h) => normTxt(h.n) === 'PROEVT') || hojas[hojas.length - 1];
  const base = archivo.replace(/\.\w+$/, '');
  const ahora = new Date().toISOString();
  const vers = await leerVersiones();
  // la proyección que estaba activa antes del historial de versiones entra como la primera, para poder compararla
  const previa = await leerProyeccion();
  if (previa && !previa.version && !vers.length) {
    vers.push({ id: 'previa', archivo: previa.archivo, hoja: previa.hoja, evento: previa.evento, cargado: previa.cargado, en: '', filas: previa.filas });
    if (anterior) await activar(vers[0]); // la activa queda identificada como versión para compararla
  }
  if (anterior) {
    const nuevas = [];
    for (const h of hojas) {
      const ig = vers.findIndex((x) => x.archivo === archivo && x.hoja === h.n && firma(x.filas) === firma(h.filas));
      if (ig >= 0) vers.splice(ig, 1);
      nuevas.push({ id: `${Date.now().toString(36)}-a${h.i}`, archivo, hoja: h.n, evento: txt(evento) || (hojas.length > 1 ? `${base} · ${h.n}` : base),
        cargado: hoyIso(), en: ahora, filas: h.filas });
    }
    vers.unshift(...nuevas);
    await guardarVersiones(vers);
    const act = await leerProyeccion();
    return { anterior: true, deptos: nuevas[nuevas.length - 1].filas.length, unidades: totalProy(nuevas[nuevas.length - 1].filas), evento: nuevas[nuevas.length - 1].evento,
      hoja: nuevas[nuevas.length - 1].hoja, hojas: hojas.map((h) => ({ hoja: h.n, deptos: h.filas.length, unidades: totalProy(h.filas) })), activa: act?.evento || '', versiones: Math.min(vers.length, MAX_VER) };
  }
  // la activa se agrega al final para que quede como la versión más reciente
  for (const h of [...hojas.filter((x) => x !== activa), activa]) {
    const ig = vers.findIndex((x) => x.archivo === archivo && x.hoja === h.n && firma(x.filas) === firma(h.filas));
    if (ig >= 0) vers.splice(ig, 1); // la misma hoja con los mismos datos no se repite
    h.v = { id: `${Date.now().toString(36)}-${h.i}`, archivo, hoja: h.n, evento: txt(evento) || (hojas.length > 1 ? `${base} · ${h.n}` : base),
      cargado: hoyIso(), en: ahora, filas: h.filas };
    vers.push(h.v);
  }
  await guardarVersiones(vers);
  const valor = await activar(activa.v);
  return { deptos: activa.filas.length, unidades: totalProy(activa.filas), evento: valor.evento, hoja: activa.n,
    hojas: hojas.map((h) => ({ hoja: h.n, deptos: h.filas.length, unidades: totalProy(h.filas) })), versiones: Math.min(vers.length, MAX_VER) };
}

/** Versiones cargadas (sin filas) y variación por depto entre dos de ellas (por defecto, la anterior contra la activa). */
export async function versionesProyeccion(params = {}) {
  const vers = await leerVersiones();
  const act = await leerProyeccion();
  const lista = vers.map((v) => ({ id: v.id, evento: v.evento, archivo: v.archivo, hoja: v.hoja, cargado: v.cargado, en: v.en,
    deptos: v.filas.length, unidades: totalProy(v.filas), activa: v.id === act?.version })).reverse();
  const idAct = vers.some((v) => v.id === act?.version) ? act.version : vers[vers.length - 1]?.id;
  const B = vers.find((v) => v.id === (params.b || idAct));
  // por defecto se compara contra la última versión cargada (también si se cargó como "versión anterior")
  const A = vers.find((v) => v.id === params.a && v.id !== B?.id) || (B && vers.filter((v) => v.id !== B.id).sort((x, y) => String(y.en || '').localeCompare(String(x.en || '')))[0]);
  if (!A || !B) return { versiones: lista, activa: act ? { evento: act.evento, archivo: act.archivo, hoja: act.hoja, version: act.version || null } : null, comp: null };
  const clave = (x) => digitos(x.cod) || normTxt(x.nom);
  const m = new Map();
  for (const [lado, v] of [['a', A], ['b', B]]) for (const x of v.filas) {
    const k = clave(x);
    const d = m.get(k) || { cod: x.cod, nom: x.nom, a: 0, b: 0, pctA: null, pctB: null };
    d[lado] += x.uni;
    if (x.pct !== null && x.pct !== undefined) d[lado === 'a' ? 'pctA' : 'pctB'] = x.pct;
    if (!d.nom) d.nom = x.nom;
    m.set(k, d);
  }
  const ta = totalProy(A.filas), tb = totalProy(B.filas);
  // alcance del depto con los mismos criterios del reabasto: sin SKU en la Base, se trabaja en OSR o se pickea desde los demás CD
  const p = await leerParametros();
  const listaOSR = deptosPrioritarios(p.deptosOsr), soloOSR = up(p.soloDeptosOsr) !== 'NO';
  const pctG = pctNum(p.osrPct), colchon = pctNum(p.osrColchon);
  let enBase = null;
  try {
    const { skus } = await baseSku();
    enBase = { cod: new Set(skus.map((x) => x.cod).filter(Boolean)), nom: new Set(skus.map((x) => normTxt(String(x.depto).replace(/^\d+\s*/, '')))) };
  } catch { /* sin Base de stock: no se distingue el alcance por Base */ }
  const deptos = [...m.values()].map((d) => {
    const cod = digitos(d.cod);
    const alcance = enBase && !enBase.cod.has(cod) && !enBase.nom.has(normTxt(d.nom)) ? 'SIN BASE' : !soloOSR || listaOSR.has(cod) ? 'OSR' : 'OTROS CD';
    const meta = (u, pct) => (alcance === 'OSR' ? u * (pct > 0 ? pct : pctG) * (1 + colchon) : 0);
    const metaA = meta(d.a, d.pctA), metaB = meta(d.b, d.pctB);
    return { ...d, alcance, metaA, metaB, difMeta: metaB - metaA, dif: d.b - d.a, var: d.a ? (d.b - d.a) / d.a : null, partA: ta ? d.a / ta : 0, partB: tb ? d.b / tb : 0,
      estado: !d.a ? 'NUEVO' : !d.b ? 'QUITADO' : d.b > d.a ? 'SUBE' : d.b < d.a ? 'BAJA' : 'IGUAL' };
  }).sort((x, y) => Math.abs(y.dif) - Math.abs(x.dif) || cmp(x.cod, y.cod));
  const cuenta = (e) => deptos.filter((d) => d.estado === e).length;
  const tot = { a: ta, b: tb, dif: tb - ta, var: ta ? (tb - ta) / ta : null, sube: cuenta('SUBE'), baja: cuenta('BAJA'), nuevo: cuenta('NUEVO'), quitado: cuenta('QUITADO'), igual: cuenta('IGUAL') };
  return { versiones: lista, activa: { evento: act?.evento, version: act?.version || null },
    comp: { a: lista.find((v) => v.id === A.id), b: lista.find((v) => v.id === B.id), deptos, tot, analisis: analizarVariacion(deptos, tot, { pctG, colchon, conBase: !!enBase }) } };
}

const ALCANCES = [['OSR', 'Deptos que se trabajan en OSR'], ['OTROS CD', 'Deptos fuera de la lista OSR (otros CD)'], ['SIN BASE', 'Deptos sin SKU en la Base (no entran al cálculo)']];

/** Análisis de la variación entre dos versiones: por alcance, efecto en la meta OSR, concentración y lectura en texto. */
function analizarVariacion(deptos, tot, { pctG, colchon, conBase }) {
  const f0 = (v) => Math.round(v).toLocaleString('es-CL');
  const sg = (v) => (v > 0 ? '+' : v < 0 ? '−' : '') + f0(Math.abs(v));
  const pc = (v, d = 1) => (v === null || !Number.isFinite(v) ? '—' : `${v > 0 ? '+' : ''}${(v * 100).toFixed(d).replace('.', ',')}%`);
  const porAlcance = ALCANCES.map(([k, nombre]) => {
    const l = deptos.filter((d) => d.alcance === k);
    const a = l.reduce((s, d) => s + d.a, 0), b = l.reduce((s, d) => s + d.b, 0);
    return { alcance: k, nombre, deptos: l.length, a, b, dif: b - a, var: a ? (b - a) / a : null, metaA: l.reduce((s, d) => s + d.metaA, 0), metaB: l.reduce((s, d) => s + d.metaB, 0) };
  }).filter((x) => x.deptos);
  const osr = porAlcance.find((x) => x.alcance === 'OSR') || { a: 0, b: 0, dif: 0, metaA: 0, metaB: 0 };
  const meta = { a: osr.metaA, b: osr.metaB, dif: osr.metaB - osr.metaA, var: osr.metaA ? (osr.metaB - osr.metaA) / osr.metaA : null };
  const suben = deptos.filter((d) => d.dif > 0).sort((x, y) => y.dif - x.dif), bajan = deptos.filter((d) => d.dif < 0).sort((x, y) => x.dif - y.dif);
  const bruto = deptos.reduce((s, d) => s + Math.abs(d.dif), 0);
  const top5 = [...deptos].sort((x, y) => Math.abs(y.dif) - Math.abs(x.dif)).slice(0, 5);
  const conc = bruto ? top5.reduce((s, d) => s + Math.abs(d.dif), 0) / bruto : 0;
  // deptos que más cambian de peso en el total del evento
  const peso = [...deptos].sort((x, y) => Math.abs(y.partB - y.partA) - Math.abs(x.partB - x.partA)).slice(0, 3).filter((d) => Math.abs(d.partB - d.partA) >= 0.005);
  const nom = (d) => `${d.cod} ${d.nom}`.trim();
  const lst = (l) => l.map((d) => `${nom(d)} (${sg(d.dif)}${d.var !== null ? `, ${pc(d.var, 0)}` : ', nuevo'})`).join(', ');
  const lectura = [];
  lectura.push(tot.dif === 0 ? `El total del evento no cambia (${f0(tot.b)} unid.).`
    : `El evento ${tot.dif > 0 ? 'sube' : 'baja'} ${f0(Math.abs(tot.dif))} unid. (${pc(tot.var)}): de ${f0(tot.a)} a ${f0(tot.b)}. ${tot.sube} deptos suben, ${tot.baja} bajan${tot.nuevo ? `, ${tot.nuevo} son nuevos` : ''}${tot.quitado ? `, ${tot.quitado} se quitan` : ''} y ${tot.igual} quedan igual.`);
  if (bruto > Math.abs(tot.dif) * 1.2 && tot.dif !== 0) lectura.push(`Hay redistribución entre deptos: se movieron ${f0(bruto)} unid. en total (suben ${f0(suben.reduce((s, d) => s + d.dif, 0))}, bajan ${f0(-bajan.reduce((s, d) => s + d.dif, 0))}), más que la variación neta.`);
  for (const x of porAlcance) if (x.dif) lectura.push(`${x.nombre}: ${sg(x.dif)} unid. (${pc(x.var)}), de ${f0(x.a)} a ${f0(x.b)}.`);
  if (meta.dif) lectura.push(`Efecto en la meta OSR (% OSR ${Math.round(pctG * 100)}%${colchon ? ` + colchón ${Math.round(colchon * 100)}%` : ''}, o el % OSR del depto si viene en el archivo): ${sg(meta.dif)} unid. (${pc(meta.var)}), de ${f0(meta.a)} a ${f0(meta.b)}. ${meta.dif > 0 ? 'Hay que subir más stock al OSR antes del evento.' : 'Baja lo que hay que subir al OSR.'}`);
  else lectura.push('La meta OSR no cambia: la variación está solo en deptos que no se trabajan en OSR.');
  if (suben.length) lectura.push(`Los que más suben: ${lst(suben.slice(0, 5))}.`);
  if (bajan.length) lectura.push(`Los que más bajan: ${lst(bajan.slice(0, 5))}.`);
  if (bruto && deptos.length > 5) lectura.push(`Los 5 deptos con más cambio explican el ${Math.round(conc * 100)}% del movimiento.`);
  if (peso.length) lectura.push(`Cambia el peso en el evento: ${peso.map((d) => `${nom(d)} ${(d.partA * 100).toFixed(1).replace('.', ',')}% → ${(d.partB * 100).toFixed(1).replace('.', ',')}%`).join(' · ')}.`);
  const nuevosOsr = deptos.filter((d) => d.estado === 'NUEVO' && d.alcance === 'OSR');
  if (nuevosOsr.length) lectura.push(`Deptos OSR nuevos en la proyección (sin meta antes): ${nuevosOsr.map(nom).join(', ')}: revisar que tengan SKU aptos con stock para subir.`);
  const sinBase = deptos.filter((d) => d.alcance === 'SIN BASE' && d.b > 0);
  if (sinBase.length) lectura.push(`En la versión nueva hay ${sinBase.length} deptos sin SKU en la Base (${f0(sinBase.reduce((s, d) => s + d.b, 0))} unid. que no entran al cálculo): ${sinBase.map(nom).join(', ')}.`);
  if (!conBase) lectura.push('Sin Base de stock cargada no se pudo distinguir qué deptos no tienen SKU.');
  return { porAlcance, meta, bruto, concentracion: conc, lectura };
}

/** Deja activa otra versión cargada de la proyección. */
export async function activarVersionProyeccion(id) {
  const v = (await leerVersiones()).find((x) => x.id === id);
  if (!v) throw Object.assign(new Error('No encontré esa versión de la proyección.'), { status: 404 });
  await activar(v);
  return { evento: v.evento, deptos: v.filas.length, unidades: totalProy(v.filas) };
}

export async function borrarProyeccion() {
  await q('DELETE FROM parametros WHERE clave = $1', [CLAVE]);
  return { ok: true };
}

export async function leerProyeccion() {
  const { rows } = await q('SELECT valor FROM parametros WHERE clave = $1', [CLAVE]);
  try { return rows[0] ? JSON.parse(rows[0].valor) : null; } catch { return null; }
}

// ---------------------------------------------------------------------------------------------
// Paso 5: MKT_ReabastoProyeccion
// ---------------------------------------------------------------------------------------------
async function reabasto(params = {}) {
  const proy = await leerProyeccion();
  const { carga, p, osr, hayCol, skus } = await baseSku();
  // parámetros (los de la pantalla reemplazan a los de Configuración)
  const pctG = params.pctOsr !== undefined && params.pctOsr !== '' ? pctNum(params.pctOsr) : pctNum(p.osrPct);
  const colchon = params.colchon !== undefined && params.colchon !== '' ? pctNum(params.colchon) : pctNum(p.osrColchon);
  const olas = Math.max(1, Math.floor(Number(params.olas !== undefined && params.olas !== '' ? params.olas : p.osrOlas) || 1));
  const minPri = Math.max(0, Number(params.minimo !== undefined && params.minimo !== '' ? params.minimo : p.osrMinPrior) || 0);
  const listaOSR = deptosPrioritarios(p.deptosOsr);
  const soloOSR = up(p.soloDeptosOsr) !== 'NO';
  const clA = listaClases(p.osrClasesAbc, 'ABC'), clX = listaClases(p.osrClasesXyz, 'XYZ');
  // Logística OSR: por defecto participan los SKU con Y o con stock en OSR; con SOLO_Y, solo los que tienen la marca Y;
  // con Y_FUERA, solo los de marca Y que tienen stock fuera de OSR (los que se pueden subir)
  const modoLog = up(params.logOsr);
  const yFuera = modoLog === 'Y_FUERA';
  // presencia en OSR: SIN = solo SKU que hoy no tienen stock en OSR (mismo universo que Potencial fuera de OSR)
  const sinOsr = up(params.enOsr) === 'SIN';
  const soloY = modoLog === 'SOLO_Y' || yFuera;
  const conf = { pctG, colchon, olas, minPri, soloY, yFuera, sinOsr, soloOSR, listaOSR: p.deptosOsr, clases: `${[...clA].join(',')} / ${[...clX].join(',')}`, pesos: { X: p.osrPesoX, Y: p.osrPesoY, Z: p.osrPesoZ } };
  if (!proy) return { carga, osr, hayCol, conf, sinProyeccion: true };

  // departamentos de la base (DESC_DEPTO) indexados por nombre y por código
  const cats = [], dN = new Map(), dC = new Map();
  for (const x of skus) {
    if (!dN.has(x.depKey)) { dN.set(x.depKey, cats.length); cats.push({ nom: x.depto, cod: x.cod, osr: false, skus: [] }); }
    const c = cats[dN.get(x.depKey)];
    c.skus.push(x);
    x.cat = c;
    if (!soloOSR || listaOSR.has(x.cod)) c.osr = true;
    if (x.cod && !dC.has(x.cod)) dC.set(x.cod, c);
  }
  // proyección: por código de depto o por nombre
  const noEnc = []; let uNoEnc = 0;
  for (const r of proy.filas) {
    let c = digitos(r.cod) ? dC.get(digitos(r.cod)) : null;
    if (!c && r.nom) c = cats[dN.get(normTxt(r.nom))];
    if (!c) { noEnc.push(`${r.cod} ${r.nom}`.trim()); uNoEnc += r.uni; continue; }
    c.enProy = true; c.proy = (c.proy || 0) + r.uni;
    if (r.pct !== null && r.pct !== undefined) c.pctCat = r.pct;
  }
  const proyectados = cats.filter((c) => c.enProy);
  if (!proyectados.length) throw Object.assign(new Error(`Ningún departamento de la proyección calza con la Base (por código ni por nombre). Revisar: ${noEnc.slice(0, 8).join(' | ')}`), { status: 400 });

  // aptitud por SKU
  for (const x of skus) {
    x.motivo = !x.cat.osr ? 'DEPTO FUERA DE OSR' : x.log === 'Y' ? (yFuera && !(x.fuera > 0) ? 'Y SIN STOCK FUERA DE OSR' : 'APTO (LOGISTICA_OSR=Y)')
      : x.osr > 0 && !soloY ? 'CON STOCK EN OSR' : 'NO APTO OSR';
    if (sinOsr && x.osr > 0 && x.motivo !== 'DEPTO FUERA DE OSR' && x.motivo !== 'NO APTO OSR') x.motivo = 'YA TIENE STOCK EN OSR';
    x.eleg = !['NO APTO OSR', 'DEPTO FUERA DE OSR', 'Y SIN STOCK FUERA DE OSR', 'YA TIENE STOCK EN OSR'].includes(x.motivo);
    if (x.eleg && !clA.has(x.abc)) { x.eleg = false; x.motivo = `CLASE ${x.abc} EXCLUIDA`; }
    if (x.eleg && !clX.has(x.xyz)) { x.eleg = false; x.motivo = `CLASE ${x.xyz} EXCLUIDA`; }
  }

  // stock fuera de OSR que cumple la condición de Logística OSR (y de presencia en OSR), en los deptos OSR del evento
  const fueraLog = { skus: 0, uni: 0, ubic: 0, conVenta: { skus: 0, uni: 0 }, sinVenta: { skus: 0, uni: 0 }, clase: { skus: 0, uni: 0 }, porCd: {} };
  for (const c of proyectados) {
    if (!c.osr) continue;
    for (const x of c.skus) {
      const cumple = (yFuera || soloY ? x.log === 'Y' : x.log === 'Y' || x.osr > 0) && (!sinOsr || !(x.osr > 0));
      if (!cumple || !(x.fuera > 0)) continue;
      fueraLog.skus++; fueraLog.uni += x.fuera; fueraLog.ubic += x.origen.length;
      const k = x.vta > 0 ? fueraLog.conVenta : fueraLog.sinVenta;
      k.skus++; k.uni += x.fuera;
      if (x.eleg) { fueraLog.clase.skus++; fueraLog.clase.uni += x.fuera; }
      for (const o of x.origen) fueraLog.porCd[o.cd] = (fueraLog.porCd[o.cd] || 0) + o.qty;
    }
  }

  const detalle = [], noAptos = [];
  for (const c of proyectados) {
    const pct = c.pctCat > 0 ? c.pctCat : pctG;
    c.pct = c.osr ? pct : 0;
    c.meta = c.osr ? redArriba(c.proy * pct * (1 + colchon)) : 0;
    Object.assign(c, { vt: 0, osrStock: 0, ve: 0, cap: 0, nE: 0, nN: 0, asig: 0, yaOsr: 0, antes: 0, durante: 0, asigPot: 0, nNoV: 0, unNo: 0, nMarcaN: 0, unMarcaN: 0, cls: new Array(9).fill(0) });
    const el = [];
    for (const x of c.skus) {
      c.vt += x.vta; c.osrStock += x.osr;
      if (x.eleg) { el.push(x); c.ve += x.vta; c.cap += x.qty; } else c.nN++;
    }
    c.nE = el.length;
    if (el.length) {
      let w = el.map((x) => { x.peso = pesoXyz(x.xyz, p); return x.vta * x.peso; });
      let sw = w.reduce((s, v) => s + v, 0);
      if (sw <= 0) { w = w.map(() => 1); sw = el.length; } // sin venta ponderada: reparto parejo
      const cp = el.map((x) => x.qty);
      const al = repartoConTope(c.meta, w, cp);
      el.forEach((x, k) => {
        x.ideal = c.meta * w[k] / sw;
        x.partic = c.ve > 0 ? x.vta / c.ve : 0;
        c.asig += al[k];
        let meta = Math.min(redArriba(al[k]), cp[k]);
        if (meta > 0 && meta < minPri) meta = Math.min(minPri, cp[k]); // mínimo por SKU con meta (deptos OSR)
        x.meta = meta;
        x.previa = redArriba(meta / olas);
        x.antes = Math.max(0, x.previa - x.osr);
        x.durante = Math.max(0, meta - Math.max(x.previa, x.osr));
        x.exced = Math.max(0, x.osr - meta);
        c.antes += x.antes; c.durante += x.durante;
        c.yaOsr += Math.min(x.osr, meta); // parte de la meta del SKU que ya está en OSR
        const ci = CLASES9.indexOf(x.matriz);
        if (ci >= 0) c.cls[ci] += meta;
        x.estado = cp[k] <= 0 ? 'SIN STOCK' : al[k] < x.ideal - 0.5 ? 'STOCK INSUFICIENTE' : x.antes > 0 ? 'SUBIR ANTES DEL EVENTO'
          : x.durante > 0 ? 'REPONER DURANTE EVENTO' : x.exced > 0 ? 'OK (excedente en OSR)' : 'OK';
        detalle.push(x);
      });
    }
    // Todo el stock que el depto ya tiene en OSR cuenta para su meta (aunque el SKU no tenga venta, esté fuera de las clases o del
    // filtro de presencia): solo se sube lo que falta. Lo que falta se toma de los déficits por SKU, primero los de más venta ponderada.
    let falta = Math.max(0, c.meta - c.osrStock), sube = 0;
    c.yaOsr = Math.min(c.meta, c.osrStock); c.antes = 0; c.durante = 0;
    for (const x of el.filter((y) => y.antes + y.durante > 0).sort((a, b) => b.vta * b.peso - a.vta * a.peso || b.antes - a.antes || cmp(a.sku, b.sku))) {
      const a = Math.min(x.antes, falta); falta -= a;
      const d = Math.min(x.durante, falta); falta -= d;
      if (a + d < x.antes + x.durante && ['SUBIR ANTES DEL EVENTO', 'REPONER DURANTE EVENTO'].includes(x.estado)) x.estado = a + d > 0 ? x.estado : 'OK (depto cubierto en OSR)';
      x.antes = a; x.durante = d; c.antes += a; c.durante += d; sube += a + d;
    }
    c.asig = Math.min(c.meta, c.osrStock + sube);
    // SKU no aptos del depto y potencial si se habilitan en OSR: los de marca N no pueden ingresar a OSR, no suman potencial
    const pot = [];
    for (const x of c.skus) {
      const noApto = x.motivo === 'NO APTO OSR';
      x.habilitable = noApto && x.log !== 'N';
      if (noApto) {
        x.unAtr = c.vt > 0 ? c.proy * x.vta / c.vt : 0;
        x.potAl = 0;
        if (x.vta > 0) { if (x.habilitable) { c.nNoV++; c.unNo += x.unAtr; } else { c.nMarcaN++; c.unMarcaN += x.unAtr; } }
        noAptos.push(x);
      }
      if (x.qty > 0 && (x.eleg || x.habilitable)) pot.push(x);
    }
    if (pot.length) {
      const w2 = pot.map((x) => x.vta * pesoXyz(x.xyz, p));
      if (w2.some((v) => v > 0)) {
        const al2 = repartoConTope(c.meta, w2, pot.map((x) => x.qty));
        pot.forEach((x, k) => { c.asigPot += al2[k]; if (!x.eleg) x.potAl = al2[k]; });
      }
    }
    c.asigPot = Math.max(c.asig, Math.min(c.meta, c.osrStock + c.asigPot));
    // reparto de lo proyectado entre SKU aptos / no aptos según su peso en la venta del depto
    c.uAp = Math.min(c.proy, Math.round(c.vt > 0 ? c.proy * c.ve / c.vt : c.nE > 0 ? c.proy : 0));
    c.uNo = Math.max(0, c.proy - c.uAp);
    c.brecha = c.meta - c.asig > 0.5 ? Math.round(c.meta - c.asig) : 0;
    c.estado = !c.osr ? 'DEPTO NO OSR' : c.meta > 0 && c.asig < c.meta - 0.5 ? (c.nE === 0 ? 'SIN SKU APTOS OSR' : 'NO ALCANZA META') : c.antes > 0 ? 'SUBIR ANTES DEL EVENTO' : 'OK';
  }
  // RP_Detalle: subir antes desc, ventas desc · RP_NoAptos: aporte potencial desc, ventas desc
  detalle.sort((a, b) => b.antes - a.antes || b.vta - a.vta || cmp(a.sku, b.sku));
  detalle.forEach((x, i) => { x.prioridad = i + 1; });
  noAptos.sort((a, b) => b.potAl - a.potAl || b.vta - a.vta || cmp(a.sku, b.sku));
  noAptos.forEach((x, i) => {
    x.prioridad = i + 1;
    x.pctVenta = x.cat.vt > 0 ? x.vta / x.cat.vt : 0;
    if (!x.habilitable) { x.impacto = 'MARCA N'; x.recomendacion = 'Logística OSR = N: no puede ingresar a OSR, se pickea desde otro CD'; }
    else if (x.vta <= 0) { x.impacto = 'SIN VENTA'; x.recomendacion = 'Sin venta en el mes: no prioritario'; }
    else if (x.qty <= 0) { x.impacto = 'SIN STOCK'; x.recomendacion = 'Con venta pero sin stock: gestionar abastecimiento'; }
    else {
      x.impacto = x.abc === 'A' || x.pctVenta >= 0.05 ? 'ALTO' : x.abc === 'B' ? 'MEDIO' : 'BAJO';
      x.recomendacion = x.log === 'REVISION' ? 'En REVISION: priorizar validación para OSR' : 'Evaluar habilitar en OSR (LOGISTICA_OSR)';
    }
  });

  // totales del resumen gerencial
  const g = { tP: 0, tPO: 0, tPF: 0, nDO: 0, nDF: 0, tM: 0, tA: 0, tPot: 0, tAn: 0, tD: 0, tOsr: 0, tNoV: 0, tUnNo: 0, tMarcaN: 0, tUnMarcaN: 0, cls: new Array(9).fill(0), peorNom: '', peorCob: 2 };
  for (const c of proyectados) {
    g.tP += c.proy;
    if (c.osr) {
      g.nDO++; g.tPO += c.proy; g.tOsr += c.osrStock; g.tM += c.meta; g.tA += c.asig; g.tPot += c.asigPot;
      g.tAn += c.antes; g.tD += c.durante; g.tNoV += c.nNoV; g.tUnNo += c.unNo; g.tMarcaN += c.nMarcaN; g.tUnMarcaN += c.unMarcaN;
      c.cls.forEach((v, j) => { g.cls[j] += v; });
      if (c.meta > 0 && c.asig / c.meta < g.peorCob) { g.peorCob = c.asig / c.meta; g.peorNom = c.nom; }
    } else { g.nDF++; g.tPF += c.proy; }
  }
  const sumCls = g.cls.reduce((s, v) => s + v, 0);
  // stock actual en OSR de los deptos OSR: lo que cubre la meta del depto y lo que queda sobre la meta
  g.osrUsa = 0; g.osrExced = 0; g.osrSinMeta = 0;
  for (const c of proyectados) if (c.osr) { g.osrUsa += Math.min(c.osrStock, c.meta); g.osrExced += Math.max(0, c.osrStock - c.meta); }
  g.metaSku = detalle.reduce((s, x) => s + (x.meta || 0), 0); // meta asignada a SKU (con el mínimo por SKU)
  g.tArch = g.tP + uNoEnc; g.tNoEnc = uNoEnc; // el archivo completo y lo de deptos sin SKU en la Base (no entra al cálculo)
  g.pHoy = g.tP > 0 ? g.tA / g.tP : 0; g.pPot = g.tP > 0 ? g.tPot / g.tP : 0; g.pHoyO = g.tPO > 0 ? g.tA / g.tPO : 0;
  g.cob = g.tM > 0 ? g.tA / g.tM : 1;
  g.brecha = g.tM - g.tA >= 0.5 ? g.tM - g.tA : 0;
  const f0 = (v) => Math.round(v).toLocaleString('es-CL'), pc = (v, d = 0) => `${(v * 100).toFixed(d).replace('.', ',')}%`;
  const lectura = [`El evento proyecta ${f0(g.tP)} unid.: ${f0(g.tPO)} (${pc(g.tP ? g.tPO / g.tP : 0)}) en ${g.nDO} deptos que se trabajan en OSR`
    + (g.nDF > 0 ? ` y ${f0(g.tPF)} (${pc(g.tP ? g.tPF / g.tP : 0)}) en ${g.nDF} deptos fuera de la lista OSR, que se pickean desde los demás CD` : '') + '.'
    + (g.tNoEnc > 0 ? ` El archivo trae ${f0(g.tArch)} unid.: ${f0(g.tNoEnc)} son de ${noEnc.length} deptos sin SKU en la Base de stock y no entran al cálculo.` : '')];
  if (g.nDO > 0) {
    lectura.push(`Meta OSR: ${pc(pctG)} de lo proyectado en deptos OSR = ${f0(g.tM)} unid. Con el stock y la habilitación actual se cubren ${f0(g.tA)} unid. (${pc(g.cob, 1)} de la meta; ${pc(g.pHoyO, 1)} de lo proyectado en deptos OSR; ${pc(g.pHoy, 1)} del total del evento).`);
    lectura.push(g.brecha > 0 ? `Faltan ${f0(g.brecha)} unid. para cumplir la meta OSR.` : 'La meta OSR se cubre completa con el stock actual de SKU aptos.');
    lectura.push(`La meta OSR es demanda del evento (lo que el OSR debe despachar), no capacidad. Todo el stock que cada depto ya tiene en OSR cuenta para su meta: de las ${f0(g.tOsr)} unid. en OSR de estos deptos, ${f0(g.osrUsa)} cubren meta y ${f0(g.osrExced)} quedan sobre la meta. Solo se sube lo que le falta a cada depto, repartido entre sus SKU aptos según su venta.`);
    lectura.push(`Hoy hay ${f0(g.tOsr)} unid. en OSR de estos deptos. Plan de carga: subir ${f0(g.tAn)} unid. antes del evento${olas > 1 ? ` y reponer ${f0(g.tD)} unid. durante el evento (${olas} cargas)` : ''}.`);
    if (g.tNoV > 0) lectura.push(`${g.tNoV} SKU con venta en deptos OSR no tienen la Y pero se pueden habilitar (no son N) y representan ${f0(g.tUnNo)} unid. del proyectado. Habilitarlos subiría la cobertura de la meta a ${pc(g.tM ? g.tPot / g.tM : 0, 1)}.`);
    if (g.tMarcaN > 0) lectura.push(`${g.tMarcaN} SKU con venta en deptos OSR tienen marca N (no pueden ingresar a OSR) y representan ${f0(g.tUnMarcaN)} unid. del proyectado: se pickean desde otro CD y no cuentan en el potencial.`);
    if (g.tPot < g.tM - 0.5) lectura.push(`Aun habilitando los no aptos faltan ${f0(g.tM - g.tPot)} unid.: se requiere stock adicional (compra / tránsito) o redistribución entre CD.`);
    if (sumCls > 0) lectura.push(`El ${pc((g.cls[0] + g.cls[3]) / sumCls)} de la meta OSR está en SKU de alta rotación (AX / BX); el ${pc((g.cls[2] + g.cls[5] + g.cls[8]) / sumCls)} en clase Z.`);
    if (g.peorNom && g.peorCob < 0.999) lectura.push(`Departamento OSR más crítico: ${g.peorNom} (cubre el ${pc(g.peorCob)} de su meta).`);
  } else lectura.push('Ningún depto proyectado está en la lista de deptos OSR: el evento no tiene meta OSR.');

  return { carga, osr, hayCol, conf, proy, noEnc, deptos: proyectados, detalle, noAptos, g, lectura, fueraLog };
}

// ---------------------------------------------------------------------------------------------
// Paso 6: AB_GenerarAbastecimiento (lee RP_Detalle y, opcional, RP_NoAptos)
// ---------------------------------------------------------------------------------------------
// El traslado deja fuera de OSR al menos `ss` unidades de cada SKU (stock de seguridad en los demás CD): se toma como
// máximo el stock fuera menos ese mínimo; lo que no se toma por esa reserva se informa aparte del faltante sin stock.
// Con `minTras`, un SKU cuyo traslado posible es menor a ese mínimo no se mueve (no genera líneas ni asignado).
function abastecer(detalle, noAptos, incluirNoAptos, ss = 0, minTras = 0) {
  const req = [];
  for (const x of detalle) if (x.antes + x.durante > 0) req.push({ x, tipo: TIPOS.APTO, meta: x.meta, antes: x.antes, durante: x.durante });
  if (incluirNoAptos) for (const x of noAptos) {
    const b = Math.round(x.potAl), a = b - x.osr;
    if (a > 0) req.push({ x, tipo: TIPOS.HABILITAR, meta: b, antes: a, durante: 0 });
  }
  const picking = [];
  req.forEach((r, i) => {
    r.prioridad = i + 1;
    const ubs = r.x.origen.map((o) => ({ ...o, saldo: o.qty })).sort((a, b) => b.qty - a.qty);
    const usadas = new Set(), lineas = [];
    r.asignado = 0;
    let disp = Math.max(0, r.x.fuera - ss); // lo que se puede sacar dejando el stock de seguridad
    r.retenido = Math.min(r.antes + r.durante, Math.min(r.x.fuera, ss)); // tope de lo que la reserva puede dejar sin trasladar
    [r.antes, r.durante].forEach((need, ola) => {
      for (const u of ubs) {
        if (need <= 1e-6 || disp <= 1e-6) break;
        if (u.saldo <= 0) continue;
        const tome = Math.min(u.saldo, need, disp);
        disp -= tome;
        lineas.push({ ola: OLAS[ola], cd: u.cd, ubic: u.ubic, sku: r.x.sku, desc: r.x.desc, depto: r.x.depto, matriz: r.x.matriz, tipo: r.tipo,
          unidades: tome, stockAntes: u.saldo, saldo: u.saldo - tome, prioridad: r.prioridad });
        u.saldo -= tome; need -= tome; r.asignado += tome; usadas.add(u);
      }
    });
    r.total = r.antes + r.durante;
    // traslado menor al mínimo: no se mueve; esas unidades quedan como descartadas por el mínimo
    r.descartado = 0;
    if (minTras > 0 && r.asignado > 0 && r.asignado < minTras) {
      r.descartado = r.asignado; r.asignado = 0; lineas.length = 0; usadas.clear();
    }
    picking.push(...lineas);
    const pend = r.total - r.asignado - r.descartado < 0.5 ? 0 : r.total - r.asignado - r.descartado;
    // lo pendiente que se habría podido tomar sin la reserva queda como retenido; el resto es faltante real de stock
    r.retenido = Math.min(pend, Math.max(0, Math.min(r.x.fuera, ss)));
    r.faltante = Math.max(0, pend - r.retenido);
    r.nUb = usadas.size;
    r.estado = r.x.fuera <= 0 ? ESTADOS_AB.SIN : r.descartado > 0 ? ESTADOS_AB.MIN : r.faltante > 0 ? ESTADOS_AB.PARCIAL : r.retenido > 0 ? ESTADOS_AB.SS : ESTADOS_AB.COMPLETO;
  });
  picking.sort((a, b) => cmp(a.ola, b.ola) || cmp(a.cd, b.cd) || cmp(a.ubic, b.ubic));
  picking.forEach((l, i) => { l.nro = i + 1; });
  const s = (k) => req.reduce((t, r) => t + r[k], 0);
  const tot = { skus: req.length, aptos: req.filter((r) => r.tipo === TIPOS.APTO).length, total: s('total'), antes: s('antes'), durante: s('durante'),
    asignado: s('asignado'), faltante: s('faltante'), retenido: s('retenido'), descartado: s('descartado'), minTras, skusEfectivos: req.filter((r) => r.asignado > 0).length,
    skusDescartados: req.filter((r) => r.descartado > 0).length, ss, lineas: picking.length, ubicaciones: new Set(picking.map((l) => l.cd + '|' + l.ubic)).size };
  const porEstado = Object.values(ESTADOS_AB).map((e) => ({ estado: e, skus: req.filter((r) => r.estado === e).length, uni: req.filter((r) => r.estado === e).reduce((t, r) => t + r.total, 0) }));
  const porCd = Object.entries(picking.reduce((a, l) => { (a[l.cd] ??= [0, 0])[l.ola === OLAS[0] ? 0 : 1] += l.unidades; return a; }, {}))
    .map(([cd, [antes, durante]]) => ({ cd, antes, durante, total: antes + durante })).sort((a, b) => b.total - a.total);
  return { req, picking, tot, porEstado, porCd };
}

/** Espacio que el evento libera en OSR (recall): SKU con meta cuya extracción proyectada es al menos el umbral del stock que
 *  tendrán en OSR después del traslado. Con la distribución de totes cargada, se estiman los totes que se desocupan. */
async function recallOsr(detalle, req, umbral) {
  const tras = new Map(req.map((r) => [r.x.sku, r.asignado]));
  let porTote = new Map();
  try {
    const { rows } = await q('SELECT sku, stock::float8 AS stock, full_t + half_t / 2.0 + quarter_t / 4.0 AS totes FROM osr_totes');
    porTote = new Map(rows.filter((x) => x.totes > 0 && x.stock > 0).map((x) => [skuKey(x.sku), x.stock / x.totes]));
  } catch { /* sin distribución de totes */ }
  const l = [];
  for (const x of detalle) {
    if (!(x.meta > 0)) continue;
    const post = x.osr + (tras.get(x.sku) || 0);
    if (!(post > 0)) continue;
    const ext = Math.min(1, x.meta / post);
    if (ext < umbral) continue;
    const pt = porTote.get(skuKey(x.sku)) || null;
    l.push({ sku: x.sku, desc: x.desc, depto: x.cat.nom, matriz: x.matriz, osr: x.osr, traslado: tras.get(x.sku) || 0, post, meta: x.meta, ext,
      queda: Math.max(0, post - x.meta), porTote: pt, totes: pt ? Math.min(post, x.meta) / pt : null });
  }
  l.sort((a, b) => b.ext - a.ext || b.meta - a.meta || cmp(a.sku, b.sku));
  const sum = (k) => l.reduce((t, x) => t + (x[k] || 0), 0);
  return { umbral, skus: l.length, post: sum('post'), libera: l.reduce((t, x) => t + Math.min(x.post, x.meta), 0), queda: sum('queda'),
    totes: l.some((x) => x.totes !== null) ? sum('totes') : null, conTotes: l.filter((x) => x.totes !== null).length, filas: l };
}

const minDe = (params) => Math.max(0, Number(params.minTras) || 0);
const ssDe = (params) => (params.ssFuera !== undefined && params.ssFuera !== '' ? Math.max(0, Number(params.ssFuera) || 0) : SS_FUERA);
const umbralDe = (params) => (params.umbralRecall !== undefined && params.umbralRecall !== '' ? pctNum(params.umbralRecall) : UMBRAL_RECALL);

// ---------------------------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------------------------
const filaDep = (c) => ({ nom: c.nom, cod: c.cod, osr: c.osr, proy: c.proy, pct: c.pct, meta: c.meta, uAp: c.uAp, uNo: c.uNo, pctNo: c.proy ? c.uNo / c.proy : 0,
  osrStock: c.osrStock, cap: c.cap, asig: c.asig, yaOsr: c.yaOsr, cob: c.meta > 0 ? c.asig / c.meta : null, pot: c.meta > 0 ? c.asigPot / c.meta : null, brecha: c.brecha,
  antes: c.antes, durante: c.durante, estado: c.estado, nE: c.nE, nNoV: c.nNoV, unNo: c.unNo, cls: c.cls });
const filaSku = (x) => ({ prioridad: x.prioridad, depto: x.cat.nom, sku: x.sku, desc: x.desc, abc: x.abc, xyz: x.xyz, matriz: x.matriz, vta: x.vta, st: x.st,
  peso: x.peso, partic: x.partic, motivo: x.motivo, osr: x.osr, fuera: x.fuera, ideal: x.ideal, meta: x.meta, previa: x.previa, antes: x.antes, durante: x.durante, exced: x.exced, estado: x.estado });
const filaNo = (x) => ({ prioridad: x.prioridad, depto: x.cat.nom, sku: x.sku, desc: x.desc, matriz: x.matriz, vta: x.vta, pctVenta: x.pctVenta, unAtr: x.unAtr, qty: x.qty,
  osr: x.osr, log: x.log || '(vacío)', potAl: x.potAl, impacto: x.impacto, recomendacion: x.recomendacion });
const filaReq = (r) => ({ prioridad: r.prioridad, depto: r.x.depto, sku: r.x.sku, desc: r.x.desc, matriz: r.x.matriz, tipo: r.tipo, meta: r.meta, osr: r.x.osr,
  antes: r.antes, durante: r.durante, total: r.total, fuera: r.x.fuera, asignado: r.asignado, retenido: r.retenido, descartado: r.descartado, faltante: r.faltante, nUb: r.nUb, estado: r.estado });

export async function simularAbastecimiento(params = {}) {
  const r = await reabasto(params);
  if (r.sinProyeccion) return r;
  const incluir = params.incluirNoAptos === true || params.incluirNoAptos === '1';
  const ab = abastecer(r.detalle, r.noAptos, incluir, ssDe(params), minDe(params));
  const rc = await recallOsr(r.detalle, ab.req, umbralDe(params));
  // depto: uno o varios (separados por '|')
  const deps = new Set(txt(params.depto).split('|').map((x) => x.trim()).filter(Boolean)), est = txt(params.estado);
  const enDep = (x) => !deps.size || deps.has(x.cat.nom);
  const det = r.detalle.filter((x) => enDep(x) && (!est || x.estado === est));
  const no = r.noAptos.filter((x) => enDep(x) && (!est || x.impacto === est));
  const req = ab.req.filter((q2) => enDep(q2.x) && (!est || q2.estado === est));
  const skusReq = new Set(req.map((q2) => q2.x.sku));
  const pick = ab.picking.filter((l) => skusReq.has(l.sku));
  const cuenta = (l, k) => Object.entries(l.reduce((a, x) => ({ ...a, [x[k]]: (a[x[k]] || 0) + 1 }), {})).map(([e, n]) => ({ e, n }));
  return {
    carga: r.carga, osr: r.osr, hayCol: r.hayCol, conf: { ...r.conf, olas: r.conf.olas }, incluirNoAptos: incluir,
    proy: { evento: r.proy.evento, archivo: r.proy.archivo, hoja: r.proy.hoja || "", version: r.proy.version || "", cargado: r.proy.cargado, filas: r.proy.filas.length }, noEnc: r.noEnc,
    g: r.g, lectura: r.lectura, fueraLog: r.fueraLog, deptos: r.deptos.map(filaDep),
    estadosDet: cuenta(r.detalle, 'estado'), estadosNo: cuenta(r.noAptos, 'impacto'),
    detalle: { total: det.length, filas: det.slice(0, 500).map(filaSku) },
    noAptos: { total: no.length, filas: no.slice(0, 500).map(filaNo) },
    ab: { tot: ab.tot, porEstado: ab.porEstado, porCd: ab.porCd, total: req.length, filas: req.slice(0, 500).map(filaReq), lineas: pick.length, picking: pick.slice(0, 500) },
    recall: (() => { const f = rc.filas.filter((x) => !deps.size || deps.has(x.depto)); return { ...rc, total: f.length, filas: f.slice(0, 500) }; })(),
  };
}

/** Reabasto con su lista de traslado (la usa el sugerido en totes); ab = null sin proyección */
/** Meta OSR por SKU según la proyección del evento (Pro_Evt), sin armar el traslado: para el reporte del evento */
export async function reabastoProyeccion(params = {}) { return reabasto(params); }

export async function reabastoYTraslado(params = {}) {
  const r = await reabasto(params);
  if (r.sinProyeccion) return { r, ab: null };
  const incluir = params.incluirNoAptos === true || params.incluirNoAptos === '1';
  return { r, ab: abastecer(r.detalle, r.noAptos, incluir, ssDe(params), minDe(params)) };
}

export async function archivoAbastecimiento(params = {}) {
  const r = await reabasto(params);
  if (r.sinProyeccion) throw Object.assign(new Error('Carga primero la proyección del evento (Pro_Evt).'), { status: 400 });
  const incluir = params.incluirNoAptos === true || params.incluirNoAptos === '1';
  const ab = abastecer(r.detalle, r.noAptos, incluir, ssDe(params), minDe(params));
  const rc = await recallOsr(r.detalle, ab.req, umbralDe(params));
  // mismos filtros de la pantalla (depto, uno o varios, y estado): se aplican a las hojas de detalle, igual que en la simulación
  const deps = new Set(txt(params.depto).split('|').map((x) => x.trim()).filter(Boolean)), est = txt(params.estado);
  const enDep = (x) => !deps.size || deps.has(x.cat.nom);
  const detF = r.detalle.filter((x) => enDep(x) && (!est || x.estado === est));
  const noF = r.noAptos.filter((x) => enDep(x) && (!est || x.impacto === est));
  const req = ab.req.filter((q2) => enDep(q2.x) && (!est || q2.estado === est));
  const skusReq = new Set(req.map((q2) => q2.x.sku));
  const pickF = ab.picking.filter((l) => skusReq.has(l.sku));
  const rcF = rc.filas.filter((x) => !deps.size || deps.has(x.depto));
  const sumR = (k) => req.reduce((s, q2) => s + (q2[k] || 0), 0);
  const filtrado = deps.size > 0 || !!est;
  const { g, conf } = r, gen = `Generado ${fmtFecha(hoyIso())}`, pc = (v) => `${Math.round(v * 1000) / 10}%`;
  const R1 = (v) => Math.round(v * 10) / 10;

  const ger = [
    ['RESUMEN GERENCIAL · REABASTO OSR PARA EL EVENTO'],
    [`Objetivo: que el OSR pickee el ${pc(conf.pctG)} del volumen proyectado en los deptos que se trabajan en OSR${conf.colchon > 0 ? ` (+ colchón ${pc(conf.colchon)})` : ''}  |  Proyección: ${r.proy.archivo} (${r.proy.evento})  |  ${gen}`],
    [],
    ['Unidades en el archivo', 'Sin SKU en la Base (no entran)', 'Unidades proyectadas (total evento)', 'Proyectado en deptos OSR', 'Meta OSR', 'Stock actual en OSR (deptos proyectados)', '% de la meta OSR cubierta con stock actual'],
    [g.tArch, g.tNoEnc, g.tP, g.tPO, g.tM, g.tOsr, g.cob],
    ['Brecha vs meta OSR (unid.)', 'Subir al OSR antes del evento', 'Reponer en OSR durante el evento', 'SKU no aptos OSR con venta (deptos OSR)', '% del proyectado pickeable desde OSR (hoy / habilitando no aptos)'],
    [Math.round(g.brecha), g.tAn, g.tD, g.tNoV, `${pc(g.pHoy)} / ${pc(g.pPot)}`],
    [],
    ['LECTURA'],
    ...r.lectura.map((l) => ['• ' + l]),
    [],
    ['DEPARTAMENTOS OSR (ordenados por brecha)'],
    ['Departamento', 'Unid. proyectadas', 'Stock actual en OSR', 'Meta OSR', 'Meta cubierta con stock', '% meta cubierta', '% potencial habilitando no aptos', 'Brecha (unid.)', 'SKU no aptos con venta', 'Unid. proyectadas en no aptos'],
    ...r.deptos.filter((c) => c.osr).sort((a, b) => b.brecha - a.brecha || b.proy - a.proy)
      .map((c) => [c.nom, c.proy, c.osrStock, c.meta, Math.round(c.asig), c.meta ? c.asig / c.meta : '', c.meta ? c.asigPot / c.meta : '', c.brecha, c.nNoV, Math.round(c.unNo)]),
    [],
    ['DEPARTAMENTOS PROYECTADOS FUERA DE LA LISTA OSR (se pickean desde otros CD)'],
    ['Departamento', 'Unid. proyectadas', '% del total proyectado', 'Stock actual en OSR', 'Observación'],
    ...r.deptos.filter((c) => !c.osr).sort((a, b) => b.proy - a.proy || b.osrStock - a.osrStock)
      .map((c) => [c.nom, c.proy, g.tP ? c.proy / g.tP : '', c.osrStock, c.osrStock > 0 ? 'Tiene stock en OSR estando fuera de la lista: revisar' : 'Fuera de alcance OSR']),
    [],
    ['TOP 10 SKU NO APTOS OSR CON MAYOR IMPACTO (detalle completo en RP_NoAptos)'],
    ['Departamento', 'SKU', 'Descripción', 'ABC-XYZ', 'Ventas mes', 'Stock total', 'Unid. proyectadas atribuibles', 'Aporte potencial meta OSR', 'LOGISTICA_OSR'],
    ...r.noAptos.filter((x) => x.vta > 0).sort((a, b) => b.potAl - a.potAl || b.vta - a.vta).slice(0, 10)
      .map((x) => [x.cat.nom, x.sku, x.desc, x.matriz, x.vta, x.qty, Math.round(x.unAtr), Math.round(x.potAl), x.log || '(vacío)']),
  ];
  if (r.noEnc.length) ger.push([], ['Sin SKU en la base: ' + r.noEnc.join(' | ').slice(0, 800)]);

  const res = [
    [`REABASTO OSR SEGÚN PROYECCIÓN DEL EVENTO (${r.proy.evento})`],
    [`Meta: el OSR despacha el ${pc(conf.pctG)} de lo proyectado${conf.colchon > 0 ? ` + colchón ${pc(conf.colchon)}` : ''}  |  Clases: ${conf.clases}  |  Confianza XYZ: X ${conf.pesos.X}, Y ${conf.pesos.Y}, Z ${conf.pesos.Z}  |  Olas de carga: ${conf.olas}  |  Todas las cifras en unidades  |  ${gen}`],
    [],
    ['Departamento (DESC_DEPTO)', 'Unid. proyectadas', '% OSR', 'Meta OSR (unid.)', 'Unid. proyectadas en SKU aptos', 'Unid. proyectadas en SKU no aptos', '% proyectado en SKU no aptos',
      'Stock actual en OSR (unid.)', 'Stock total SKU aptos (unid.)', 'Meta cubierta con stock (unid.)', 'Cobertura alcanzable', 'Brecha (unid.)', 'Subir antes del evento (unid.)', 'Reponer durante evento (unid.)', 'Estado'],
    ...r.deptos.map((c) => [c.nom, c.proy, c.pct, c.meta, c.uAp, c.uNo, c.proy ? c.uNo / c.proy : '', c.osrStock, c.cap, Math.round(c.asig), c.meta ? c.asig / c.meta : '', c.brecha, c.antes, c.durante, c.estado]),
    ['TOTAL', g.tP, g.tP ? g.tM / g.tP : '', g.tM, r.deptos.reduce((s, c) => s + c.uAp, 0), r.deptos.reduce((s, c) => s + c.uNo, 0), '', r.deptos.reduce((s, c) => s + c.osrStock, 0),
      r.deptos.reduce((s, c) => s + c.cap, 0), Math.round(g.tA), g.tM ? g.tA / g.tM : '', Math.round(g.brecha), g.tAn, g.tD, ''],
    [], ['Meta OSR por clase ABC-XYZ (unidades)'],
    ['Departamento', ...CLASES9, '% en clase AX'],
    ...r.deptos.map((c) => { const t = c.cls.reduce((s, v) => s + v, 0); return [c.nom, ...c.cls, t ? c.cls[0] / t : '']; }),
    [],
    ["Cómo leer: todas las cifras son unidades. 'Unid. proyectadas en SKU aptos / no aptos' reparte lo proyectado del depto según el peso de esos SKU en la venta. 'Cobertura alcanzable' = parte de la meta que se cubre con el stock que existe hoy en SKU aptos. Si es baja y '% proyectado en SKU no aptos' es alto, la palanca es habilitar esos SKU en OSR (LOGISTICA_OSR), no comprar más."],
  ];

  const det = [
    ['Prioridad', 'Departamento', 'SKU', 'Descripción', 'ABC', 'XYZ', 'ABC-XYZ', 'Ventas mes', 'Sell-through mes', 'Confianza XYZ', 'Particip. en depto', 'Motivo apto OSR', 'Stock en OSR',
      'Stock fuera OSR', 'Meta ideal', 'Meta OSR (unid.)', 'Carga previa', 'Subir antes del evento', 'Reponer durante evento', 'Excedente en OSR', 'Estado'],
    ...(detF.length ? detF.map((x) => [x.prioridad, x.cat.nom, x.sku, x.desc, x.abc, x.xyz, x.matriz, x.vta, x.st, x.peso, x.partic, x.motivo, x.osr, x.fuera,
      R1(x.ideal), x.meta, x.previa, x.antes, x.durante, x.exced, x.estado]) : [['No hay SKU aptos OSR en los departamentos de la proyección.']]),
  ];

  const no = [
    ['Prioridad', 'Departamento', 'SKU', 'Descripción', 'ABC', 'XYZ', 'ABC-XYZ', 'Ventas mes', '% venta del depto', 'Unid. proyectadas atribuibles', 'Stock total', 'Stock en OSR',
      'LOGISTICA_OSR', 'Aporte potencial a meta OSR', 'Impacto', 'Recomendación'],
    ...(noF.length ? noF.map((x) => [x.prioridad, x.cat.nom, x.sku, x.desc, x.abc, x.xyz, x.matriz, x.vta, x.pctVenta, Math.round(x.unAtr), x.qty, x.osr,
      x.log || '(vacío)', Math.round(x.potAl), x.impacto, x.recomendacion]) : [['Todos los SKU de los departamentos proyectados son aptos para OSR.']]),
  ];

  const t = ab.tot, pe = ab.porEstado;
  const abr = [
    ['SUGERENCIA DE ABASTECIMIENTO OSR · POR SKU'],
    [`Base: RP_Detalle${incluir ? ' + RP_NoAptos' : ''}  |  Todas las cifras en unidades  |  Origen: ubicaciones fuera del OSR (CD <> ${r.osr})  |  ${gen}`],
    [`SKU: ${t.skus}  ·  Completos: ${pe[0].skus}  ·  Parciales: ${pe[1].skus}  ·  Limitados por stock de seguridad: ${pe[2].skus}  ·  Bajo el mínimo a trasladar (${t.minTras} u.): ${pe[3].skus}, ${t.descartado} u.  ·  Sin stock fuera OSR: ${pe[4].skus}  ·  Requeridas: ${t.total}  ·  Asignadas: ${t.asignado}${t.total ? ` (${pc(t.asignado / t.total)})` : ''}  ·  Retenidas por stock de seguridad (${t.ss} u. por SKU fuera de OSR): ${t.retenido}  ·  Faltante: ${t.faltante}  ·  Líneas de traslado: ${t.lineas}`],
    [],
    ['Prioridad', 'Departamento', 'SKU', 'Descripción', 'ABC-XYZ', 'Tipo', 'Meta OSR (unid.)', 'Stock en OSR (unid.)', 'Subir antes del evento (unid.)', 'Reponer durante evento (unid.)',
      'Total a abastecer (unid.)', 'Stock fuera OSR (unid.)', 'Asignado desde ubicaciones (unid.)', 'Bajo el mínimo a trasladar (unid.)', 'Retenido por stock de seguridad (unid.)', 'Faltante (unid.)', 'Ubicaciones origen', 'Estado'],
    ...req.map((q2) => [q2.prioridad, q2.x.depto, q2.x.sku, q2.x.desc, q2.x.matriz, q2.tipo, q2.meta, q2.x.osr, q2.antes, q2.durante, q2.total, q2.x.fuera, q2.asignado, q2.descartado, q2.retenido, q2.faltante, q2.nUb, q2.estado]),
    ['TOTAL', '', '', '', '', '', req.reduce((s, q2) => s + q2.meta, 0), req.reduce((s, q2) => s + q2.x.osr, 0), filtrado ? sumR('antes') : t.antes, filtrado ? sumR('durante') : t.durante, filtrado ? sumR('total') : t.total, req.reduce((s, q2) => s + q2.x.fuera, 0),
      filtrado ? sumR('asignado') : t.asignado, filtrado ? sumR('descartado') : t.descartado, filtrado ? sumR('retenido') : t.retenido, filtrado ? sumR('faltante') : t.faltante, req.reduce((s, q2) => s + q2.nUb, 0), filtrado ? `Filtro: ${[...deps].join(', ')}${est ? ` · ${est}` : ''}` : ''],
    [],
    ["Cómo leer: 'Total a abastecer' = unidades que deben llegar al OSR para cumplir la meta del SKU (antes del evento + reposición durante el evento). 'Faltante' = unidades que no existen hoy fuera del OSR: requieren compra, tránsito o redistribución. La lista de traslado ubicación por ubicación está en AB_Picking."],
  ];

  const pick = [
    ['LISTA DE TRASLADO AL OSR · POR UBICACIÓN DE ORIGEN'],
    [`Ordenada por ola, CD de origen y ubicación (ruta de picking)  |  Se toma primero la ubicación con más unidades del SKU  |  Total a mover: ${t.asignado} unid. en ${t.lineas} líneas  |  ${gen}`],
    [incluir && ab.req.some((q2) => q2.tipo === TIPOS.HABILITAR) ? "Las líneas con Tipo 'REQUIERE HABILITAR OSR' solo se mueven después de habilitar el SKU en LOGISTICA_OSR." : ''],
    [],
    ['Nro', 'Ola', 'CD origen', 'Ubicación origen', 'SKU', 'Descripción', 'Departamento', 'ABC-XYZ', 'Tipo', 'Unid. a mover', 'Stock en ubicación al retirar', 'Saldo en ubicación', 'Prioridad SKU', 'Movido (SI/NO)'],
    ...(pickF.length ? pickF.map((l) => [l.nro, l.ola, l.cd, l.ubic, l.sku, l.desc, l.depto, l.matriz, l.tipo, l.unidades, l.stockAntes, l.saldo, l.prioridad, ''])
      : [['No hay stock fuera del OSR para los SKU requeridos: todo el requerimiento queda como faltante (ver AB_Resumen).']]),
    ...(pickF.length ? [['TOTAL', '', '', '', '', '', '', '', '', filtrado ? pickF.reduce((s, l) => s + (l.unidades || 0), 0) : t.asignado]] : []),
  ];

  const rec = [
    [`ESPACIO QUE SE LIBERA EN OSR DURANTE EL EVENTO · SKU que extraen al menos el ${pc(rc.umbral)} de su stock en OSR`],
    [`SKU: ${rc.skus}  ·  Stock en OSR tras el traslado: ${Math.round(rc.post)}  ·  Unidades que se extraen: ${Math.round(rc.libera)}${rc.totes !== null ? `  ·  Totes que se desocupan (estimado, ${rc.conTotes} SKU con distribución): ${Math.round(rc.totes)}` : ''}  |  ${gen}`],
    [],
    ['SKU', 'Descripción', 'Departamento', 'ABC-XYZ', 'Stock en OSR hoy', 'Traslado al OSR', 'Stock en OSR tras el traslado', 'Meta OSR (extracción proyectada)', '% de extracción', 'Queda en OSR al final', 'Unid. por tote', 'Totes que se desocupan'],
    ...rcF.map((x) => [x.sku, x.desc, x.depto, x.matriz, x.osr, x.traslado, x.post, x.meta, Math.round(x.ext * 1000) / 10, x.queda, x.porTote ? R1(x.porTote) : '', x.totes !== null ? R1(x.totes) : '']),
    [],
    ['Cómo leer: estos SKU vacían buena parte de su espacio durante el evento; ese espacio puede reservarse para reponer o ingresar más stock sin arriesgar la capacidad del OSR.'],
  ];

  const evento = normTxt(r.proy.evento).slice(0, 30) || 'Evento';
  return {
    buffer: libro([
      ['RP_Gerencial', ger, [34, 16, 16, 16, 16, 14, 16, 14, 14, 16]],
      ['RP_Resumen', res, [32, 14, 8, 12, 14, 14, 12, 14, 14, 14, 12, 12, 14, 14, 24]],
      ['RP_Detalle', det, [9, 26, 14, 40, 6, 6, 8, 10, 10, 10, 10, 24, 10, 10, 10, 11, 10, 12, 12, 11, 24]],
      ['RP_NoAptos', no, [9, 26, 14, 40, 6, 6, 8, 10, 10, 12, 10, 10, 14, 14, 10, 46]],
      ['AB_Resumen', abr, [9, 26, 14, 40, 9, 22, 11, 11, 13, 13, 13, 13, 14, 13, 13, 11, 11, 24]],
      ['AB_Espacio', rec, [14, 40, 26, 9, 12, 12, 14, 14, 11, 12, 10, 12]],
      ['AB_Picking', pick, [7, 20, 10, 16, 14, 40, 24, 9, 22, 11, 13, 13, 10, 11]],
    ]),
    nombre: `Reabasto_OSR_${evento}_${hoyIso()}.xlsx`,
  };
}
