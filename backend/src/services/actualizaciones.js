// Administración · Actualizaciones automáticas: todas las bases que se leen solas (SQL Server, archivo de merma y carpeta del
// robot de Active) en un solo lugar, con encendido, intervalo (con un mínimo por fuente para cuidar el servidor de reportes),
// última y próxima lectura, quién la cambió y lectura inmediata. Se cambia con el permiso ad.actualizaciones.
import { estadoPedidosSql, configurarPedidosSql, actualizarPedidosSql } from '../import/pedidosSql.js';
import { estadoPendienteSql, configurarPendienteSql, actualizarPendienteSql } from '../import/pendienteSql.js';
import { estadoAlmacenadoSql, configurarAlmacenadoSql, actualizarAlmacenadoSql } from '../import/almacenadoSql.js';
import { estadoVentaSql, configurarVentaSql, actualizarVentaSql } from '../import/ventaSql.js';
import { estadoOlasSql, configurarOlasSql, actualizarOlasSql } from '../import/olasSql.js';
import { estadoTraspasosSql, configurarTraspasosSql, actualizarTraspasosSql } from '../import/traspasosSql.js';
import { estadoInventarioSql, configurarInventarioSql, actualizarInventarioSql } from '../import/inventarioSql.js';
import { estadoMerma, configurarMerma, actualizarMerma } from '../import/merma.js';
import { estadoStockSql, configurarStockSql, actualizarStockSql } from '../import/stockSql.js';
import { estadoKisoftCarpetas, configurarKisoftCarpetas, actualizarKisoftCarpetas } from './kisoftCarpetas.js';
import { estadoCierreAuto, configurarCierreAuto, cierreAhora } from '../import/cierreAuto.js';
import { estadoAuto, configurarAuto } from './actividadActive.js';

const err = (m, status = 400) => Object.assign(new Error(m), { status });

