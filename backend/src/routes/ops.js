// Centro de control: foto en vivo, control por hora, cierres y cargas de extracciones.
import { Router } from 'express';
import multer from 'multer';
import { q } from '../db.js';
import { cat } from '../lib/catalogos.js';
import { fechaOperativa, turnoActual, ultimoTurno, turnosRecientes, turnosDelDia, instancia } from '../lib/turnos.js';
import { snapshot } from '../services/snapshot.js';
import { controlPorHora, porOperacion } from '../services/control.js';
import * as cierre from '../services/cierre.js';
import { filasAsistencia, CATEGORIAS } from '../services/continuidad.js';
import { importarPedidos } from '../import/pedidos.js';
import { estadoPedidosSql, configurarPedidosSql, actualizarPedidosSql } from '../import/pedidosSql.js';
import { estadoPendienteSql, configurarPendienteSql, actualizarPendienteSql } from '../import/pendienteSql.js';
import { estadoAlmacenadoSql, configurarAlmacenadoSql, actualizarAlmacenadoSql } from '../import/almacenadoSql.js';
import { estadoTraspasosSql, configurarTraspasosSql, actualizarTraspasosSql } from '../import/traspasosSql.js';
import { dashboardTraspasos, asignacionSinCd } from '../services/traspasos.js';
import { historicoTraspasos } from '../services/traspasosHist.js';
import { importarRecepcion } from '../import/recepcion.js';
import { importarAlmacenamiento } from '../import/almacenamiento.js';
import { importarOlas } from '../import/olas.js';
import { importarAlmacenado } from '../import/almacenado.js';
import { importarAgenda } from '../import/agenda.js';
import { agenda, variacionAgenda, cumplimientoAgenda, versionesAgenda } from '../services/agenda.js';
import { analisisAlmacenado } from '../services/almacenado.js';
import { analisisPendiente, archivoPendiente } from '../services/pendiente.js';
import { trackingAlmacenar, fichaTracking, archivoTracking } from '../services/trackingAlmacenar.js';
import { controlAlmacenamiento, detalleControl, archivoControl, historiaControl } from '../services/controlAlmacenamiento.js';
import { importarMerma, estadoMerma, configurarMerma, actualizarMerma } from '../import/merma.js';
import { dashboardGerencial } from '../services/dashboardGerencial.js';
import { estadoActualizaciones, configurarActualizacion, actualizarAhora, actualizarTodas, estadoTodas } from '../services/actualizaciones.js';
import { ctlPendientes } from '../services/ctl.js';
import { avanceAlmacenamiento, avanceOperaciones, guardarMetaAlm } from '../services/avanceAlmacenamiento.js';
import { avancePendiente, archivoAvancePendiente } from '../services/avancePendiente.js';
import { estadoRobots, ejecutarRobot, detenerRobot, configurarRobot, esRobot } from '../services/robots.js';
import { guardarCredencial, borrarCredencial } from '../services/credencialesRobot.js';
import { plantilla } from '../import/plantillas.js';
import { modelo } from '../import/modelos.js';
import { ah, bad, fecha, turno, texto, usuarioDe } from './util.js';
import { opcionesEmpaque, simularEmpaque } from '../services/empaqueActive.js';

const r = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 60 * 1024 * 1024 } });

// Catálogos y contexto de turnos para el frontend
r.get('/meta', ah(async (req, res) => {
  const c = await cat(), ahora = Date.now();
  const recientes = turnosRecientes(ahora, c, 9).map(i => ({ fecha: i.fecha, turno: i.turno, start: i.start, end: i.end }));
  const act = turnoActual(ahora, c), ult = ultimoTurno(ahora, c);
  res.json({
    ahora, fechaOperativa: fechaOperativa(ahora, c),
    turnoActual: act && { fecha: act.fecha, turno: act.turno, start: act.start, end: act.end },
    ultimoTurno: ult && { fecha: ult.fecha, turno: ult.turno, start: ult.start, end: ult.end },
    recientes, turnos: c.turnos, calendario: c.calendario, etapas: c.etapas, metas: c.metas,
    causas: c.causas.filter(x => x.activo), causasDesvio: cierre.CAUSAS_DESVIO, parametros: c.p, filasAsistencia: filasAsistencia(), categorias: CATEGORIAS
  });
}));

