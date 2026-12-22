// Auditoría · Seguimiento de la actividad del almacén (Active).
// Carga: el CSV tal como lo exporta Active (pantalla «Seguimiento de la actividad del almacén», botón Exportar → Exportar
// trabajo; el robot tools/robot-active lo baja en tramos de 2 horas). No se acepta un archivo abierto y guardado en Excel:
// debe ser .csv con los encabezados de Active. Se guarda la huella SHA-256 del archivo (no se carga dos veces) y una huella
// de cada fila completa (los tramos se tocan en el borde: un movimiento repetido se descarta).
// Trazabilidad: para cada cartón de los reclamos, los movimientos en Active: Pick, Pack, LOAD, usuarios que intervinieron
// entre el Pack y el LOAD, si el Pick y el LOAD fueron el mismo día y turno, si hubo cancelación y si el SKU reclamado
// realmente se empacó en ese cartón.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { q, tx, pool } from '../db.js';
import { normHeader } from '../import/excel.js';
import { cat } from '../lib/catalogos.js';
import { fechaOperativa } from '../lib/turnos.js';

const bad = (m, status = 400) => Object.assign(new Error(m), { status });
export const CARPETA_ROBOT = process.env.SEG_ALM_DESTINO || 'C:\\CENCOSUD\\SEG_ALM_ACTIVE';
const LOTE = 1500;

// columnas de Active (encabezado normalizado) → columna de la tabla
const MAPA = {
  ID_DE_USUARIO: 'usuario', IDENTIFICACION_DEL_CONTENEDOR: 'contenedor', IDENTIFICACION_DE_PALE: 'pale',
  IDENTIFICACION_DE_TRANSACCION_RELACIONADA: 'trx_rel', IDENTIFICACION_DE_SEGUIMIENTO_DE_CP: 'seguimiento',
  IDENTIFICACION_DEL_ARTICULO: 'sku', ID_DE_LA_UBICACION_ANTERIOR: 'ubic_ant', ID_DE_LA_UBICACION_OBJETIVO: 'ubic_obj',
  ID_DE_TIPO_DE_TRANSACCION: 'tipo_trx', ID_DE_TRANSACCION: 'trx', ID_DE_CRITERIO: 'criterio', CANTIDAD: 'cantidad',
  CANTIDAD_COMPLETADA: 'cant_comp', ACTIVIDAD_FECHA_Y_HORA: 'fecha_act', CREAR_FECHA_Y_HORA: 'fecha_crea',
  ID_DE_LA_ORDEN: 'orden', ENVIO: 'envio', TIPO_DE_TRANSACCION_DE_EXCEPCION: 'excepcion', ID_DE_TAREA: 'tarea',
  ID_DE_CONTENEDOR_NUEVO: 'cont_nuevo',
};
const REQ = ['ID_DE_USUARIO', 'IDENTIFICACION_DEL_CONTENEDOR', 'ID_DE_TIPO_DE_TRANSACCION', 'ACTIVIDAD_FECHA_Y_HORA'];
const COLS = Object.values(MAPA);
const HUELLA = ['usuario', 'contenedor', 'pale', 'trx_rel', 'seguimiento', 'sku', 'ubic_ant', 'ubic_obj', 'tipo_trx', 'trx', 'criterio', 'cantidad', 'cant_comp', 'fecha_act', 'fecha_crea'];
const TIPOS = { cantidad: 'numeric', cant_comp: 'numeric', fecha_act: 'timestamp', fecha_crea: 'timestamp' };

// ---------- lectura del CSV ----------
function texto(buffer) {
  let s = buffer.toString('utf8');
  if (s.includes('\uFFFD')) s = buffer.toString('latin1');   // exportación en Windows-1252
  return s.replace(/^\uFEFF/, '');
}
function filasCsv(s) {
  const primera = s.split(/\r?\n/, 1)[0];
  const sep = (primera.match(/;/g) || []).length > (primera.match(/,/g) || []).length ? ';' : ',';
  const out = []; let fila = [], campo = '', comillas = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (comillas) {
      if (ch === '"' && s[i + 1] === '"') { campo += '"'; i++; } else if (ch === '"') comillas = false; else campo += ch;
    } else if (ch === '"') comillas = true;
    else if (ch === sep) { fila.push(campo); campo = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && s[i + 1] === '\n') i++; fila.push(campo); out.push(fila); fila = []; campo = ''; }
    else campo += ch;
  }
  if (campo || fila.length) { fila.push(campo); out.push(fila); }
  return out.filter((r) => r.some((v) => v !== ''));
}
// «1 de octubre de 2026, 1:52:30 CLST» (también con a. m. / p. m.) → '2026-10-01 01:52:30' (hora de Chile)
const MESES = { enero: 1, febrero: 2, marzo: 3, abril: 4, mayo: 5, junio: 6, julio: 7, agosto: 8, septiembre: 9, setiembre: 9, octubre: 10, noviembre: 11, diciembre: 12 };
const p2 = (n) => String(n).padStart(2, '0');
export function fechaActive(v) {
  const s = String(v || '').trim().toLowerCase();
  if (!s) return null;
  let m = s.match(/(\d{1,2}) de ([a-zé]+) de (\d{4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(a\.?\s*m\.?|p\.?\s*m\.?)?/);
  if (m && MESES[m[2]]) {
    let h = +m[4];
    if (m[7]) { const pm = m[7].startsWith('p'); if (pm && h < 12) h += 12; if (!pm && h === 12) h = 0; }
    return `${m[3]}-${p2(MESES[m[2]])}-${p2(m[1])} ${p2(h)}:${m[5]}:${m[6] || '00'}`;
  }
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ t](\d{2}):(\d{2})(?::(\d{2}))?/) || null;
  if (m) return `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6] || '00'}`;
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (m) return `${m[3]}-${p2(m[2])}-${p2(m[1])} ${p2(m[4])}:${m[5]}:${m[6] || '00'}`;
  return null;
}
const num = (v) => { const s = String(v ?? '').trim(); if (!s) return null; const n = Number(s.replace(',', '.')); return Number.isFinite(n) ? n : null; };

/** Carga un CSV de Active (sin modificar). Devuelve el resumen o {repetido:true} si ese mismo archivo ya se cargó */
export async function importarActividad(buffer, archivo, { usuario = null } = {}) {
  if (!/\.csv$/i.test(archivo)) throw bad(`«${archivo}»: se carga el CSV tal como lo exporta Active (no un archivo guardado en Excel).`);
  const sha = crypto.createHash('sha256').update(buffer).digest('hex');
  const { rows: [ya] } = await q('SELECT id, archivo, cargado_en FROM actividad_archivo WHERE sha256 = $1', [sha]);
  if (ya) return { archivo, repetido: true, igualA: ya.archivo };
  const filas = filasCsv(texto(buffer));
  if (!filas.length) throw bad(`«${archivo}» está vacío.`);
  const head = filas[0].map(normHeader);
  const falta = REQ.filter((k) => !head.includes(k));
  if (falta.length) throw bad(`«${archivo}» no tiene las columnas de Active (faltan: ${falta.join(', ')}). Usa el CSV exportado del Seguimiento de la actividad del almacén, sin modificar.`);
  const idx = Object.fromEntries(head.map((h, i) => [h, i]));
  const otras = head.map((h, i) => [h, i]).filter(([h]) => h && !MAPA[h]);
  const regs = new Map();
  let malasFechas = 0;
  for (const r of filas.slice(1)) {
    const o = {};
    for (const [h, col] of Object.entries(MAPA)) o[col] = idx[h] === undefined ? null : (String(r[idx[h]] ?? '').trim() || null);
    o.cantidad = num(o.cantidad); o.cant_comp = num(o.cant_comp);
    const fa = fechaActive(o.fecha_act); if (o.fecha_act && !fa) malasFechas++;
    o.fecha_act = fa; o.fecha_crea = fechaActive(o.fecha_crea);
    o.extra = otras.length ? JSON.stringify(Object.fromEntries(otras.map(([h, i]) => [h, r[i] ?? '']))) : null;
    // huella del movimiento con sus datos propios (sin la orden ni columnas agregadas): el mismo movimiento bajado con y
    // sin «ID de la órden» es uno solo; si el archivo nuevo trae la orden, se completa
    o.huella = crypto.createHash('md5').update(HUELLA.map((k) => String(o[k] ?? '')).join('\u0001')).digest('hex');
    regs.set(o.huella, o);
  }
  const L = [...regs.values()];
  const fechas = L.map((x) => x.fecha_act).filter(Boolean).sort();
  return tx(async (c) => {
    const { rows: [a] } = await c.query(`INSERT INTO actividad_archivo (archivo, sha256, bytes, cargado_por, filas, desde, hasta, columnas)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`, [archivo, sha, buffer.length, usuario, filas.length - 1, fechas[0] || null, fechas[fechas.length - 1] || null, filas[0]]);
    let nuevas = 0, conOrden = 0;
    const C = ['huella', ...COLS, 'extra'];
    const sql = `INSERT INTO actividad_alm (archivo_id, ${C.join(', ')}) SELECT $1, * FROM unnest(${C.map((k, i) => `$${i + 2}::${k === 'extra' ? 'jsonb' : TIPOS[k] || 'text'}[]`).join(', ')})
      ON CONFLICT (huella) DO UPDATE SET orden = coalesce(actividad_alm.orden, EXCLUDED.orden), envio = coalesce(actividad_alm.envio, EXCLUDED.envio),
        excepcion = coalesce(actividad_alm.excepcion, EXCLUDED.excepcion), cont_nuevo = coalesce(actividad_alm.cont_nuevo, EXCLUDED.cont_nuevo),
        extra = coalesce(EXCLUDED.extra, actividad_alm.extra)
        WHERE (actividad_alm.orden IS NULL AND EXCLUDED.orden IS NOT NULL) OR (actividad_alm.cont_nuevo IS NULL AND EXCLUDED.cont_nuevo IS NOT NULL)
           OR (actividad_alm.excepcion IS NULL AND EXCLUDED.excepcion IS NOT NULL)
      RETURNING (xmax = 0) AS nuevo`;
    for (let i = 0; i < L.length; i += LOTE) {
      const l = L.slice(i, i + LOTE);
      const rs = (await c.query(sql, [a.id, ...C.map((k) => l.map((x) => x[k]))])).rows;
      nuevas += rs.filter((x) => x.nuevo).length; conOrden += rs.filter((x) => !x.nuevo).length;
    }
    const repetidas = filas.length - 1 - nuevas;
    await c.query('UPDATE actividad_archivo SET nuevas = $2, repetidas = $3 WHERE id = $1', [a.id, nuevas, repetidas]);
    return { archivo, filas: filas.length - 1, nuevas, repetidas, ordenCompletada: conOrden, desde: fechas[0] || null, hasta: fechas[fechas.length - 1] || null, malasFechas, columnasNuevas: otras.map(([h]) => h) };
  });
}

