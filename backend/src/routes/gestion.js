// Gestión Diaria CD: plan diario, asignación, tareas, conciliación con stock, cierre, slow moving, ABC/XYZ y optimización.
// Montado en /api/gestion. Las tablas están en el esquema "gestion" (ver src/gestion/db.js).
import { Router } from 'express';
import multer from 'multer';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { q } from '../gestion/db.js';
import { leerParametros, guardarParametros, DEFAULTS } from '../gestion/services/parametros.js';
import { guardarCarga } from '../gestion/services/stock.js';
import { generarAsignacion } from '../gestion/services/asignacion.js';
import { listarTareas, actualizarTarea, cierreConStock, kpi, archivoTurno, archivoWms, importarAvances } from '../gestion/services/tareas.js';
import { dashboardSlow, evolucionSlow, opciones, simularSlow, archivoSlow, generarColaSlow, colaSlow, vaciarColaSlow, cargarListadoSlow, borrarListadoSlow, validarListadoSlow, archivoListadoSlow } from '../gestion/services/slow.js';
import { ventaDiariaSku, abcXyz, guardarAbcXyz, cargarHistoria, borrarHistoria } from '../gestion/services/abcXyz.js';
import { historiaClases } from '../gestion/services/historiaClases.js';
import { agendaOsr, archivoAgendaOsr } from '../gestion/services/agendaOsr.js';
import { opcionesLayout, simularLayout, archivoLayout, guardarExcluidos } from '../gestion/services/layout.js';
import { cargarMaestro, infoMaestro } from '../gestion/services/ubicMaestro.js';
import { optimizacion, generarReasignacion, simularOsr, generarIngresoOsr, archivoIngresoOsr, consolidacionCds, archivoConsolidacionCds,
  consolidacionInterna, archivoConsolidacionInterna, simularTodoYOsr } from '../gestion/services/optimizacion.js';
import { cargarProyeccion, borrarProyeccion, simularAbastecimiento, archivoAbastecimiento, versionesProyeccion, activarVersionProyeccion } from '../gestion/services/abastecimientoOsr.js';
import { configEventos, guardarConfigEventos, restablecerConfigEventos, deptosEventos, simularTodo, simularEvento, archivoEvento, archivoTodo } from '../gestion/services/eventosOsr.js';
import { cargarVentaCd, borrarVentaCd, participacion, archivoParticipacion } from '../gestion/services/participacionCd.js';
import { consultaLogOsr, archivoLogOsr, guardarParams as guardarParamsLog, guardarPolitica as guardarPoliticaLog, ponerManual as ponerManualLog, ponerError as ponerErrorLog, guardarFragil as guardarFragilLog, cargarStockLog, importarAjustes as importarAjustesLog } from '../gestion/services/logOsr.js';
import { subirParticipacion, archivoSubirParticipacion } from '../gestion/services/subirParticipacionOsr.js';
import { planEvento, archivoPlanEvento, ventaEvento } from '../gestion/services/planEvento.js';
import { stockGeneral, archivoStockGeneral } from '../gestion/services/stockGeneral.js';
import { dispersionInterna } from '../gestion/services/dispersionInterna.js';
import { opcionesRecorrido, recorridoPicking } from '../gestion/services/recorridoPicking.js';
import { recorridoLayout } from '../gestion/services/recorridoLayout.js';
import { potencialOsr, archivoPotencialOsr } from '../gestion/services/potencialOsr.js';
import { sugerenciaOsr } from '../gestion/services/sugerenciaOsr.js';
import { caminoOsr, caminoCategorias, ingresoOsrY, archivoIngresoOsrY } from '../gestion/services/ingresoOsrY.js';
import { pickingOsr } from '../gestion/services/pickingOsr.js';
import { historiaOsr } from '../gestion/services/historiaOsr.js';
import { sugeridoTotes } from '../gestion/services/reabastoTotes.js';
import { dispersionCds, archivoDispersionCds } from '../gestion/services/dispersionCd.js';
import { slowEventoOsr } from '../gestion/services/eventoSlowOsr.js';
import { cargarTraspasos, borrarTraspasos, simTraspaso, archivoSimTraspaso } from '../gestion/services/simTraspaso.js';
import { reporteEventoOsr, archivoReporteEvento } from '../gestion/services/reporteEventoOsr.js';
import { comparativoProyeccionOsr } from '../gestion/services/proyeccionOsrEvento.js';
import { recallTotes, archivoRecallTotes, cargarSlotsOsr, borrarSlotsOsr } from '../gestion/services/recallTotes.js';
import { vaciosOsr, archivoVaciosOsr, cargarVaciosOsr, borrarVaciosOsr } from '../gestion/services/vaciosOsr.js';
import { totesOsr, archivoTotesOsr, cargarDistribucionOsr, borrarDistribucionOsr, cargarCapacidadOsr, borrarCapacidadOsr, capacidadOsr } from '../gestion/services/totesOsr.js';
import { leerReservadas } from '../gestion/engine/base.js';
import { hoyIso, up } from '../gestion/engine/util.js';
import { usuarioDe } from './util.js';
import { estadoVentaSql, configurarVentaSql, actualizarVentaSql } from '../import/ventaSql.js';
import { personal, guardarEmpresa, guardarPersona, bajaPersona, guardarRotacion, guardarRotacionEmpresa, validarRotacion } from '../services/personal.js';

