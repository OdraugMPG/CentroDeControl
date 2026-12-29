// Log_OSR: criterio y base propia (maestro) de Logística OSR por SKU.
// No hay un maestro de materiales: el stock que se sube cada día es la única fuente. Cada carga actualiza este maestro (atributos
// del SKU y valor de LOGISTICA_OSR del archivo) y deja el historial de cambios, así hay una base contra la que comparar.
// Y sugerida (se calcula al consultar, nunca queda congelada):
//   1. Ajuste manual del usuario (Y / N): manda sobre todo.
//   2. Política del TIPO_PRODUCTO: SIEMPRE = apto, NUNCA = no apto, EVALUAR = según cubicado y FULL.
//   3. EVALUAR: apto si CUBICADO = SI (si se exige) y FULL (unidades por tote entero) >= el mínimo configurado.
import XLSX from 'xlsx';
import { q, tx } from '../db.js';
import { leerBase, buscarCol, ALIAS } from '../engine/base.js';
import { up, txt, cmp } from '../engine/util.js';
import { libro } from './tareas.js';
import { clasificacionActual } from './abcXyz.js';
import { leerParametros } from './parametros.js';
import { skuKey } from './participacionCd.js';
import { TODOS } from '../engine/abcXyz.js';

const LIMITE = 500;
export const ERRORES = ['Marcado'];   // marca simple (check) de SKU con error
export const POLITICAS = { SIEMPRE: 'Siempre apto', EVALUAR: 'Evaluar (cubicado y FULL)', NUNCA: 'Nunca apto' };
const iso = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d || '').slice(0, 10));
const R1 = (v, n = 1) => Math.round(v * 10 ** n) / 10 ** n;

// ---------- parámetros y políticas ----------
export async function leerParams() {
  const { rows } = await q('SELECT clave, valor FROM log_osr_param');
  const m = Object.fromEntries(rows.map((r) => [r.clave, r.valor]));
  const fullMin = Number(m.full_min);
  return { fullMin: Number.isFinite(fullMin) && fullMin >= 0 ? fullMin : 10, exigirCub: m.exigir_cubicado !== 'false' };
}

export async function guardarParams({ fullMin, exigirCub }) {
  const v = Number(fullMin);
  if (!Number.isFinite(v) || v < 0) throw Object.assign(new Error('El FULL mínimo debe ser un número mayor o igual a 0.'), { status: 400 });
  await q("INSERT INTO log_osr_param (clave, valor) VALUES ('full_min', $1) ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor", [String(v)]);
  await q("INSERT INTO log_osr_param (clave, valor) VALUES ('exigir_cubicado', $1) ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor", [exigirCub === false || exigirCub === 'false' ? 'false' : 'true']);
  return leerParams();
}

// ---------- productos frágiles ----------
// texto en mayúsculas, sin tildes y con espacios entre palabras (normTxt las junta)
const palabra = (v) => String(v ?? '').toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Z0-9]+/g, ' ').trim();
const lista = (v) => String(v || '').split(/[,;\n]/).map((x) => palabra(x)).filter(Boolean);
const escapar = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const aRegex = (palabras) => (palabras.length ? new RegExp(palabras.map((w) => `(?:^|[^A-Z0-9])${escapar(w)}`).join('|')) : null);

export async function leerFragil() {
  const { rows } = await q("SELECT clave, valor FROM log_osr_param WHERE clave LIKE 'fragil_%'");
  const m = Object.fromEntries(rows.map((r) => [r.clave, r.valor]));
  return { incluir: m.fragil_incluir || '', excluir: m.fragil_excluir || '', tipos: m.fragil_tipos || '' };
}

export async function guardarFragil({ incluir, excluir, tipos }) {
  for (const [k, v] of [['fragil_incluir', incluir], ['fragil_excluir', excluir], ['fragil_tipos', tipos]]) {
    if (v === undefined) continue;
    await q('INSERT INTO log_osr_param (clave, valor) VALUES ($1, $2) ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor', [k, lista(v).join(', ')]);
  }
  return leerFragil();
}

/** Función que dice si un SKU es frágil: tipo dentro del alcance, alguna palabra de inclusión y ninguna de exclusión. */
function detectorFragil(f) {
  const inc = aRegex(lista(f.incluir)), exc = aRegex(lista(f.excluir)), tipos = new Set(lista(f.tipos));
  return (tipo, desc) => { if (!inc || !tipos.has(palabra(tipo))) return false; const d = palabra(desc); return inc.test(d) && !(exc && exc.test(d)); };
}