/** Carga los CSV de la carpeta del robot que aún no estén cargados (solo cuando el usuario lo pide) */
export async function importarCarpeta({ usuario = null } = {}) {
  if (!fs.existsSync(CARPETA_ROBOT)) throw bad(`No existe la carpeta ${CARPETA_ROBOT} en el servidor.`);
  // ya cargados: mismo nombre y tamaño (si el robot vuelve a bajar un tramo con más columnas, cambia el tamaño y se carga)
  const { rows: hechos } = await q('SELECT archivo, bytes FROM actividad_archivo');
  const ya = new Set(hechos.map((x) => `${x.archivo}|${x.bytes}`));
  const ahora = Date.now();
  const archivos = fs.readdirSync(CARPETA_ROBOT).filter((f) => /^SEG_ALM_.*\.csv$/i.test(f)).sort().filter((f) => {
    const st = fs.statSync(path.join(CARPETA_ROBOT, f));
    return !ya.has(`${f}|${st.size}`) && ahora - st.mtimeMs > 60000;    // terminado: sin cambios hace más de 1 minuto
  });
  const out = [];
  for (const f of archivos) {
    try { out.push(await importarActividad(fs.readFileSync(path.join(CARPETA_ROBOT, f)), f, { usuario })); }
    catch (e) { out.push({ archivo: f, error: e.message }); }
  }
  return resumenCarga(out);
}
// ---------- carga automática desde la carpeta del robot ----------
// Encendida, el servidor revisa la carpeta cada 2 minutos. Si hay dos servidores con la misma base (desarrollo y red),
// solo uno revisa a la vez (bloqueo de Postgres), así un archivo no se carga dos veces en paralelo.
const CADA = 120000, BLOQUEO = 7741210;
let revisando = false;
async function revisarCarpeta() {
  if (revisando) return;
  revisando = true;
  const c = await pool.connect().catch(() => null);
  try {
    if (!c) return;
    const { rows: [cfg] } = await c.query('SELECT activo FROM actividad_auto WHERE id = 1');
    if (!cfg?.activo) return;
    const { rows: [l] } = await c.query('SELECT pg_try_advisory_lock($1) AS ok', [BLOQUEO]);
    if (!l.ok) return;                                   // otro servidor está revisando
    try {
      const r = await importarCarpeta({ usuario: 'carga automática' });
      const hoy = new Date().toLocaleDateString('sv-SE');
      await c.query(`UPDATE actividad_auto SET ultima_revision = now(),
          cargados_hoy = CASE WHEN dia = $2::date THEN cargados_hoy + $1 ELSE $1 END, dia = $2::date,
          ultimo = CASE WHEN $1 > 0 OR $3 > 0 THEN $4::jsonb ELSE ultimo END WHERE id = 1`,
        [r.cargados, hoy, r.conError.length, JSON.stringify({ en: new Date().toISOString(), cargados: r.cargados, nuevas: r.nuevas, conError: r.conError.slice(0, 5) })]);
    } finally { await c.query('SELECT pg_advisory_unlock($1)', [BLOQUEO]); }
  } catch (e) { console.error('carga automática de Active:', e.message); }
  finally { c?.release(); revisando = false; }
}
let reloj = null;
export function iniciarAutoCarga() {
  if (reloj) return;
  reloj = setInterval(revisarCarpeta, CADA);
  setTimeout(revisarCarpeta, 15000);
}
export async function estadoAuto() {
  const { rows: [a] } = await q('SELECT activo, cambiado_por, cambiado_en, ultima_revision, ultimo, cargados_hoy, dia::text AS dia FROM actividad_auto WHERE id = 1');
  return { ...(a || { activo: false }), carpeta: CARPETA_ROBOT, cadaMin: CADA / 60000 };
}
export async function configurarAuto(activo, usuario) {
  await q('UPDATE actividad_auto SET activo = $1, cambiado_por = $2, cambiado_en = now() WHERE id = 1', [!!activo, usuario]);
  if (activo) setTimeout(revisarCarpeta, 1000);
  return estadoAuto();
}

export function resumenCarga(out) {
  return {
    archivos: out.length, cargados: out.filter((x) => !x.repetido && !x.error).length, repetidos: out.filter((x) => x.repetido).length,
    conError: out.filter((x) => x.error), nuevas: out.reduce((s, x) => s + (x.nuevas || 0), 0), repetidas: out.reduce((s, x) => s + (x.repetidas || 0), 0), detalle: out,
  };
}

// Movimientos y contenedores por día: contarlos sobre toda la actividad tarda minutos, así que se guardan en memoria y,
// con cada archivo nuevo, se recalculan solo los días que ese archivo trae (unos segundos por día)
const diasCache = { id: 0, mapa: new Map(), calculando: null };
async function refrescarDias() {
  const { rows: [m] } = await q('SELECT coalesce(max(id), 0)::int AS id FROM actividad_archivo');
  if (m.id === diasCache.id) return;
  let filtro = '', params = [];
  if (diasCache.id) {
    const { rows: [r] } = await q('SELECT min(desde)::date::text AS d1, max(hasta)::date::text AS d2 FROM actividad_archivo WHERE id > $1', [diasCache.id]);
    if (!r.d1 || !r.d2) { diasCache.id = m.id; return; }
    filtro = 'AND fecha_act >= $1::date AND fecha_act < $2::date + 1';
    params = [r.d1, r.d2];
  }
  const { rows } = await q(`SELECT fecha_act::date::text AS dia, count(*)::int AS movimientos, count(DISTINCT contenedor)::int AS contenedores
    FROM actividad_alm WHERE fecha_act IS NOT NULL ${filtro} GROUP BY 1`, params);
  for (const x of rows) diasCache.mapa.set(x.dia, x);
  diasCache.id = m.id;
}
function pedirDias() {
  if (!diasCache.calculando) diasCache.calculando = refrescarDias().catch((e) => console.error('Días cargados de Active:', e.message)).finally(() => { diasCache.calculando = null; });
  return diasCache.calculando;
}
setTimeout(pedirDias, 20000).unref?.();   // se precalcula al iniciar el servidor