const app = Router();
const subir = multer({ storage: multer.memoryStorage(), limits: { fileSize: 200 * 1024 * 1024 } });
const nombreArchivo = f => Buffer.from(f.originalname, 'latin1').toString('utf8');

const r = (fn) => async (req, res) => {
  try {
    const out = await fn(req, res);
    if (out !== undefined && !res.headersSent) res.json(out);
  } catch (e) {
    if (!e.status) console.error(e);
    res.status(e.status || 500).json({ error: e.message, ...(e.conAvance ? { conAvance: e.conAvance } : {}) });
  }
};
const fechaDe = (req) => (req.query.fecha || req.body?.fecha || hoyIso()).slice(0, 10);
const enviarXlsx = (res, { buffer, nombre }) => {
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${nombre}"`);
  res.send(buffer);
};

// ---- estado general del día
app.get('/estado', r(async (req) => {
  const fecha = fechaDe(req);
  const { rows: cargas } = await q('SELECT id, fecha, tipo, turno, archivo, filas, avisos, columnas, creado_en FROM cargas WHERE fecha = $1 ORDER BY id DESC', [fecha]);
  const { rows: asig } = await q('SELECT id, fecha, carga_id, creado_en, segundos, resumen, log FROM asignaciones WHERE fecha = $1 ORDER BY id DESC LIMIT 1', [fecha]);
  // tareas y unidades por CD, turno y proceso; sd = tareas SIN DESTINO (no se publican al supervisor)
  const { rows: cnt } = await q(`SELECT cd, turno, proceso, count(*) FILTER (WHERE estado <> 'SIN DESTINO')::int AS n,
    coalesce(sum(unid_asig) FILTER (WHERE estado <> 'SIN DESTINO'), 0)::float AS u, count(*) FILTER (WHERE estado = 'SIN DESTINO')::int AS sd
    FROM tareas WHERE fecha = $1 GROUP BY cd, turno, proceso ORDER BY cd, turno`, [fecha]);
  const { rows: cds } = await q('SELECT * FROM cd_config ORDER BY cd');
  const { rows: res } = await q('SELECT count(*)::int AS n FROM ubic_reservadas');
  const p = await leerParametros();
  return { fecha, cargas, asignacion: asig[0] || null, conteos: cnt, cds, reservadas: res[0].n, horarios: { 1: p.horarioT1, 2: p.horarioT2, 3: p.horarioT3 }, meta: p.meta };
}));

// ---- historial de archivos de stock (para Datos, Cargas)
app.get('/cargas', r(async () => (await q('SELECT id, fecha, tipo, turno, archivo, filas, creado_en FROM cargas ORDER BY id DESC LIMIT 40')).rows));

