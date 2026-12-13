// Auditoría · Cobros a agencias (acta de cobro) y Vista 360: desviación en Active → reclamo del cliente → cobro.
// Llaves: el cobro se une con Active por LPN + SKU (exacto); con las desviaciones del proceso y con los reclamos solo por
// SKU y fecha (es un indicio, el acta no trae cartón ni orden).
import XLSX from 'xlsx';
import { q, pool } from '../db.js';
import { libro } from '../gestion/services/tareas.js';

const err = (m) => Object.assign(new Error(m), { status: 400 });
const EMPRESAS = [['ACTAPARIS', 'Cencosud-Paris'], ['ACTATIANEL', 'Tianel'], ['ACTAMP', 'Manpower'], ['ACTAALS', 'Alcansa'], ['OTRO', 'Otro']];
const SIN = 'Sin empresa';
const si = (v) => v === true || /^(verdadero|true|1|x|si|sí)$/i.test(String(v ?? '').trim());
const t = (v) => { const s = String(v ?? '').trim(); return s === '' || s === '-' ? null : s; };
const n = (v) => Number(v) || 0;
function fechaDe(v) {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const m = String(v ?? '').match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  const d = String(v ?? '').match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
  return d ? `${d[3]}-${d[2].padStart(2, '0')}-${d[1].padStart(2, '0')}` : null;
}

export async function importarCobros(buffer, archivo, { usuario = null } = {}) {
  let wb;
  try { wb = XLSX.read(buffer, { cellDates: true, dense: true }); } catch { throw err('No se pudo leer el archivo: debe ser el Excel de actas de cobro.'); }
  let filas = null;
  for (const nombre of [...wb.SheetNames].sort((a) => (a === 'BASE ACTA' ? -1 : 1))) {
    const l = XLSX.utils.sheet_to_json(wb.Sheets[nombre], { defval: null, raw: true });
    if (l.length && 'NUM_ACTA' in l[0] && 'SKU' in l[0]) { filas = l; break; }
  }
  if (!filas) throw err('No se encontró la hoja con las columnas NUM_ACTA, FECHA_ACTA y SKU.');
  const faltan = ['FECHA_ACTA', 'IFCSST', 'ValorPendiente', ...EMPRESAS.slice(0, 4).map(([c]) => c)].filter((c) => !(c in filas[0]));
  if (faltan.length) throw err(`Faltan columnas en el archivo: ${faltan.join(', ')}.`);
  const R = filas.filter((x) => t(x.SKU) || t(x.LPN)).map((x) => {
    const emitido = x.Emitido !== null && x.Emitido !== undefined ? n(x.Emitido) : n(x.IFCSST) * n(x.CANT);
    const pendiente = n(x.ValorPendiente);
    return {
      id_registro: t(x.ID_REGISTRO), fecha: fechaDe(x.FECHA_ACTA), estado: t(x.ESTADO), zona: t(x.ZONA), lpn: t(x.LPN)?.toUpperCase() ?? null, carton: t(x.CARTON)?.toUpperCase() ?? null,
      sku: t(x.SKU), descripcion: t(x.DESCRIPCION), cantidad: n(x.CANT), area: t(x.AREA), num_acta: t(x.NUM_ACTA), motivo: t(x.MOTIVO), ubicacion: t(x.UBIC),
      empresa: EMPRESAS.filter(([c]) => si(x[c])).map(([, nom]) => nom).join(' + ') || SIN,
      emitido, pendiente, recuperado: Math.max(emitido - pendiente, 0), supervisor: t(x.SUPERVISOR), generador: t(x.GENERADOR),
    };
  });
  if (!R.length) throw err('El archivo no tiene registros.');
  const fechas = R.map((x) => x.fecha).filter(Boolean).sort();
  const cols = Object.keys(R[0]);
  const tipos = { fecha: 'date', cantidad: 'numeric', emitido: 'numeric', pendiente: 'numeric', recuperado: 'numeric' };
  const cn = await pool.connect();
  try {
    await cn.query('BEGIN');
    await cn.query('DELETE FROM acta_cobro');
    for (let i = 0; i < R.length; i += 5000) {
      await cn.query(`INSERT INTO acta_cobro (${cols.join(', ')}) SELECT ${cols.join(', ')} FROM jsonb_to_recordset($1::jsonb) AS x(${cols.map((c) => `${c} ${tipos[c] || 'text'}`).join(', ')})`, [JSON.stringify(R.slice(i, i + 5000))]);
    }
    await cn.query('INSERT INTO acta_cobro_carga (archivo, cargado_por, filas, desde, hasta) VALUES ($1, $2, $3, $4, $5)', [archivo, usuario, R.length, fechas[0] || null, fechas[fechas.length - 1] || null]);
    await cn.query('COMMIT');
  } catch (e) {
    await cn.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    cn.release();
  }
  cache.clear();
  return { filas: R.length, desde: fechas[0], hasta: fechas[fechas.length - 1], sinEmpresa: R.filter((x) => x.empresa === SIN).length };
}

