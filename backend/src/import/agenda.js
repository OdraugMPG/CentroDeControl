// Carga del agendamiento de recepción. Columnas: Fecha Cita, Lote, Nombre Proveedor, Rut Proveedor, OC, Departamento, Dpto,
// Cod Local Destino, SKU, Unidades, Monto, Tipo de Flujo, Tipo de Lote, Origen, LOCAL y LOTE CORREGIDO. Obligatorias Fecha Cita,
// SKU y Unidades. Cada carga queda como una versión (no reemplaza a las anteriores): así se compara cómo cambia la agenda.
import { tx } from '../db.js';
import { leerTablas, txt, num, soloFecha } from './excel.js';

const COLS = ['fecha_cita', 'lote', 'lote_corregido', 'proveedor', 'rut', 'oc', 'departamento', 'dpto', 'cod_local', 'local', 'sku', 'unidades', 'monto', 'tipo_flujo', 'tipo_lote', 'origen'];
const TIPOS = { fecha_cita: 'date', unidades: 'numeric', monto: 'numeric' };
const LOTE = 5000;
export const REQ_AGENDA = ['FECHA_CITA', 'SKU', 'UNIDADES'];

// el SKU puede venir como número de Excel (123456.0)
const sku = (v) => { const s = txt(v); return s ? s.replace(/\.0+$/, '') : null; };

export async function importarAgenda(buffer, archivo, { usuario = null } = {}) {
  const tablas = await leerTablas(buffer, archivo, REQ_AGENDA);
  if (!tablas.length) throw Object.assign(new Error('No encontré las columnas Fecha Cita, SKU y Unidades. Usa el archivo de agendamiento o el modelo.'), { status: 400 });
  const t = tablas.sort((a, b) => b.filas.length - a.filas.length)[0];
  let sinFecha = 0;
  const filas = [];
  for (const r of t.filas) {
    const f = soloFecha(r.FECHA_CITA);
    const s = sku(r.SKU);
    if (!s) continue;
    if (!f) { sinFecha++; continue; }
    filas.push({
      fecha_cita: f, lote: txt(r.LOTE), lote_corregido: txt(r.LOTE_CORREGIDO), proveedor: txt(r.NOMBRE_PROVEEDOR), rut: txt(r.RUT_PROVEEDOR), oc: txt(r.OC),
      departamento: txt(r.DEPARTAMENTO), dpto: txt(r.DPTO), cod_local: txt(r.COD_LOCAL_DESTINO), local: txt(r.LOCAL), sku: s,
      unidades: num(r.UNIDADES), monto: num(r.MONTO), tipo_flujo: txt(r.TIPO_DE_FLUJO), tipo_lote: txt(r.TIPO_DE_LOTE), origen: txt(r.ORIGEN),
    });
  }
  if (!filas.length) throw Object.assign(new Error('El archivo no trae filas con Fecha Cita y SKU.'), { status: 400 });
  const fechas = filas.map((f) => f.fecha_cita).sort();
  const lotes = new Set(filas.map((f) => f.lote_corregido || f.lote).filter(Boolean));
  const resumen = {
    unidades: filas.reduce((s, f) => s + f.unidades, 0), monto: filas.reduce((s, f) => s + f.monto, 0), lotes: lotes.size,
    proveedores: new Set(filas.map((f) => f.rut || f.proveedor).filter(Boolean)).size, skus: new Set(filas.map((f) => f.sku)).size,
    desde: fechas[0], hasta: fechas[fechas.length - 1], sinFecha, hoja: t.hoja,
  };
  return tx(async (c) => {
    const { rows: [carga] } = await c.query(
      `INSERT INTO cargas (tipo, archivo, filas, corte, cargado_por, resumen) VALUES ('agenda', $1, $2, now(), $3, $4) RETURNING *`,
      [archivo, filas.length, usuario, resumen]);
    const sql = `INSERT INTO agenda_linea (carga_id, ${COLS.join(', ')}) SELECT $1, * FROM unnest(${COLS.map((k, i) => `$${i + 2}::${TIPOS[k] || 'text'}[]`).join(', ')})`;
    for (let i = 0; i < filas.length; i += LOTE) {
      const l = filas.slice(i, i + LOTE);
      await c.query(sql, [carga.id, ...COLS.map((k) => l.map((f) => f[k]))]);
    }
    return carga;
  });
}