r.get('/ops/snapshot', ah(async (req, res) => { res.set('Cache-Control', 'no-store').json(await snapshot()); }));

r.get('/control', ah(async (req, res) => {
  const f = fecha(req.query.fecha), t = await turno(req.query.turno, { dia: true });
  res.json(await controlPorHora(f, t, undefined, { pendiente: true }));
}));
r.get('/control/operaciones', ah(async (req, res) => {
  const f = fecha(req.query.fecha), t = await turno(req.query.turno, { dia: true });
  const area = texto(req.query.area, 80); if (!area) throw bad('Falta area');
  res.json(await porOperacion(f, t, area, req.query.hora ? Number(req.query.hora) : null));
}));

// Turnos de un día con su programación (para selectores de fecha)
r.get('/turnos/dia', ah(async (req, res) => {
  const c = await cat(), f = fecha(req.query.fecha);
  res.json(turnosDelDia(f, c).map(t => { const i = instancia(f, t, c); return { fecha: f, turno: t, start: i.start, end: i.end }; }));
}));

// ---------- Recepción: lo almacenado ----------
r.get('/recepcion/almacenado', ah(async (req, res) => {
  const f = k => req.query[k] ? fecha(req.query[k], k) : null;
  res.json(await analisisAlmacenado({ desde: f('desde'), hasta: f('hasta'), cd: texto(req.query.cd, 60), turno: texto(req.query.turno, 20), operacion: texto(req.query.operacion, 80) }));
}));

// Almacenamiento: lo pendiente por almacenar (f = filtros en JSON: { zona: [...], cd: [...] })
r.get('/almacenamiento/pendiente', ah(async (req, res) => {
  let f = {};
  try { f = req.query.f ? JSON.parse(String(req.query.f)) : {}; } catch { throw bad('Filtros inválidos.'); }
  res.json(await analisisPendiente(f && typeof f === 'object' ? f : {}));
}));
// Excel de los iLPN sin almacenar con los mismos filtros (todos los que cumplen, del más antiguo al más nuevo)
r.get('/almacenamiento/pendiente/excel', ah(async (req, res) => {
  let f = {};
  try { f = req.query.f ? JSON.parse(String(req.query.f)) : {}; } catch { throw bad('Filtros inválidos.'); }
  const { buffer, nombre } = await archivoPendiente(f && typeof f === 'object' ? f : {});
  res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    .set('Content-Disposition', `attachment; filename="${nombre}"`).send(Buffer.from(buffer));
}));
// Control de cierre de lo recibido (iLPN y ASN), alertas y foto actual: rango por fecha de recepción (desde, hasta)
const FECHA_RE = /^\d{4}-\d{2}-\d{2}$/;
// f: filtros en JSON, iguales a Análisis detallado ({ zona: [...], responsable: [...] })
const rangoControl = (qq) => {
  let f = {};
  try { f = qq.f ? JSON.parse(String(qq.f)) : {}; } catch { throw bad('Filtros inválidos.'); }
  return { desde: FECHA_RE.test(qq.desde || '') ? qq.desde : null, hasta: FECHA_RE.test(qq.hasta || '') ? qq.hasta : null, f: f && typeof f === 'object' ? f : {} };
};
r.get('/almacenamiento/control', ah(async (req, res) => { res.json(await controlAlmacenamiento(rangoControl(req.query))); }));
r.get('/almacenamiento/control/detalle', ah(async (req, res) => { res.json(await detalleControl({ ...rangoControl(req.query), q: texto(req.query.q, 60) })); }));
r.get('/almacenamiento/control/historia', ah(async (req, res) => { res.json(await historiaControl(texto(req.query.q, 60))); }));
r.get('/almacenamiento/control/excel', ah(async (req, res) => {
  const { buffer, nombre } = await archivoControl({ ...rangoControl(req.query), alTipo: texto(req.query.alTipo, 300), alResp: texto(req.query.alResp, 2000), alZona: texto(req.query.alZona, 1000), asnEst: texto(req.query.asnEst, 200) });
  res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    .set('Content-Disposition', `attachment; filename="${nombre}"`).send(Buffer.from(buffer));
}));
// Tracking de lo pendiente: causa de cada iLPN con sus movimientos en Active (y los de su pallet PINT)
const filtrosTracking = (qq) => ({ causa: texto(qq.causa, 30), zona: texto(qq.zona, 600), origen: texto(qq.origen, 300), cdOrigen: texto(qq.cdOrigen, 300), empresa: texto(qq.empresa, 300), merma: texto(qq.merma, 60), pedido: texto(qq.pedido, 20), buscar: texto(qq.buscar, 60),
  desde: /^\d{4}-\d{2}-\d{2}$/.test(qq.desde || '') ? qq.desde : null, hasta: /^\d{4}-\d{2}-\d{2}$/.test(qq.hasta || '') ? qq.hasta : null });
