import { q, tx } from '../db.js';
import { leerBase } from '../engine/base.js';
import { actualizarMaestro } from './logOsr.js';
import { leerParametros } from './parametros.js';
import { up } from '../engine/util.js';

const COLS = ['cd', 'sku', 'descripcion', 'marca', 'depto', 'piso', 'zona_pasillo', 'pasillo', 'bahia', 'nivel', 'ubicacion', 'qty', 'fecha_ult_alm', 'dias', 'ventas', 'temporada', 'costo', 'log_osr'];
const TIPOS = ['text', 'text', 'text', 'text', 'text', 'text', 'text', 'text', 'text', 'text', 'text', 'numeric', 'date', 'numeric', 'numeric', 'text', 'numeric', 'text'];
const aCol = (r) => [r.cd, r.sku, r.desc, r.marca, r.depto, r.piso, r.zp, r.pas, r.bah, r.niv, r.ubic, r.qty, r.falm, r.dias, r.ventas, r.temp, r.costo, r.logOsr];

const cache = new Map();

/** Guarda un archivo de stock (INICIO o CIERRE). Devuelve la carga creada. */
export async function guardarCarga({ buffer, base: baseDada = null, archivo, fecha, tipo, turno }) {
  const base = baseDada || leerBase(buffer, archivo, { cdOsr: up((await leerParametros()).cdOsr) || 'OSR' });
  const carga = await tx(async (c) => {
    const { rows } = await c.query(
      'INSERT INTO cargas (fecha, tipo, turno, archivo, filas, columnas, avisos) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *',
      [fecha, tipo, turno || null, archivo, base.filas.length, JSON.stringify(base.columnas), JSON.stringify(base.avisos)]);
    const id = rows[0].id;
    const sql = `INSERT INTO stock (carga_id, ${COLS.join(',')}) SELECT $1, * FROM unnest(${COLS.map((_, i) => `$${i + 2}::${TIPOS[i]}[]`).join(',')})`;
    for (let i = 0; i < base.filas.length; i += 5000) {
      const lote = base.filas.slice(i, i + 5000).map(aCol);
      const arrays = COLS.map((_, j) => lote.map((f) => f[j]));
      await c.query(sql, [id, ...arrays]);
    }
    return rows[0];
  });
  cache.set(carga.id, base.filas);
  // Log_OSR: cada stock del inicio actualiza el maestro de Logística OSR (si falla, la carga del stock no se ve afectada)
  if (tipo === 'INICIO' && base.hayAtributos) await actualizarMaestro({ cargaId: carga.id, fecha: carga.fecha, skus: base.skus, origen: archivo }).catch((e) => console.error('Log_OSR:', e.message));
  return { carga, base };
}

/** Filas de una carga en el formato del motor (con caché en memoria). */
export async function filasDeCarga(id) {
  if (cache.has(id)) return cache.get(id);
  const { rows } = await q(`SELECT ${COLS.join(',')} FROM stock WHERE carga_id = $1`, [id]);
  const filas = rows.map((r) => ({
    cd: r.cd, sku: r.sku, desc: r.descripcion, marca: r.marca, depto: r.depto, piso: r.piso, zp: r.zona_pasillo, pas: r.pasillo,
    bah: r.bahia, niv: r.nivel, ubic: r.ubicacion, qty: r.qty, falm: r.fecha_ult_alm, dias: r.dias, ventas: r.ventas, temp: r.temporada, costo: r.costo, logOsr: r.log_osr,
  }));
  if (cache.size > 4) cache.delete(cache.keys().next().value);
  cache.set(id, filas);
  return filas;
}

/** Inicio del turno 1 de una jornada (horarioT1 de Gestión diaria, «07:00-15:00») como fecha y hora local. */
export async function inicioTurno1(fecha) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String((await leerParametros()).horarioT1 || '07:00'));
  const d = new Date(`${fecha}T00:00:00`); d.setHours(m ? +m[1] : 7, m ? +m[2] : 0, 0, 0);
  return d;
}

/**
 * Base para la asignación de una jornada: la del inicio del turno 1, para que lo que se mueva durante el turno se vea en la conciliación.
 * Si ese día se subió un archivo de stock a mano, manda el último archivo; si no, la lectura del SQL más cercana antes del inicio del turno 1
 * (o la primera del día si no hay ninguna antes).
 */
export async function cargaBaseTurno(fecha) {
  const { rows: man } = await q("SELECT * FROM cargas WHERE tipo = 'INICIO' AND fecha = $1 AND archivo NOT LIKE 'SQL %' ORDER BY id DESC LIMIT 1", [fecha]);
  if (man.length) return man[0];
  const t1 = await inicioTurno1(fecha);
  const { rows: antes } = await q("SELECT * FROM cargas WHERE tipo = 'INICIO' AND fecha = $1 AND creado_en <= $2 ORDER BY creado_en DESC LIMIT 1", [fecha, t1]);
  if (antes.length) return antes[0];
  const { rows: pri } = await q("SELECT * FROM cargas WHERE tipo = 'INICIO' AND fecha = $1 ORDER BY creado_en LIMIT 1", [fecha]);
  return pri[0] || null;
}

export async function cargaInicio(fecha) {
  const { rows } = await q("SELECT * FROM cargas WHERE tipo = 'INICIO' AND fecha = $1 ORDER BY id DESC LIMIT 1", [fecha]);
  return rows[0] || null;
}

/** Base de inicio vigente en una jornada: la de ese día o, si no hay, la última anterior. Sin fecha válida = la última cargada. */
export async function cargaHasta(fecha) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(fecha || ''))) return ultimaCargaInicio();
  const { rows } = await q("SELECT * FROM cargas WHERE tipo = 'INICIO' AND fecha <= $1 ORDER BY fecha DESC, id DESC LIMIT 1", [fecha]);
  return rows[0] || null;
}

export async function ultimaCargaInicio() {
  const { rows } = await q("SELECT * FROM cargas WHERE tipo = 'INICIO' ORDER BY fecha DESC, id DESC LIMIT 1");
  return rows[0] || null;
}