export async function guardarPolitica(tipo, politica, nota) {
  if (!(politica in POLITICAS)) throw Object.assign(new Error('Política inválida.'), { status: 400 });
  const t = up(tipo);
  if (!t) throw Object.assign(new Error('Falta el tipo de producto.'), { status: 400 });
  await q(`INSERT INTO log_osr_politica (tipo, politica, nota, actualizado) VALUES ($1,$2,$3, now())
           ON CONFLICT (tipo) DO UPDATE SET politica = EXCLUDED.politica, nota = COALESCE(EXCLUDED.nota, log_osr_politica.nota), actualizado = now()`, [t, politica, nota || null]);
  return { tipo: t, politica };
}

/** Y sugerida de un SKU según su política y los parámetros. */
export function sugerir(x, pol, prm) {
  if (pol === 'NUNCA') return { y: 'N', motivo: 'Tipo de producto no apto' };
  if (pol === 'SIEMPRE') return { y: 'Y', motivo: 'Tipo de producto siempre apto' };
  const cub = up(x.cubicado) === 'SI';
  if (prm.exigirCub && !cub) return { y: 'N', motivo: 'No cubicado' };
  if (x.full === null || x.full === undefined) return { y: 'N', motivo: 'Sin dato de FULL' };
  if (Number(x.full) < prm.fullMin) return { y: 'N', motivo: `FULL ${x.full} menor a ${prm.fullMin}` };
  return { y: 'Y', motivo: prm.exigirCub ? `Cubicado y FULL ${x.full} >= ${prm.fullMin}` : `FULL ${x.full} >= ${prm.fullMin}` };
}

// ---------- actualización del maestro con cada stock ----------
/** Política inicial de un tipo nuevo, según cuántos de sus SKU tienen Y en el archivo (el usuario la corrige después). */
const politicaInicial = (n, y) => (n < 20 ? 'EVALUAR' : y / n >= 0.9 ? 'SIEMPRE' : y / n < 0.1 ? 'NUNCA' : 'EVALUAR');

