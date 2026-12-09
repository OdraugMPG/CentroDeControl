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

export async function estadoActividad() {
  const { rows: [t] } = await q(`SELECT count(*)::int AS archivos, coalesce(sum(nuevas), 0)::int AS movimientos, min(desde)::text AS desde, max(hasta)::text AS hasta FROM actividad_archivo`);
  const { rows: dias } = await q(`SELECT fecha_act::date::text AS dia, count(*)::int AS movimientos, count(DISTINCT contenedor)::int AS contenedores
    FROM actividad_alm WHERE fecha_act IS NOT NULL GROUP BY 1 ORDER BY 1 DESC LIMIT 120`);
  const { rows: ult } = await q('SELECT archivo, cargado_por, cargado_en, filas, nuevas, repetidas, desde::text, hasta::text FROM actividad_archivo ORDER BY id DESC LIMIT 30');
  const columnas = (await q('SELECT columnas FROM actividad_archivo ORDER BY id DESC LIMIT 1')).rows[0]?.columnas || [];
  return { ...t, dias, ultimos: ult, columnas, carpeta: CARPETA_ROBOT, tieneOrden: columnas.map(normHeader).includes('ID_DE_LA_ORDEN') };
}

// ---------- trazabilidad por cartón ----------
const SISTEMA = /^(system|parimheuser|sys|integra|interfaz|batch)/i;
const esPick = (x) => /^pick/i.test(x.tipo_trx || '');
const esPack = (x) => /^pack/i.test(x.tipo_trx || '');
const esLoad = (x) => /^load$/i.test(x.tipo_trx || '');
const esCancel = (x) => /cancel|anul|short|desasign|unalloc|deallocat/i.test(`${x.tipo_trx || ''} ${x.trx || ''} ${x.excepcion || ''} ${x.criterio || ''}`);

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
  const c = await cat();
  const res = lineas.map((l) => {
    const cs = l.cartones.filter((x) => porCont.has(x));
    const M = cs.flatMap((x) => porCont.get(x)).sort((a, b) => (a.f || '').localeCompare(b.f || ''));
    if (!M.length) return { codigo: l.codigo, sku: l.sku, cartones: l.cartones.join(', '), encontrado: false };
    const picks = M.filter(esPick), packs = M.filter(esPack), loads = M.filter(esLoad);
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
    const cancel = M.filter(esCancel);
    return {
      codigo: l.codigo, sku: l.sku, cartones: l.cartones.join(', '), encontrado: true, movimientos: M.length,
      orden: [...new Set(M.map((x) => x.orden).filter(Boolean))].join(', ') || null,
      skuEmpacado: l.sku && skuPack.size ? skuPack.has(l.sku) : null,
      skusEmpacados: [...skuPack].join(', '),
      pick: pick ? `${hhmm(pick.f)} · ${pick.usuario} · ${pick.cantidad ?? ''} u.` : null,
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
  return {
    tokens, noEncontrados: tokens.filter((x) => !encontrados.has(x)),
    cartones: t.lineas.map((l) => {
      const m = movs.get(l.codigo) || [];
      const ords = [...new Set(m.map((x) => x.orden).filter(Boolean))];
      return { ...l, carton: l.codigo, movimientos: m, ordenes: ords, otros: [...new Set(ords.flatMap((o) => porOrden.get(o) || []))].filter((c) => c !== l.codigo) };
    }),
  };
}