// Marca cada cobro con sus cruces. Se resuelven en memoria (con subconsultas por fila la consulta era muy lenta).
const dia = (f) => Math.round(Date.parse(`${f}T00:00:00Z`) / 86400000);
async function cruzar(filas, desde, hasta) {
  const porSku = (rows) => { const m = new Map(); for (const x of rows) (m.get(x.sku) || m.set(x.sku, []).get(x.sku)).push(dia(x.f)); return m; };
  const [{ rows: dv }, { rows: rec }, { rows: act }] = await Promise.all([
    // SKU con desviación en el proceso, por fecha de pick
    q(`SELECT DISTINCT trim(s) AS sku, o.f_pick::date::text AS f FROM actividad_orden o, unnest(string_to_array(o.skus, ', ')) s
      WHERE o.skus IS NOT NULL AND (o.d_putwall OR o.d_salida OR o.d_empaque OR o.d_carga OR o.d_cero) AND o.f_pick >= $1::date - 14 AND o.f_pick < $2::date + 1`, [desde, hasta]),
    // SKU de reclamos de despacho incompleto o equivocado
    q(`SELECT DISTINCT s.sku, r.fecha_reclamo::text AS f FROM reclamo r JOIN reclamo_sku s USING (codigo)
      WHERE r.subtipo IN ('Despacho Incompleto', 'Despacho Equivocado') AND r.fecha_reclamo IS NOT NULL`),
    // LPN + SKU del cobro que aparecen en Active
    q(`SELECT DISTINCT a.contenedor AS lpn, a.sku FROM actividad_alm a
      JOIN (SELECT DISTINCT lpn, sku FROM acta_cobro WHERE fecha >= $1 AND fecha <= $2 AND lpn IS NOT NULL) c ON a.contenedor = c.lpn AND a.sku = c.sku`, [desde, hasta]),
  ]);
  const D = porSku(dv), R = porSku(rec), A = new Set(act.map((x) => `${x.lpn}|${x.sku}`));
  for (const x of filas) {
    const d = dia(x.fecha);
    x.desvio = !!D.get(x.sku)?.some((f) => f >= d - 14 && f <= d);
    x.reclamo = !!R.get(x.sku)?.some((f) => f >= d - 30 && f <= d + 30);
    x.en_active = A.has(`${x.lpn}|${x.sku}`);
  }
  return filas;
}