// Base de merma: carga manual, estado, ruta con lectura automática y lectura inmediata
r.get('/merma/estado', ah(async (req, res) => { res.json(await estadoMerma()); }));
r.post('/merma/cargar', upload.single('archivo'), ah(async (req, res) => {
  if (!req.file) throw bad('Adjunta el archivo en el campo "archivo".');
  res.status(201).json(await importarMerma(req.file.buffer, Buffer.from(req.file.originalname, 'latin1').toString('utf8'), { usuario: usuarioDe(req) }));
}));
r.post('/merma/config', ah(async (req, res) => { const b = req.body || {}; res.json(await configurarMerma({ ruta: b.ruta, activo: b.activo, cadaMin: b.cadaMin }, usuarioDe(req))); }));
r.post('/merma/actualizar', ah(async (req, res) => { res.json(await actualizarMerma({ forzar: true, usuario: usuarioDe(req) })); }));
r.get('/almacenamiento/tracking',ah(async (req, res) => { res.json(await trackingAlmacenar(filtrosTracking(req.query))); }));
r.get('/almacenamiento/tracking/ficha', ah(async (req, res) => { res.json(await fichaTracking(texto(req.query.q, 60))); }));
r.get('/almacenamiento/tracking/excel', ah(async (req, res) => {
  const { buffer, nombre } = await archivoTracking(filtrosTracking(req.query));
  res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    .set('Content-Disposition', `attachment; filename="${nombre}"`).send(Buffer.from(buffer));
}));

// ---------- CTL pendientes (tabla 100.dbo.CTL_PENDIENTES_TODES, en vivo con 5 min de caché; fresco=1 la vuelve a leer) ----------
// Almacenamiento · Avance por hora (como Control por hora, por CD)
r.get('/almacenamiento/avance-hora', ah(async (req, res) => {
  const f = fecha(req.query.fecha), t = await turno(req.query.turno, { dia: true });
  res.json(await avanceAlmacenamiento(f, t));
}));
// Avance por hora · Por almacenar (f = filtros en JSON: { zona, origen, responsable, cdDesde })
const filtrosPend = (qq) => { try { const f = qq.f ? JSON.parse(String(qq.f)) : {}; return f && typeof f === 'object' ? f : {}; } catch { throw bad('Filtros inválidos.'); } };
r.get('/almacenamiento/avance-pendiente', ah(async (req, res) => {
  const f = fecha(req.query.fecha), t = await turno(req.query.turno, { dia: true });
  res.json(await avancePendiente(f, t, filtrosPend(req.query)));
}));
r.get('/almacenamiento/avance-pendiente/excel', ah(async (req, res) => {
  const f = fecha(req.query.fecha), t = await turno(req.query.turno, { dia: true });
  const { buffer, nombre } = await archivoAvancePendiente(f, t, filtrosPend(req.query));
  res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').set('Content-Disposition', `attachment; filename="${nombre}"`).send(Buffer.from(buffer));
}));
r.get('/almacenamiento/avance-hora/operaciones', ah(async (req, res) => {
  const f = fecha(req.query.fecha), t = await turno(req.query.turno, { dia: true });
  const cd = texto(req.query.cd, 60); if (!cd) throw bad('Falta cd');
  res.json(await avanceOperaciones(f, t, cd, req.query.hora ? Number(req.query.hora) : null));
}));
r.put('/almacenamiento/metas', ah(async (req, res) => {
  const t = await turno(req.body?.turno);
  res.json(await guardarMetaAlm(texto(req.body?.cd, 60), t, req.body?.valor));
}));
r.get('/ctl', ah(async (req, res) => { res.json(await ctlPendientes({ fresco: req.query.fresco === '1' })); }));