export async function estadoActividad() {
  const { rows: [t] } = await q(`SELECT count(*)::int AS archivos, coalesce(sum(nuevas), 0)::int AS movimientos, min(desde)::text AS desde, max(hasta)::text AS hasta FROM actividad_archivo`);
  // se espera hasta 3 s el recálculo de los días; si tarda más, se responde con lo que hay y se completa en segundo plano
  await Promise.race([pedirDias(), new Promise((ok) => setTimeout(ok, 3000))]);
  const dias = [...diasCache.mapa.values()].sort((a, b) => b.dia.localeCompare(a.dia)).slice(0, 120);
  const diasCalculando = !!diasCache.calculando;
  const { rows: ult } = await q('SELECT archivo, cargado_por, cargado_en, filas, nuevas, repetidas, desde::text, hasta::text FROM actividad_archivo ORDER BY id DESC LIMIT 30');
  const columnas = (await q('SELECT columnas FROM actividad_archivo ORDER BY id DESC LIMIT 1')).rows[0]?.columnas || [];
  // cargas por día: una línea por fecha de carga con sus archivos sumados
  const { rows: cargasDia } = await q(`SELECT cargado_en::date::text AS dia, count(*)::int AS archivos, coalesce(sum(filas), 0)::int AS filas,
      coalesce(sum(nuevas), 0)::int AS nuevas, coalesce(sum(repetidas), 0)::int AS repetidas, min(cargado_en) AS primera, max(cargado_en) AS ultima,
      min(desde)::text AS desde, max(hasta)::text AS hasta, string_agg(DISTINCT cargado_por, ', ') AS cargado_por
    FROM actividad_archivo GROUP BY 1 ORDER BY 1 DESC LIMIT 90`);
  return { ...t, dias, diasCalculando, ultimos: ult, cargasDia, columnas, carpeta: CARPETA_ROBOT, tieneOrden: columnas.map(normHeader).includes('ID_DE_LA_ORDEN') };
}

// ---------- trazabilidad por cartón ----------
const SISTEMA = /^(system|parimheuser|sys|integra|interfaz|batch)/i;
const esPick = (x) => /^pick/i.test(x.tipo_trx || '');
const esPack = (x) => /^pack/i.test(x.tipo_trx || '');
const esLoad = (x) => /^load$/i.test(x.tipo_trx || '');
// putwall: Ubicar_Panal (el producto entra a una celda) y Salida_Panal (con la orden completa sale a un tote); Active los marca
// como «Pack», pero no son el empaque en el cartón
const esUbicaPw = (x) => /Ubicar_Panal/i.test(x.trx || '');
const esSalePw = (x) => /Salida_Panal/i.test(x.trx || '');
const esPackFin = (x) => esPack(x) && !esUbicaPw(x) && !esSalePw(x);
/** Etapa del flujo de salida de un movimiento (para leer la trazabilidad de un cartón) */
function etapaDe(x) {
  if (esPick(x)) return 'Pick';
  if (esUbicaPw(x)) return 'Ubicado en putwall';
  if (esSalePw(x)) return 'Sale del putwall (orden completa)';
  const o = String(x.ubic_obj || '').toUpperCase();
  if (/putaway/i.test(x.tipo_trx || '') && /^PUTWALL/.test(o)) return 'Llega al putwall';
  if (/putaway/i.test(x.tipo_trx || '') && /^PACK/.test(o)) return 'Llega a empaque';
  if (/putaway/i.test(x.tipo_trx || '') && o === 'OSR') return 'Tránsito por el OSR';
  if (/putaway/i.test(x.tipo_trx || '') && /^SORTER/.test(o)) return 'Al sorter';
  if (esPackFin(x)) return 'Empaque en el cartón';
  if (/palletize/i.test(x.tipo_trx || '') || /^Anclar/i.test(x.trx || '')) return 'Despacho';
  if (esLoad(x)) return 'Carga (LOAD)';
  if (/close_shipment/i.test(x.tipo_trx || '')) return 'Cierre de carga';
  return '';
}
const esCancel = (x) => /cancel|anul|short|desasign|unalloc|deallocat/i.test(`${x.tipo_trx || ''} ${x.trx || ''} ${x.excepcion || ''} ${x.criterio || ''}`);

const MIN_ABIERTO = 20;   // minutos de cartón abierto entre estaciones desde los que se alerta
const MAX_ESPERA_EMP = 20; // minutos máximos entre que el tote llega a empaque y se empaca la unidad
const minEntre = (a, b) => Math.round((new Date(b.replace(' ', 'T')) - new Date(a.replace(' ', 'T'))) / 60000);
/** Estaciones donde se empacó un cartón (en orden) si son dos o más y entre el primer y el último empaque pasan más de MIN_ABIERTO min */
function dosEstaciones(packs) {
  const l = packs.filter((x) => x.f && x.ubic_obj).sort((a, b) => a.f.localeCompare(b.f));
  const est = [];
  for (const x of l) if (!est.length || est[est.length - 1].est !== x.ubic_obj) est.push({ est: x.ubic_obj, f: x.f, usuario: x.usuario, sku: x.sku });
  if (est.length < 2) return null;
  const min = minEntre(l[0].f, l[l.length - 1].f);
  return min > MIN_ABIERTO ? { estaciones: est, min, desde: l[0].f, hasta: l[l.length - 1].f } : null;
}

/** Turno (AM / PM / Noche…) y fecha operativa de un instante 'YYYY-MM-DD HH:MM:SS', con los turnos configurados */
function turnoDe(ts, c) {
  if (!ts) return null;
  const d = new Date(ts.replace(' ', 'T'));
  const f = fechaOperativa(d.getTime(), c);
  const h = d.getHours() + (f !== ts.slice(0, 10) ? 24 : 0);   // madrugada: turno Noche del día anterior
  const t = c.turnos.find((x) => h >= x.hora_inicio && h < x.hora_inicio + x.duracion_h);
  return { fecha: f, turno: t?.id || '—' };
}
const hhmm = (ts) => (ts ? ts.slice(0, 16) : null);

/**
 * Trazabilidad de los cartones dados. lineas: [{codigo, sku, cartones: [..]}] (una por SKU de reclamo).
 * Devuelve por línea: si el cartón tiene actividad, Pick/Pack/LOAD, usuarios entre Pack y LOAD, mismo día y turno
 * (del primer Pick al LOAD), cancelación, alertas y si el SKU reclamado se empacó en ese cartón.
 */