const cache = new Map();
const fechaOk = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : null);
async function filtrados(p) {
  const { rows: [u] } = await q(`SELECT id, archivo, cargado_por, cargado_en, filas, desde::text, hasta::text FROM acta_cobro_carga ORDER BY id DESC LIMIT 1`);
  if (!u) return { sinDatos: true };
  // por defecto: el mes del último cobro y los dos anteriores
  const { rows: [d] } = await q(`SELECT to_char(date_trunc('month', $1::date) - interval '2 months', 'YYYY-MM-DD') AS d`, [u.hasta]);
  const desde = fechaOk(p.desde) || d.d, hasta = fechaOk(p.hasta) || u.hasta;
  const { rows: [v] } = await q('SELECT (SELECT max(cargado_en) FROM actividad_archivo) AS a, (SELECT max(cargado_en) FROM reclamo_carga) AS r');
  const k = JSON.stringify([u.id, desde, hasta, v.a, v.r]);
  let base = cache.get(k);
  if (!base) {
    const { rows } = await q(`SELECT c.fecha::text, c.num_acta, c.lpn, c.sku, c.descripcion, c.cantidad::float8, c.area, c.zona, c.motivo, c.ubicacion, c.empresa, c.estado,
        c.emitido::float8, c.recuperado::float8, c.pendiente::float8, c.supervisor, c.generador
      FROM acta_cobro c WHERE c.fecha >= $1 AND c.fecha <= $2 ORDER BY c.fecha DESC, c.pendiente DESC`, [desde, hasta]);
    base = await cruzar(rows, desde, hasta);
    if (cache.size > 6) cache.clear();
    cache.set(k, base);
  }
  const buscar = String(p.buscar || '').trim().toUpperCase();
  const filas = base.filter((x) => (!p.empresa || x.empresa === p.empresa) && (!p.motivo || x.motivo === p.motivo)
    && (!buscar || x.sku === buscar || x.lpn === buscar || x.num_acta === buscar));
  return { carga: u, desde, hasta, base, filas };
}

const sumar = (filas) => filas.reduce((a, x) => ({ n: a.n + 1, emitido: a.emitido + x.emitido, recuperado: a.recuperado + x.recuperado, pendiente: a.pendiente + x.pendiente }), { n: 0, emitido: 0, recuperado: 0, pendiente: 0 });
function agrupar(filas, clave) {
  const m = new Map();
  for (const x of filas) { const k = clave(x) || 'Sin dato'; (m.get(k) || m.set(k, []).get(k)).push(x); }
  const total = filas.reduce((s, x) => s + x.pendiente, 0) || 1;
  return [...m].map(([k, l]) => { const s = sumar(l); return { k, ...s, pct: s.pendiente / total }; }).sort((a, b) => b.pendiente - a.pendiente);
}

export async function cobros(p = {}) {
  const r = await filtrados(p);
  if (r.sinDatos) return { sinDatos: true };
  const F = r.filas;
  const cruce = (fn) => sumar(F.filter(fn));
  const LIM = 300;
  return {
    carga: r.carga, desde: r.desde, hasta: r.hasta,
    opciones: { empresas: [...new Set(r.base.map((x) => x.empresa))].sort(), motivos: [...new Set(r.base.map((x) => x.motivo).filter(Boolean))].sort() },
    tot: sumar(F), sinEmpresa: cruce((x) => x.empresa === SIN),
    porEmpresa: agrupar(F, (x) => x.empresa),
    porMotivo: agrupar(F, (x) => x.motivo).slice(0, 12),
    porZona: agrupar(F, (x) => x.zona).slice(0, 12),
    porArea: agrupar(F, (x) => x.area).slice(0, 10),
    porMes: agrupar(F, (x) => x.fecha?.slice(0, 7)).sort((a, b) => a.k.localeCompare(b.k)),
    cruces: { enActive: cruce((x) => x.en_active), desvio: cruce((x) => x.desvio), reclamo: cruce((x) => x.reclamo) },
    n: F.length, limite: LIM, lista: [...F].sort((a, b) => b.pendiente - a.pendiente).slice(0, LIM),
  };
}