export async function actualizarMaestro({ cargaId = null, fecha, skus: entrada, origen = 'stock' }) {
  // un SKU entra una sola vez por carga (sin espacios; si viniera repetido manda la primera fila), así el maestro no recibe dos valores
  const unicos = new Map();
  for (const x of entrada || []) { const s = String(x.sku ?? '').trim(); if (s && !unicos.has(s)) unicos.set(s, { ...x, sku: s }); }
  const skus = [...unicos.values()];
  if (!skus.length) return { actualizados: 0 };
  const f = iso(fecha);
  const { rows: ex } = await q('SELECT sku, log_archivo FROM log_osr_maestro');
  const previo = new Map(ex.map((r) => [r.sku, r.log_archivo || '']));
  // Historial: un solo cambio neto por SKU y día. Si el mismo día se suben varias cargas (AM, AM1, AM2…), la fila del día se actualiza
  // con el último valor; si vuelve al valor con que empezó el día, no hubo cambio y se borra.
  const { rows: hoy } = await q('SELECT id, sku, antes FROM log_osr_historial WHERE fecha = $1 ORDER BY id', [f]);
  const delDia = new Map();
  for (const r of hoy) if (!delDia.has(r.sku)) delDia.set(r.sku, r);
  const hist = [], corregir = [], borrar = [], tocados = [];
  for (const x of skus) {
    if (!previo.has(x.sku)) continue;
    const ant = previo.get(x.sku), nv = x.log || '', d = delDia.get(x.sku);
    if (d) {
      if (nv === (d.antes || '')) { borrar.push(d.id); tocados.push(x.sku); } else if (nv !== ant) { corregir.push([d.id, nv]); tocados.push(x.sku); }
    } else if (ant !== nv) { hist.push([x.sku, f, cargaId, ant, nv, origen]); tocados.push(x.sku); }
  }
  // políticas de los tipos nuevos
  const { rows: pol } = await q('SELECT tipo FROM log_osr_politica');
  const conPol = new Set(pol.map((r) => r.tipo));
  const porTipo = new Map();
  for (const x of skus) { if (!x.tipo) continue; const e = porTipo.get(x.tipo) || { n: 0, y: 0 }; e.n++; if (x.log === 'Y') e.y++; porTipo.set(x.tipo, e); }
  const nuevas = [...porTipo].filter(([t]) => !conPol.has(t));
  await tx(async (c) => {
    for (const [t, e] of nuevas) await c.query('INSERT INTO log_osr_politica (tipo, politica) VALUES ($1,$2) ON CONFLICT DO NOTHING', [t, politicaInicial(e.n, e.y)]);
    const sql = `INSERT INTO log_osr_maestro AS m (sku, descripcion, tipo, depto, subdepto, familia, cubicado, full_max, log_archivo, stock_osr, image_url, totes_osr, primera_fecha, ultima_fecha, carga_id)
      SELECT s, d, t, dp, sd, fa, cu, fu, lg, so, im, tt, $13::date, $13::date, $14::int FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::numeric[], $9::text[], $10::numeric[], $11::text[], $12::int[]) AS u(s, d, t, dp, sd, fa, cu, fu, lg, so, im, tt)
      ON CONFLICT (sku) DO UPDATE SET descripcion = EXCLUDED.descripcion, tipo = EXCLUDED.tipo, depto = EXCLUDED.depto, subdepto = EXCLUDED.subdepto, familia = EXCLUDED.familia,
        cubicado = EXCLUDED.cubicado, full_max = EXCLUDED.full_max, stock_osr = EXCLUDED.stock_osr, image_url = COALESCE(NULLIF(EXCLUDED.image_url, ''), m.image_url), totes_osr = EXCLUDED.totes_osr,
        log_archivo = EXCLUDED.log_archivo, ultima_fecha = EXCLUDED.ultima_fecha, carga_id = EXCLUDED.carga_id`;
    for (let i = 0; i < skus.length; i += 5000) {
      const l = skus.slice(i, i + 5000);
      await c.query(sql, [l.map((x) => x.sku), l.map((x) => x.desc), l.map((x) => x.tipo), l.map((x) => x.depto), l.map((x) => x.subdepto), l.map((x) => x.familia),
        l.map((x) => x.cubicado), l.map((x) => x.full), l.map((x) => x.log || ''), l.map((x) => x.stockOsr ?? null), l.map((x) => x.imagen || ''), l.map((x) => x.totesOsr ?? null), f, cargaId]);
    }
    for (let i = 0; i < hist.length; i += 5000) {
      const l = hist.slice(i, i + 5000);
      await c.query('INSERT INTO log_osr_historial (sku, fecha, carga_id, antes, despues, origen) SELECT * FROM unnest($1::text[], $2::date[], $3::int[], $4::text[], $5::text[], $6::text[])',
        [0, 1, 2, 3, 4, 5].map((j) => l.map((h) => h[j])));
    }
    if (corregir.length) await c.query('UPDATE log_osr_historial h SET despues = u.v, carga_id = $3::int, origen = $4 FROM unnest($1::bigint[], $2::text[]) AS u(id, v) WHERE h.id = u.id',
      [corregir.map((x) => x[0]), corregir.map((x) => x[1]), cargaId, origen]);
    if (borrar.length) await c.query('DELETE FROM log_osr_historial WHERE id = ANY($1::bigint[])', [borrar]);
    // valor anterior y fecha del cambio en el maestro: los del último cambio que queda en el historial (o vacíos si ya no hay)
    for (let i = 0; i < tocados.length; i += 5000) {
      const l = tocados.slice(i, i + 5000);
      await c.query(`UPDATE log_osr_maestro m SET log_anterior = x.antes, cambio_fecha = x.fecha
        FROM (SELECT DISTINCT ON (h.sku) h.sku, h.antes, h.fecha FROM log_osr_historial h JOIN unnest($1::text[]) AS u(s) ON u.s = h.sku ORDER BY h.sku, h.fecha DESC, h.id DESC) x
        WHERE m.sku = x.sku`, [l]);
      await c.query(`UPDATE log_osr_maestro m SET log_anterior = NULL, cambio_fecha = NULL FROM unnest($1::text[]) AS u(s)
        WHERE m.sku = u.s AND m.cambio_fecha = $2::date AND NOT EXISTS (SELECT 1 FROM log_osr_historial h WHERE h.sku = m.sku)`, [l, f]);
    }
  });
  return { actualizados: skus.length, cambios: hist.length + corregir.length, revertidos: borrar.length, tiposNuevos: nuevas.length };
}

/** Actualiza el maestro desde un archivo de stock sin crear una carga (para sembrar la base o corregir con otro archivo). */
export async function cargarStockLog({ buffer, archivo, fecha }) {
  const base = leerBase(buffer, archivo, { cdOsr: up((await leerParametros()).cdOsr) || 'OSR' });
  if (!base.hayAtributos) throw Object.assign(new Error('El archivo no trae la columna TIPO_PRODUCTO: no sirve para Log_OSR.'), { status: 400 });
  const r = await actualizarMaestro({ fecha, skus: base.skus, origen: archivo });
  return { archivo, skus: base.skus.length, ...r };
}