// ---- archivos de ejemplo (Base y ubicaciones reservadas inventadas, misma estructura del libro)
const EJEMPLOS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../data/ejemplo-gestion');
app.get('/ejemplo/:archivo', (req, res, next) => {
  if (!['Base_inicio_ejemplo.xlsx', 'Blq_Stk_unit_ejemplo.xlsx', 'Pro_Evt_ejemplo.xlsx'].includes(req.params.archivo)) return next();
  res.download(path.join(EJEMPLOS, req.params.archivo));
});

// ---- carga de la Base del inicio de la jornada
app.post('/cargas/inicio', subir.single('archivo'), r(async (req) => {
  if (!req.file) throw Object.assign(new Error('Adjunta el archivo de stock (.xlsx o .csv).'), { status: 400 });
  const fecha = fechaDe(req);
  const { carga, base } = await guardarCarga({ buffer: req.file.buffer, archivo: nombreArchivo(req.file), fecha, tipo: 'INICIO' });
  // los CD nuevos quedan configurados con valores por defecto (OSR inactivo)
  const p = await leerParametros();
  const nuevos = [];
  for (const cd of [...new Set(base.filas.map((f) => f.cd).filter(Boolean))].sort()) {
    const ins = await q('INSERT INTO cd_config (cd, activo) VALUES ($1,$2) ON CONFLICT (cd) DO NOTHING RETURNING cd', [cd, !p.excluidos.has(cd)]);
    if (ins.rowCount) nuevos.push(cd);
  }
  return { carga, avisos: base.avisos, columnas: base.columnas, cdsNuevos: nuevos };
}));

// ---- asignación diaria
app.post('/asignaciones', r(async (req) => generarAsignacion(fechaDe(req), { forzar: !!req.body?.forzar })));
app.get('/plan', r(async (req) => {
  const { rows } = await q('SELECT * FROM plan_lineas WHERE fecha = $1' + (req.query.cd ? ' AND cd = $2' : '') + ' ORDER BY cd, orden', req.query.cd ? [fechaDe(req), req.query.cd] : [fechaDe(req)]);
  return rows;
}));

// ---- tareas
app.get('/tareas', r(async (req) => listarTareas({ ...req.query, fecha: fechaDe(req) })));
app.patch('/tareas/:id', r(async (req) => actualizarTarea(Number(req.params.id), req.body, usuarioDe(req) || req.body.quien || 'Supervisor')));
app.get('/kpi', r(async (req) => kpi({ fecha: fechaDe(req), cd: req.query.cd, turno: req.query.turno })));

// ---- conciliación
app.post('/cargas/cierre', subir.single('archivo'), r(async (req) => {
  if (!req.file) throw Object.assign(new Error('Adjunta el archivo de stock del cierre.'), { status: 400 });
  return cierreConStock({ buffer: req.file.buffer, archivo: nombreArchivo(req.file), fecha: fechaDe(req), turno: req.body.turno ? Number(req.body.turno) : null });
}));
app.get('/conciliaciones', r(async (req) => (await q('SELECT c.*, k.archivo FROM conciliaciones c JOIN cargas k ON k.id = c.carga_id WHERE c.fecha = $1 ORDER BY c.id DESC', [fechaDe(req)])).rows));
app.post('/avances/importar', subir.single('archivo'), r(async (req) => {
  if (!req.file) throw Object.assign(new Error('Adjunta el archivo del turno.'), { status: 400 });
  return importarAvances(req.file.buffer);
}));

// ---- archivos
app.get('/archivos/turno', r(async (req, res) => enviarXlsx(res, await archivoTurno({ fecha: fechaDe(req), cd: req.query.cd, turno: Number(req.query.turno) }))));
app.get('/archivos/wms', r(async (req, res) => enviarXlsx(res, await archivoWms({ fecha: fechaDe(req) }))));