export async function archivoCobros(p = {}) {
  const r = await filtrados(p);
  if (r.sinDatos) throw Object.assign(new Error('Aún no se ha cargado el acta de cobro.'), { status: 404 });
  const F = r.filas, M = (v) => Math.round(v);
  const resumen = (titulo, l) => [[titulo, 'Registros', 'Emitido $', 'Recuperado $', 'Pendiente $'], ...l.map((x) => [x.k, x.n, M(x.emitido), M(x.recuperado), M(x.pendiente)]), []];
  const cab = ['Fecha', 'N° acta', 'Empresa', 'Motivo', 'Zona', 'Área', 'LPN', 'SKU', 'Descripción', 'Cantidad', 'Ubicación', 'Emitido $', 'Recuperado $', 'Pendiente $', 'LPN en Active', 'Desviación del SKU (14 días antes)', 'Reclamo del SKU (±30 días)', 'Supervisor', 'Generador'];
  const fila = (x) => [x.fecha, x.num_acta, x.empresa, x.motivo, x.zona, x.area, x.lpn, x.sku, x.descripcion, x.cantidad, x.ubicacion, M(x.emitido), M(x.recuperado), M(x.pendiente), x.en_active ? 'Sí' : '', x.desvio ? 'Sí' : '', x.reclamo ? 'Sí' : '', x.supervisor, x.generador];
  const anchos = [11, 10, 16, 18, 14, 12, 14, 12, 32, 9, 18, 11, 12, 12, 10, 16, 14, 20, 20];
  return {
    buffer: libro([
      ['Resumen', [[`Actas de cobro del ${r.desde} al ${r.hasta}`], [], ...resumen('Empresa', agrupar(F, (x) => x.empresa)), ...resumen('Motivo', agrupar(F, (x) => x.motivo)), ...resumen('Zona', agrupar(F, (x) => x.zona)), ...resumen('Mes', agrupar(F, (x) => x.fecha?.slice(0, 7)))], [28, 10, 14, 14, 14]],
      ['Detalle', [cab, ...F.map(fila)], anchos],
      ['Sin empresa', [cab, ...F.filter((x) => x.empresa === SIN).map(fila)], anchos],
    ]),
    nombre: `Cobros_${r.desde}_${r.hasta}.xlsx`,
  };
}

