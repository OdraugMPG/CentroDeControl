// Auditoría: reclamos de clientes por falta de SKU (carga del archivo, consulta con cruces y Excel) y seguimiento de la
// actividad del almacén de Active (CSV original) con la trazabilidad de los cartones reclamados.
import { Router } from 'express';
import multer from 'multer';
import { ah, bad, usuarioDe } from './util.js';
import { importarReclamos, reclamos, archivoReclamos, trazabilidadReclamos } from '../services/auditoria.js';
import { importarActividad, importarCarpeta, resumenCarga, estadoActividad, estadoAuto, configurarAuto, trazaCartones } from '../services/actividadActive.js';
import { diagnosticoReclamos, archivoDiagnostico, reconstruirResumen, estadoResumen } from '../services/diagnosticoReclamos.js';

import { alertasMerma, archivoAlertasMerma } from '../services/alertasMerma.js';
import { alertas, concentracion, cancelaciones, porEmpresa, archivoAlertas, reconstruirAlertas, estadoAlertas } from '../services/alertasProceso.js';

import { reporteGerencial } from '../services/reporteGerencial.js';

import { importarCobros, cobros, archivoCobros, vista360, panorama } from '../services/cobros.js';
import { importarUsuarios, conEmpresas } from '../services/usuariosEmpresa.js';

const r = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 60 * 1024 * 1024, files: 500 } });
const nombre = (f) => Buffer.from(f.originalname, 'latin1').toString('utf8');

r.get('/reclamos', ah(async (req, res) => { res.json(await reclamos(req.query)); }));
r.get('/reclamos/trazabilidad', ah(async (req, res) => { res.json(await conEmpresas(await trazabilidadReclamos(req.query))); }));
r.get('/reclamos/excel', ah(async (req, res) => {
  const { buffer, nombre: n } = await archivoReclamos(req.query);
  res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    .set('Content-Disposition', `attachment; filename="${n}"`).send(Buffer.from(buffer));
}));
// causas: diagnóstico por SKU reclamado (orden completa en Active) y patrones contra todos los cartones
r.get('/reclamos/diagnostico', ah(async (req, res) => { res.json(await conEmpresas(await diagnosticoReclamos(req.query))); }));
r.get('/reclamos/diagnostico/excel', ah(async (req, res) => {
  const { buffer, nombre: n } = await archivoDiagnostico(req.query);
  res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    .set('Content-Disposition', `attachment; filename="${n}"`).send(Buffer.from(buffer));
}));
r.post('/reclamos/cargar', upload.single('archivo'), ah(async (req, res) => {
  if (!req.file) throw bad('Adjunta el archivo en el campo "archivo".');
  res.status(201).json(await importarReclamos(req.file.buffer, nombre(req.file), { usuario: usuarioDe(req) }));
}));

// ---------- Alertas tempranas: desviaciones del proceso antes de que llegue el reclamo ----------
r.get('/alertas', ah(async (req, res) => { res.json(await conEmpresas(await alertas(req.query))); }));
// alertas tempranas cruzadas con la base de merma (vínculo por SKU + ubicación del pick + fecha)
r.get('/alertas/merma', ah(async (req, res) => { res.json(await conEmpresas(await alertasMerma(req.query))); }));
r.get('/alertas/merma/excel', ah(async (req, res) => {
  const { buffer, nombre: n } = await archivoAlertasMerma(req.query);
  res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    .set('Content-Disposition', `attachment; filename="${n}"`).send(Buffer.from(buffer));
}));
r.get('/alertas/concentracion', ah(async (req, res) => { res.json(await conEmpresas(await concentracion(req.query))); }));
r.get('/alertas/empresas', ah(async (req, res) => { res.json(await porEmpresa(req.query)); }));
r.get('/alertas/cancelaciones', ah(async (req, res) => { res.json(await conEmpresas(await cancelaciones(req.query))); }));
// reporte gerencial: resumen, dashboards con gráficos, tablas dinámicas y las bases de reclamos y auditoría
r.get('/alertas/reporte', ah(async (req, res) => {
  const { buffer, nombre: n } = await reporteGerencial(req.query);
  res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    .set('Content-Disposition', `attachment; filename="${n}"`).send(Buffer.from(buffer));
}));
r.get('/alertas/excel', ah(async (req, res) => {
  const { buffer, nombre: n } = await archivoAlertas(req.query);
  res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    .set('Content-Disposition', `attachment; filename="${n}"`).send(Buffer.from(buffer));
}));
r.post('/alertas/actualizar', ah(async (req, res) => {
  reconstruirAlertas().catch((e) => console.error('alertas del proceso:', e.message));
  res.status(202).json({ ...(await estadoAlertas()), construyendo: true });
}));