// ---- slow moving
app.get('/slow/opciones', r(() => opciones()));
app.post('/slow/simular', r((req) => simularSlow(req.body || {})));
app.post('/slow/dashboard', r((req) => dashboardSlow(req.body || {})));
app.post('/slow/evolucion', r((req) => evolucionSlow(req.body || {})));
// Excel del simulador: los filtros van en la URL (JSON) para descargarlo con un enlace
app.get('/slow/excel', r(async (req, res) => { let f = {}; try { f = JSON.parse(req.query.filtros || '{}'); } catch { /* filtros inválidos: sin filtros */ } enviarXlsx(res, await archivoSlow(f)); }));
app.post('/slow/generar', r((req) => generarColaSlow(req.body?.filtros || {}, req.body?.destino)));
app.get('/slow/cola', r(() => colaSlow()));
app.post('/slow/validar', subir.single('archivo'), r(async (req) => {
  if (!req.file) throw Object.assign(new Error('Adjunta el listado (SKU y QTY).'), { status: 400 });
  return cargarListadoSlow(req.file.buffer, nombreArchivo(req.file));
}));
app.post('/slow/validar/borrar', r(() => borrarListadoSlow()));
app.post('/slow/validar/resultado', r((req) => validarListadoSlow(req.body || {})));
app.get('/slow/validar/excel', r(async (req, res) => enviarXlsx(res, await archivoListadoSlow(req.query))));
// ---- Sim_Traspaso: Base de traspasos (columna V solicitada, origen por Tienda · Tda) contra la Base de stock
app.post('/traspaso/cargar', subir.single('archivo'), r(async (req) => {
  if (!req.file) throw Object.assign(new Error('Adjunta la Base de traspasos (Base_Traspasos.xlsx).'), { status: 400 });
  return cargarTraspasos(req.file.buffer, nombreArchivo(req.file));
}));
app.post('/traspaso/borrar', r(() => borrarTraspasos()));
app.post('/traspaso/resultado', r((req) => simTraspaso(req.body || {})));
// Excel: los filtros van en la URL (JSON) para descargarlo con un enlace
app.get('/traspaso/excel', r(async (req, res) => { let f = {}; try { f = JSON.parse(req.query.filtros || '{}'); } catch { /* filtros inválidos: sin filtros */ } enviarXlsx(res, await archivoSimTraspaso(f)); }));
app.delete('/slow/cola',r((req) => vaciarColaSlow(req.query.cd, req.query.tipo === 'REU' ? 'REU' : 'SM')));