// ---------- Actualizaciones automáticas (Administración) ----------
r.get('/actualizaciones', ah(async (req, res) => { res.json(await estadoActualizaciones()); }));
// Administración · Robots (robot de Active): estado, ejecutar, detener y horario automático
const quienDe = (req) => (req.usuario ? { id: req.usuario.id, nombre: req.usuario.nombre } : null);
r.get('/robots', ah(async (req, res) => { res.json(await estadoRobots(quienDe(req))); }));
r.post('/robots/:k/ejecutar', ah(async (req, res) => { res.json(await ejecutarRobot(req.params.k, { modo: req.body?.modo, desde: req.body?.desde, hasta: req.body?.hasta }, quienDe(req))); }));
r.post('/robots/:k/detener', ah(async (req, res) => { res.json(detenerRobot(req.params.k, usuarioDe(req))); }));
r.post('/robots/:k/config', ah(async (req, res) => { res.json(await configurarRobot(req.params.k, req.body || {}, quienDe(req))); }));
// credencial propia (cifrada, de uso exclusivo): se guarda o se borra; la clave nunca se devuelve
r.put('/robots/:k/credencial', ah(async (req, res) => { if (!esRobot(req.params.k)) throw bad('Robot desconocido.'); res.json(await guardarCredencial(req.usuario?.id, req.params.k, { login: req.body?.login, clave: req.body?.clave })); }));
r.delete('/robots/:k/credencial', ah(async (req, res) => { if (!esRobot(req.params.k)) throw bad('Robot desconocido.'); res.json(await borrarCredencial(req.usuario?.id, req.params.k)); }));
// leer todas las bases de una vez (va antes de /actualizaciones/:k)
r.get('/actualizaciones/todas', ah(async (req, res) => { res.json(estadoTodas()); }));
r.post('/actualizaciones/todas', ah(async (req, res) => { res.json(await actualizarTodas(usuarioDe(req))); }));
r.post('/actualizaciones/:k', ah(async (req, res) => { res.json(await configurarActualizacion(req.params.k, { activo: req.body?.activo, cadaMin: req.body?.cadaMin }, usuarioDe(req))); }));
r.post('/actualizaciones/:k/actualizar', ah(async (req, res) => { res.json(await actualizarAhora(req.params.k, usuarioDe(req))); }));

// ---------- Dashboard gerencial ----------
r.get('/gerencial', ah(async (req, res) => {
  const f = k => req.query[k] ? fecha(req.query[k], k) : null;
  res.json(await dashboardGerencial({ desde: f('desde'), hasta: f('hasta'), fresco: req.query.fresco === '1' }));
}));

