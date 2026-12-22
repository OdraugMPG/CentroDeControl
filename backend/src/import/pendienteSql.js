// Por almacenar desde SQL Server: lee la vista Antiguedad (la misma que alimenta la tabla dinámica de la que sale el archivo
// REC_) en el servidor de reportes y reemplaza la foto de lo pendiente por almacenar, igual que al subir el REC_.
// Solo lectura, con la conexión CCT_SQL_* de backend/.env; la vista se puede cambiar con PEND_SQL_VISTA (por defecto dbo.Antiguedad).
// Solo se cargan los iLPN de 2026 en adelante (columna AÑO), como pidió la operación: los de años anteriores quedan fuera.
// Actualización automática: si está encendida (tabla pendiente_auto), el servidor revisa cada minuto y lee la vista cuando
// pasaron «cada_min» minutos desde la última lectura. Un bloqueo de Postgres evita que dos servidores la lean a la vez.
import { q, pool } from '../db.js';
import { normHeader } from './excel.js';
import { guardarPendiente } from './pendiente.js';
import { conexion as conexionCct, leerVistaCct } from './pedidosSql.js';

const ANIO_DESDE = 2026;
const vistaPend = () => (process.env.PEND_SQL_VISTA || '').trim() || 'dbo.Antiguedad';
export const conexion = () => ({ ...conexionCct(), vista: vistaPend() });

/** Lee la vista y reemplaza la foto de lo pendiente por almacenar. */
export async function cargarPendienteSql({ usuario = null } = {}) {
  const t0 = Date.now();
  const { filas: crudas, vista } = await leerVistaCct(vistaPend(), `TRY_CAST([AÑO] AS int) >= ${ANIO_DESDE}`);
  if (!crudas.length) throw new Error(`La vista ${vista} no trajo iLPN de ${ANIO_DESDE} en adelante.`);
  // columnas con el mismo nombre normalizado que en el Excel (ILPN_ID, QTY, ZONA, AÑO → ANO…)
  const filas = crudas.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [normHeader(k), v])));
  const faltan = ['ILPN_ID', 'QTY'].filter((k) => !(k in filas[0]));
  if (faltan.length) throw new Error(`La vista ${vista} no trae las columnas ${faltan.join(', ')}.`);
  const ahora = new Date().toLocaleString('es-CL', { dateStyle: 'short', timeStyle: 'short', hourCycle: 'h23' });
  const carga = await guardarPendiente(filas, `SQL ${vista} desde ${ANIO_DESDE} (${ahora})`, usuario);
  return { filas: carga.filas, ilpns: carga.resumen?.ilpns ?? null, unidades: carga.resumen?.unidades ?? null, segundos: Math.round((Date.now() - t0) / 100) / 10 };
}

// ---- actualización automática ----
const BLOQUEO = 7741313;
let ocupado = false;
async function registrar(c, ultimo) {
  await c.query('UPDATE pendiente_auto SET ultima_revision = now(), ultimo = $1::jsonb WHERE id = 1', [JSON.stringify({ en: new Date().toISOString(), ...ultimo })]);
}
async function ejecutar({ usuario, siVence }) {
  if (ocupado) throw Object.assign(new Error('Ya se está leyendo la vista de Por almacenar.'), { status: 409 });
  ocupado = true;
  const c = await pool.connect();
  try {
    const { rows: [cfg] } = await c.query('SELECT activo, cada_min, ultima_revision FROM pendiente_auto WHERE id = 1');
    if (siVence && (!cfg?.activo || !conexion().lista || (cfg.ultima_revision && Date.now() - new Date(cfg.ultima_revision).getTime() < cfg.cada_min * 60000 - 5000))) return null;
    const { rows: [l] } = await c.query('SELECT pg_try_advisory_lock($1) AS ok', [BLOQUEO]);
    if (!l.ok) return null;
    try {
      const r = await cargarPendienteSql({ usuario });
      await registrar(c, { ok: true, ...r });
      return r;
    } catch (e) {
      await registrar(c, { ok: false, error: e.message });
      throw e;
    } finally { await c.query('SELECT pg_advisory_unlock($1)', [BLOQUEO]); }
  } finally { c.release(); ocupado = false; }
}
let reloj = null;
export function iniciarPendienteSql() {
  if (reloj) return;
  const tic = () => ejecutar({ usuario: 'actualización automática (SQL)', siVence: true }).catch((e) => console.error('Por almacenar desde SQL:', e.message));
  reloj = setInterval(tic, 60000);
  setTimeout(tic, 30000);
}
export async function estadoPendienteSql() {
  const { rows: [a] } = await q('SELECT activo, cada_min, cambiado_por, cambiado_en, ultima_revision, ultimo FROM pendiente_auto WHERE id = 1');
  const { lista, falta, server, database, vista, user } = conexion();
  const st = a || { activo: false, cada_min: 60 };
  const proxima = st.activo && lista ? new Date((st.ultima_revision ? new Date(st.ultima_revision).getTime() : Date.now()) + st.cada_min * 60000).toISOString() : null;
  return { ...st, proxima, anioDesde: ANIO_DESDE, conexion: { lista, falta, server, database, vista, usuario: user || null }, leyendo: ocupado };
}
export async function configurarPendienteSql({ activo, cadaMin } = {}, usuario) {
  const m = Math.min(1440, Math.max(5, Math.round(Number(cadaMin) || 60)));
  await q('UPDATE pendiente_auto SET activo = $1, cada_min = $2, cambiado_por = $3, cambiado_en = now() WHERE id = 1', [!!activo, m, usuario]);
  return estadoPendienteSql();
}
export async function actualizarPendienteSql(usuario) {
  const r = await ejecutar({ usuario, siVence: false });
  return { ...(await estadoPendienteSql()), resultado: r };
}