// ---- ABC / XYZ y optimización
app.get('/abcxyz', r((req) => abcXyz(req.query)));
// venta por día del SKU buscado (mismo período de picking que la clasificación)
app.get('/abcxyz/venta-dia', r((req) => ventaDiariaSku(req.query)));
app.post('/abcxyz/guardar', r((req) => guardarAbcXyz(req.body?.criterio, req.body?.metodo, req.body?.fuente, req.body?.tipo)));
app.post('/abcxyz/historia', subir.single('archivo'), r(async (req) => {
  if (!req.file) throw Object.assign(new Error('Adjunta el archivo de ventas mensuales.'), { status: 400 });
  return cargarHistoria(req.file.buffer, nombreArchivo(req.file));
}));
app.delete('/abcxyz/historia', r(() => borrarHistoria()));
app.get('/optimizacion', r((req) => optimizacion(req.query?.fecha)));
// simulación: todo el stock Logística OSR = Y que está fuera del OSR se lleva al OSR
app.post('/optimizacion/simular-y-osr', r((req) => simularTodoYOsr(req.body || {})));
app.get('/optimizacion/historia', r(() => historiaClases()));
// ---- layout (Sloting): simulación de almacenamiento en SHELVING 3
app.get('/layout/opciones', r((req) => opcionesLayout(req.query?.cd)));
app.get('/layout/maestro', r(() => infoMaestro()));
app.post('/layout/maestro', subir.single('archivo'), r(async (req) => {
  if (!req.file) throw Object.assign(new Error('Adjunta el maestro de ubicaciones.'), { status: 400 });
  return cargarMaestro(req.file.buffer, req.file.originalname);
}));
app.post('/layout/simular', r((req) => simularLayout(req.body || {})));
app.get('/layout/excel', r(async (req, res) => { let o = {}; try { o = JSON.parse(req.query.p || '{}'); } catch { /* parámetros inválidos: por defecto */ } enviarXlsx(res, await archivoLayout(o)); }));
app.post('/layout/excluidos', r((req) => guardarExcluidos(req.body?.deptos)));
// ---- Log_OSR: criterio y maestro de Logística OSR
app.get('/log-osr', r(async (req) => consultaLogOsr(req.query)));
app.get('/log-osr/excel', r(async (req, res) => enviarXlsx(res, await archivoLogOsr(req.query))));
app.put('/log-osr/params', r(async (req) => guardarParamsLog(req.body || {})));
app.put('/log-osr/politica', r(async (req) => guardarPoliticaLog(req.body?.tipo, req.body?.politica, req.body?.nota)));
app.put('/log-osr/manual', r(async (req) => ponerManualLog(String(req.body?.sku || ''), req.body?.valor, req.body?.nota)));
app.put('/log-osr/fragil', r(async (req) => guardarFragilLog(req.body || {})));
app.put('/log-osr/error', r(async (req) => ponerErrorLog(String(req.body?.sku || ''), req.body?.tipo)));
app.post('/log-osr/stock', subir.single('archivo'), r(async (req) => {
  if (!req.file) throw Object.assign(new Error('Adjunta el archivo de stock (.xlsx o .csv).'), { status: 400 });
  return cargarStockLog({ buffer: req.file.buffer, archivo: nombreArchivo(req.file), fecha: fechaDe(req) });
}));
app.post('/log-osr/ajustes', subir.single('archivo'), r(async (req) => {
  if (!req.file) throw Object.assign(new Error('Adjunta el archivo con SKU y ajuste (Y / N).'), { status: 400 });
  return importarAjustesLog({ buffer: req.file.buffer });
}));