// ---------- Cobros a agencias (acta de cobro) y Vista 360 ----------
r.get('/cobros', ah(async (req, res) => { res.json(await cobros(req.query)); }));
r.get('/cobros/panorama', ah(async (req, res) => { res.json(await panorama()); }));
r.get('/cobros/360', ah(async (req, res) => { res.json(await conEmpresas(await vista360(req.query?.q))); }));
r.get('/cobros/excel', ah(async (req, res) => {
  const { buffer, nombre: n } = await archivoCobros(req.query);
  res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    .set('Content-Disposition', `attachment; filename="${n}"`).send(Buffer.from(buffer));
}));
// ---------- Usuarios de la operación y su empresa ----------
r.post('/usuarios-empresa/cargar', upload.single('archivo'), ah(async (req, res) => {
  if (!req.file) throw bad('Adjunta el archivo en el campo "archivo".');
  res.status(201).json(await importarUsuarios(req.file.buffer, nombre(req.file), { usuario: usuarioDe(req) }));
}));

r.post('/cobros/cargar', upload.single('archivo'), ah(async (req, res) => {
  if (!req.file) throw bad('Adjunta el archivo en el campo "archivo".');
  res.status(201).json(await importarCobros(req.file.buffer, nombre(req.file), { usuario: usuarioDe(req) }));
}));

// ---------- Seguimiento de la actividad del almacén (Active) ----------
r.get('/actividad', ah(async (req, res) => { res.json(await estadoActividad()); }));
// trazabilidad de uno o varios cartones u órdenes de Active, sin necesidad de reclamo
r.get('/actividad/carton', ah(async (req, res) => { res.json(await conEmpresas(await trazaCartones(req.query?.q))); }));
// varios CSV a la vez (el robot baja 12 por día); cada uno se valida y se carga por separado
r.post('/actividad/cargar', upload.array('archivos', 500), ah(async (req, res) => {
  if (!req.files?.length) throw bad('Adjunta los archivos CSV de Active en el campo "archivos".');
  const out = [];
  for (const f of req.files) {
    try { out.push(await importarActividad(f.buffer, nombre(f), { usuario: usuarioDe(req) })); }
    catch (e) { out.push({ archivo: nombre(f), error: e.message }); }
  }
  res.status(201).json(resumenCarga(out));
}));
// los CSV que dejó el robot en su carpeta del servidor (solo los que aún no están cargados)
r.post('/actividad/carpeta', ah(async (req, res) => { res.status(201).json(await importarCarpeta({ usuario: usuarioDe(req) })); }));
// carga automática desde la carpeta del robot: estado y encender / apagar
r.get('/actividad/auto', ah(async (req, res) => { res.json(await estadoAuto()); }));
r.post('/actividad/auto', ah(async (req, res) => { res.json(await configurarAuto(req.body?.activo, usuarioDe(req))); }));
// resumen por cartón (base de comparación de las causas): estado y reconstruir en segundo plano
r.get('/actividad/resumen', ah(async (req, res) => { res.json(await estadoResumen()); }));
r.post('/actividad/resumen', ah(async (req, res) => {
  reconstruirResumen().catch((e) => console.error('resumen de cartones Active:', e.message));
  res.status(202).json({ ...(await estadoResumen()), construyendo: true });
}));

export default r;
