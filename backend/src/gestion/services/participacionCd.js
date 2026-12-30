// Participación de la venta por CD. El archivo de pedidos/despachos (SKU, QTY_PICKING, DPTO, CD_PICKING, TIPO_PICKING,
// FECHA_SALIDA...) se agrega por día de salida, CD de picking, tipo de picking y SKU. La vista muestra unidades y %
// por CD y por depto, y simula qué SKU aptos para OSR que hoy no están en OSR hay que ingresar para llegar a un
// target de participación del OSR: al ingresar un SKU se supone que el OSR pasa a despachar toda su venta.
import XLSX from 'xlsx';
import zlib from 'node:zlib';
import { Readable } from 'node:stream';
import { q, tx } from '../db.js';
import { leerParametros } from './parametros.js';
import { baseSku, digitos, deptosPrioritarios, pctNum } from './abastecimientoOsr.js';
import { buscarCol } from '../engine/base.js';
import { txt, up, num, cmp, aIso, hoyIso, fmtFecha } from '../engine/util.js';
import { libro } from './tareas.js';

const AL = {
  sku: 'SKU|COD SKU|CODIGO SKU',
  desc: 'DESCRIPCION|DESC SKU|DESCRIPCION SKU',
  qtyPick: 'QTY_PICKING|QTY PICKING',
  qty: 'QTY|QTY_SOLICITADA|CANTIDAD',     // lo pedido de la línea (solo para el Fill rate)
  dpto: 'DPTO|DEPTO|DEPARTAMENTO',
  cd: 'CD_PICKING|CD PICKING',
  facility: 'FACILITY',
  tipo: 'TIPO_PICKING|TIPO PICKING',
  estado: 'DESC_ESTADO|ESTADO',
  pedido: 'SOLICITUD|PEDIDO|NRO PEDIDO',
  fecha: 'FECHA_SALIDA|FECHA SALIDA|FECHA_VENTA',
  fechaPick: 'FECHA_PICKING|FECHA PICKING',
};
export const TIPOS_PICKING = ['TAREA', 'ETIQUETA'];
export const TEMPS = ['T', 'V', 'I', 'SIN'];
export const NOM_TEMP = { T: 'Toda temporada', V: 'Verano', I: 'Invierno', SIN: 'Sin temporada' };
// Logística OSR del SKU en la Base: Y = apto para OSR; NO = N, REVISION u otro valor; SIN = no está en la Base
export const NOM_LOG = { Y: 'Logística OSR = Y', NO: 'Sin Y (N, REVISION…)', SIN: 'No está en la Base' };
/** Temporada que corre en una fecha (AAAA-MM-DD) según los meses de verano del parámetro. */
export function temporadaDe(fecha, mesesVerano) {
  const mes = Number(String(fecha || hoyIso()).slice(5, 7));
  const v = String(mesesVerano || '9,10,11,12,1,2').split(/[,;\s]+/).map(Number).filter((m) => m >= 1 && m <= 12);
  return v.includes(mes) ? 'V' : 'I';
}
export const ESTADOS = { EN: 'YA EN OSR', CAND: 'APTO SIN OSR', NO: 'NO APTO OSR', SIN_STOCK: 'NO ESTÁ EN LA BASE', SIN_VAL: 'SIN VALIDAR (sin Base)' };
const LIMITE = 500;

export const skuKey = (s) => txt(s).replace(/\.0+$/, '').replace(/^0+(?=\d)/, '');
const tipoDe = (s) => { const t = up(s); return t.includes('TAREA') ? 'TAREA' : t.includes('ETIQ') ? 'ETIQUETA' : t || '(SIN TIPO)'; };
const error = (m) => Object.assign(new Error(m), { status: 400 });

// ---------------------------------------------------------------------------------------------
// Carga del archivo: se reemplazan los días de venta que trae el archivo (se pueden ir sumando periodos)
// ---------------------------------------------------------------------------------------------
export async function cargarVentaCd(buffer, archivo) {
  return guardarVentaCd(await leerTabla(buffer), archivo);
}

/** Carga desde filas ya leídas (p. ej. de SQL Server): objetos con las columnas como encabezados. */
export async function cargarVentaCdFilas(objetos, archivo, opciones = {}) {
  const enc = Object.keys(objetos[0] || {});
  const c = columnas(enc);
  if (!reconoce(c)) throw error(`No reconocí las columnas: deben venir SKU, QTY_PICKING y CD_PICKING (o FACILITY). Llegaron: ${enc.join(', ')}.`);
  return guardarVentaCd({ hoja: 'SQL', enc, c, filas: () => objetos.map((o) => enc.map((k) => o[k])) }, archivo, opciones);
}

/**
 * «proteger»: para fuentes con ventana móvil (tabla REPORTE_PKT_PICKING), un día de salida ya pasado no se reemplaza si trae
 * menos unidades que las ya cargadas: la fuente empezó a descartar ese día y se perdería picking.
 */
