// Programación semanal de Control de Existencia en PDF (el que CE envía cada jueves con los inventarios de la semana
// siguiente): tabla con Sección, Zona, Vuelta actual, Seteo y una columna por día (L 16, M 17…) con las zonas-pasillo
// que se toman ese día. Se lee la posición de cada texto en la página: la columna del día sale de la fila de números
// de día, la zona y la vuelta de la fila de la zona, y el CD de la sección. Luego se asigna con el mismo camino que
// "Asignar pasillos" (ubicaciones desde la programación anterior o la Base de stock).
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { q, tx } from '../db.js';
import { txt } from '../import/excel.js';
import { pasillosAsignables, asignarPasillos, quitar } from './inventarioCalendario.js';
import { SIN_CD } from './inventarioTurnos.js';

const bad = (m, status = 400) => Object.assign(new Error(m), { status });
const MESES = ['ENERO', 'FEBRERO', 'MARZO', 'ABRIL', 'MAYO', 'JUNIO', 'JULIO', 'AGOSTO', 'SEPTIEMBRE', 'OCTUBRE', 'NOVIEMBRE', 'DICIEMBRE'];
const LETRA_DIA = { D: [0], L: [1], M: [2, 3], J: [4], V: [5], S: [6] };
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();
const PASILLO = /\b([A-Z]{3})(\d{2,3})\b/g;
const ZONA = /^[A-Z]{3}(-[A-Z]{3})?$/;
const iso = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const diaSem = (f) => new Date(`${f}T12:00:00`).getDay();

/** Textos de cada página con su posición: x (izquierda), xc (centro), y (desde abajo). */
async function textos(buffer) {
  const doc = await getDocument({ data: new Uint8Array(buffer), useSystemFonts: false, isEvalSupported: false, disableFontFace: true, verbosity: 0 }).promise;
  const paginas = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const tc = await (await doc.getPage(n)).getTextContent();
    paginas.push(tc.items.filter((it) => txt(it.str)).map((it) => ({ s: it.str, n: norm(it.str), x: it.transform[4], w: it.width || 0, xc: it.transform[4] + (it.width || 0) / 2, y: it.transform[5] })));
  }
  await doc.destroy();
  return paginas;
}

/** Fechas de las columnas: día del mes + mes del encabezado; el año es el más cercano a hoy en que las letras (L, M…) calzan. */
function fechasDe(nums, letras, mes, hoy) {
  const y0 = +hoy.slice(0, 4);
  const opciones = [];
  for (const y of [y0 - 1, y0, y0 + 1]) {
    let m = mes, yy = y, prev = 0;
    const fs = nums.map((d) => {
      if (d < prev) { m++; if (m > 12) { m = 1; yy++; } }
      prev = d;
      return iso(yy, m, d);
    });
    const ok = fs.every((f, i) => !letras[i] || (LETRA_DIA[letras[i]] || []).includes(diaSem(f)));
    if (ok) opciones.push({ fs, dist: Math.abs(new Date(fs[0]) - new Date(hoy)) });
  }
  opciones.sort((a, b) => a.dist - b.dist);
  return opciones[0]?.fs || null;
}