/** Vista 360 general: las tres bases juntas (desviaciones en Active, reclamos y cobros) por mes y por SKU */
export async function panorama() {
  const r = await filtrados({});
  if (r.sinDatos) return { sinDatos: true };
  const { desde, hasta, base: C } = r;
  const alguna = '(d_putwall OR d_salida OR d_empaque OR d_carga OR d_cero)';
  const [{ rows: proc }, { rows: dvSku }, { rows: rec }, { rows: [lim] }] = await Promise.all([
    q(`SELECT to_char(f_pick, 'YYYY-MM') AS m, count(*)::int AS ordenes, count(*) FILTER (WHERE ${alguna})::int AS desvios
      FROM actividad_orden WHERE f_pick >= $1 AND f_pick < $2::date + 1 GROUP BY 1`, [desde, hasta]),
    q(`SELECT trim(s) AS sku, count(DISTINCT orden)::int AS n FROM actividad_orden, unnest(string_to_array(skus, ', ')) s
      WHERE skus IS NOT NULL AND ${alguna} AND f_pick >= $1 AND f_pick < $2::date + 1 GROUP BY 1`, [desde, hasta]),
    q(`SELECT r.codigo, to_char(r.fecha_reclamo, 'YYYY-MM') AS m, r.subtipo, s.sku, s.clase FROM reclamo r LEFT JOIN reclamo_sku s USING (codigo)
      WHERE r.fecha_reclamo >= $1 AND r.fecha_reclamo <= $2`, [desde, hasta]),
    q('SELECT (SELECT max(fecha_reclamo)::text FROM reclamo) AS reclamos, (SELECT hasta::text FROM actividad_orden_info) AS active'),
  ]);
  const despacho = (x) => x.subtipo === 'Despacho Incompleto' || x.subtipo === 'Despacho Equivocado';
  const meses = new Map();
  const mes = (m) => meses.get(m) || meses.set(m, { m, ordenes: 0, desvios: 0, rec: new Set(), recDesp: new Set(), cobros: 0, emitido: 0, pendiente: 0 }).get(m);
  for (const x of proc) Object.assign(mes(x.m), { ordenes: x.ordenes, desvios: x.desvios });
  for (const x of rec) { const o = mes(x.m); o.rec.add(x.codigo); if (despacho(x)) o.recDesp.add(x.codigo); }
  for (const x of C) { const o = mes(x.fecha.slice(0, 7)); o.cobros++; o.emitido += x.emitido; o.pendiente += x.pendiente; }
  const porMes = [...meses.values()].sort((a, b) => a.m.localeCompare(b.m)).map((o) => ({ ...o, rec: o.rec.size, recDesp: o.recDesp.size, pctDesvio: o.ordenes ? o.desvios / o.ordenes : 0 }));

  // por SKU: en cuántas de las tres bases aparece
  const K = new Map();
  const sku = (k) => K.get(k) || K.set(k, { sku: k, desc: '', desvios: 0, reclamos: new Set(), cobros: 0, emitido: 0, pendiente: 0, empresas: new Set(), motivos: new Map() }).get(k);
  for (const x of dvSku) sku(x.sku).desvios = x.n;
  for (const x of rec) if (x.sku && x.clase === 'SKU' && despacho(x)) sku(x.sku).reclamos.add(x.codigo);
  for (const x of C) {
    if (!x.sku) continue;
    const o = sku(x.sku);
    o.desc ||= x.descripcion; o.cobros++; o.emitido += x.emitido; o.pendiente += x.pendiente; o.empresas.add(x.empresa);
    if (x.motivo) o.motivos.set(x.motivo, (o.motivos.get(x.motivo) || 0) + 1);
  }
  const L = [...K.values()].map((o) => ({ ...o, reclamos: o.reclamos.size, empresas: [...o.empresas].join(', '), motivos: [...o.motivos].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([m]) => m).join(', ') }));
  const grupo = (nombre, fn) => { const l = L.filter(fn); return { k: nombre, skus: l.length, desvios: l.reduce((a, x) => a + x.desvios, 0), reclamos: l.reduce((a, x) => a + x.reclamos, 0), pendiente: l.reduce((a, x) => a + x.pendiente, 0) }; };
  const D = (x) => x.desvios > 0, R = (x) => x.reclamos > 0, Q = (x) => x.cobros > 0;
  const grupos = [
    grupo('En las 3: desviación + reclamo + cobro', (x) => D(x) && R(x) && Q(x)),
    grupo('Desviación + cobro (sin reclamo)', (x) => D(x) && !R(x) && Q(x)),
    grupo('Desviación + reclamo (sin cobro)', (x) => D(x) && R(x) && !Q(x)),
    grupo('Reclamo + cobro (sin desviación)', (x) => !D(x) && R(x) && Q(x)),
    grupo('Solo cobro', (x) => !D(x) && !R(x) && Q(x)),
    grupo('Solo reclamo', (x) => !D(x) && R(x) && !Q(x)),
    grupo('Solo desviación', (x) => D(x) && !R(x) && !Q(x)),
  ];
  const criticos = L.filter((x) => D(x) && R(x) && Q(x)).sort((a, b) => b.pendiente - a.pendiente);
  const tot = {
    ordenes: porMes.reduce((a, x) => a + x.ordenes, 0), desvios: porMes.reduce((a, x) => a + x.desvios, 0),
    reclamos: porMes.reduce((a, x) => a + x.rec, 0), reclamosDespacho: porMes.reduce((a, x) => a + x.recDesp, 0),
    emitido: C.reduce((a, x) => a + x.emitido, 0), recuperado: C.reduce((a, x) => a + x.recuperado, 0), pendiente: C.reduce((a, x) => a + x.pendiente, 0),
    sinEmpresa: C.filter((x) => x.empresa === SIN).reduce((a, x) => a + x.pendiente, 0),
  };
  return {
    desde, hasta, hastaReclamos: lim.reclamos, hastaActive: lim.active?.slice(0, 10), tot, porMes, grupos,
    porEmpresa: agrupar(C, (x) => x.empresa), criticos: criticos.slice(0, 100), nCriticos: criticos.length,
    pendCriticos: criticos.reduce((a, x) => a + x.pendiente, 0),
    pendConDesvio: L.filter((x) => D(x) && Q(x)).reduce((a, x) => a + x.pendiente, 0),
  };
}