// min: intervalo mínimo en minutos (lecturas pesadas, más espaciadas); ver: pantalla que usa la base
const FUENTES = [
  { k: 'pedidos', nombre: 'Flujo de pedidos', usa: 'Flujo de pedidos, Control por hora, alarma de cartones', min: 10, ver: '/pedidos',
    estado: estadoPedidosSql, configurar: configurarPedidosSql, actualizar: (u) => actualizarPedidosSql(u) },
  { k: 'pendiente', nombre: 'Por almacenar', usa: 'Por almacenar (control, análisis y tracking)', min: 30, ver: '/almacenamiento',
    estado: estadoPendienteSql, configurar: configurarPendienteSql, actualizar: (u) => actualizarPendienteSql(u) },
  { k: 'almacenado', nombre: 'Almacenado', usa: 'Almacenado y control de cierre de Por almacenar', min: 15, ver: '/recepcion',
    estado: estadoAlmacenadoSql, configurar: configurarAlmacenadoSql, actualizar: (u) => actualizarAlmacenadoSql(u) },
  { k: 'venta', nombre: 'Picking por CD', usa: 'Participación por CD', min: 15, ver: '/gestion/participacion',
    estado: estadoVentaSql, configurar: configurarVentaSql, actualizar: () => actualizarVentaSql() },
  { k: 'olas', nombre: 'Simulador de olas', usa: 'Simulador de olas', min: 15, ver: '/olas',
    estado: estadoOlasSql, configurar: configurarOlasSql, actualizar: (u) => actualizarOlasSql(u) },
  { k: 'traspasos', nombre: 'Traspasos', usa: 'Traspasos (en curso e histórico)', min: 30, ver: '/traspasos',
    estado: estadoTraspasosSql, configurar: configurarTraspasosSql, actualizar: () => actualizarTraspasosSql() },
  { k: 'inventario', nombre: 'Resultado de la toma de inventario', usa: 'Inventario CD y dashboard de inventario', min: 15, ver: '/inventario',
    estado: estadoInventarioSql, configurar: configurarInventarioSql, actualizar: () => actualizarInventarioSql() },
  { k: 'stock', nombre: 'Base de stock (inicio)', usa: 'Gestión diaria, Sloting, Log_OSR, ABC/XYZ, Stock general e inventario', min: 30, ver: '/cargas',
    estado: estadoStockSql, configurar: configurarStockSql, actualizar: (u) => actualizarStockSql(u) },
  { k: 'kisoft', nombre: 'KiSoft (carpetas Warehouse_Capacity)', usa: 'Distribución de totes OSR, Capacidad del OSR y Totes vacíos (Sloting)', min: 5, ver: '/gestion',
    estado: estadoKisoftCarpetas, configurar: configurarKisoftCarpetas, actualizar: () => actualizarKisoftCarpetas() },
  // al terminar cada turno (horarios de Gestión diaria): no tiene intervalo; «Leer ahora» cierra el último turno terminado sin conciliar
  { k: 'cierre', nombre: 'Cierre de turno (conciliación)', usa: 'Gestión diaria · Conciliación: stock al cierre de T1, T2 y T3 desde SQL', fijo: true, sinTodas: true, ver: '/gestion/conciliacion',
    estado: estadoCierreAuto, configurar: (o, u) => configurarCierreAuto({ activo: o.activo }, u), actualizar: (u) => cierreAhora(u) },
  { k: 'merma', nombre: 'Base de merma', usa: 'Tracking de Por almacenar y alertas', min: 15, ver: '/cargas',
    estado: estadoMerma, configurar: (o, u) => configurarMerma({ activo: o.activo, cadaMin: o.cadaMin }, u), actualizar: (u) => actualizarMerma({ forzar: true, usuario: u }) },
  { k: 'active', nombre: 'Seguimiento de actividad (Active)', usa: 'Tracking, alertas tempranas, trazabilidad', fijo: true, ver: '/auditoria/tracking',
    estado: estadoAuto, configurar: (o, u) => configurarAuto(o.activo, u), actualizar: null },
];
const DE = Object.fromEntries(FUENTES.map((f) => [f.k, f]));

// estado de una fuente con la misma forma para todas
function normalizar(f, e) {
  const u = e?.ultimo || null;
  const origen = f.k === 'cierre' ? 'SQL · al terminar cada turno (T1, T2, T3)' : f.k === 'kisoft' ? `Carpetas ${e?.carpeta || ''}` : f.k === 'merma' ? (e?.ruta ? `Archivo ${e.ruta}` : 'Archivo (sin ruta configurada)')
    : f.k === 'active' ? `Carpeta ${e?.carpeta || '—'}`
    : e?.conexion?.vista ? `SQL ${e.conexion.server || ''} · ${e.conexion.vista}` : 'SQL';
  const lista = f.k === 'merma' ? !!e?.ruta : f.k === 'active' ? true : e?.conexion?.lista !== false;
  const cada = f.fijo ? e?.cadaMin ?? null : e?.cada_min ?? null;
  const base = e?.ultima_revision || u?.en || null;
  const proxima = e?.proxima || (e?.activo && lista && cada && base ? new Date(new Date(base).getTime() + cada * 60000).toISOString() : null);
  return {
    k: f.k, nombre: f.nombre, usa: f.usa, ver: f.ver, origen, lista, falta: e?.conexion?.falta || null, min: f.min || null, fijo: !!f.fijo,
    activo: !!e?.activo, cadaMin: cada, proxima, leyendo: !!(e?.leyendo || e?.cargando),
    ultimo: u ? { en: u.en || u.cargado_en || null, ok: u.ok !== false && !u.error, error: u.error || null, segundos: u.segundos ?? null } : null,
    cambiadoPor: e?.cambiado_por || null, cambiadoEn: e?.cambiado_en || null, manual: !!f.actualizar,
  };
}