async function guardarVentaCd(t, archivo, { proteger = false } = {}) {
  const { c } = t;
  const ag = new Map();
  const ped = new Map(); // pedido (SOLICITUD) → tipos de picking (1 = tarea, 2 = etiqueta), fecha y SKU
  let filas = 0, sinFecha = 0, anuladas = 0;
  // Fill rate por día de salida (todos los tipos juntos, para no contar dos veces un pedido mixto): líneas cerradas (pickeadas o canceladas), unidades pedidas y pickeadas, pedidos
  const fill = new Map();
  for await (const r of t.filas()) {
    const sku = skuKey(r[c.sku]);
    if (!sku) continue;
    const anul = c.estado >= 0 && /CANCEL|ANULAD/.test(up(r[c.estado]));
    // las unidades son solo QTY_PICKING (lo pickeado, igual que la tabla dinámica "Suma de QTY_PICKING"); QTY solo para el Fill rate
    const u = num(r[c.qtyPick]);
    const tipo = c.tipo >= 0 ? tipoDe(r[c.tipo]) : '(SIN TIPO)';
    // fecha de picking (el día que trabajó el CD) y de salida al cliente; sin columna de salida se usa la de picking
    const fechaPick = c.fechaPick >= 0 ? aIso(r[c.fechaPick]) : null;
    const fecha = c.fecha >= 0 ? aIso(r[c.fecha]) : fechaPick;
    if (anul || u > 0) {
      const kf = String(fecha);
      let f = fill.get(kf);
      if (!f) fill.set(kf, f = { fecha, tipo: 'TODOS', lineas: 0, anul: 0, uPed: 0, uPick: 0, uAnul: 0, ped: new Map() });
      const qp = c.qty >= 0 ? num(r[c.qty]) : 0;
      f.lineas++; f.uPed += qp;
      if (anul) { f.anul++; f.uAnul += qp; } else f.uPick += u;
      const nPed = c.pedido >= 0 ? txt(r[c.pedido]) : '';
      if (nPed) f.ped.set(nPed, (f.ped.get(nPed) || false) || anul);
    }
    if (anul) { anuladas++; continue; }
    if (!(u > 0)) continue;
    const cd = (c.cd >= 0 ? up(r[c.cd]) : up(r[c.facility])) || '(SIN CD)';
    if (!fecha) sinFecha++;
    const k = `${fecha}|${fechaPick}|${cd}|${tipo}|${sku}`;
    let x = ag.get(k);
    if (!x) ag.set(k, x = { fecha, fechaPick, cd, tipo, sku, dpto: c.dpto >= 0 ? txt(r[c.dpto]) : '', desc: c.desc >= 0 ? txt(r[c.desc]) : '', u: 0, l: 0 });
    x.u += u; x.l++;
    filas++;
    const nPed = c.pedido >= 0 ? txt(r[c.pedido]) : '';
    if (nPed) {
      let o = ped.get(nPed);
      if (!o) ped.set(nPed, o = { fecha, m: 0, skus: new Set() });
      o.m |= tipo === 'TAREA' ? 1 : tipo === 'ETIQUETA' ? 2 : 0;
      o.skus.add(sku);
    }
  }
  if (!filas) throw error('El archivo no tiene líneas con SKU y unidades pickeadas.');
  let regs = [...ag.values()];
  // días ya pasados que la fuente trae incompletos (menos unidades que lo ya cargado): se dejan como estaban
  const omitidos = [];
  if (proteger) {
    const hoy = hoyIso();
    const uDia = new Map();
    for (const x of regs) if (x.fecha && x.fecha < hoy) uDia.set(x.fecha, (uDia.get(x.fecha) || 0) + x.u);
    if (uDia.size) {
      const { rows } = await q('SELECT fecha::text AS f, sum(unidades)::float8 AS u FROM venta_cd WHERE fecha = ANY($1::date[]) GROUP BY 1', [[...uDia.keys()]]);
      for (const r of rows) if (r.u > (uDia.get(r.f) || 0) + 0.5) omitidos.push({ fecha: r.f, cargadas: Math.round(r.u), fuente: Math.round(uDia.get(r.f) || 0) });
    }
    if (omitidos.length) {
      const fuera = new Set(omitidos.map((o) => o.fecha));
      regs = regs.filter((x) => !fuera.has(x.fecha));
      for (const [k, o] of ped) if (fuera.has(o.fecha)) ped.delete(k);
      for (const [k, f] of fill) if (fuera.has(f.fecha)) fill.delete(k);
    }
  }
  const fechas = [...new Set(regs.map((x) => x.fecha).filter(Boolean))].sort();
  // pedidos por SKU y cuántos de ellos mezclan tarea y etiqueta
  const pk = new Map();
  let mixtos = 0;
  for (const o of ped.values()) {
    if (o.m === 3) mixtos++;
    for (const sku of o.skus) {
      const k = `${o.fecha}|${sku}`;
      let x = pk.get(k);
      if (!x) pk.set(k, x = { fecha: o.fecha, sku, n: 0, mix: 0 });
      x.n++; if (o.m === 3) x.mix++;
    }
  }
  const regsPed = [...pk.values()];
  const regsFill = [...fill.values()];
  const fechasFill = [...new Set([...fechas, ...regsFill.map((x) => x.fecha).filter(Boolean)])];
  await tx(async (cn) => {
    await cn.query('DELETE FROM venta_cd WHERE fecha = ANY($1::date[])', [fechas]);
    await cn.query('DELETE FROM venta_cd_ped WHERE fecha = ANY($1::date[])', [fechas]);
    await cn.query('DELETE FROM venta_cd_fill WHERE fecha = ANY($1::date[])', [fechasFill]);
    if (sinFecha) { await cn.query('DELETE FROM venta_cd WHERE fecha IS NULL'); await cn.query('DELETE FROM venta_cd_ped WHERE fecha IS NULL'); await cn.query('DELETE FROM venta_cd_fill WHERE fecha IS NULL'); }
    if (regsFill.length) {
      await cn.query(`INSERT INTO venta_cd_fill (fecha, tipo, lineas, lineas_anul, u_pedida, u_pick, u_anul, pedidos, pedidos_incompletos, con_qty)
        SELECT *, $10::boolean FROM unnest($1::date[], $2::text[], $3::int[], $4::int[], $5::numeric[], $6::numeric[], $7::numeric[], $8::int[], $9::int[])`,
      [regsFill.map((x) => x.fecha), regsFill.map((x) => x.tipo), regsFill.map((x) => x.lineas), regsFill.map((x) => x.anul), regsFill.map((x) => x.uPed),
        regsFill.map((x) => x.uPick), regsFill.map((x) => x.uAnul), regsFill.map((x) => x.ped.size), regsFill.map((x) => [...x.ped.values()].filter(Boolean).length), c.qty >= 0]);
    }
    for (let i = 0; i < regsPed.length; i += 5000) {
      const l = regsPed.slice(i, i + 5000);
      await cn.query('INSERT INTO venta_cd_ped (fecha, sku, pedidos, mixtos) SELECT * FROM unnest($1::date[], $2::text[], $3::int[], $4::int[])',
        [l.map((x) => x.fecha), l.map((x) => x.sku), l.map((x) => x.n), l.map((x) => x.mix)]);
    }
    for (let i = 0; i < regs.length; i += 5000) {
      const l = regs.slice(i, i + 5000);
      await cn.query(`INSERT INTO venta_cd (fecha, cd, tipo, sku, dpto, descripcion, unidades, lineas, fecha_pick, pick_cargado)
        SELECT *, $10::boolean FROM unnest($1::date[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::numeric[], $8::int[], $9::date[])`,
      [l.map((x) => x.fecha), l.map((x) => x.cd), l.map((x) => x.tipo), l.map((x) => x.sku), l.map((x) => x.dpto), l.map((x) => x.desc), l.map((x) => x.u), l.map((x) => x.l), l.map((x) => x.fechaPick), c.fechaPick >= 0]);
    }
  });
  const lineasCerradas = regsFill.reduce((a, x) => a + x.lineas, 0);
  return { archivo, hoja: t.hoja, filas, anuladas, lineasCerradas, omitidos, fillConQty: c.qty >= 0, pedidos: ped.size, pedidosMixtos: mixtos, registros: regs.length, desde: fechas[0] || null, hasta: fechas[fechas.length - 1] || null, dias: fechas.length, sinFecha,
    unidades: 'QTY_PICKING', fecha: t.enc[c.fecha] || '', fechaPicking: c.fechaPick >= 0 ? t.enc[c.fechaPick] : '', tipos: [...new Set(regs.map((x) => x.tipo))].sort(cmp) };
}