/** Ajustes manuales Y/N desde un archivo con SKU y una columna Estado / Ajuste / Log OSR manual. */
export async function importarAjustes({ buffer }) {
  const wb = XLSX.read(buffer, { type: 'buffer', dense: true });
  const m = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: '', blankrows: false });
  const hi = m.slice(0, 10).findIndex((r) => buscarCol(r.map(txt), ALIAS.sku) >= 0);
  if (hi < 0) throw Object.assign(new Error('No encontré la columna SKU en las primeras 10 filas.'), { status: 400 });
  const h = m[hi].map(txt);
  const cS = buscarCol(h, ALIAS.sku), cA = buscarCol(h, 'ESTADO|AJUSTE|LOG OSR MANUAL|MANUAL|LOG OSR AJUSTADO');
  if (cA < 0) throw Object.assign(new Error('Falta la columna con el ajuste (Estado, Ajuste o Manual) con valores Y / N.'), { status: 400 });
  const v = new Map(), conflicto = new Set();
  for (const r of m.slice(hi + 1)) {
    const sku = txt(r[cS]), a = up(r[cA]);
    if (!sku || !['Y', 'N'].includes(a)) continue;
    if (v.has(sku) && v.get(sku) !== a) conflicto.add(sku);
    v.set(sku, a);
  }
  for (const s of conflicto) v.delete(s);
  const skus = [...v.keys()];
  let aplicados = 0;
  for (let i = 0; i < skus.length; i += 5000) {
    const l = skus.slice(i, i + 5000);
    const { rowCount } = await q("UPDATE log_osr_maestro m SET manual = u.a, manual_nota = 'Importado de archivo', manual_fecha = now() FROM unnest($1::text[], $2::text[]) AS u(s, a) WHERE m.sku = u.s",
      [l, l.map((s) => v.get(s))]);
    aplicados += rowCount;
  }
  return { filasConAjuste: v.size + conflicto.size, aplicados, sinMaestro: v.size - aplicados, conflictivos: conflicto.size };
}

export async function ponerManual(sku, valor, nota) {
  const val = valor === '' || valor === null || valor === undefined ? null : up(valor);
  if (val !== null && !['Y', 'N'].includes(val)) throw Object.assign(new Error('El ajuste debe ser Y, N o vacío.'), { status: 400 });
  const { rowCount } = await q('UPDATE log_osr_maestro SET manual = $2, manual_nota = $3, manual_fecha = CASE WHEN $2::text IS NULL THEN NULL ELSE now() END WHERE sku = $1', [sku, val, val ? nota || null : null]);
  if (!rowCount) throw Object.assign(new Error('El SKU no está en el maestro Log_OSR.'), { status: 404 });
  return { sku, manual: val };
}

export async function ponerError(sku, tipo) {
  const t = String(tipo || '').trim();
  if (t && !ERRORES.includes(t)) throw Object.assign(new Error('Tipo de error inválido.'), { status: 400 });
  const { rowCount } = await q('UPDATE log_osr_maestro SET error_tipo = $2, error_fecha = CASE WHEN $2::text IS NULL THEN NULL ELSE now() END WHERE sku = $1', [sku, t || null]);
  if (!rowCount) throw Object.assign(new Error('El SKU no está en el maestro Log_OSR.'), { status: 404 });
  return { sku, error: t };
}

/** «Distribución de totes OSR» cargada en Datos: por SKU (clave normalizada) con stock y compartimentos; null si no hay. */
async function distribucionOsr() {
  const { rows } = await q("SELECT valor FROM parametros WHERE clave = 'osrTotesCarga'");
  if (!rows.length) return null;
  const meta = typeof rows[0].valor === 'string' ? JSON.parse(rows[0].valor) : rows[0].valor;
  const { rows: l } = await q('SELECT sku, stock::float8 AS stock, ubicaciones, full_t, half_t, quarter_t FROM osr_totes');
  return { meta, porSku: new Map(l.map((x) => [x.sku, x])) };
}

// ---------- consulta ----------
const ESTADOS = { COINCIDE: 'Coincide con el archivo', FALTA_Y: 'Debería ser Y y el archivo no', SOBRA_Y: 'El archivo tiene Y y no corresponde' };