export async function trazabilidad(lineas) {
  const cartones = [...new Set(lineas.flatMap((l) => l.cartones).filter((x) => x && x.length >= 6 && !/^retorno$/i.test(x)))];
  if (!cartones.length) return { lineas: [], cargado: false };
  const { rows: [hay] } = await q('SELECT count(*)::int AS n FROM actividad_archivo');
  if (!hay.n) return { lineas: [], cargado: false };
  const { rows } = await q(`SELECT contenedor, usuario, sku, tipo_trx, trx, criterio, excepcion, orden, pale, ubic_ant, ubic_obj, cantidad::float8 AS cantidad,
      to_char(fecha_act, 'YYYY-MM-DD HH24:MI:SS') AS f FROM actividad_alm WHERE contenedor = ANY($1) ORDER BY fecha_act NULLS LAST`, [cartones]);
  const porCont = new Map();
  for (const r of rows) (porCont.get(r.contenedor) || porCont.set(r.contenedor, []).get(r.contenedor)).push(r);
  // el pick se registra en el tote del picker (no en el cartón): picks y packs de las mismas órdenes en todos sus contenedores
  const ordenes = [...new Set(rows.map((r) => r.orden).filter(Boolean))];
  const { rows: ordRows } = ordenes.length ? await q(`SELECT contenedor, usuario, sku, tipo_trx, trx, orden, ubic_ant, cantidad::float8 AS cantidad,
      to_char(fecha_act, 'YYYY-MM-DD HH24:MI:SS') AS f FROM actividad_alm WHERE orden = ANY($1) AND (tipo_trx ILIKE 'pick%' OR tipo_trx ILIKE 'pack%') ORDER BY fecha_act NULLS LAST`, [ordenes]) : { rows: [] };
  const porOrd = new Map();
  for (const r of ordRows) (porOrd.get(r.orden) || porOrd.set(r.orden, []).get(r.orden)).push(r);
  const c = await cat();
  const res = lineas.map((l) => {
    const cs = l.cartones.filter((x) => porCont.has(x));
    const M = cs.flatMap((x) => porCont.get(x)).sort((a, b) => (a.f || '').localeCompare(b.f || ''));
    if (!M.length) return { codigo: l.codigo, sku: l.sku, cartones: l.cartones.join(', '), encontrado: false };
    const packs = M.filter(esPackFin), loads = M.filter(esLoad);
    const ords = [...new Set(M.map((x) => x.orden).filter(Boolean))];
    const delOrden = ords.flatMap((o) => porOrd.get(o) || []);
    const skusCarton = new Set(packs.map((x) => x.sku).filter(Boolean));
    // picks del cartón; si no tiene, los de su orden en otro contenedor (tote) para los SKU que se empacaron en este cartón
    let picks = M.filter(esPick);
    const enTote = !picks.length;
    if (enTote) picks = delOrden.filter((x) => esPick(x) && (!skusCarton.size || skusCarton.has(x.sku)));
    const pack = packs[0], load = loads[loads.length - 1], pick = picks[0];
    const entre = pack && load ? M.filter((x) => x.f >= pack.f && x.f <= load.f) : [];
    const personas = [...new Set(entre.map((x) => x.usuario).filter((u) => u && !SISTEMA.test(u)))];
    const tPick = turnoDe(pick?.f || M[0].f, c), tLoad = turnoDe(load?.f, c);
    const skuPick = new Set(picks.map((x) => x.sku).filter(Boolean)), skuPack = new Set(packs.map((x) => x.sku).filter(Boolean));
    const alertas = [];
    if (picks.some((x) => x.cantidad === 0)) alertas.push(`Pick con cantidad 0 (${[...new Set(picks.filter((x) => x.cantidad === 0).map((x) => x.sku))].join(', ')})`);
    const pickNoPack = [...skuPick].filter((s) => !skuPack.has(s)), packNoPick = [...skuPack].filter((s) => !skuPick.has(s));
    if (skuPick.size && skuPack.size && (pickNoPack.length || packNoPick.length)) alertas.push(`SKU pickeado ≠ empacado (pick sin pack: ${pickNoPack.join(', ') || '—'} · pack sin pick: ${packNoPick.join(', ') || '—'})`);
    if (!load) alertas.push('Sin LOAD en los archivos cargados');
    // unidades pickeadas vs empacadas en la orden (todos sus contenedores), para los SKU de este cartón
    for (const sku of skusCarton) {
      const pk = delOrden.filter((x) => esPick(x) && x.sku === sku).reduce((a, x) => a + (x.cantidad || 0), 0);
      const pc = delOrden.filter((x) => esPackFin(x) && x.sku === sku).reduce((a, x) => a + (x.cantidad || 0), 0);
      if (pk > pc) alertas.push(`Pickeado ${pk} u. y empacado ${pc} u. del SKU ${sku} en la orden: ${pk - pc} u. sin empacar (se perdió entre el pick y el pack o quedó en el tote)`);
      else if (pc > pk && pk > 0) alertas.push(`Empacado ${pc} u. y pickeado ${pk} u. del SKU ${sku} en la orden: se empacó más de lo pickeado`);
    }
    // putwall: un SKU ubicado o sacado más veces que las unidades pickeadas
    for (const sku of skusCarton) {
      const pk = delOrden.filter((x) => esPick(x) && x.sku === sku).reduce((a, x) => a + (x.cantidad || 0), 0);
      const ub = delOrden.filter((x) => esUbicaPw(x) && x.sku === sku), sa = delOrden.filter((x) => esSalePw(x) && x.sku === sku);
      const uU = ub.reduce((a, x) => a + (x.cantidad || 0), 0), sU = sa.reduce((a, x) => a + (x.cantidad || 0), 0);
      const s0 = [...sa].sort((x, y) => x.f.localeCompare(y.f))[0];
      const reubicado = !!s0 && ub.some((x) => x.f > s0.f);   // se explica con la alerta de re-ubicación (más abajo)
      if (pk && uU > pk && !reubicado) alertas.push(`SKU ${sku}: ${uU} u. ubicadas en el putwall con ${pk} u. pickeadas (celdas ${[...new Set(ub.map((x) => x.contenedor))].join(', ')})`);
      if (pk && sU > pk && !reubicado) alertas.push(`SKU ${sku}: salió ${sU} veces del putwall con ${pk} u. pickeadas (totes ${[...new Set(sa.map((x) => x.contenedor))].join(', ')})`);
      if (ub.length && !sa.length) alertas.push(`SKU ${sku}: ubicado en el putwall pero sin salida registrada`);
      // re-ubicación: el SKU vuelve a ubicarse en el putwall después de salir con la orden completa (la unidad no viajó en ese tote)
      const s1 = [...sa].sort((x, y) => x.f.localeCompare(y.f))[0];
      const re = s1 ? ub.filter((x) => x.f > s1.f).sort((x, y) => x.f.localeCompare(y.f))[0] : null;
      if (re) {
        const u1 = ub.filter((x) => x.f <= s1.f).sort((x, y) => x.f.localeCompare(y.f)).pop();
        const fin = delOrden.filter((x) => esPackFin(x) && x.sku === sku).map((x) => x.f).sort().pop();
        const min = (a, b) => Math.round((new Date(b.replace(' ', 'T')) - new Date(a.replace(' ', 'T'))) / 60000);
        alertas.push(`SKU ${sku}: se volvió a ubicar en el putwall (${re.f.slice(11, 16)}, ${re.contenedor}, ${re.usuario}) después de salir con la orden completa (${s1.f.slice(11, 16)}, tote ${s1.contenedor}): la unidad no viajó en ese tote.`
          + `${u1 ? ` Primera ubicación: ${u1.f.slice(11, 16)} en ${u1.contenedor} por ${u1.usuario}.` : ''}${fin ? ` Se empacó a las ${fin.slice(11, 16)}, ${min(s1.f, fin)} min después de la primera salida.` : ''}`);
      }
    }
    // cartón empacado en dos estaciones distintas con más de 20 min abierto: hay que llevar la caja abierta entre estaciones
    const dosEst = dosEstaciones(packs);
    if (dosEst) alertas.push(`Cartón empacado en ${dosEst.estaciones.length} estaciones (${dosEst.estaciones.map((e) => `${e.est} ${e.f.slice(11, 16)}`).join(' → ')}) con ${dosEst.min} min abierto: la caja se traslada abierta entre estaciones y Active no registra el traslado`);
    if (packs.length && !picks.length) alertas.push('Sin pick de la orden en los archivos cargados (no se sabe quién pickeó)');
    const cancel = M.filter(esCancel);
    return {
      codigo: l.codigo, sku: l.sku, cartones: l.cartones.join(', '), encontrado: true, movimientos: M.length,
      orden: [...new Set(M.map((x) => x.orden).filter(Boolean))].join(', ') || null,
      skuEmpacado: l.sku && skuPack.size ? skuPack.has(l.sku) : null,
      skusEmpacados: [...skuPack].join(', '),
      // un pick por línea (pueden ser varios usuarios y totes en la misma orden)
      pick: pick ? picks.map((x) => `${hhmm(x.f)} · ${x.usuario} · ${x.cantidad ?? ''} u.${enTote ? ` en el tote ${x.contenedor}` : ''}${x.ubic_ant ? `, desde ${x.ubic_ant}` : ''}`).join(' | ') : null,
      pickUsuarios: [...new Set(picks.map((x) => x.usuario).filter(Boolean))].join(', '), pickTote: enTote && pick ? pick.contenedor : null,
      // picks de la orden en otros contenedores (tote): se suman a los movimientos del cartón
      picksTote: enTote ? picks.map((x) => ({ f: x.f, contenedor: x.contenedor, sku: x.sku })) : [],
      packF: pack?.f || null,
      pack: pack ? `${hhmm(pack.f)} · ${pack.usuario}` : null,
      load: load ? `${hhmm(load.f)} · ${load.usuario}` : null,
      turnoPick: tPick ? `${tPick.fecha} ${tPick.turno}` : null, turnoLoad: tLoad ? `${tLoad.fecha} ${tLoad.turno}` : null,
      mismoDiaTurno: tPick && tLoad ? (tPick.fecha === tLoad.fecha && tPick.turno === tLoad.turno) : null,
      usuariosEntre: personas.length, listaUsuarios: personas.join(', '),
      cancelado: cancel.length > 0, detalleCancel: [...new Set(cancel.map((x) => [x.tipo_trx, x.trx, x.excepcion].filter(Boolean).join(' / ')))].join(' · '),
      alertas: alertas.join(' · '),
    };
  });
  return { lineas: res, cargado: true };
}

/**
 * Trazabilidad de cartones sin reclamo: uno o varios cartones (contenedor de Active) u órdenes de Active (todos sus cartones).
 * Por cartón: el mismo resumen que la trazabilidad de los reclamos y todos sus movimientos en orden; además, los otros
 * cartones de la misma orden.
 */