function leerPagina(it, hoy) {
  const hdr = (re) => it.find((t) => re.test(t.n));
  const hSec = hdr(/^SECCION$/), hZona = hdr(/^ZONA$/), hVu = hdr(/^VUELTA/), hSet = hdr(/^SETEO$/);
  if (!hZona) return null;
  // fila de días: la línea con más números entre 1 y 31 a la derecha del encabezado de la tabla
  const lineas = new Map();
  for (const t of it) {
    if (!/^\d{1,2}$/.test(t.s.trim()) || +t.s < 1 || +t.s > 31 || t.xc <= (hSet || hZona).xc) continue;
    const k = [...lineas.keys()].find((y) => Math.abs(y - t.y) < 3) ?? t.y;
    if (!lineas.has(k)) lineas.set(k, []);
    lineas.get(k).push(t);
  }
  const fila = [...lineas.entries()].filter(([, l]) => l.length >= 2).sort((a, b) => b[1].length - a[1].length || b[0] - a[0])[0];
  if (!fila) return null;
  const yDias = fila[0];
  const cols = fila[1].sort((a, b) => a.xc - b.xc);
  // letra del día (L, M, M, J, V) sobre cada número
  const letras = cols.map((c) => it.find((t) => /^[LMJVSD]$/.test(t.n) && t.y > yDias && t.y - yDias < 40 && Math.abs(t.xc - c.xc) < 12)?.n || '');
  const mesTxt = it.find((t) => MESES.includes(t.n));
  if (!mesTxt) throw bad('No encontré el mes (ENERO, FEBRERO…) en el encabezado del PDF.');
  const fechas = fechasDe(cols.map((c) => +c.s), letras, MESES.indexOf(mesTxt.n) + 1, hoy);
  if (!fechas) throw bad('Los días del PDF no calzan con las letras de la semana (L, M, J, V): revisa el archivo.');
  const semana = it.map((t) => t.n.match(/SEMANA\s*(\d+)/)).find(Boolean)?.[1] || '';
  // límites de las columnas de día: entre los centros; la primera empieza después de Seteo
  const paso = cols.length > 1 ? (cols[cols.length - 1].xc - cols[0].xc) / (cols.length - 1) : 80;
  const xIni = cols[0].xc - paso / 2, xFin = cols[cols.length - 1].xc + paso / 2;
  const colDe = (x) => (x < xIni || x > xFin ? -1 : cols.reduce((b, c, i) => (Math.abs(c.xc - x) < Math.abs(cols[b].xc - x) ? i : b), 0));
  // filas de la tabla: zona (columna Zona) con su vuelta (columna Vuelta, misma altura); sección (primera columna)
  const anchoZona = hVu ? Math.abs(hVu.xc - hZona.xc) / 2 : 30;
  const zonas = it.filter((t) => t.y < hZona.y - 2 && Math.abs(t.xc - hZona.xc) < anchoZona && ZONA.test(t.n))
    .map((t) => ({ zona: t.n, y: t.y, vuelta: hVu ? txt(it.find((v) => Math.abs(v.y - t.y) < 3 && Math.abs(v.xc - hVu.xc) < anchoZona && /^\d+$/.test(v.n))?.s) : '' }));
  const xSecMax = hZona.xc - anchoZona;
  const secciones = it.filter((t) => t.y < hZona.y - 2 && t.xc < xSecMax && t !== hSec && !/^TOTAL/.test(t.n) && /[A-Z]/.test(t.n)).map((t) => ({ sec: t.n, y: t.y }));
  const celdas = [];
  for (const t of it) {
    if (t.y >= yDias - 2) continue;
    for (const m of t.s.toUpperCase().matchAll(PASILLO)) {
      const xTok = t.x + (t.w * (m.index + m[0].length / 2)) / Math.max(1, t.s.length);
      const c = colDe(xTok);
      if (c < 0) continue;
      const pref = m[1];
      const cand = zonas.filter((z) => z.zona === pref || z.zona.startsWith(pref + '-'));
      const fz = (cand.length ? cand : zonas).reduce((b, z) => (!b || Math.abs(z.y - t.y) < Math.abs(b.y - t.y) ? z : b), null);
      const ys = fz ? fz.y : t.y;
      const sec = secciones.reduce((b, s) => (!b || Math.abs(s.y - ys) < Math.abs(b.y - ys) ? s : b), null);
      celdas.push({ fecha: fechas[c], letra: letras[c], pasillo: m[0], zona: pref, vuelta: fz?.vuelta || '', seccion: sec?.sec || '' });
    }
  }
  return { semana, mes: mesTxt.n, fechas, celdas };
}

/** CD de la operación según la sección del PDF: "SHELVING CD01" → CD1; si la sección es el nombre de un CD (SHELVING 3), ese. */
function cdDeSeccion(sec, cds) {
  const s = norm(sec);
  if (cds.includes(s)) return s;
  const m = s.match(/\bCD\s*0*(\d+)\b/);
  if (m && cds.includes(`CD${m[1]}`)) return `CD${m[1]}`;
  return cds.find((c) => s.includes(c)) || '';
}