async function calcular(params = {}) {
  const base = await leerParams();
  const fm = params.fullMin === undefined || params.fullMin === '' ? base.fullMin : Number(params.fullMin);
  const prm = { fullMin: Number.isFinite(fm) && fm >= 0 ? fm : base.fullMin, exigirCub: params.exigirCub === undefined || params.exigirCub === '' ? base.exigirCub : !(params.exigirCub === false || params.exigirCub === 'false') };
  const [{ rows: filasMaestro }, { rows: pol }] = await Promise.all([q('SELECT * FROM log_osr_maestro'), q('SELECT tipo, politica FROM log_osr_politica')]);
  // Stock y totes en OSR: si hay «Distribución de totes OSR» cargada (KiSoft: stock y compartimentos FULL / HALF / QUARTER por SKU) manda ese
  // archivo, porque cuenta los totes reales (un SKU puede ocupar varios); el stock del WMS solo da una ubicación por SKU.
  const dist = await distribucionOsr();
  const rows = dist ? filasMaestro.map((r) => { const d = dist.porSku.get(skuKey(r.sku)); return { ...r, stock_wms: r.stock_osr, stock_osr: d ? d.stock : 0, totes_osr: d ? d.full_t + d.half_t / 2 + d.quarter_t / 4 : 0 }; }) : filasMaestro;
  const validacion = dist ? (() => {
    const enMaestro = new Set(filasMaestro.map((r) => skuKey(r.sku)));
    const fuera = [...dist.porSku].filter(([k]) => !enMaestro.has(k)).map(([, d]) => d);
    return { cargada: true, archivo: dist.meta.archivo, cargado: dist.meta.cargado, skus: dist.porSku.size,
      totes: [...dist.porSku.values()].reduce((s, d) => s + d.full_t + d.half_t / 2 + d.quarter_t / 4, 0),
      fueraDelStock: fuera.length, fueraTotes: fuera.reduce((s, d) => s + d.full_t + d.half_t / 2 + d.quarter_t / 4, 0),
      stockWmsSinDist: rows.filter((r) => Number(r.stock_wms) > 0 && !(r.stock_osr > 0)).length,
      difStock: rows.filter((r) => dist.porSku.has(skuKey(r.sku)) && Number(r.stock_wms) !== Number(r.stock_osr)).length };
  })() : { cargada: false };
  const politica = new Map(pol.map((r) => [r.tipo, r.politica]));
  // políticas de prueba (simulación sin guardar): "TIPO:POLITICA|TIPO:POLITICA"
  for (const par of String(params.politicas || '').split('|').filter(Boolean)) { const [t, p] = par.split(':'); if (t && p in POLITICAS) politica.set(up(t), p); }
  // clasificación ABC-XYZ vigente (consolidada); si no hay Base o historia para calcularla, la clase queda vacía
  let claseSku = new Map();
  try { claseSku = new Map((await clasificacionActual()).grupos.get(TODOS).map((x) => [x.sku, x.matriz])); } catch { /* sin clasificación */ }
  const fragilDe = detectorFragil(await leerFragil());
  const ultima = rows.reduce((a, r) => (r.ultima_fecha && iso(r.ultima_fecha) > a ? iso(r.ultima_fecha) : a), '');
  const sk = rows.map((r) => {
    const pol = politica.get(r.tipo) || 'EVALUAR';
    const fragil = fragilDe(r.tipo, r.descripcion);
    const s = fragil ? { y: 'N', motivo: 'Producto frágil: se quiebra con el movimiento del OSR' } : sugerir({ cubicado: r.cubicado, full: r.full_max === null ? null : Number(r.full_max) }, pol, prm);
    const fin = r.manual || s.y;
    const arch = r.log_archivo || '';
    const enUltimo = iso(r.ultima_fecha) === ultima;
    return { fragil, sku: r.sku, clase: claseSku.get(r.sku) || '', desc: r.descripcion, tipo: r.tipo, depto: r.depto, subdepto: r.subdepto, familia: r.familia, cubicado: r.cubicado, full: r.full_max === null ? null : Number(r.full_max), stockOsr: r.stock_osr === null || r.stock_osr === undefined ? null : Number(r.stock_osr), imagen: r.image_url || '', error: r.error_tipo || '',
      // a extraer del OSR: lo marcó el usuario, o es un producto frágil con stock en OSR (se extrae solo, salvo que se fije Y manualmente)
      extraerAuto: fragil && r.manual !== 'Y' && Number(r.stock_osr) > 0, extraer: !!r.error_tipo || (fragil && r.manual !== 'Y' && Number(r.stock_osr) > 0), totes: r.totes_osr === null || r.totes_osr === undefined ? null : Number(r.totes_osr),
      politica: pol, sugerido: s.y, motivo: r.manual ? `Ajuste manual${r.manual_nota ? ': ' + r.manual_nota : ''}` : s.motivo, manual: r.manual || '', final: fin, archivo: arch, anterior: r.log_anterior || '', cambio: r.cambio_fecha ? iso(r.cambio_fecha) : '',
      enUltimo, estado: arch === fin ? 'COINCIDE' : fin === 'Y' ? 'FALTA_Y' : arch === 'Y' ? 'SOBRA_Y' : 'COINCIDE' };
  });
  return { prm, politica, ultima, sk, validacion };
}