app.post('/optimizacion/osr/simular', r((req) => simularOsr(req.body || {})));
app.get('/optimizacion/osr/ingreso/excel', r(async (req, res) => enviarXlsx(res, await archivoIngresoOsr(req.query))));
app.post('/optimizacion/osr/potencial', r((req) => potencialOsr(req.body || {})));
app.post('/optimizacion/osr/agenda', r((req) => agendaOsr(req.body || {})));
app.post('/optimizacion/osr/participacion', r((req) => subirParticipacion(req.body || {})));
app.post('/optimizacion/osr/evento', r((req) => planEvento(req.body || {})));
app.post('/optimizacion/osr/evento/venta', r((req) => ventaEvento(req.body || {})));
app.get('/optimizacion/osr/evento/excel', r(async (req, res) => enviarXlsx(res, await archivoPlanEvento(req.query))));
app.get('/stock/general', r((req) => stockGeneral(req.query || {})));
// dispersión de SKU dentro de CD1, CD2 y SHELVING 3 y lo consolidable (mismo motor de Consolidación dentro del CD)
app.get('/stock/dispersion', r((req) => dispersionInterna(req.query || {})));
app.get('/recorrido/opciones', r(() => opcionesRecorrido()));
app.get('/recorrido', r((req) => recorridoPicking(req.query || {})));
app.post('/layout/recorrido', r((req) => recorridoLayout(req.body || {})));
app.get('/stock/general/excel', r(async (req, res) => enviarXlsx(res, await archivoStockGeneral(req.query))));
app.get('/optimizacion/osr/participacion/excel', r(async (req, res) => enviarXlsx(res, await archivoSubirParticipacion(req.query))));
app.get('/optimizacion/osr/agenda/excel', r(async (req, res) => enviarXlsx(res, await archivoAgendaOsr(req.query))));
app.post('/optimizacion/osr/totes', r((req) => totesOsr(req.body || {})));
app.post('/optimizacion/osr/totes/distribucion', subir.single('archivo'), r(async (req) => {
  if (!req.file) throw Object.assign(new Error('Adjunta el archivo con la distribución de totes del OSR.'), { status: 400 });
  return cargarDistribucionOsr(req.file.buffer, nombreArchivo(req.file));
}));
app.post('/optimizacion/osr/totes/distribucion/borrar', r(() => borrarDistribucionOsr()));
app.post('/optimizacion/osr/capacidad', r((req) => capacidadOsr(req.body || {})));
app.post('/optimizacion/osr/capacidad/cargar', subir.single('archivo'), r(async (req) => {
  if (!req.file) throw Object.assign(new Error('Adjunta el archivo con la capacidad del OSR por rack line.'), { status: 400 });
  return cargarCapacidadOsr(req.file.buffer, nombreArchivo(req.file));
}));
app.post('/optimizacion/osr/capacidad/borrar', r(() => borrarCapacidadOsr()));
app.post('/optimizacion/osr/recall', r((req) => recallTotes(req.body || {})));
app.post('/optimizacion/osr/recall/cargar', subir.single('archivo'), r(async (req) => {
  if (!req.file) throw Object.assign(new Error('Adjunta el archivo de stock del OSR (KiSoft).'), { status: 400 });
  return cargarSlotsOsr(req.file.buffer, nombreArchivo(req.file), req.body?.fecha);
}));
app.post('/optimizacion/osr/recall/borrar', r((req) => borrarSlotsOsr(req.body?.fecha)));
app.get('/optimizacion/osr/recall/excel', r(async (req, res) => enviarXlsx(res, await archivoRecallTotes(req.query))));
app.get('/optimizacion/osr/totes/excel', r(async (req, res) => {
  const q2 = { ...req.query, pot: req.query.pot ? JSON.parse(req.query.pot) : {} };
  return enviarXlsx(res, await archivoTotesOsr(q2));
}));
app.get('/optimizacion/osr/potencial/excel', r(async (req, res) => enviarXlsx(res, await archivoPotencialOsr(req.query))));
app.post('/optimizacion/osr/generar', r((req) => generarIngresoOsr(req.body || {})));
app.post('/optimizacion/dispersion', r((req) => dispersionCds(req.body || {})));
app.get('/optimizacion/dispersion/excel', r(async (req, res) => enviarXlsx(res, await archivoDispersionCds(req.query))));
// slow moving del evento en el OSR (Dashboard gerencial)
app.get('/osr/evento-slow', r(async (req) => { const { lista, proyectados, ...x } = await slowEventoOsr(req.query); return x; }));
// reporte gerencial del evento (submenú del Dashboard gerencial): ingreso vs proyección, slow moving, quebrados a otro CD,
// riesgo de quiebre y más vendidos, por depto y SKU
app.get('/osr/evento-reporte', r((req) => reporteEventoOsr(req.query)));
app.get('/osr/evento-reporte/excel', r(async (req, res) => enviarXlsx(res, await archivoReporteEvento(req.query))));
// proyección de la participación del OSR en el evento vs lo real (Dashboard gerencial)
app.get('/osr/evento-proyeccion/comparativo', r((req) => comparativoProyeccionOsr(req.query)));
app.post('/optimizacion/consolidacion/simular', r((req) => consolidacionCds(req.body || {})));
app.get('/optimizacion/consolidacion/excel', r(async (req, res) => enviarXlsx(res, await archivoConsolidacionCds(req.query))));
app.post('/optimizacion/interna/simular', r((req) => consolidacionInterna(req.body || {})));
app.get('/optimizacion/interna/excel', r(async (req, res) => enviarXlsx(res, await archivoConsolidacionInterna(req.query))));
app.post('/optimizacion/abastecimiento/proyeccion', subir.single('archivo'), r(async (req) => {
  if (!req.file) throw Object.assign(new Error('Adjunta el archivo con la proyección del evento (Pro_Evt).'), { status: 400 });
  return cargarProyeccion(req.file.buffer, nombreArchivo(req.file), req.body?.evento, req.body?.anterior === '1');
}));
app.post('/optimizacion/abastecimiento/proyeccion/borrar', r(() => borrarProyeccion()));
app.post('/optimizacion/abastecimiento/proyeccion/versiones', r((req) => versionesProyeccion(req.body || {})));
app.post('/optimizacion/abastecimiento/proyeccion/activar', r((req) => activarVersionProyeccion(req.body?.id)));
app.post('/optimizacion/abastecimiento/simular', r((req) => simularAbastecimiento(req.body || {})));
app.post('/optimizacion/abastecimiento/totes', r((req) => sugeridoTotes(req.body || {})));
app.get('/optimizacion/abastecimiento/excel', r(async (req, res) => enviarXlsx(res, await archivoAbastecimiento({ ...req.query, incluirNoAptos: req.query.incluirNoAptos === '1' }))));
app.post('/participacion/venta', subir.single('archivo'), r(async (req) => {
  if (!req.file) throw Object.assign(new Error('Adjunta el archivo de venta.'), { status: 400 });
  return cargarVentaCd(req.file.buffer, nombreArchivo(req.file));
}));
app.post('/participacion/venta/borrar', r(() => borrarVentaCd()));
// Picking por CD desde SQL Server (tabla Reports.dbo.REPORTE_PKT_PICKING): estado, encender/apagar y leer ahora
app.get('/participacion/venta/sql', r(() => estadoVentaSql()));
app.post('/participacion/venta/sql', r((req) => configurarVentaSql({ activo: req.body?.activo, cadaMin: req.body?.cadaMin }, usuarioDe(req))));
app.post('/participacion/venta/sql/actualizar', r(() => actualizarVentaSql()));
app.post('/participacion/simular', r((req) => participacion(req.body || {})));
app.post('/participacion/sugerencia', r((req) => sugerenciaOsr(req.body || {})));
app.post('/participacion/ingreso-y', r((req) => ingresoOsrY(req.body || {})));
// Ingreso OSR «Y» → Camino al 85 %: brecha, SKU mínimos, espacio y días a la meta según la capacidad de ingreso y recall
app.post('/participacion/camino-osr', r((req) => caminoOsr(req.body || {})));
app.post('/participacion/camino-osr/categorias', r((req) => caminoCategorias(req.body || {})));
app.get('/participacion/ingreso-y/excel', r(async (req, res) => enviarXlsx(res, await archivoIngresoOsrY({ ...req.query, soloOsr: req.query.soloOsr === '1' }))));
app.post('/participacion/picking', r((req) => pickingOsr(req.body || {})));
app.get('/osr/historia', r((req) => historiaOsr(req.query || {})));
// totes vacíos del OSR (foto diaria de KiSoft): evolución en Sloting, Evolución OSR
app.post('/osr/vacios/cargar', subir.single('archivo'), r(async (req) => {
  if (!req.file) throw Object.assign(new Error('Adjunta el archivo de totes vacíos del OSR.'), { status: 400 });
  return cargarVaciosOsr(req.file.buffer, nombreArchivo(req.file), req.body?.fecha);
}));
app.post('/osr/vacios/borrar', r((req) => borrarVaciosOsr(req.body?.fecha)));
app.get('/osr/vacios', r((req) => vaciosOsr(req.query || {})));
app.get('/osr/vacios/excel', r(async (req, res) => enviarXlsx(res, await archivoVaciosOsr(req.query))));
app.get('/participacion/excel', r(async (req, res) => enviarXlsx(res, await archivoParticipacion({ ...req.query, soloOsr: req.query.soloOsr === '1' }))));
app.get('/optimizacion/eventos/config', r(() => configEventos()));
app.post('/optimizacion/eventos/config', r((req) => guardarConfigEventos(req.body || {})));
app.post('/optimizacion/eventos/config/restablecer', r(() => restablecerConfigEventos()));
app.get('/optimizacion/eventos/deptos', r(() => deptosEventos()));
app.get('/optimizacion/eventos/todos', r(() => simularTodo()));
app.post('/optimizacion/eventos/simular', r((req) => simularEvento(req.body || {})));
app.get('/optimizacion/eventos/excel', r(async (req, res) => enviarXlsx(res, await archivoEvento(req.query))));
app.get('/optimizacion/eventos/todos/excel', r(async (req, res) => enviarXlsx(res, await archivoTodo())));
app.post('/optimizacion/reasignar', r((req) => generarReasignacion(req.body?.tipo === 'traer' ? 'traer' : 'liberar', req.body?.limite)));