// ---------- Cierre de turno ----------
r.get('/cierres', ah(async (req, res) => { res.json(await cierre.comparativoDia(fecha(req.query.fecha))); }));
r.get('/cierres/recientes', ah(async (req, res) => { res.json(await cierre.recientes(Math.min(21, +req.query.n || 7))); }));
r.get('/cierres/:fecha/:turno', ah(async (req, res) => {
  res.json(await cierre.informe(fecha(req.params.fecha), await turno(req.params.turno)));
}));
r.put('/cierres/:fecha/:turno/causas', ah(async (req, res) => {
  const f = fecha(req.params.fecha), t = await turno(req.params.turno);
  if (!Array.isArray(req.body)) throw bad('Se espera una lista de causas.');
  await cierre.guardarCausas(f, t, req.body.map(d => ({ area: texto(d.area, 80), hora: d.hora, causa_id: d.causa_id ? +d.causa_id : null,
    minutos: d.minutos, comentario: texto(d.comentario, 500), brecha: d.brecha })));
  res.json(await cierre.informe(f, t));
}));
r.put('/cierres/:fecha/:turno/jefe', ah(async (req, res) => {
  const f = fecha(req.params.fecha), t = await turno(req.params.turno);
  await cierre.guardarJefe(f, t, texto(req.body.jefe, 120));
  res.json(await cierre.informe(f, t));
}));
r.post('/cierres/:fecha/:turno/cerrar', ah(async (req, res) => {
  res.json(await cierre.cerrar(fecha(req.params.fecha), await turno(req.params.turno), { usuario: usuarioDe(req) }));
}));
r.post('/cierres/:fecha/:turno/reabrir', ah(async (req, res) => {
  res.json(await cierre.reabrir(fecha(req.params.fecha), await turno(req.params.turno)));
}));
// Pareto histórico de causas (para análisis por turno y jefe)
r.get('/cierres/pareto', ah(async (req, res) => {
  const desde = fecha(req.query.desde, 'desde'), hasta = fecha(req.query.hasta, 'hasta');
  const { rows } = await q(`SELECT d.turno_id AS turno, COALESCE(c.nombre, 'Sin causa') AS causa, COALESCE(ct.jefe, '') AS jefe,
      SUM(d.brecha) AS brecha, SUM(d.minutos) AS minutos, COUNT(*) AS desvios
    FROM desvio_causas d LEFT JOIN causas c ON c.id = d.causa_id
    LEFT JOIN cierres_turno ct ON ct.fecha = d.fecha AND ct.turno_id = d.turno_id
    WHERE d.fecha BETWEEN $1 AND $2 GROUP BY 1, 2, 3 ORDER BY 4 DESC`, [desde, hasta]);
  res.json(rows);
}));

// ---------- Flujo de pedidos desde SQL Server (vista CCT_LITE_A): estado, encender/apagar con su intervalo y leer ahora ----------
r.get('/pedidos/sql', ah(async (req, res) => { res.json(await estadoPedidosSql()); }));
r.post('/pedidos/sql', ah(async (req, res) => { res.json(await configurarPedidosSql({ activo: req.body?.activo, cadaMin: req.body?.cadaMin }, usuarioDe(req))); }));
r.post('/pedidos/sql/actualizar', ah(async (req, res) => { res.json(await actualizarPedidosSql(usuarioDe(req))); }));
// Por almacenar desde SQL Server (vista Antiguedad, iLPN de 2026 en adelante)
r.get('/pendiente/sql', ah(async (req, res) => { res.json(await estadoPendienteSql()); }));
r.post('/pendiente/sql', ah(async (req, res) => { res.json(await configurarPendienteSql({ activo: req.body?.activo, cadaMin: req.body?.cadaMin }, usuarioDe(req))); }));
r.post('/pendiente/sql/actualizar', ah(async (req, res) => { res.json(await actualizarPendienteSql(usuarioDe(req))); }));
// Almacenado desde SQL Server (tabla Reports.dbo.ALMACENADOS, la del archivo ALM_)
r.get('/almacenado/sql', ah(async (req, res) => { res.json(await estadoAlmacenadoSql()); }));
r.post('/almacenado/sql', ah(async (req, res) => { res.json(await configurarAlmacenadoSql({ activo: req.body?.activo, cadaMin: req.body?.cadaMin }, usuarioDe(req))); }));
r.post('/almacenado/sql/actualizar', ah(async (req, res) => { res.json(await actualizarAlmacenadoSql(usuarioDe(req))); }));