export async function consultaLogOsr(params = {}, { sinLimite = false } = {}) {
  const { prm, politica, ultima, sk, validacion } = await calcular(params);
  const act = sk.filter((x) => x.enUltimo);
  const cuenta = (l) => ({ skus: l.length, yArchivo: l.filter((x) => x.archivo === 'Y').length, yFinal: l.filter((x) => x.final === 'Y').length,
    faltaY: l.filter((x) => x.estado === 'FALTA_Y').length, sobraY: l.filter((x) => x.estado === 'SOBRA_Y').length, manuales: l.filter((x) => x.manual).length });
  const tot = cuenta(act);
  // dashboard por marca: según el valor del archivo o el resultado del criterio, con cuántos tienen stock en OSR (y cuántos totes ocupan)
  const cubDe = (x) => (up(x.cubicado) === 'SI' ? 'SI' : up(x.cubicado) === 'NO' ? 'NO' : 'SD');
  const cubicado = { SI: 0, NO: 0, SD: 0, conOsr: { SI: 0, NO: 0, SD: 0 } };
  for (const x of act) { cubicado[cubDe(x)]++; if (x.stockOsr > 0) cubicado.conOsr[cubDe(x)]++; }
  const marcaDe = (x, modo) => { const m = modo === 'criterio' ? x.final : x.archivo; return m === 'Y' ? 'Y' : m === 'N' ? 'N' : m === 'REVISION' ? 'REV' : 'OTRO'; };
  const resumenMarcas = (modo) => {
    const g = Object.fromEntries(['Y', 'N', 'REV', 'OTRO'].map((k) => [k, { skus: 0, conOsr: 0, sinOsr: 0, totes: 0, unidades: 0, cub: { SI: 0, NO: 0, SD: 0 } }]));
    for (const x of act) { const e = g[marcaDe(x, modo)]; e.skus++; e.cub[cubDe(x)]++; if (x.stockOsr > 0) { e.conOsr++; e.totes += x.totes || 0; e.unidades += x.stockOsr; } else e.sinOsr++; }
    return g;
  };
  const dash = { archivo: resumenMarcas('archivo'), criterio: resumenMarcas('criterio') };
  const distribucion = validacion;
  const tm = new Map();
  for (const x of act) { const k = x.tipo || '(sin tipo)'; if (!tm.has(k)) tm.set(k, []); tm.get(k).push(x); }
  const tipos = [...tm].map(([tipo, l]) => ({ tipo, politica: politica.get(tipo) || 'EVALUAR', ...cuenta(l) })).sort((a, b) => b.skus - a.skus);
  const { rows: hc } = await q('SELECT fecha, count(*)::int AS n FROM log_osr_historial GROUP BY fecha ORDER BY fecha DESC LIMIT 8');
  const { rows: ult } = await q('SELECT c.archivo, c.fecha FROM cargas c WHERE c.id = (SELECT max(carga_id) FROM log_osr_maestro)');
  // lista filtrada
  // clases ABC-XYZ elegidas (varias, separadas por |): 'A' = todas las A, 'AX' = esa celda, 'SIN' = sin clasificar
  const clases = String(params.clase || '').split('|').map((c) => up(c)).filter(Boolean);
  const b = up(params.buscar), tipo = params.tipo || '', depto = params.depto || '', est = params.estado || '';
  const l = sk.filter((x) => (est === 'FUERA' ? !x.enUltimo : x.enUltimo) && (!tipo || x.tipo === tipo) && (!depto || x.depto === depto) && (!params.familia || x.familia === params.familia) && (!params.cubicado || cubDe(x) === params.cubicado) && (!params.marca || marcaDe(x, params.modoMarca === 'criterio' ? 'criterio' : 'archivo') === params.marca) && (!params.extraer || (params.extraer === 'CON' ? x.extraer : params.extraer === 'AUTO' ? x.extraerAuto : params.extraer === 'MANUAL' ? !!x.error : !x.extraer)) && (!clases.length || clases.some((c) => (c === 'SIN' ? !x.clase : c.length === 1 ? x.clase.startsWith(c) : x.clase === c))) && (!params.osr || (params.osr === 'CON' ? x.stockOsr > 0 : !(x.stockOsr > 0)))
    && (!est || est === 'FUERA' || (est === 'DIF' ? x.estado !== 'COINCIDE' : est === 'MANUAL' ? !!x.manual : est === 'FRAGIL' ? x.fragil : est === 'CAMBIO' ? !!x.cambio : x.estado === est))
    && (!b || up(x.sku).includes(b) || up(x.desc).includes(b)));
  const ORDEN = ['sku', 'clase', 'desc', 'depto', 'tipo', 'subdepto', 'familia', 'cubicado', 'full', 'stockOsr', 'totes', 'archivo', 'sugerido', 'final', 'estado', 'motivo', 'manual', 'extraer'];
  if (ORDEN.includes(params.orden)) {
    const k = params.orden, dir = params.dir === 'desc' ? -1 : 1;
    // los vacíos siempre al final; textos con orden natural (A-Z), números de menor a mayor
    l.sort((a, c) => { const x = a[k], y = c[k]; const vx = x === '' || x === null || x === undefined, vy = y === '' || y === null || y === undefined; if (vx || vy) return vx - vy || cmp(a.sku, c.sku);
      return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'es', { numeric: true })) * dir || cmp(a.sku, c.sku); });
  } else l.sort((a, c) => (a.estado === 'COINCIDE') - (c.estado === 'COINCIDE') || cmp(a.tipo, c.tipo) || cmp(a.sku, c.sku));
  return { vacio: !sk.length, prm, ultima, ultimoArchivo: ult[0]?.archivo || '', skusFuera: sk.length - act.length, tot, tipos, deptos: [...new Set(act.map((x) => x.depto).filter(Boolean))].sort(cmp),
    // familias para el filtro: las del depto elegido, o todas
    familias: [...new Set(act.filter((x) => !depto || x.depto === depto).map((x) => x.familia).filter(Boolean))].sort(cmp),
    cambios: hc.map((r) => ({ fecha: iso(r.fecha), n: r.n })), nFiltrados: l.length, detalle: sinLimite ? l : l.slice(0, LIMITE), errores: ERRORES, dash, cubicado, distribucion, conExtraer: act.filter((x) => x.extraer).length, extraerAuto: act.filter((x) => x.extraerAuto).length, fragil: { ...(await leerFragil()), skus: act.filter((x) => x.fragil).length, conYArchivo: act.filter((x) => x.fragil && x.archivo === 'Y').length, conStockOsr: act.filter((x) => x.fragil && x.stockOsr > 0).length, totes: act.filter((x) => x.fragil).reduce((s, x) => s + (x.totes || 0), 0) }, politicas: POLITICAS, estados: ESTADOS };
}