const columnas = (enc) => Object.fromEntries(Object.entries(AL).map(([k, a]) => [k, buscarCol(enc, a)]));
const reconoce = (c) => c.sku >= 0 && c.qtyPick >= 0 && (c.cd >= 0 || c.facility >= 0);

/**
 * Detalle del archivo: una hoja con encabezados o, si el libro solo trae una tabla dinámica, su caché de registros.
 * Los .xlsx se leen por partes (hojas, textos compartidos y caché), así una hoja de cientos de MB no queda en memoria
 * como un solo texto (la librería XLSX la devolvía vacía). Los .xls y .csv se leen con XLSX.
 */
async function leerTabla(buffer) {
  const zip = entradasZip(buffer);
  const vistos = [];
  if (zip) {
    const rec = [...zip.values()].find((e) => /pivotCacheRecords\d*\.xml$/.test(e.nombre));
    const hojas = hojasXlsx(buffer, zip);
    const ss = hojas.length ? await textosCompartidos(buffer, zip) : [];
    for (const h of hojas) {
      const t = await tablaDeHoja(buffer, h, ss);
      if (t.c) return t;
      vistos.push(t.visto);
    }
    const t = rec ? cachePivot(buffer, zip) : null;
    if (t && reconoce(t.c)) return t;
    if (t?.enc?.length) vistos.push(`tabla dinámica: ${t.enc.join(', ')}`);
    else if (!rec && [...zip.values()].some((e) => /pivotCacheDefinition\d*\.xml$/.test(e.nombre))) {
      vistos.push('tabla dinámica sin datos de origen guardados (en Excel: Opciones de tabla dinámica → Datos → "Guardar datos de origen con el archivo", o doble clic en el Total general para sacar el detalle a una hoja)');
    }
  } else {
    const wb = XLSX.read(buffer, { type: 'buffer', dense: true });
    for (const n of wb.SheetNames) {
      const m = XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: true, defval: '' });
      for (let i = 0; i < Math.min(30, m.length); i++) {
        const c = columnas(m[i]);
        if (reconoce(c)) return { hoja: n, enc: m[i], c, filas: () => m.slice(i + 1) };
      }
      const enc = m.find((r) => r.filter((v) => txt(v)).length >= 2) || [];
      vistos.push(`hoja "${n}" (${m.length} filas): ${enc.filter((v) => txt(v)).slice(0, 12).join(', ') || 'vacía'}`);
    }
  }
  throw error(`No reconocí los encabezados: el archivo debe traer SKU, QTY_PICKING y CD_PICKING (o FACILITY), en una hoja o como origen de una tabla dinámica. Encontré: ${vistos.join(' · ') || 'nada legible'}.`);
}

/** Directorio de un .xlsx (zip): nombre → { método, tamaño comprimido / descomprimido, inicio de los datos }. null si no es zip. */
function entradasZip(b) {
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) if (b.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) return null;
  const n = b.readUInt16LE(eocd + 10);
  let p = b.readUInt32LE(eocd + 16);
  const m = new Map();
  for (let k = 0; k < n && b.readUInt32LE(p) === 0x02014b50; k++) {
    const lNom = b.readUInt16LE(p + 28), lExt = b.readUInt16LE(p + 30), lCom = b.readUInt16LE(p + 32);
    const nombre = b.toString('utf8', p + 46, p + 46 + lNom);
    const local = b.readUInt32LE(p + 42);
    const ini = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
    m.set(nombre, { nombre, metodo: b.readUInt16LE(p + 10), comp: b.readUInt32LE(p + 20), tam: b.readUInt32LE(p + 24), ini });
    p += 46 + lNom + lExt + lCom;
  }
  return m;
}
const crudo = (b, e) => b.subarray(e.ini, e.ini + e.comp);
const inflar = (b, e) => (e.metodo === 8 ? zlib.inflateRawSync(crudo(b, e)) : crudo(b, e));

/** Descomprime una entrada del zip por partes; cada trozo de texto termina justo después de una etiqueta de cierre. */
async function* trozosXml(buffer, e, cierre) {
  const fuente = Readable.from([crudo(buffer, e)]);
  const flujo = e.metodo === 8 ? fuente.pipe(zlib.createInflateRaw()) : fuente;
  let resto = Buffer.alloc(0);
  for await (const trozo of flujo) {
    const b = resto.length ? Buffer.concat([resto, trozo]) : trozo;
    const k = b.lastIndexOf(cierre);
    if (k < 0) { resto = b; continue; }
    resto = Buffer.from(b.subarray(k + cierre.length));
    yield b.toString('utf8', 0, k + cierre.length);
  }
  if (resto.length) yield resto.toString('utf8');
}

