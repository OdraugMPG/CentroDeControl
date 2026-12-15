// Usuarios de la operación y su empresa (DB_User_EMP.xlsx: usuario, nombre, empresa). Se agrega y actualiza por usuario.
import XLSX from 'xlsx';
import { q, pool } from '../db.js';

const err = (m) => Object.assign(new Error(m), { status: 400 });
const t = (v) => String(v ?? '').trim() || null;
const llave = (v) => String(v ?? '').trim().toLowerCase();

export function leerUsuarios(buffer) {
  let wb;
  try { wb = XLSX.read(buffer, { dense: true }); } catch { throw err('No se pudo leer el archivo: debe ser el Excel de usuarios.'); }
  for (const nombre of wb.SheetNames) {
    const l = XLSX.utils.sheet_to_json(wb.Sheets[nombre], { defval: null })
      .map((x) => Object.fromEntries(Object.entries(x).map(([k, v]) => [llave(k), v])));
    if (!l.length || !['usuario', 'nombre', 'empresa'].every((c) => c in l[0])) continue;
    // si un usuario viene repetido vale su última fila
    const porUsuario = new Map(l.filter((x) => llave(x.usuario)).map((x) => [llave(x.usuario), { usuario: llave(x.usuario), nombre: t(x.nombre), empresa: t(x.empresa) }]));
    if (porUsuario.size) return [...porUsuario.values()];
  }
  throw err('No se encontró una hoja con las columnas usuario, nombre y empresa.');
}

export async function importarUsuarios(buffer, archivo, { usuario = null } = {}) {
  const R = leerUsuarios(buffer);
  const cn = await pool.connect();
  try {
    await cn.query('BEGIN');
    const { rows } = await cn.query('SELECT usuario, nombre, empresa FROM usuario_empresa FOR UPDATE');
    const antes = new Map(rows.map((x) => [x.usuario, x]));
    await cn.query(`INSERT INTO usuario_empresa (usuario, nombre, empresa, actualizado_por, archivo)
      SELECT usuario, nombre, empresa, $2, $3 FROM jsonb_to_recordset($1::jsonb) AS x(usuario text, nombre text, empresa text)
      ON CONFLICT (usuario) DO UPDATE SET nombre = excluded.nombre, empresa = excluded.empresa,
        actualizado_en = now(), actualizado_por = excluded.actualizado_por, archivo = excluded.archivo`, [JSON.stringify(R), usuario, archivo]);
    await cn.query('COMMIT');
    const nuevos = R.filter((x) => !antes.has(x.usuario)).length;
    const cambiados = R.filter((x) => { const a = antes.get(x.usuario); return a && (a.nombre !== x.nombre || a.empresa !== x.empresa); }).length;
    return { filas: R.length, nuevos, cambiados, total: antes.size + nuevos };
  } catch (e) {
    await cn.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    cn.release();
  }
}

// ---------- La empresa de cada usuario en Auditoría ----------
const NOMBRES = { PARIS: 'Paris', TIANEL: 'Tianel', ALCANSA: 'Alcansa', MANPOWER: 'Manpower' };
export const nombreEmpresa = (e) => (!e || /identificad|sin.?empresa/i.test(e) ? 'Sin empresa' : NOMBRES[e.toUpperCase()] || e);

export async function mapaEmpresas() {
  const { rows } = await q('SELECT usuario, empresa FROM usuario_empresa');
  return new Map(rows.map((x) => [x.usuario, nombreEmpresa(x.empresa)]));
}

// campos de las respuestas que traen usuarios (solos o dentro de un texto)
const CAMPOS = new Set(['usuario', 'pickers', 'ubica', 'saca', 'empacadores', 'ubicaPutwall', 'salidaPutwall', 'ubicacionPutwall', 'toteEntrada', 'toteSalida',
  'reproceso', 'tramos', 'asignado', 'load', 'salida', 'pick', 'pack', 'listaUsuarios', 'notas', 'u', 'primeraUbica', 'pickUsuarios', 'puntos', 'revisar', 'lectura', 'ultimo', 'lead', 'texto']);
const PERSONAS = ['empacador', 'putwall', 'salida', 'picker'];

/** «catverao» → «catverao (Paris)». Solo cambia los usuarios que están en la base */
export const anotarTexto = (s, m) => String(s).replace(/[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*/g, (u) => (m.has(u.toLowerCase()) ? `${u} (${m.get(u.toLowerCase())})` : u));

/** Copia de una respuesta con la empresa al lado de cada usuario (no modifica el original, que puede estar en caché) */
export async function conEmpresas(r) {
  const m = await mapaEmpresas();
  if (!m.size || !r) return r;
  const ver = (v, campo) => {
    if (typeof v === 'string') return CAMPOS.has(campo) ? anotarTexto(v, m) : v;
    if (Array.isArray(v)) return v.map((x) => ver(x, campo));
    if (!v || typeof v !== 'object' || v instanceof Date || Buffer.isBuffer(v)) return v;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, ver(x, k)]));
  };
  const o = ver(r, '');
  const empresa = (u) => m.get(String(u).toLowerCase()) || '—';
  // tablas donde el usuario es la fila: la empresa va en su propia columna
  if (Array.isArray(o.usuarios)) o.usuarios = o.usuarios.map((x) => ({ ...x, empresa: empresa(x.k) }));
  for (const k of PERSONAS) {
    const d = o.patrones?.dims?.[k];
    if (d) d.filas = d.filas.map((x) => ({ ...x, empresa: empresa(x.k) }));
  }
  const est = o.patrones?.estacion;
  if (est?.empacadores) est.empacadores = est.empacadores.map((x) => ({ ...x, k: anotarTexto(x.k, m) }));
  return o;
}