/** Vista 360 de un SKU o un LPN: cobros, reclamos, desviaciones del proceso y movimientos en Active */
export async function vista360(texto) {
  const b = String(texto || '').trim().toUpperCase();
  if (!b) return { vacio: true };
  const { rows: cob } = await q(`SELECT fecha::text, num_acta, empresa, motivo, zona, lpn, sku, descripcion, cantidad::float8, ubicacion, emitido::float8, pendiente::float8
    FROM acta_cobro WHERE sku = $1 OR lpn = $1 ORDER BY fecha DESC LIMIT 200`, [b]);
  const esLpn = /[A-Z]/.test(b);
  const skus = esLpn ? [...new Set(cob.map((x) => x.sku).filter(Boolean))] : [b];
  if (esLpn && !skus.length) {
    const { rows } = await q('SELECT DISTINCT sku FROM actividad_alm WHERE contenedor = $1 AND sku IS NOT NULL LIMIT 20', [b]);
    skus.push(...rows.map((x) => x.sku).filter((s) => s !== 'MIXED'));
  }
  const lpns = [...new Set([...(esLpn ? [b] : []), ...cob.map((x) => x.lpn).filter(Boolean)])].slice(0, 50);
  const [{ rows: reclamos }, { rows: desvios }, { rows: movs }] = await Promise.all([
    q(`SELECT r.codigo, r.fecha_reclamo::text AS fecha, r.estado, r.subtipo, s.sku, array_to_string(r.cartones, ', ') AS cartones, left(r.descripcion, 300) AS descripcion
      FROM reclamo r JOIN reclamo_sku s USING (codigo) WHERE s.sku = ANY($1) ORDER BY r.fecha_reclamo DESC LIMIT 100`, [skus]),
    q(`SELECT orden, to_char(f_pick, 'YYYY-MM-DD HH24:MI') AS fecha, turno, flujo, d_putwall, d_salida, d_empaque, d_carga, d_cero, array_to_string(cartones, ', ') AS cartones, array_to_string(pickers, ', ') AS pickers
      FROM actividad_orden WHERE string_to_array(skus, ', ') && $1::text[] AND (d_putwall OR d_salida OR d_empaque OR d_carga OR d_cero) ORDER BY f_pick DESC LIMIT 100`, [skus]),
    lpns.length ? q(`SELECT to_char(fecha_act, 'YYYY-MM-DD HH24:MI') AS fecha, contenedor AS lpn, sku, coalesce(trx, tipo_trx) AS trx, usuario, ubic_ant, ubic_obj, cantidad::float8, orden
      FROM actividad_alm WHERE contenedor = ANY($1) AND (sku = ANY($2) OR sku IS NULL) ORDER BY fecha_act DESC LIMIT 200`, [lpns, skus]) : { rows: [] },
  ]);
  const nombres = [['d_putwall', 'No llega completo al putwall'], ['d_salida', 'Queda en el putwall'], ['d_empaque', 'No se empaca completo'], ['d_carga', 'Se carga con menos unidades'], ['d_cero', 'Pick en cero']];
  return {
    buscar: b, skus, descripcion: cob[0]?.descripcion || null, cobros: cob, reclamos,
    desvios: desvios.map((x) => ({ ...x, desvio: nombres.filter(([c]) => x[c]).map(([, v]) => v).join(' · ') })), movimientos: movs,
    tot: { emitido: cob.reduce((s, x) => s + x.emitido, 0), pendiente: cob.reduce((s, x) => s + x.pendiente, 0) },
  };
}