const filaExcel = (x) => [x.sku, x.clase, x.desc, x.tipo, x.depto, x.subdepto, x.familia, x.cubicado, x.full ?? '', x.stockOsr === null ? '' : x.stockOsr, x.totes ?? '', POLITICAS[x.politica], x.archivo, x.sugerido, x.manual, x.final, ESTADOS[x.estado], x.motivo, x.extraerAuto ? 'SI (frágil con stock en OSR)' : x.error ? 'SI (marcado)' : '', x.fragil ? 'SI' : '', x.anterior, x.cambio];
const ENC_EXCEL = ['SKU', 'ABC/XYZ', 'Descripción', 'Tipo producto', 'Depto', 'Subdepto', 'Familia', 'Cubicado', 'FULL', 'Stock en OSR', 'Totes en OSR', 'Política del tipo', 'Log OSR del archivo', 'Sugerido por la regla', 'Ajuste manual', 'Log OSR final', 'Situación', 'Motivo', 'Extraer del OSR', 'Producto frágil', 'Valor anterior en archivo', 'Fecha del cambio'];
const ANCHOS_EXCEL = [14, 9, 36, 22, 26, 24, 24, 9, 7, 10, 10, 24, 10, 10, 9, 9, 34, 36, 24, 10, 10, 12];