export async function trazaCartones(texto) {
  const tokens = [...new Set(String(texto || '').toUpperCase().split(/[\s,;]+/).map((x) => x.trim()).filter((x) => x.length >= 4))].slice(0, 30);
  if (!tokens.length) return { tokens: [], cartones: [] };
  const { rows: cs } = await q(`SELECT DISTINCT contenedor FROM actividad_alm WHERE contenedor = ANY($1)
    UNION SELECT DISTINCT contenedor FROM actividad_alm WHERE orden = ANY($1) AND contenedor IS NOT NULL LIMIT 60`, [tokens]);
  const cartones = cs.map((x) => x.contenedor).filter(Boolean).sort();
  if (!cartones.length) return { tokens, cartones: [], noEncontrados: tokens };
  const t = await trazabilidad(cartones.map((c) => ({ codigo: c, sku: null, cartones: [c] })));
  const { rows } = await q(`SELECT contenedor, usuario, sku, tipo_trx, trx, excepcion, orden, pale, ubic_ant, ubic_obj, cantidad::float8 AS cantidad, envio,
      to_char(fecha_act, 'YYYY-MM-DD HH24:MI:SS') AS f FROM actividad_alm WHERE contenedor = ANY($1) ORDER BY fecha_act NULLS LAST, trx`, [cartones]);
  const movs = new Map();
  for (const r of rows) (movs.get(r.contenedor) || movs.set(r.contenedor, []).get(r.contenedor)).push(r);
  // otros cartones de las mismas órdenes
  const ordenes = [...new Set(rows.map((r) => r.orden).filter(Boolean))];
  const { rows: hermanos } = ordenes.length ? await q(`SELECT orden, array_agg(DISTINCT contenedor ORDER BY contenedor) AS cartones FROM actividad_alm
    WHERE orden = ANY($1) AND contenedor IS NOT NULL GROUP BY orden`, [ordenes]) : { rows: [] };
  const porOrden = new Map(hermanos.map((h) => [h.orden, h.cartones]));
  const encontrados = new Set([...cartones, ...rows.map((r) => r.orden).filter(Boolean)]);
  // recorrido completo de la orden antes del cartón: pick en el tote, llegada al putwall, ubicación en la celda, salida con la
  // orden completa a otro tote y llegada a empaque (solo lo de esta orden: los movimientos de otras órdenes en los mismos totes no)
  const { rows: rOrd } = ordenes.length ? await q(`SELECT contenedor, usuario, sku, tipo_trx, trx, excepcion, orden, pale, ubic_ant, ubic_obj, cantidad::float8 AS cantidad, envio,
      to_char(fecha_act, 'YYYY-MM-DD HH24:MI:SS') AS f FROM actividad_alm WHERE orden = ANY($1) AND NOT (contenedor = ANY($2)) ORDER BY fecha_act`, [ordenes, cartones]) : { rows: [] };
  const totesOrd = [...new Set(rOrd.filter((x) => esPick(x) || esSalePw(x)).map((x) => x.contenedor).filter(Boolean))];
  const fMin = rOrd.map((x) => x.f).filter(Boolean).sort()[0];
  const { rows: rTote } = totesOrd.length ? await q(`SELECT contenedor, usuario, sku, tipo_trx, trx, excepcion, orden, pale, ubic_ant, ubic_obj, cantidad::float8 AS cantidad, envio,
      to_char(fecha_act, 'YYYY-MM-DD HH24:MI:SS') AS f FROM actividad_alm WHERE contenedor = ANY($1) AND orden IS NULL AND fecha_act >= $2::timestamp ORDER BY fecha_act`, [totesOrd, fMin]) : { rows: [] };
  const recorrido = (l, ords) => {
    const skus = new Set((movs.get(l.codigo) || []).filter(esPackFin).map((x) => x.sku).filter(Boolean));
    const fin = l.packF ? (movs.get(l.codigo) || []).filter(esPackFin).map((x) => x.f).sort().pop() : '9999';
    const propios = rOrd.filter((x) => ords.includes(x.orden) && (esPick(x) || esUbicaPw(x) || esSalePw(x)) && (!skus.size || skus.has(x.sku)) && x.f <= fin);
    // traslados de cada tote (sin orden) desde su último movimiento de esta orden hasta que llega al putwall o a empaque
    const tr = [];
    for (const tote of new Set(propios.filter((x) => esPick(x) || esSalePw(x)).map((x) => x.contenedor))) {
      const desde = propios.filter((x) => x.contenedor === tote).map((x) => x.f).sort().pop();
      for (const r of rTote.filter((x) => x.contenedor === tote && x.f >= desde && x.f <= fin)) {
        tr.push(r);
        if (/^(PUTWALL|PACK)/i.test(r.ubic_obj || '')) break;
      }
    }
    return [...propios, ...tr].map((r) => ({ ...r, enTote: true, tipoCont: esUbicaPw(r) ? 'celda' : 'tote' }));
  };
  /**
   * Re-ubicación en el putwall: si un SKU se vuelve a ubicar después de salir con la orden completa, la unidad no viajó en ese
   * tote. Se anota en cada registro involucrado qué pasó de verdad (la ubicación y la salida previas no coinciden con lo físico).
   */
  const observar = (m) => {
    for (const sku of new Set(m.filter(esUbicaPw).map((x) => x.sku))) {
      const ub = m.filter((x) => esUbicaPw(x) && x.sku === sku), sa = m.filter((x) => esSalePw(x) && x.sku === sku);
      const s1 = sa[0];
      const re = s1 ? ub.find((x) => x.f > s1.f) : null;
      if (!re) continue;
      const h = (x) => x.f.slice(11, 16);
      for (const x of ub.filter((y) => y.f <= s1.f)) x.obs = `Registrada en Active, pero la unidad no quedó en esta celda: se vuelve a ubicar a las ${h(re)} en ${re.contenedor}`;
      for (const x of sa.filter((y) => y.f <= re.f)) x.obs = `Active registra la salida de este SKU, pero la unidad no viajó en el tote ${x.contenedor} (seguía en el putwall)`;
      re.obs = `Re-ubicación de la misma unidad: la orden ya había salido del putwall a las ${h(s1)}; esta vez sí queda en la celda`;
      for (const x of sa.filter((y) => y.f > re.f)) x.obs = 'Salida real de la unidad, con la orden ya despachada a empaque en otro tote';
    }
    return m;
  };
  /** Resumen del paso por el putwall: llegada, ubicación en la celda, salida con la orden completa y llegada a empaque */
  const putwall = (m) => {
    const ub = m.filter(esUbicaPw), sa = m.filter(esSalePw);
    if (!ub.length && !sa.length) return null;
    const llega = m.find((x) => /^PUTWALL/i.test(x.ubic_obj || '')), aPack = m.filter((x) => x.enTote && /^PACK/i.test(x.ubic_obj || ''));
    const u = (l) => l.reduce((a, x) => a + (x.cantidad || 0), 0);
    const users = (l) => [...new Set(l.map((x) => x.usuario).filter(Boolean))].join(', ');
    const pack = m.filter((x) => !x.enTote && esPackFin(x));
    return {
      llega: llega ? `${hhmm(llega.f)} · ${llega.ubic_obj} (tote ${llega.contenedor})` : null,
      ubicado: ub.length ? `${hhmm(ub[0].f)}${ub.length > 1 ? ` a ${hhmm(ub[ub.length - 1].f)}` : ''} · ${u(ub)} u. en ${[...new Set(ub.map((x) => x.contenedor))].join(', ')} · ${users(ub)}` : null,
      completo: sa.length ? `${[...new Set(sa.map((x) => hhmm(x.f)))].join(' y ')} · ${u(sa)} u. a ${[...new Set(sa.map((x) => `tote ${x.contenedor}`))].join(', ')} · ${users(sa)}` : 'sin salida registrada',
      empaque: aPack.length ? `${aPack.map((x) => `${hhmm(x.f)} · ${x.ubic_obj} (tote ${x.contenedor})`).join(' · ')} → empacadas ${u(pack)} u. en el cartón` : null,
    };
  };
  return {
    tokens, noEncontrados: tokens.filter((x) => !encontrados.has(x)),
    cartones: await Promise.all(t.lineas.map(async (l) => {
      const m0 = (movs.get(l.codigo) || []).map((x) => ({ ...x, enTote: false, tipoCont: '' }));
      const ords = [...new Set(m0.map((x) => x.orden).filter(Boolean))];
      const m = observar([...recorrido(l, ords), ...m0].sort((a, b) => (a.f || '').localeCompare(b.f || '')).map((x) => ({ ...x, etapa: etapaDe(x), obs: '' })));
      const { picksTote, packF, ...ll } = l;
      return { ...ll, carton: l.codigo, movimientos: m, ordenes: ords, putwall: putwall(m), analisis: await analizarCarton(l.codigo, m, l),
        otros: [...new Set(ords.flatMap((o) => porOrden.get(o) || []))].filter((c) => c !== l.codigo) };
    })),
  };
}