// ---------- Traspasos a tiendas (foto de TRASPASOS_100 desde SQL Server) ----------
r.get('/traspasos', ah(async (req, res) => { res.json(await dashboardTraspasos(req.query || {})); }));
r.get('/traspasos/asignacion', ah(async (req, res) => { res.json(await asignacionSinCd(req.query || {})); }));
r.get('/traspasos/historico', ah(async (req, res) => { res.json(await historicoTraspasos(req.query || {})); }));
r.get('/traspasos/sql', ah(async (req, res) => { res.json(await estadoTraspasosSql()); }));
r.post('/traspasos/sql', ah(async (req, res) => { res.json(await configurarTraspasosSql({ activo: req.body?.activo, cadaMin: req.body?.cadaMin }, usuarioDe(req))); }));
r.post('/traspasos/sql/actualizar', ah(async (req, res) => { res.json(await actualizarTraspasosSql()); }));

// ---------- Cargas de extracciones ----------
const IMPORT = { pedidos: importarPedidos, recepcion: importarRecepcion, almacenamiento: importarAlmacenamiento, olas: importarOlas, almacenado: importarAlmacenado, agenda: importarAgenda };

// ---------- Agendamiento de recepción (cada carga es una versión) ----------
r.get('/agenda', ah(async (req, res) => { res.json(await agenda(req.query)); }));
r.get('/agenda/versiones', ah(async (req, res) => { res.json(await versionesAgenda()); }));
r.get('/agenda/variacion', ah(async (req, res) => { res.json(await variacionAgenda(req.query)); }));
r.get('/agenda/cumplimiento', ah(async (req, res) => { res.json(await cumplimientoAgenda(req.query)); }));
r.get('/cargas', ah(async (req, res) => {
  const { rows } = await q('SELECT * FROM cargas ORDER BY id DESC LIMIT 60');
  res.json(rows);
}));
r.get('/cargas/plantilla/:tipo', ah(async (req, res) => {
  const buf = await plantilla(req.params.tipo);
  res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    .set('Content-Disposition', `attachment; filename="plantilla-${req.params.tipo}.xlsx"`).send(Buffer.from(buf));
}));
r.get('/cargas/modelo/:tipo', ah(async (req, res) => {
  const m = await modelo(req.params.tipo);
  res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    .set('Content-Disposition', `attachment; filename="${m.nombre}"`).send(m.buffer);
}));
r.post('/cargas/:tipo', upload.single('archivo'), ah(async (req, res) => {
  const fn = IMPORT[req.params.tipo];
  if (!fn) throw bad('Tipo de carga desconocido.', 404);
  if (!req.file) throw bad('Adjunta el archivo en el campo "archivo".');
  const nombre = Buffer.from(req.file.originalname, 'latin1').toString('utf8');
  res.status(201).json(await fn(req.file.buffer, nombre, { usuario: usuarioDe(req) }));
}));
r.delete('/cargas/:id', ah(async (req, res) => {
  const carga = (await q('SELECT * FROM cargas WHERE id = $1', [+req.params.id])).rows[0];
  if (!carga) throw bad('Carga no encontrada.', 404);
  if (carga.tipo === 'pedidos') {
    const ult = (await q(`SELECT id FROM cargas WHERE tipo = 'pedidos' ORDER BY corte DESC LIMIT 1`)).rows[0];
    if (ult.id !== carga.id) throw bad('Solo se puede eliminar la última extracción de pedidos: las siguientes se calcularon comparando contra esta.', 409);
  }
  await q('DELETE FROM cargas WHERE id = $1', [carga.id]);
  res.json({ ok: true });
}));

// Simulador de empaque (Seguimiento de la actividad del almacén de Active)
r.get('/empaque/opciones', ah(async (req, res) => { res.json(await opcionesEmpaque()); }));
r.get('/empaque', ah(async (req, res) => { res.json(await simularEmpaque(req.query || {})); }));

export default r;