async function archivoFiltrado(params, aplicados) {
  const d = await consultaLogOsr(params, { sinLimite: true });
  const marcaDe = params.modoMarca === 'criterio' ? 'criterio' : 'archivo';
  const filtros = [[`Datos Logísticos OSR · stock del ${d.ultima} (${d.ultimoArchivo})`], [],
    ['Filtro', 'Valor'],
    ...aplicados.map(([k, [nombre, textos]]) => [k === 'marca' ? `${nombre} (${marcaDe})` : nombre, textos?.[params[k]] || String(params[k]).split('|').join(', ')]),
    [], ['SKU que cumplen los filtros', d.nFiltrados]];
  return { buffer: libro([['SKU filtrados', [ENC_EXCEL, ...d.detalle.map(filaExcel)], ANCHOS_EXCEL], ['Filtros aplicados', filtros, [34, 40]]]),
    nombre: `Datos_Logisticos_OSR_filtrado_${d.ultima || 'sin_carga'}.xlsx` };
}

// filtros de la pantalla: si hay alguno, el Excel trae solo lo que se está viendo
const FILTROS = {
  estado: ['Situación', { DIF: 'Solo diferencias', FALTA_Y: 'Deberían ser Y', SOBRA_Y: 'Sobra la Y', FRAGIL: 'Productos frágiles', MANUAL: 'Con ajuste manual', CAMBIO: 'Cambiaron en el archivo', FUERA: 'Fuera del último stock' }],
  clase: ['Clase ABC/XYZ'], extraer: ['Extraer del OSR', { CON: 'SKU a extraer', AUTO: 'Frágiles con stock en OSR', MANUAL: 'Marcados a mano', SIN: 'Sin extraer' }],
  marca: ['Marca', { REV: 'En revisión' }], cubicado: ['Cubicado', { SI: 'Cubicados', NO: 'No cubicados' }], osr: ['Stock en OSR', { CON: 'Con stock en OSR', SIN: 'Sin stock en OSR' }],
  depto: ['Depto'], familia: ['Familia'], tipo: ['Tipo de producto'], buscar: ['Búsqueda'],
};

export async function archivoLogOsr(params = {}) {
  const aplicados = Object.entries(FILTROS).filter(([k]) => params[k]);
  if (aplicados.length) return archivoFiltrado(params, aplicados);
  const d = await consultaLogOsr({ ...params, tipo: '', depto: '', estado: '', buscar: '' });
  const { sk, ultima } = await calcular(params);
  const act = sk.filter((x) => x.enUltimo);
  const fila = filaExcel, enc = ENC_EXCEL, anchos = ANCHOS_EXCEL;
  const resumen = [
    [`LOG_OSR · criterio de Logística OSR · stock del ${ultima} (${d.ultimoArchivo})`], [],
    ['FULL mínimo (unidades por tote entero)', d.prm.fullMin], ['Exigir cubicado en los tipos «Evaluar»', d.prm.exigirCub ? 'SI' : 'NO'], [],
    ['SKU en el último stock', d.tot.skus], ['Con Y en el archivo', d.tot.yArchivo], ['Con Y según el criterio', d.tot.yFinal],
    ['Deberían ser Y y el archivo no', d.tot.faltaY], ['El archivo tiene Y y no corresponde', d.tot.sobraY], ['Con ajuste manual', d.tot.manuales], ['SKU de otras cargas, fuera del último stock', d.skusFuera],
    [], ['Tipo de producto', 'Política', 'SKU', 'Y archivo', 'Y criterio', 'Deberían ser Y', 'Sobran Y', 'Manuales'],
    ...d.tipos.map((t) => [t.tipo, POLITICAS[t.politica], t.skus, t.yArchivo, t.yFinal, t.faltaY, t.sobraY, t.manuales])];
  const dif = [enc, ...act.filter((x) => x.estado !== 'COINCIDE').sort((a, b) => cmp(a.estado, b.estado) || cmp(a.tipo, b.tipo) || cmp(a.sku, b.sku)).map(fila)];
  const todos = [enc, ...act.sort((a, b) => cmp(a.tipo, b.tipo) || cmp(a.sku, b.sku)).map(fila)];
  const { rows: h } = await q('SELECT sku, fecha, antes, despues, origen FROM log_osr_historial ORDER BY fecha DESC, sku LIMIT 100000');
  const hist = [['SKU', 'Fecha', 'Antes', 'Después', 'Origen'], ...h.map((r) => [r.sku, iso(r.fecha), r.antes, r.despues, r.origen])];
  return { buffer: libro([['Resumen', resumen, [40, 26, 10, 10, 10, 14, 10, 10]], ['Diferencias', dif, anchos], ['Todos los SKU', todos, anchos], ['Cambios en el archivo', hist, [14, 12, 10, 10, 30]]]),
    nombre: `Log_OSR_${ultima || 'sin_carga'}.xlsx` };
}