const hms = (f) => (f ? f.slice(11, 19) : '');
const quien = (u) => (!u ? '—' : SISTEMA.test(u) ? 'sistema' : u);
/** Qué pasa en un movimiento, en palabras (para el recorrido de cada SKU) */
function queDe(x, carton) {
  const u = x.cantidad > 1 ? ` (${x.cantidad} u.)` : '';
  switch (x.etapa) {
    case 'Pick': return `Pick desde ${x.ubic_ant || '—'} al tote ${x.contenedor}${u}`;
    case 'Tránsito por el OSR': return `El tote ${x.contenedor} pasa por el OSR`;
    case 'Llega al putwall': return `El tote ${x.contenedor} llega a ${x.ubic_obj}`;
    case 'Ubicado en putwall': return `Ubicado en la celda ${x.contenedor}`;
    case 'Sale del putwall (orden completa)': return `Sale del putwall en el tote ${x.contenedor}`;
    case 'Llega a empaque': return `El tote ${x.contenedor} llega a ${x.ubic_obj}`;
    case 'Empaque en el cartón': return `Se empaca en ${carton}, en la estación ${x.ubic_obj}${x.ubic_ant && x.ubic_ant !== x.ubic_obj ? ` (Active registra el cartón desde ${x.ubic_ant} hacia ${x.ubic_obj})` : ''}`;
    case 'Al sorter': return `El cartón sale desde ${x.ubic_ant} al ${x.ubic_obj}`;
    case 'Despacho': return `${/^Anclar/i.test(x.trx || '') ? 'Se ancla el cartón' : 'Se paletiza el cartón'}${x.ubic_obj ? ` (${x.ubic_obj}${x.pale ? `, pallet ${x.pale}` : ''})` : ''}`;
    case 'Carga (LOAD)': return `Carga (LOAD) con «${x.cantidad ?? '—'} u.»${x.pale ? ` en el pallet ${x.pale}` : ''}`;
    case 'Cierre de carga': return 'Cierre de la carga';
    default: return x.trx || x.tipo_trx || '—';
  }
}

/** Minutos que suele tardar un cartón en salir de una estación después de su empaque (mediana, ±1 h de la hora dada) */
async function normalEstacion(est, f) {
  const { rows: [r] } = await q(`WITH p AS (SELECT contenedor, min(fecha_act) AS f FROM actividad_alm WHERE trx = 'Pack From Tote' AND ubic_obj = $1 AND ubic_ant IS NULL
        AND fecha_act BETWEEN $2::timestamp - interval '1 hour' AND $2::timestamp + interval '1 hour' GROUP BY 1),
      s AS (SELECT a.contenedor, min(a.fecha_act) AS f FROM actividad_alm a JOIN p USING (contenedor) WHERE a.tipo_trx = 'Outbound Putaway' AND a.ubic_ant = $1 GROUP BY 1)
    SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM s.f - p.f) / 60)::float8 AS med, count(*)::int AS n FROM p JOIN s USING (contenedor) WHERE s.f > p.f`, [est, f]);
  return r?.n >= 5 ? { min: Math.round(r.med), n: r.n } : null;
}

/**
 * Análisis de un cartón para leerlo sin la tabla de movimientos: el recorrido de cada SKU (hora, qué pasa, quién), los puntos
 * críticos (re-ubicación en putwall, cartón partido entre estaciones, pickeado ≠ empacado), la lectura del caso y qué revisar.
 */
