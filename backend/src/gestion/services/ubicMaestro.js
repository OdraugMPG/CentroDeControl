// Maestro de ubicaciones de todos los CD: espacio del Layout (Sloting). Cada carga reemplaza la anterior.
// Columnas: UBICACION, SETEO, POSN, PASILLO, ZONA, LVL, LOCATION_ID, BAHIA, ESTADO, QTY, CD, VALIDADA, USUARIO,
// FECHA_VALIDACION y OPERACION. QTY, VALIDADA, USUARIO y FECHA_VALIDACION no se usan (las unidades salen de la Base de
// stock); OPERACION es el piso (ej. "2 Nivel"); ESTADO define qué ubicaciones se pueden usar (se eligen en el Layout).
import { q, tx } from '../db.js';
import { leerTablas, txt } from '../../import/excel.js';
import { up } from '../engine/util.js';

const CLAVE = 'ubicMaestro';
const LOTE = 5000;
const bad = (m) => Object.assign(new Error(m), { status: 400 });

export async function cargarMaestro(buffer, archivo) {
  const tablas = await leerTablas(buffer, archivo, ['UBICACION', 'CD']);
  if (!tablas.length) throw bad('El archivo debe tener las columnas UBICACION y CD (y además SETEO, POSN, PASILLO, ZONA, LVL, BAHIA, ESTADO y OPERACION).');
  const t = tablas.sort((a, b) => b.filas.length - a.filas.length)[0];
  const vistos = new Map();
  let sinDatos = 0;
  for (const r of t.filas) {
    const cd = up(txt(r.CD) || ''), ubic = up(txt(r.UBICACION) || '');
    if (!cd || !ubic) { sinDatos++; continue; }
    vistos.set(cd + '|' + ubic, { cd, ubic, seteo: txt(r.SETEO), posn: txt(r.POSN), pasillo: txt(r.PASILLO), zona: txt(r.ZONA), lvl: txt(r.LVL),
      loc: txt(r.LOCATION_ID), bahia: txt(r.BAHIA), estado: txt(r.ESTADO) || '(sin estado)', operacion: txt(r.OPERACION) });
  }
  const l = [...vistos.values()];
  if (!l.length) throw bad('El archivo no trae filas con UBICACION y CD.');
  await tx(async (c) => {
    await c.query('DELETE FROM ubic_maestro');
    for (let i = 0; i < l.length; i += LOTE) {
      const k = l.slice(i, i + LOTE), col = (f) => k.map((x) => x[f]);
      await c.query(`INSERT INTO ubic_maestro (cd, ubicacion, seteo, posn, pasillo, zona, lvl, location_id, bahia, estado, operacion)
        SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::text[], $10::text[], $11::text[])`,
      [col('cd'), col('ubic'), col('seteo'), col('posn'), col('pasillo'), col('zona'), col('lvl'), col('loc'), col('bahia'), col('estado'), col('operacion')]);
    }
    await c.query('INSERT INTO parametros (clave, valor) VALUES ($1,$2) ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor',
      [CLAVE, JSON.stringify({ archivo, hoja: t.hoja, filas: l.length, cargado: new Date().toISOString() })]);
  });
  const info = await infoMaestro();
  return { ...info, filas: l.length, hoja: t.hoja, sinDatos, repetidas: t.filas.length - sinDatos - l.length };
}

/** Resumen del maestro: archivo, ubicaciones por CD, y por CD sus estados y pisos (OPERACION). */
export async function infoMaestro() {
  const [{ rows: meta }, { rows }] = await Promise.all([
    q('SELECT valor FROM parametros WHERE clave = $1', [CLAVE]),
    q(`SELECT cd, coalesce(estado, '(sin estado)') AS estado, coalesce(operacion, '') AS piso, count(*)::int AS n FROM ubic_maestro GROUP BY 1, 2, 3`),
  ]);
  if (!rows.length) return null;
  const cds = new Map();
  for (const r of rows) {
    const c = cds.get(r.cd) || { cd: r.cd, ubicaciones: 0, estados: {}, pisos: {} };
    c.ubicaciones += r.n; c.estados[r.estado] = (c.estados[r.estado] || 0) + r.n; if (r.piso) c.pisos[r.piso] = (c.pisos[r.piso] || 0) + r.n;
    cds.set(r.cd, c);
  }
  const m = meta[0] ? (typeof meta[0].valor === 'string' ? JSON.parse(meta[0].valor) : meta[0].valor) : {};
  return { ...m, cds: [...cds.values()].sort((a, b) => b.ubicaciones - a.ubicaciones) };
}

/** Ubicaciones de un CD en el maestro con los estados elegidos (null = todos). */
export async function ubicacionesMaestro(cd, estados = null) {
  const { rows } = await q(`SELECT ubicacion, coalesce(operacion, '') AS piso, zona, pasillo, bahia, lvl, posn, estado FROM ubic_maestro
    WHERE cd = $1 AND ($2::text[] IS NULL OR coalesce(estado, '(sin estado)') = ANY($2))`, [up(cd), estados]);
  return rows;
}