/** Lee el PDF y arma la vista previa: qué zonas-pasillo van cada día, en qué CD, y qué cambia respecto de lo programado. */
export async function previaPdf(buffer, archivo, hoy) {
  let paginas;
  try { paginas = await textos(buffer); } catch (e) { throw bad(`No pude leer el PDF (${e.message}).`); }
  if (!paginas.some((p) => p.length)) throw bad('El PDF no trae texto (¿es una imagen escaneada?). Solo se pueden leer PDF generados desde Excel.');
  const lecturas = paginas.map((p) => leerPagina(p, hoy)).filter(Boolean);
  if (!lecturas.length) throw bad('No reconocí la tabla de programación: el PDF debe traer las columnas Sección, Zona, Vuelta actual, Seteo y los días.');
  const fechas = [...new Set(lecturas.flatMap((l) => l.fechas))].sort();
  const { cds, pasillos } = await pasillosAsignables({});
  const porPas = new Map();
  for (const p of pasillos) { if (!porPas.has(p.pasillo)) porPas.set(p.pasillo, []); porPas.get(p.pasillo).push(p); }
  // programación actual de esos días y la pendiente de esos pasillos en otras fechas (se moverá)
  const { rows: prog } = await q(`SELECT fecha_ce::text AS fecha, coalesce(cd_op, '${SIN_CD}') AS cd, pasillo, count(*)::int AS ubicaciones
    FROM inv_programa WHERE NOT excluida AND (fecha_ce = ANY($1::date[]) OR fecha_ce >= least($2::date, current_date)) GROUP BY 1, 2, 3`, [fechas, fechas[0]]);
  const progK = new Map(prog.map((r) => [`${r.fecha}|${r.cd}|${r.pasillo}`, r]));
  const vistos = new Set(), items = [], noReconocidos = [];
  for (const c of lecturas.flatMap((l) => l.celdas)) {
    const opciones = porPas.get(c.pasillo) || [];
    const porSec = cdDeSeccion(c.seccion, cds);
    const u = opciones.length === 1 ? opciones[0] : opciones.find((o) => o.cd === porSec);
    if (!u) {
      noReconocidos.push({ ...c, cdSeccion: porSec, motivo: opciones.length ? `Está en ${opciones.map((o) => o.cd).join(' y ')}; la sección "${c.seccion}" no indica cuál` : 'No existe en la programación anterior ni en la Base de stock' });
      continue;
    }
    const k = `${c.fecha}|${u.cd}|${c.pasillo}`;
    if (vistos.has(k)) continue;
    vistos.add(k);
    const ya = progK.get(k);
    const otra = prog.filter((r) => r.cd === u.cd && r.pasillo === c.pasillo && r.fecha !== c.fecha && r.fecha >= hoy).map((r) => r.fecha);
    items.push({ fecha: c.fecha, cd: u.cd, pasillo: c.pasillo, zona: c.zona, vuelta: c.vuelta || u.vuelta || '', seccion: c.seccion, ubicaciones: u.ubicaciones,
      estado: ya ? 'ya' : otra.length ? 'mover' : 'nuevo', desde: otra, cdSeccion: porSec, distintoSeccion: !!porSec && porSec !== u.cd });
  }
  // programados esos días que no vienen en el PDF (p. ej. una versión anterior de la semana): se pueden quitar
  const enPdf = new Set(items.map((x) => `${x.fecha}|${x.cd}|${x.pasillo}`));
  const sobran = prog.filter((r) => fechas.includes(r.fecha) && !enPdf.has(`${r.fecha}|${r.cd}|${r.pasillo}`));
  items.sort((a, b) => a.fecha.localeCompare(b.fecha) || a.cd.localeCompare(b.cd) || a.pasillo.localeCompare(b.pasillo));
  return { archivo, semana: lecturas[0].semana, mes: lecturas[0].mes, fechas, items, noReconocidos, sobran,
    resumen: { pasillos: items.length, nuevos: items.filter((x) => x.estado === 'nuevo').length, mover: items.filter((x) => x.estado === 'mover').length,
      ya: items.filter((x) => x.estado === 'ya').length, ubicaciones: items.reduce((a, x) => a + (x.estado === 'ya' ? 0 : x.ubicaciones), 0) } };
}

/** Aplica la programación confirmada: asigna por fecha y vuelta (moviendo la pendiente de otra fecha) y, si se pide, quita lo que sobra.
 *  Antes se guarda una copia del calendario para poder deshacer la carga completa (deshacerPdf). */