async function analizarCarton(carton, m, l) {
  const packs = m.filter((x) => !x.enTote && esPackFin(x));
  const skus = [...new Set(packs.map((x) => x.sku).filter(Boolean))];
  const despues = m.filter((x) => !x.enTote && !esPackFin(x) && x.etapa);
  const dos = dosEstaciones(packs);
  const re = m.filter((x) => esUbicaPw(x) && /^Re-ubicación/.test(x.obs || ''));
  const recorridos = skus.map((sku) => {
    const propios = m.filter((x) => x.enTote && x.sku === sku);
    // totes que llevaron el SKU (menos los que, según Active, lo llevaron pero no lo llevaron)
    const totes = new Set(propios.filter((x) => x.tipoCont === 'tote' && !/no viajó/.test(x.obs || '')).map((x) => x.contenedor));
    const tr = m.filter((x) => x.enTote && x.sku !== sku && !esPick(x) && !esUbicaPw(x) && !esSalePw(x) && totes.has(x.contenedor));
    const pk = packs.filter((x) => x.sku === sku);
    const fPk = pk.map((x) => x.f).sort()[0];
    // espera en empaque: de la última llegada del tote a la zona de empaque (antes del empaque) hasta el empaque del SKU
    const llega = fPk ? [...propios, ...tr].filter((x) => x.etapa === 'Llega a empaque' && x.f && x.f <= fPk).sort((a, b) => a.f.localeCompare(b.f)).pop() : null;
    const espera = llega && minEntre(llega.f, fPk) > MAX_ESPERA_EMP
      ? { sku, tote: llega.contenedor, zona: llega.ubic_obj, desde: llega.f, hasta: fPk, min: minEntre(llega.f, fPk), est: pk[0]?.ubic_obj, usuario: pk[0]?.usuario } : null;
    const pasos = [...propios, ...tr, ...pk].sort((a, b) => a.f.localeCompare(b.f))
      .map((x) => ({ f: x.f, hora: hms(x.f), que: queDe(x, carton), usuario: quien(x.usuario), obs: x.obs || '', critico: !!x.obs || (!!dos && esPackFin(x)) }));
    if (espera) {
      const i = pasos.findIndex((p) => p.f > espera.desde);
      pasos.splice(i < 0 ? pasos.length : i, 0, { f: espera.desde, hora: `${hms(espera.desde).slice(0, 5)} a ${hms(fPk).slice(0, 5)}`,
        que: `El tote ${espera.tote} espera ${espera.min} minutos en ${espera.zona} antes del empaque (máximo ${MAX_ESPERA_EMP} min)`, usuario: '—', critico: true });
    }
    // del empaque de este SKU a la carga: el resto de los empaques (otros SKU), el tiempo abierto y la salida del cartón
    const otrosPk = packs.filter((x) => x.sku !== sku && fPk && x.f > fPk);
    const carga = [...otrosPk, ...despues.filter((x) => !fPk || x.f > fPk)].sort((a, b) => a.f.localeCompare(b.f));
    let ant = fPk;
    for (const x of carga) {
      if (esPackFin(x) && ant && minEntre(ant, x.f) > MIN_ABIERTO) pasos.push({ f: ant, hora: `${hms(ant).slice(0, 5)} a ${hms(x.f).slice(0, 5)}`, que: `El cartón queda abierto ${minEntre(ant, x.f)} minutos esperando el otro SKU`, usuario: '—', critico: true });
      pasos.push({ f: x.f, hora: hms(x.f), que: esPackFin(x) ? `Se empaca el SKU ${x.sku} en ${x.ubic_obj !== pk[0]?.ubic_obj ? 'otra estación, ' : 'la estación '}${x.ubic_obj}${x.ubic_ant && x.ubic_ant !== x.ubic_obj ? ` (Active registra el cartón desde ${x.ubic_ant} hacia ${x.ubic_obj})` : ''}` : queDe(x, carton),
        usuario: quien(x.usuario), critico: esPackFin(x) && !!dos && x.ubic_obj !== pk[0]?.ubic_obj });
      ant = x.f;
    }
    const u = pk.reduce((a, x) => a + (x.cantidad || 0), 0);
    return { sku, unidades: u, pasos, espera, ultimo: pk.length ? `${hms(pk[pk.length - 1].f)} en ${pk[pk.length - 1].ubic_obj} por ${quien(pk[pk.length - 1].usuario)}` : null };
  });

  // ---------- diagnóstico: el punto crítico principal (define el título) y los demás hallazgos ----------
  const P = (lead, texto) => ({ lead, texto });
  const lista = (l) => [...new Set(l)].join(', ');
  const hm = (f) => hms(f).slice(0, 5);
  const puntos = [], revisar = [];
  let titulo = '', foco = '', lectura = '', cadena = null;
  const alertas = String(l.alertas || '');
  const esperas = recorridos.map((r) => r.espera).filter(Boolean);
  const txtEspera = (e) => `El tote ${e.tote} llegó a ${e.zona} a las ${hm(e.desde)} y el SKU ${e.sku} se empacó a las ${hm(e.hasta)}${e.est ? ` en ${e.est}` : ''}${e.usuario ? ` por ${quien(e.usuario)}` : ''}: ${e.min} min de espera, sobre el máximo de ${MAX_ESPERA_EMP} min.`;
  const load = m.find((x) => !x.enTote && esLoad(x));
  const sobre = [...alertas.matchAll(/Pickeado (\d+) u\. y empacado (\d+) u\. del SKU (\S+)/g)].map((x) => ({ pk: Number(x[1]), pc: Number(x[2]), sku: x[3] }));
  // re-ubicaciones: primera ubicación (no ocurrió), salida sin la unidad y la re-ubicación
  const reub = re.map((r) => ({ r, prim: m.find((x) => esUbicaPw(x) && x.sku === r.sku && /^Registrada/.test(x.obs || '')),
    sal: m.find((x) => esSalePw(x) && x.sku === r.sku && /no viajó/.test(x.obs || '')), sal2: m.find((x) => esSalePw(x) && x.sku === r.sku && /^Salida real/.test(x.obs || '')),
    pk: packs.find((x) => x.sku === r.sku) }));
  /** Después del empaque, ¿el SKU tuvo otra transacción en otro cartón u orden? y ¿cuándo fue su siguiente pick? */
  // posibles cruces: el SKU empacado en otro cartón mientras este estaba abierto, en una orden que no lo pickeó
  const siguiente = async (sku, f, hasta) => {
    const { rows: [x] } = await q(`SELECT
        (SELECT string_agg(DISTINCT a.contenedor, ', ') FROM actividad_alm a WHERE a.sku = $1 AND a.tipo_trx ILIKE 'pack%' AND a.trx NOT ILIKE '%panal%' AND a.contenedor <> $3
          AND a.fecha_act > $2::timestamp AND a.fecha_act <= $4::timestamp
          AND NOT EXISTS (SELECT 1 FROM actividad_alm p WHERE p.orden = a.orden AND p.sku = a.sku AND p.tipo_trx ILIKE 'pick%')) AS cruces,
        (SELECT to_char(min(fecha_act), 'YYYY-MM-DD HH24:MI') FROM actividad_alm WHERE sku = $1 AND tipo_trx ILIKE 'pick%' AND fecha_act > $2::timestamp AND fecha_act < $2::timestamp + interval '12 hours') AS pick`,
    [sku, f, carton, hasta]).catch(() => ({ rows: [{}] }));
    return x || {};
  };

  if (dos) {
    // 1) cartón partido entre estaciones
    foco = 'estaciones';
    titulo = 'Por qué el punto crítico es el traspaso entre estaciones';
    const [e1, e2] = dos.estaciones;
    const n1 = await normalEstacion(e1.est, e1.f).catch(() => null);
    const zona = (sku) => m.filter((x) => x.etapa === 'Llega a empaque' && m.some((y) => y.sku === sku && y.contenedor === x.contenedor && !/no viajó/.test(y.obs || ''))).map((x) => x.ubic_obj)[0];
    const sk1 = lista(packs.filter((x) => x.ubic_obj === e1.est).map((x) => x.sku)), sk2 = lista(packs.filter((x) => x.ubic_obj === e2.est).map((x) => x.sku));
    const z1 = zona(sk1.split(', ')[0]), z2 = zona(sk2.split(', ')[0]);
    const sg = await siguiente(sk1.split(', ')[0], e1.f, dos.hasta);
    puntos.push(P(`El último registro físico de ${sk1} es el empaque de las ${hm(e1.f)} en ${e1.est}.`,
      `Para registrarlo, el empacador, ${quien(e1.usuario)}, escanea el producto, así que en ese momento estaba ahí. Después, Active no tiene otra transacción de ese SKU en este cartón${sg.cruces ? `; mientras estaba abierto, ese SKU se empacó en ${sg.cruces}, de una orden que no lo pickeó (posible cruce de cartones)` : ': no se empacó en otros cartones mientras este estaba abierto'}${sg.pick ? `, y el siguiente pick de ese SKU es de otra orden a las ${sg.pick.slice(11)}${sg.pick.slice(0, 10) !== e1.f.slice(0, 10) ? ` del ${sg.pick.slice(8, 10)}-${sg.pick.slice(5, 7)}` : ''}` : ''}.`));
    puntos.push(P(`Lo normal en ${e1.est} es otra cosa.`, `${n1 ? `A esa hora, los cartones de ${e1.est} salían al sorter a los ${n1.min} min del empaque (mediana de ${n1.n} cartones). ` : ''}Este quedó abierto ${dos.min} minutos porque le faltaba ${sk2}.`));
    puntos.push(P(z1 && z2 && z1 !== z2 ? 'El segundo SKU se empacó en otra zona.' : 'El segundo SKU se empacó en otra estación.',
      `${z2 ? `Llegó por otro tote a ${z2} y ` : ''}se empacó en ${e2.est} a las ${hm(e2.f)}, por ${quien(e2.usuario)}. Para que el cartón saliera completo, alguien tenía que llevar la caja abierta de ${e1.est} a ${e2.est}. Active no registra ese traslado: solo muestra que el segundo empaque se hizo en ${e2.est} y que el cartón salió desde ahí.`));
    if (load) puntos.push(P(`El «${load.cantidad} u.» del LOAD es la cuenta del sistema,`, 'no un conteo físico. Suma los empaques registrados.'));
    lectura = `Lo más probable es que en ${e2.est} se haya cerrado el cartón ${carton} solo con ${sk2}. Puede que la caja con ${sk1} haya quedado en ${e1.est}, o que se haya usado otra caja con la misma etiqueta. Active no permite confirmarlo: hay que verificarlo físicamente.`;
    revisar.push(P(`Estación ${e1.est}${z1 ? ` y área ${z1}` : ''}:`, `si quedó una caja o una unidad de ${sk1} sin despacho desde el ${dos.desde.slice(8, 10)}-${dos.desde.slice(5, 7)}, en objetos encontrados o en la estación.`));
    revisar.push(P(`Cámaras de ${e1.est} entre ${hm(dos.desde)} y ${hm(dos.hasta)}, y de ${e2.est} a las ${hm(e2.f)}:`, 'si la caja se trasladó y con qué contenido.'));
    revisar.push(P(`Entrevistas a ${quien(e1.usuario)} y ${quien(e2.usuario)}:`, 'cómo se pasó el cartón entre estaciones, si se reimprimió la etiqueta o si se armó otra caja.'));
    if (reub.length) {
      const { r, prim, sal } = reub[0];
      cadena = P('La cadena del problema empieza en el putwall.', `Si la unidad de ${r.sku} se hubiera dejado en la celda${prim ? ` a las ${hm(prim.f)}` : ''}, los SKU habrían salido juntos${sal ? ` en el tote ${sal.contenedor}` : ''}. El cartón se habría cerrado completo en ${e1.est} a las ${hm(e1.f)}. La re-ubicación partió la orden en dos totes y dos estaciones, y eso dejó el cartón abierto.`);
      revisar.push(P('Putwall:', `revisar con ${prim ? quien(prim.usuario) : 'quien hizo la primera ubicación'} y el supervisor del muro por qué se confirmó la ubicación${prim ? ` en ${prim.contenedor}` : ''} sin dejar la unidad en la celda.`));
    }
    revisar.push(P('Responsabilidad:', reub.length ? `el origen está en el putwall (primera ubicación de ${reub[0].prim ? quien(reub[0].prim.usuario) : '—'}), y la pérdida, en el traspaso entre estaciones de empaque.` : 'la pérdida probable está en el traspaso del cartón entre estaciones de empaque.'));
  } else if (reub.length) {
    // 2) re-ubicación en el putwall (el cartón se armó en una sola estación)
    foco = 'putwall';
    titulo = 'Por qué el punto crítico es la ubicación en el putwall';
    for (const { r, prim, sal, sal2, pk } of reub) {
      if (prim) puntos.push(P('Se registró una ubicación que no ocurrió.', `${quien(prim.usuario)} registró el SKU ${r.sku} en la celda ${prim.contenedor} a las ${hm(prim.f)}, pero la unidad no quedó en la celda.`));
      if (sal) puntos.push(P('La orden salió incompleta del putwall.', `A las ${hm(sal.f)} salió en el tote ${sal.contenedor}, por ${quien(sal.usuario)}. Active anota los SKU asignados a la celda, no los cuenta: registra el ${r.sku} aunque la unidad no viajó.`));
      puntos.push(P('La misma unidad se volvió a ubicar.', `${quien(r.usuario)} la ubicó a las ${hm(r.f)} en ${r.contenedor}${sal2 ? ` y salió a las ${hm(sal2.f)} en el tote ${sal2.contenedor}` : ''}.`));
      if (pk && sal) puntos.push(P('El cartón esperó la unidad.', `Se empacó a las ${hm(pk.f)} en ${pk.ubic_obj}, ${minEntre(sal.f, pk.f)} min después de la primera salida del putwall.`));
    }
    lectura = 'Según Active el cartón salió completo, pero tarde. El riesgo de este patrón es que en empaque se cierre el cartón sin esperar la unidad que quedó en el putwall: estas órdenes reclaman mucho más que el promedio.';
    const pr = reub[0].prim;
    revisar.push(P('Putwall:', `revisar con ${pr ? quien(pr.usuario) : 'quien hizo la primera ubicación'} y el supervisor del muro por qué se confirmó la ubicación sin dejar la unidad en la celda.`));
    revisar.push(P('Cámaras del muro:', `${pr ? `a las ${hm(pr.f)} en ${pr.contenedor}` : 'en la primera ubicación'}: dónde quedó la unidad.`));
    revisar.push(P('Responsabilidad:', `el origen está en el putwall (primera ubicación${pr ? ` de ${quien(pr.usuario)}` : ''}).`));
  } else if (sobre.length) {
    // 3) se pickeó más de lo que se empacó
    foco = 'pickPack';
    titulo = 'Por qué el punto crítico está entre el pick y el empaque';
    for (const o of sobre) {
      const pks = m.filter((x) => esPick(x) && x.sku === o.sku), pc = packs.filter((x) => x.sku === o.sku);
      const tote = pks[0]?.contenedor;
      const llega = m.find((x) => x.etapa === 'Llega a empaque' && x.contenedor === tote);
      puntos.push(P(`Se pickearon ${o.pk} u. y se empacaron ${o.pc} u.`, `del SKU ${o.sku} en la orden: falta${o.pk - o.pc > 1 ? 'n' : ''} ${o.pk - o.pc} u. entre el pick y el empaque.`));
      if (pks.length) puntos.push(P(`El pick lo hizo ${lista(pks.map((x) => quien(x.usuario)))}`, `a las ${hm(pks[0].f)}, desde ${lista(pks.map((x) => x.ubic_ant).filter(Boolean))}, al tote ${lista(pks.map((x) => x.contenedor))}.`));
      if (llega) puntos.push(P(`El tote ${tote} llegó a ${llega.ubic_obj}`, `a las ${hm(llega.f)}.`));
      if (pc.length) puntos.push(P(`El empaque lo hizo ${lista(pc.map((x) => quien(x.usuario)))}`, `en ${lista(pc.map((x) => x.ubic_obj))} a las ${hm(pc[0].f)}: escaneó ${o.pc} u.`));
      revisar.push(P(`Tote ${tote || '—'}:`, `si quedó la unidad dentro (el tote se reutiliza; revisar antes de su siguiente uso).`));
      if (pc.length) revisar.push(P(`Estación ${pc[0].ubic_obj}:`, `si quedó una unidad de ${o.sku} sin empacar.`));
      if (pks.length) revisar.push(P(`Ubicación ${pks[0].ubic_ant || '—'}:`, `contar el stock de ${o.sku}: confirmar si el pick de ${o.pk} u. fue real.`));
    }
    lectura = 'La unidad faltante se perdió entre el pick y el empaque: pudo quedar en el tote, caer en el trayecto o quedar en la estación sin escanear. También puede ser un pick registrado de más (el picker confirmó más unidades de las que sacó).';
    revisar.push(P('Responsabilidad:', 'entre el picker y el empacador: se define con lo que se encuentre en el tote, la estación y el conteo de la ubicación.'));
  } else if (l.cancelado || !load) {
    // 4) la carga
    foco = 'carga';
    titulo = 'Por qué el punto crítico es la carga del cartón';
    if (l.cancelado) puntos.push(P('El cartón tiene una cancelación.', `${l.detalleCancel || ''}: revisar si se volvió a armar en otro cartón de la orden.`));
    if (!load) puntos.push(P('No hay LOAD del cartón', 'en los archivos de Active cargados: no consta que se haya cargado.'));
    lectura = l.cancelado ? 'El cartón se canceló: el producto pudo volver a pickearse en otro cartón o quedar sin despacho.' : 'Si los archivos de Active ya cubren el día de la carga, el cartón pudo quedar en el CD sin cargarse.';
    revisar.push(P('Otros contenedores de la orden:', 'si el producto salió en otro cartón.'));
    revisar.push(P('Sorter y andén:', 'si el cartón quedó sin cargar.'));
  } else if (esperas.length) {
    // 5) las unidades cuadran, pero el tote esperó más de lo permitido en la zona de empaque
    foco = 'espera';
    const e0 = esperas.reduce((a, e) => (e.min > a.min ? e : a));
    titulo = `Las unidades cuadran, pero el tote esperó ${e0.min} min en ${e0.zona} antes del empaque (máximo ${MAX_ESPERA_EMP} min)`;
    for (const e of esperas) puntos.push(P(`Espera de ${e.min} min en empaque.`, txtEspera(e)));
    const est = lista(packs.map((x) => x.ubic_obj).filter(Boolean));
    puntos.push(P('El resto de las etapas cuadra.', `Lo pickeado, lo ubicado y sacado del putwall y lo empacado coinciden para ${skus.length} SKU, y el cartón se armó en una sola estación (${est || '—'}).`));
    if (load) puntos.push(P(`Se cargó a las ${hm(load.f)}`, `${load.pale ? `en el pallet ${load.pale} ` : ''}por ${quien(load.usuario)}, con «${load.cantidad} u.» (la cuenta del sistema, no un conteo físico).`));
    lectura = 'Mientras el tote espera en la zona de empaque sin responsable, la unidad queda expuesta: puede sacarse del tote, mezclarse con otro o empacarse en un cartón equivocado. Si el cliente reclama un faltante, este lapso es el primer punto a revisar.';
    revisar.push(P(`Cámaras de ${e0.zona}:`, `entre las ${hm(e0.desde)} y las ${hm(e0.hasta)}: dónde estuvo el tote ${e0.tote} y quién lo manipuló.`));
    revisar.push(P(`Cámaras de ${e0.est || 'la estación'}:`, `el empaque a las ${hm(e0.hasta)}: qué producto entró a la caja.`));
    revisar.push(P('Supervisión de empaque:', `por qué el tote no se empacó dentro de los ${MAX_ESPERA_EMP} min (falta de dotación, prioridad de olas o tote sin asignar).`));
    if (load) revisar.push(P('Transporte:', `la entrega del pallet ${load.pale || ''} y la guía del cartón.`));
  } else {
    // 6) sin desviaciones
    foco = 'ok';
    titulo = 'Active no muestra desviaciones: el cartón salió completo según el sistema';
    const est = lista(packs.map((x) => x.ubic_obj).filter(Boolean));
    puntos.push(P('Todas las etapas cuadran.', `Lo pickeado, lo ubicado y sacado del putwall y lo empacado coinciden para ${skus.length} SKU, y el cartón se armó en una sola estación (${est || '—'}).`));
    puntos.push(P(`Se cargó a las ${hm(load.f)}`, `${load.pale ? `en el pallet ${load.pale} ` : ''}por ${quien(load.usuario)}, con «${load.cantidad} u.» (la cuenta del sistema, no un conteo físico).`));
    lectura = 'Si el cliente reclama un faltante, la pérdida probablemente ocurrió después de la carga (transporte o entrega), o se empacó un producto distinto del correcto con el mismo código.';
    revisar.push(P('Transporte:', `la entrega del pallet ${load.pale || ''} y la guía del cartón.`));
    revisar.push(P(`Cámaras de ${est || 'la estación'}:`, `el empaque a las ${hm(packs[0]?.f || load.f)}: qué producto entró a la caja.`));
  }
  // hallazgos que no son el punto principal
  if (foco !== 'pickPack' && sobre.length) for (const o of sobre) puntos.push(P('Además, se pickeó más de lo que se empacó:', `${o.pk} u. pickeadas y ${o.pc} u. empacadas del SKU ${o.sku}.`));
  if (foco !== 'carga' && l.cancelado) puntos.push(P('Además, el cartón tiene una cancelación:', l.detalleCancel || ''));
  if (foco !== 'espera') for (const e of esperas) puntos.push(P(`Además, el tote esperó ${e.min} min en empaque:`, txtEspera(e)));
  return { titulo, foco, recorridos, puntos, lectura, cadena, revisar, dosEstaciones: dos, esperas, sinDesvios: foco === 'ok' };
}