export async function estadoActualizaciones() {
  const r = await Promise.all(FUENTES.map(async (f) => {
    try { return normalizar(f, await f.estado()); } catch (e) { return { k: f.k, nombre: f.nombre, usa: f.usa, ver: f.ver, error: e.message }; }
  }));
  return { fuentes: r };
}

export async function configurarActualizacion(k, { activo, cadaMin } = {}, usuario) {
  const f = DE[k];
  if (!f) throw err('Fuente desconocida.', 404);
  const actual = normalizar(f, await f.estado());
  let cada = cadaMin === undefined || cadaMin === null || cadaMin === '' ? actual.cadaMin : Math.round(Number(cadaMin));
  if (!f.fijo) {
    if (!Number.isFinite(cada) || cada <= 0) throw err('Indica cada cuántos minutos.');
    if (cada < f.min) throw err(`${f.nombre}: el mínimo es cada ${f.min} min, para no sobrecargar el servidor de reportes.`);
    if (cada > 1440) throw err('El máximo es una vez al día (1440 min).');
  }
  await f.configurar({ activo: activo === undefined ? actual.activo : !!activo, cadaMin: cada }, usuario);
  return normalizar(f, await f.estado());
}

export async function actualizarAhora(k, usuario) {
  const f = DE[k];
  if (!f) throw err('Fuente desconocida.', 404);
  if (!f.actualizar) throw err('Esta fuente no se puede leer a pedido.');
  const r = await f.actualizar(usuario);
  return { ...normalizar(f, await f.estado()), resultado: r?.resultado ?? r ?? null };
}

// ---- leer todas las bases de una vez (botón «Actualizar» de la barra superior) ----
// Una tras otra en segundo plano (las lecturas de SQL van en cola: leer varias a la vez agota la memoria). Se saltan las que se
// leyeron hace menos de 5 min y las que no tienen la conexión configurada.
const RECIENTE_MIN = 5;
let todas = null;
const vistaTodas = () => (todas ? { ...todas, resultados: todas.resultados.map((x) => ({ ...x })) } : null);
export function estadoTodas() { return vistaTodas(); }
export async function actualizarTodas(usuario) {
  if (todas && !todas.fin) return vistaTodas();
  const est = (await estadoActualizaciones()).fuentes;
  const lista = FUENTES.filter((f) => f.actualizar && !f.sinTodas);   // el cierre de turno no entra en «Actualizar todo»
  todas = { inicio: new Date().toISOString(), usuario, total: lista.length, hechas: 0, actual: null, fin: null, resultados: [] };
  const job = todas;
  (async () => {
    for (const f of lista) {
      const e = est.find((x) => x.k === f.k);
      const ult = e?.ultimo?.en ? Date.parse(e.ultimo.en) : 0;
      if (e?.lista === false) job.resultados.push({ k: f.k, nombre: f.nombre, saltada: 'sin conexión configurada' });
      else if (ult && e.ultimo.ok && Date.now() - ult < RECIENTE_MIN * 60e3) job.resultados.push({ k: f.k, nombre: f.nombre, saltada: `leída hace menos de ${RECIENTE_MIN} min` });
      else {
        job.actual = f.nombre;
        const t0 = Date.now();
        try {
          const r = await f.actualizar(usuario);
          // resultado null: el servidor ya la estaba leyendo (lectura automática en curso) y esta se omitió
          if (r && 'resultado' in r && r.resultado === null) job.resultados.push({ k: f.k, nombre: f.nombre, saltada: 'el servidor ya la estaba leyendo' });
          else job.resultados.push({ k: f.k, nombre: f.nombre, ok: true, segundos: Math.round((Date.now() - t0) / 1000) });
        }
        catch (x) { job.resultados.push({ k: f.k, nombre: f.nombre, ok: false, error: x.message }); }
      }
      job.hechas++;
    }
    job.actual = null; job.fin = new Date().toISOString();
  })().catch((x) => { job.fin = new Date().toISOString(); job.error = x.message; });
  return vistaTodas();
}