// ---- configuración
app.get('/config/cds', r(async () => (await q('SELECT * FROM cd_config ORDER BY cd')).rows));
app.put('/config/cds/:cd', r(async (req) => {
  const b = req.body;
  const { rows } = await q(`INSERT INTO cd_config (cd, activo, rec_inv, op_cons, sup_t1, sup_t2, sup_t3, stock_unitario, turno_su, op_su, prefijo, turno_sm)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT (cd) DO UPDATE SET activo=$2, rec_inv=$3, op_cons=$4, sup_t1=$5, sup_t2=$6, sup_t3=$7,
    stock_unitario=$8, turno_su=$9, op_su=$10, prefijo=$11, turno_sm=$12 RETURNING *`,
  [up(req.params.cd), !!b.activo, Number(b.rec_inv) || 1, Number(b.op_cons) || 1, b.sup_t1 || '', b.sup_t2 || '', b.sup_t3 || '', !!b.stock_unitario,
    Number(b.turno_su) || 1, Math.min(2, Number(b.op_su) || 2), b.prefijo || 'OP', Number(b.turno_sm) || 1]);
  return rows[0];
}));
app.get('/config/parametros', r(async () => ({ valores: await leerParametros(), definiciones: DEFAULTS })));
app.put('/config/parametros', r(async (req) => guardarParametros(req.body || {})));
app.get('/config/reservadas', r(async () => (await q('SELECT * FROM ubic_reservadas ORDER BY grupo, ubicacion')).rows));
app.post('/config/reservadas', subir.single('archivo'), r(async (req) => {
  if (!req.file) throw Object.assign(new Error('Adjunta el archivo con las ubicaciones reservadas.'), { status: 400 });
  const lista = leerReservadas(req.file.buffer);
  if (!lista.length) throw Object.assign(new Error('No encontré ubicaciones en la columna A.'), { status: 400 });
  await q('DELETE FROM ubic_reservadas');
  for (const x of lista) await q('INSERT INTO ubic_reservadas (ubicacion, grupo, max) VALUES ($1,$2,$3)', [x.ubicacion, x.grupo, x.max]);
  return { cargadas: lista.length };
}));
// Personal por turno y rotación (Administración, Configuración)
app.get('/config/personal', r(() => personal()));
app.post('/config/empresas', r((req) => guardarEmpresa(null, req.body || {})));
app.put('/config/empresas/:id', r((req) => guardarEmpresa(+req.params.id, req.body || {})));
app.post('/config/personal', r((req) => guardarPersona(null, req.body || {})));
app.put('/config/personal/:id', r((req) => guardarPersona(+req.params.id, req.body || {})));
app.delete('/config/personal/:id', r((req) => bajaPersona(+req.params.id)));
app.post('/config/rotacion-validar', r((req) => validarRotacion(req.body || {})));
app.put('/config/rotacion/:grupo', r((req) => guardarRotacion(req.params.grupo, req.body || {})));
app.put('/config/rotacion-empresa/:id', r((req) => guardarRotacionEmpresa(+req.params.id, req.body || {})));
app.get('/config/ciclo', r(async () => (await q('SELECT cd, count(*)::int AS zonas, max(fecha) AS ultima FROM avance_inventario GROUP BY cd ORDER BY cd')).rows));
app.delete('/config/ciclo/:cd', r(async (req) => ({ eliminadas: (await q('DELETE FROM avance_inventario WHERE cd = $1', [req.params.cd])).rowCount })));

export default app;