const XML_ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const desXml = (s) => (s.includes('&') ? s.replace(/&(#x?[0-9a-fA-F]+|\w+);/g, (m, e) => (e[0] === '#' ? String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : XML_ENT[e] ?? m)) : s);
const valXml = (tag, v) => (tag === 'm' ? '' : tag === 'n' ? Number(v) : desXml(v ?? ''));
const textoXml = (s) => desXml([...s.replace(/<rPh\b[^]*?<\/rPh>/g, '').matchAll(/<t\b[^>]*>([^<]*)<\/t>/g)].map((m) => m[1]).join(''));

/** Hojas del libro en orden, con su archivo dentro del zip. */
function hojasXlsx(buffer, zip) {
  const wb = zip.get('xl/workbook.xml'), rels = zip.get('xl/_rels/workbook.xml.rels');
  if (!wb || !rels) return [];
  const rx = inflar(buffer, rels).toString('utf8');
  const destino = new Map([...rx.matchAll(/<Relationship\b[^>]*>/g)].map((m) => [m[0].match(/\bId="([^"]+)"/)?.[1], m[0].match(/\bTarget="([^"]+)"/)?.[1]]));
  return [...inflar(buffer, wb).toString('utf8').matchAll(/<sheet\b[^>]*>/g)].map((m) => {
    const t = (destino.get(m[0].match(/\br:id="([^"]+)"/)?.[1]) || '').replace(/^\//, '');
    return { nombre: desXml(m[0].match(/\bname="([^"]*)"/)?.[1] || ''), entrada: zip.get(t.startsWith('xl/') ? t : 'xl/' + t) };
  }).filter((h) => h.entrada);
}

/** Textos compartidos (sharedStrings.xml), leídos por partes. */
async function textosCompartidos(buffer, zip) {
  const e = [...zip.values()].find((x) => /sharedStrings\.xml$/.test(x.nombre));
  const lista = [];
  if (e) for await (const t of trozosXml(buffer, e, '</si>')) for (const m of t.matchAll(/<si>([^]*?)<\/si>/g)) lista.push(textoXml(m[1]));
  return lista;
}

const colRef = (ref) => { let n = 0; for (const ch of ref) { const k = ch.charCodeAt(0); if (k < 65 || k > 90) break; n = n * 26 + k - 64; } return n - 1; };

/** Filas de una hoja .xlsx como arreglos de valores (números, textos y fechas como serial de Excel). */
async function* filasXlsx(buffer, e, ss) {
  for await (const t of trozosXml(buffer, e, '</row>')) {
    for (const m of t.matchAll(/<row\b[^>]*?(?:\/>|>([^]*?)<\/row>)/g)) {
      const r = [];
      let j = 0;
      for (const c of (m[1] || '').matchAll(/<c\b([^>]*?)(?:\/>|>([^]*?)<\/c>)/g)) {
        const at = c[1], cont = c[2] || '';
        const ref = at.match(/\br="([A-Z]+)\d*"/);
        if (ref) j = colRef(ref[1]);
        const tipo = at.match(/\bt="(\w+)"/)?.[1];
        const v = cont.match(/<v>([^<]*)<\/v>/)?.[1];
        r[j] = tipo === 's' ? ss[Number(v)] ?? '' : tipo === 'inlineStr' ? textoXml(cont) : tipo === 'str' || tipo === 'd' || tipo === 'e' ? desXml(v ?? '')
          : tipo === 'b' ? v === '1' : v === undefined ? '' : Number(v);
        j++;
      }
      yield r;
    }
  }
}

/** Busca el encabezado en las primeras 30 filas de la hoja; si está, devuelve la tabla lista para recorrer. */
async function tablaDeHoja(buffer, h, ss) {
  const it = filasXlsx(buffer, h.entrada, ss);
  let primera = null;
  for (let i = 0; i < 30; i++) {
    const { value: fila, done } = await it.next();
    if (done) break;
    const enc = Array.from(fila, (v) => v ?? '');
    if (!primera && enc.filter((v) => txt(v)).length >= 2) primera = enc;
    const c = columnas(enc);
    if (reconoce(c)) return { hoja: h.nombre, enc, c, filas: async function* () { yield* it; } };
  }
  await it.return();
  return { visto: `hoja "${h.nombre}": ${primera ? primera.filter((v) => txt(v)).slice(0, 12).join(', ') : 'vacía'}` };
}

/** Lee pivotCacheDefinition / pivotCacheRecords (xlsx) por partes: solo se llenan las columnas que usa el módulo. */
function cachePivot(buffer, zip) {
  const def = [...zip.values()].find((e) => /pivotCacheDefinition\d*\.xml$/.test(e.nombre));
  const rec = [...zip.values()].find((e) => /pivotCacheRecords\d*\.xml$/.test(e.nombre));
  if (!def || !rec) return null;
  const xml = inflar(buffer, def).toString('utf8');
  const campos = [...xml.matchAll(/<cacheField\b[^>]*\bname="([^"]*)"[^>]*?(?:\/>|>([^]*?)<\/cacheField>)/g)].map((m) => {
    const sh = (m[2] || '').match(/<sharedItems\b[^>]*>([^]*?)<\/sharedItems>/);
    return { nom: desXml(m[1]), items: sh ? [...sh[1].matchAll(/<(\w)(?:\s+v="([^"]*)")?\s*\/>/g)].map((x) => valXml(x[1], x[2])) : [] };
  });
  const enc = campos.map((x) => x.nom);
  const c = columnas(enc);
  if (!reconoce(c)) return { enc, c };
  c.estado = buscarCol(enc, 'DESC_ESTADO');
  const usar = new Set(Object.values(c).filter((j) => j >= 0));
  const fila = (txtR) => {
    const r = new Array(enc.length);
    let j = 0;
    for (const v of txtR.matchAll(/<(\w)(?:\s+v="([^"]*)")?\s*\/>/g)) {
      if (usar.has(j)) r[j] = v[1] === 'x' ? campos[j].items[Number(v[2])] : valXml(v[1], v[2]);
      j++;
    }
    return r;
  };
  async function* filas() {
    for await (const t of trozosXml(buffer, rec, '</r>')) for (const m of t.matchAll(/<r>([^]*?)<\/r>/g)) yield fila(m[1]);
  }
  return { hoja: 'tabla dinámica (caché)', enc, c, filas };
}

export async function borrarVentaCd() {
  const r = await q('DELETE FROM venta_cd');
  await q('DELETE FROM venta_cd_ped');
  return { eliminadas: r.rowCount };
}

/** Picking por SKU de todo lo cargado (para la consolidación entre CD): unidades por tipo y por CD, pedidos y pedidos mixtos. */
export async function pickingPorSku() {
  const m = new Map();
  const de = (sku) => { let x = m.get(sku); if (!x) m.set(sku, x = { u: 0, tarea: 0, etiqueta: 0, porCd: {}, pedidos: 0, mixtos: 0 }); return x; };
  const { rows } = await q('SELECT sku, tipo, cd, sum(unidades)::float8 AS u FROM venta_cd GROUP BY sku, tipo, cd');
  for (const r of rows) {
    const x = de(r.sku);
    x.u += r.u;
    if (r.tipo === 'TAREA') x.tarea += r.u; else if (r.tipo === 'ETIQUETA') x.etiqueta += r.u;
    x.porCd[r.cd] = (x.porCd[r.cd] || 0) + r.u;
  }
  const { rows: pd } = await q('SELECT sku, sum(pedidos)::int AS n, sum(mixtos)::int AS mix FROM venta_cd_ped GROUP BY sku');
  for (const r of pd) { const x = de(r.sku); x.pedidos = r.n; x.mixtos = r.mix; }
  const { rows: d } = await q('SELECT count(DISTINCT fecha)::int AS dias, (SELECT count(*) FROM venta_cd_ped)::int AS ped FROM venta_cd');
  return { skus: m, dias: d[0].dias, hayPedidos: d[0].ped > 0 };
}

/**
 * Fecha con la que se cuenta la venta: 'picking' (el día que se pickeó, FECHA_PICKING) o 'salida' (entrega al cliente).
 * Por picking, las líneas cargadas antes de traer FECHA_PICKING usan su fecha de salida (no tienen otra).
 */
export const fechaBaseDe = (params = {}, p = {}) => (['picking', 'salida'].includes(params.fechaBase) ? params.fechaBase : p.partFechaBase === 'picking' ? 'picking' : 'salida');
export const colFecha = (base) => (base === 'salida' ? 'fecha' : '(CASE WHEN pick_cargado THEN fecha_pick ELSE fecha END)');

async function infoCarga() {
  const { rows } = await q(`SELECT min(fecha)::text AS desde, max(fecha)::text AS hasta, count(DISTINCT fecha)::int AS dias, count(*)::int AS registros,
    coalesce(sum(unidades), 0)::float8 AS unidades, coalesce(array_agg(DISTINCT tipo), '{}') AS tipos, coalesce(array_agg(DISTINCT cd ORDER BY cd), '{}') AS cds,
    min(fecha_pick)::text AS pick_desde, max(fecha_pick)::text AS pick_hasta, count(*) FILTER (WHERE pick_cargado)::int AS con_pick FROM venta_cd`);
  return rows[0];
}

// ---------------------------------------------------------------------------------------------
// Participación y simulación del target
// ---------------------------------------------------------------------------------------------
/** Greedy: SKU candidatos de mayor venta en otros CD primero, hasta cubrir lo que falta para el target. */
function simular(lista, target) {
  let u = 0, obj = 0, potCand = 0, potY = 0, potNo = 0, potEn = 0;
  for (const x of lista) {
    u += x.u; obj += x.uObj;
    if (x.cand) { potCand += x.otros; if (x.estado === ESTADOS.CAND) potY += x.otros; } else if (x.estado === ESTADOS.NO) potNo += x.otros; else if (x.estado === ESTADOS.EN) potEn += x.otros;
  }
  const brecha = Math.max(0, target * u - obj);
  const sel = [];
  let cub = 0;
  if (brecha > 0) {
    for (const x of lista.filter((y) => y.cand).sort((a, b) => b.otros - a.otros)) {
      if (cub >= brecha - 1e-9) break;
      cub += x.otros; sel.push(x);
    }
  }
  const p = (v) => (u ? v / u : 0);
  return { u, obj, pct: p(obj), brecha, sel, nSel: sel.length, cub, pctRes: p(obj + cub), alcanza: cub >= brecha - 1e-9,
    // máximo alcanzable: solo SKU con Logística OSR = Y que hoy no están en OSR
    potCand, potY, pctMax: p(obj + potY), potNo, pctMaxNo: p(obj + potCand + potNo), potEn };
}

async function calcular(params = {}) {
  const p = await leerParametros();
  const info = await infoCarga();
  const target = params.target !== undefined && params.target !== '' && params.target !== null ? pctNum(params.target) : pctNum(p.partTargetOsr);
  const tipo = TIPOS_PICKING.includes(up(params.tipo)) ? up(params.tipo) : up(params.tipo) === 'TODOS' ? 'TODOS' : 'TAREA';
  const fechaBase = fechaBaseDe(params, p), F = colFecha(fechaBase);
  const modo = params.modo === 'depto' ? 'depto' : 'total';
  const excluir = (Array.isArray(params.excluir) ? params.excluir : txt(params.excluir).split(',')).map(up).filter(Boolean);
  // temporada: 'AUTO' = T + la temporada que corre al final del período (+ los SKU sin temporada, que no están en la Base y
  // no se pueden clasificar: así el total no pierde esa venta); o una lista (T, V, I, SIN); vacío = todas
  const tempActual = temporadaDe(params.hasta || info.hasta, p.mesesVerano);
  const tAuto = up(params.temporada) === 'AUTO';
  const temporadas = tAuto ? ['T', tempActual, 'SIN'] : (Array.isArray(params.temporada) ? params.temporada : txt(params.temporada).split(',')).map(up).filter((t) => TEMPS.includes(t));
  // filtro de Logística OSR: 'Y' solo aptos, 'NOY' los que no son Y (incluye los que no están en la Base), vacío = todos
  const logOsr = ['Y', 'NOY'].includes(up(params.logOsr)) ? up(params.logOsr) : '';
  const base0 = { info, target, tipo, fechaBase, modo, tipos: info.tipos, excluir, logOsr, temporada: { sel: temporadas, auto: tAuto, actual: tempActual, mesesVerano: p.mesesVerano } };
  if (!info.registros) return { ...base0, sinDatos: true };

  const cond = [], val = [];
  if (tipo !== 'TODOS') { val.push(tipo); cond.push(`tipo = $${val.length}`); }
  if (params.desde) { val.push(params.desde); cond.push(`${F} >= $${val.length}`); }
  if (params.hasta) { val.push(params.hasta); cond.push(`${F} <= $${val.length}`); }
  if (excluir.length) { val.push(excluir); cond.push(`NOT (cd = ANY($${val.length}::text[]))`); }
  const where = cond.length ? 'WHERE ' + cond.join(' AND ') : '';
  const { rows } = await q(`SELECT cd, sku, max(dpto) AS dpto, max(descripcion) AS descripcion, sum(unidades)::float8 AS u, sum(lineas)::int AS l
    FROM venta_cd ${where} GROUP BY cd, sku`, val);

  const totCd = new Map();
  for (const r of rows) totCd.set(r.cd, (totCd.get(r.cd) || 0) + r.u);
  const cds = [...totCd.keys()].sort((a, b) => totCd.get(b) - totCd.get(a));
  const osrPar = up(p.cdOsr);
  const cdObj = cds.includes(up(params.cd)) ? up(params.cd) : cds.includes(osrPar) ? osrPar : cds[0] || osrPar;

  // Base de stock: Logística OSR, stock en OSR y fuera, clase ABC-XYZ y nombre del depto
  let base = null;
  try { base = await baseSku(); } catch { /* sin Base cargada: los SKU quedan sin validar */ }
  const bMap = new Map((base?.skus || []).map((x) => [skuKey(x.sku), x]));
  const listaOSR = deptosPrioritarios(p.deptosOsr);

  const sk = new Map();
  for (const r of rows) {
    let x = sk.get(r.sku);
    if (!x) sk.set(r.sku, x = { sku: r.sku, desc: r.descripcion || '', dptoArch: r.dpto || '', u: 0, uObj: 0, l: 0, porCd: {} });
    x.u += r.u; x.l += r.l;
    x.porCd[r.cd] = (x.porCd[r.cd] || 0) + r.u;
    if (r.cd === cdObj) x.uObj += r.u;
  }
  const nomDep = new Map();
  let skus = [...sk.values()];
  for (const x of skus) {
    const b = bMap.get(x.sku);
    x.b = b;
    if (!x.desc && b) x.desc = b.desc;
    x.cod = digitos(x.dptoArch) || (b ? b.cod : '');
    x.dkey = x.cod || up(x.dptoArch) || '(SIN DEPTO)';
    if (b && !nomDep.has(x.dkey)) nomDep.set(x.dkey, b.depto);
    x.enLista = listaOSR.has(x.cod);
    x.otros = x.u - x.uObj;
    x.estado = x.uObj > 0 || (b && b.osr > 0) ? ESTADOS.EN : !base ? ESTADOS.SIN_VAL : !b ? ESTADOS.SIN_STOCK : b.log === 'Y' ? ESTADOS.CAND : ESTADOS.NO;
    x.cand = x.otros > 0 && (x.estado === ESTADOS.CAND || x.estado === ESTADOS.SIN_VAL);
    let cdP = '', uP = 0;
    for (const [cd, v] of Object.entries(x.porCd)) if (cd !== cdObj && v > uP) { cdP = cd; uP = v; }
    x.cdPrincipal = cdP;
    x.temp = b?.temp && TEMPS.includes(b.temp) ? b.temp : 'SIN';
    x.logC = !b ? 'SIN' : b.log === 'Y' ? 'Y' : 'NO';
  }
  const nomDe = (k, x) => nomDep.get(k) || x?.dptoArch || k;
  if (params.soloOsr) skus = skus.filter((x) => x.enLista);
  // participación por Logística OSR (antes de filtrarla, para ver todas) y filtro
  const lM = new Map();
  for (const x of skus) {
    const t = lM.get(x.logC) || { log: x.logC, nom: NOM_LOG[x.logC], skus: 0, u: 0, uObj: 0, otros: 0 };
    t.skus++; t.u += x.u; t.uObj += x.uObj; t.otros += x.otros;
    lM.set(x.logC, t);
  }
  const filtraLog = !!logOsr && !!base;
  const pasaLog = (c) => !filtraLog || (logOsr === 'Y' ? c === 'Y' : c !== 'Y');
  const porLog = ['Y', 'NO', 'SIN'].filter((t) => lM.has(t)).map((t) => ({ ...lM.get(t), pct: lM.get(t).u ? lM.get(t).uObj / lM.get(t).u : 0, incluida: pasaLog(t) }));
  if (filtraLog) skus = skus.filter((x) => pasaLog(x.logC));
  // participación por temporada (antes de filtrarla, para ver todas)
  const tM = new Map();
  for (const x of skus) {
    const t = tM.get(x.temp) || { temp: x.temp, nom: NOM_TEMP[x.temp], skus: 0, u: 0, uObj: 0, otros: 0, cand: 0 };
    t.skus++; t.u += x.u; t.uObj += x.uObj; t.otros += x.otros; if (x.cand) t.cand += x.otros;
    tM.set(x.temp, t);
  }
  const porTemporada = TEMPS.filter((t) => tM.has(t)).map((t) => ({ ...tM.get(t), pct: tM.get(t).u ? tM.get(t).uObj / tM.get(t).u : 0, incluida: !temporadas.length || temporadas.includes(t) }));
  if (temporadas.length) skus = skus.filter((x) => temporadas.includes(x.temp));
  const deptosTodos = skus;
  if (params.depto) skus = skus.filter((x) => x.dkey === params.depto);

  // Por CD
  const total = { u: 0, l: 0, skus: skus.length };
  const porCdM = new Map();
  for (const x of skus) {
    total.u += x.u; total.l += x.l;
    for (const [cd, v] of Object.entries(x.porCd)) {
      let c = porCdM.get(cd);
      if (!c) porCdM.set(cd, c = { cd, u: 0, skus: 0 });
      c.u += v; c.skus++;
    }
  }
  const porCd = [...porCdM.values()].map((c) => ({ ...c, pct: total.u ? c.u / total.u : 0, obj: c.cd === cdObj })).sort((a, b) => b.u - a.u);
  const cdsCol = porCd.map((c) => c.cd);

  // Por depto (siempre todos los deptos, para poder elegir uno)
  const dM = new Map();
  for (const x of deptosTodos) {
    let d = dM.get(x.dkey);
    if (!d) dM.set(x.dkey, d = { key: x.dkey, cod: x.cod, nom: nomDe(x.dkey, x), enLista: x.enLista, skus: [], porCd: {} });
    d.skus.push(x);
    for (const [cd, v] of Object.entries(x.porCd)) d.porCd[cd] = (d.porCd[cd] || 0) + v;
  }
  const deptos = [...dM.values()].map((d) => {
    const s = simular(d.skus, target);
    return { key: d.key, cod: d.cod, nom: d.nom, enLista: d.enLista, porCd: d.porCd, nSkus: d.skus.length, ...s,
      nCand: d.skus.filter((x) => x.cand).length, sel: s.sel,
      // SKU que ya están en el CD objetivo pero siguen vendiendo desde otros CD (candidatos a reforzar)
      enOsr: d.skus.filter((x) => x.estado === ESTADOS.EN && x.otros > 0) };
  }).sort((a, b) => b.u - a.u);

  // Simulación del alcance elegido
  const sim = simular(skus, target);
  if (modo === 'depto') {
    const sel = deptos.filter((d) => !params.depto || d.key === params.depto).flatMap((d) => d.sel).sort((a, b) => b.otros - a.otros);
    sim.sel = sel; sim.nSel = sel.length; sim.cub = sel.reduce((s, x) => s + x.otros, 0);
    sim.pctRes = sim.u ? (sim.obj + sim.cub) / sim.u : 0; sim.alcanza = sim.cub >= sim.brecha - 1e-9;
  }
  let acum = sim.obj;
  for (const x of sim.sel) { acum += x.otros; x.acum = acum; x.pctAcum = sim.u ? acum / sim.u : 0; }
  const selSet = new Set(sim.sel.map((x) => x.sku));

  const estM = new Map();
  for (const x of skus) {
    if (!(x.otros > 0)) continue;
    let e = estM.get(x.estado);
    if (!e) estM.set(x.estado, e = { estado: x.estado, skus: 0, u: 0 });
    e.skus++; e.u += x.otros;
  }
  const estados = Object.values(ESTADOS).filter((e) => estM.has(e)).map((e) => estM.get(e));

  // Participación diaria del CD objetivo (mismos filtros de depto)
  const dptos = params.depto || params.soloOsr ? [...new Set(skus.map((x) => x.dptoArch))] : null;
  const valD = [...val];
  let whereD = where;
  if (dptos) { valD.push(dptos); whereD += (whereD ? ' AND ' : 'WHERE ') + `dpto = ANY($${valD.length}::text[])`; }
  if (temporadas.length || filtraLog) { valD.push(skus.map((x) => x.sku)); whereD += (whereD ? ' AND ' : 'WHERE ') + `sku = ANY($${valD.length}::text[])`; }
  const { rows: dia } = await q(`SELECT ${F}::text AS fecha, cd, sum(unidades)::float8 AS u FROM venta_cd ${whereD} GROUP BY 1, cd ORDER BY 1`, valD);
  const diaM = new Map();
  for (const r of dia) {
    const k = r.fecha || '(sin fecha)';
    let d = diaM.get(k);
    if (!d) diaM.set(k, d = { fecha: r.fecha, u: 0, porCd: {} });
    d.u += r.u; d.porCd[r.cd] = (d.porCd[r.cd] || 0) + r.u;
  }
  const porDia = [...diaM.values()].map((d) => ({ ...d, pct: d.u ? (d.porCd[cdObj] || 0) / d.u : 0 }));

  return { ...base0, cds, cdObj, cdsCol, hayBase: !!base, baseCarga: base?.carga ? { fecha: base.carga.fecha, archivo: base.carga.archivo } : null,
    hayColOsr: base ? base.hayCol : null, listaOSR: p.deptosOsr, total, porCd, deptos, sim, estados, porDia, porTemporada, porLog, skus, selSet };
}

const filaSku = (x) => ({ sku: x.sku, desc: x.desc, depto: x.dkey, cod: x.cod, matriz: x.b?.matriz || '', u: x.u, otros: x.otros, uObj: x.uObj, cdPrincipal: x.cdPrincipal,
  estado: x.estado, temp: x.temp, log: x.b?.log || '', stockFuera: x.b ? x.b.fuera : null, stockOsr: x.b ? x.b.osr : null, acum: x.acum, pctAcum: x.pctAcum });

export async function participacion(params = {}) {
  const d = await calcular(params);
  if (d.sinDatos) return d;
  const { skus, selSet, sim, deptos, ...r } = d;
  const nomDep = new Map(deptos.map((x) => [x.key, x.nom]));
  const est = params.estado || ESTADOS.CAND;
  const lista = skus.filter((x) => x.otros > 0 && x.estado === est).sort((a, b) => b.otros - a.otros);
  const conNom = (x) => ({ ...filaSku(x), deptoNom: nomDep.get(x.dkey) || x.dkey, sel: selSet.has(x.sku) });
  return {
    ...r,
    sim: { ...sim, sel: undefined },
    deptos: deptos.map(({ sel, enOsr, ...x }) => x),
    seleccion: sim.sel.slice(0, LIMITE).map(conNom),
    estado: est, nLista: lista.length, lista: lista.slice(0, LIMITE).map(conNom),
  };
}

// ---------------------------------------------------------------------------------------------
// Excel
// ---------------------------------------------------------------------------------------------
export async function archivoParticipacion(params = {}) {
  const d = await calcular(params);
  if (d.sinDatos) throw error('Carga primero el archivo de venta por CD.');
  const { cdObj, target, sim, porCd, deptos, cdsCol, total } = d;
  const nomDep = new Map(deptos.map((x) => [x.key, x.nom]));
  const r1 = (x) => Math.round(x * 10000) / 10000;
  const periodo = `${fmtFecha(params.desde || d.info.desde)} al ${fmtFecha(params.hasta || d.info.hasta)}`;
  const resumen = [
    [`PARTICIPACIÓN DE LA VENTA POR CD · picking ${d.tipo === 'TODOS' ? 'TAREA + ETIQUETA' : d.tipo} · ${periodo}`],
    [`CDs considerados: ${d.cds.join(', ')}`],
    [`Logística OSR: ${d.logOsr === 'Y' ? 'solo SKU con Y' : d.logOsr === 'NOY' ? 'solo SKU sin Y' : 'todos'}   ·   Temporadas: ${d.temporada.sel.length ? d.temporada.sel.map((t) => NOM_TEMP[t]).join(' + ') : 'todas'}${d.temporada.auto ? ' (según la fecha)' : ''}`],
    [`CD objetivo: ${cdObj}   ·   Target: ${r1(target * 100)}%   ·   Cómo se cumple: ${d.modo === 'depto' ? 'en cada depto' : 'en el total'}${params.depto ? `   ·   Depto: ${nomDep.get(params.depto) || params.depto}` : ''}${params.soloOsr ? '   ·   Solo deptos OSR' : ''}`],
    [],
    ['Unidades', total.u], [`Unidades ${cdObj}`, sim.obj], [`% ${cdObj} hoy`, r1(sim.pct)], ['Unidades que faltan para el target', Math.round(sim.brecha)],
    ['SKU aptos sin OSR a ingresar', sim.nSel], ['Unidades que cubren', sim.cub], [`% ${cdObj} con el ingreso`, r1(sim.pctRes)],
    ['% máximo con SKU Logística OSR = Y fuera de OSR', r1(sim.pctMax)], ['% máximo habilitando además los no aptos', r1(sim.pctMaxNo)],
    [],
    ['CD', 'Unidades', '% participación', 'SKU'],
    ...porCd.map((c) => [c.cd, c.u, r1(c.pct), c.skus]),
    ['TOTAL', total.u, 1, total.skus],
  ];
  const dep = [
    ['Cod. depto', 'Depto', 'Lista OSR', 'Unidades', ...cdsCol.map((c) => `Unid. ${c}`), ...cdsCol.map((c) => `% ${c}`), 'SKU', 'Unid. faltan para target',
      'SKU aptos sin OSR', 'SKU a ingresar', 'Unid. que cubren', `% ${cdObj} con ingreso`, '% máximo aptos', '% máximo con no aptos'],
    ...deptos.map((x) => [x.cod, x.nom, x.enLista ? 'SI' : 'NO', x.u, ...cdsCol.map((c) => x.porCd[c] || 0), ...cdsCol.map((c) => r1(x.u ? (x.porCd[c] || 0) / x.u : 0)),
      x.nSkus, Math.round(x.brecha), x.nCand, x.nSel, x.cub, r1(x.pctRes), r1(x.pctMax), r1(x.pctMaxNo)]),
  ];
  const encSku = ['SKU', 'Descripción', 'Cod. depto', 'Depto', 'Temporada', 'Clase', 'Unid. vendidas', `Unid. ${cdObj}`, 'Unid. otros CD', 'CD principal', 'Estado', 'Logística OSR', `Stock ${cdObj}`, `Stock fuera ${cdObj}`];
  const fila = (x) => [x.sku, x.desc, x.cod, nomDep.get(x.dkey) || x.dkey, NOM_TEMP[x.temp], x.b?.matriz || '', x.u, x.uObj, x.otros, x.cdPrincipal, x.estado, x.b?.log || '', x.b ? x.b.osr : '', x.b ? x.b.fuera : ''];
  const sel = [[...encSku, 'Acumulado', `% ${cdObj} acumulado`], ...sim.sel.map((x) => [...fila(x), x.acum, r1(x.pctAcum)])];
  const otros = [[...encSku, 'Seleccionado'], ...d.skus.filter((x) => x.otros > 0 && (!params.estado || x.estado === params.estado)).sort((a, b) => b.otros - a.otros).map((x) => [...fila(x), d.selSet.has(x.sku) ? 'SI' : ''])];
  const dia = [[d.fechaBase === 'salida' ? 'Fecha salida' : 'Fecha picking', 'Unidades', ...cdsCol.map((c) => `Unid. ${c}`), `% ${cdObj}`], ...d.porDia.map((x) => [x.fecha, x.u, ...cdsCol.map((c) => x.porCd[c] || 0), r1(x.pct)])];
  const anchos = [12, 40, 9, 26, 7, 11, 11, 11, 12, 22, 12, 11, 12, 11, 11];
  return {
    buffer: libro([['Resumen', resumen, [34, 14, 14, 10]], ['Deptos', dep, [9, 30, 9, 11]], ['SKU a ingresar', sel, anchos], ['SKU venta otros CD', otros, anchos], ['Por dia', dia, [12, 11]]]),
    nombre: `Participacion_CD_${d.tipo}_${hoyIso()}.xlsx`,
  };
}

// para la sugerencia de aumento de participación del OSR (sugerenciaOsr.js)
export { calcular as calcularParticipacion };