export async function aplicarPdf(b, usuario) {
  const items = (Array.isArray(b.items) ? b.items : []).filter((x) => x && x.fecha && x.cd && x.pasillo);
  if (!items.length) throw bad('No hay zonas-pasillo para programar.');
  const dias = [...new Set(items.map((x) => x.fecha))].sort();
  const { rows: [carga] } = await q(`INSERT INTO inv_pdf_carga (archivo, semana, dias, usuario, programa, ajuste, turnos)
    SELECT $1, $2, $3, $4, (SELECT coalesce(jsonb_agg(t), '[]') FROM inv_programa t), (SELECT coalesce(jsonb_agg(t), '[]') FROM inv_ajuste t),
      (SELECT coalesce(jsonb_agg(t), '[]') FROM inv_turno_pasillo t) RETURNING id`, [txt(b.archivo) || null, txt(b.semana) || null, dias, usuario || null]);
  // solo se conservan las copias de las últimas 5 cargas
  await q('UPDATE inv_pdf_carga SET programa = NULL, ajuste = NULL, turnos = NULL WHERE id NOT IN (SELECT id FROM inv_pdf_carga ORDER BY id DESC LIMIT 5) AND programa IS NOT NULL');
  const grupos = new Map();
  for (const x of items) {
    const k = `${x.fecha}|${txt(x.vuelta) || '-'}`;
    if (!grupos.has(k)) grupos.set(k, []);
    grupos.get(k).push({ cd: x.cd, pasillo: x.pasillo });
  }
  let creadas = 0, movidas = 0, quitadas = 0;
  try {
    for (const [k, pasillos] of grupos) {
      const [fecha, vuelta] = k.split('|');
      const r = await asignarPasillos({ fecha, pasillos, vuelta: vuelta === '-' ? 'PDF' : vuelta, mover: true }, usuario);
      creadas += r.creadas; movidas += r.movidas;
    }
    for (const s of Array.isArray(b.quitar) ? b.quitar : []) {
      if (!s?.fecha || !s.cd || !s.pasillo) continue;
      quitadas += (await quitar({ grupo: { ver: 'ce', fecha: s.fecha, cd: s.cd, pasillo: s.pasillo } }, usuario)).ubicaciones;
    }
  } catch (e) {
    // si falla a mitad de camino, la carga queda registrada con el error para poder deshacer lo que alcanzó a aplicar
    await q('UPDATE inv_pdf_carga SET error = $2, resumen = $3 WHERE id = $1', [carga.id, e.message, { pasillos: items.length, creadas, movidas, quitadas }]);
    throw Object.assign(new Error(`${e.message} La carga quedó a medias: puedes deshacerla en "Cargas de PDF".`), { status: e.status || 500 });
  }
  const resumen = { pasillos: items.length, creadas, movidas, quitadas, dias };
  await q('UPDATE inv_pdf_carga SET resumen = $2 WHERE id = $1', [carga.id, resumen]);
  return { ...resumen, carga: carga.id };
}

/** Últimas cargas del PDF, con si se pueden deshacer (solo la última vigente, mientras conserve su copia). */
export async function cargasPdf() {
  const { rows } = await q(`SELECT id, archivo, semana, dias, resumen, error, usuario, creado_en, deshecha_en, deshecha_por, programa IS NOT NULL AS con_copia
    FROM inv_pdf_carga ORDER BY id DESC LIMIT 10`);
  const ultima = rows.find((r) => !r.deshecha_en);
  return rows.map(({ con_copia, ...r }) => ({ ...r, deshacer: !!(ultima && r.id === ultima.id && con_copia) }));
}

/** Deshace una carga del PDF: el calendario (programa, ajustes y turnos por pasillo) vuelve a como estaba justo antes de aplicarla.
 *  Solo la última carga vigente; los cambios hechos al calendario después de esa carga también se pierden. */
export async function deshacerPdf(b, usuario) {
  const id = Number(b?.id);
  if (!Number.isInteger(id)) throw bad('Indica la carga a deshacer.');
  return tx(async (c) => {
    // un solo deshacer a la vez
    await c.query('LOCK TABLE inv_pdf_carga IN EXCLUSIVE MODE');
    const { rows: [k] } = await c.query('SELECT id, deshecha_en, programa IS NOT NULL AS con_copia FROM inv_pdf_carga WHERE id = $1', [id]);
    if (!k) throw bad('La carga no existe.', 404);
    if (k.deshecha_en) throw bad('Esa carga ya se deshizo.');
    if (!k.con_copia) throw bad('Esa carga ya no tiene copia del calendario para deshacerla.');
    const { rows: [u] } = await c.query('SELECT max(id) AS id FROM inv_pdf_carga WHERE deshecha_en IS NULL');
    if (u.id !== id) throw bad('Solo se puede deshacer la última carga de PDF: deshaz primero las posteriores.');
    await c.query('DELETE FROM inv_programa');
    await c.query('INSERT INTO inv_programa SELECT * FROM jsonb_populate_recordset(NULL::inv_programa, (SELECT programa FROM inv_pdf_carga WHERE id = $1))', [id]);
    await c.query('DELETE FROM inv_ajuste');
    await c.query('INSERT INTO inv_ajuste SELECT * FROM jsonb_populate_recordset(NULL::inv_ajuste, (SELECT ajuste FROM inv_pdf_carga WHERE id = $1))', [id]);
    await c.query('DELETE FROM inv_turno_pasillo');
    await c.query('INSERT INTO inv_turno_pasillo SELECT * FROM jsonb_populate_recordset(NULL::inv_turno_pasillo, (SELECT turnos FROM inv_pdf_carga WHERE id = $1))', [id]);
    const { rows: [n] } = await c.query('SELECT count(*)::int AS n FROM inv_programa');
    await c.query('UPDATE inv_pdf_carga SET deshecha_en = now(), deshecha_por = $2 WHERE id = $1', [id, usuario || null]);
    return { id, ubicaciones: n.n };
  });
}
