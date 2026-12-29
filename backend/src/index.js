import './env.js';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from './db.js';
import { aplicarRotacion } from './services/personal.js';
import { seed } from './seed.js';
import { autoTraspaso } from './services/continuidad.js';
import ops from './routes/ops.js';
import continuidad from './routes/continuidad.js';
import config from './routes/config.js';
import olas from './routes/olas.js';
import gestion from './routes/gestion.js';
import auth from './routes/auth.js';
import admin from './routes/admin.js';
import auditoria from './routes/auditoria.js';
import { iniciarAutoCarga } from './services/actividadActive.js';
import { iniciarOlasSql } from './import/olasSql.js';
import { iniciarPedidosSql } from './import/pedidosSql.js';
import { iniciarPendienteSql } from './import/pendienteSql.js';
import { iniciarStockSql } from './import/stockSql.js';
import { iniciarRobots } from './services/robots.js';
import { iniciarKisoftCarpetas } from './services/kisoftCarpetas.js';
import { iniciarCierreAuto } from './import/cierreAuto.js';
import { iniciarAlmacenadoSql } from './import/almacenadoSql.js';
import { iniciarVentaSql } from './import/ventaSql.js';
import { iniciarInventarioSql } from './import/inventarioSql.js';
import { iniciarTraspasosSql } from './import/traspasosSql.js';
import { iniciarMerma } from './import/merma.js';
import { proteger } from './lib/auth.js';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 'loopback');   // detrás de Nginx/IIS en el mismo servidor: IP y https reales
app.use(express.json({ limit: '5mb' }));

// CORS: el frontend corre en otro origen (otra carpeta, otro puerto u otro servidor)
const origenes = (process.env.CORS_ORIGIN || 'http://localhost:5173').split(',').map(s => s.trim()).filter(Boolean);
app.use((req, res, next) => {
  const o = req.get('origin');
  if (o && (origenes.includes('*') || origenes.includes(o))) {
    res.set('Access-Control-Allow-Origin', o);
    res.set('Vary', 'Origin');
    res.set('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
    res.set('Access-Control-Allow-Headers', 'Content-Type, X-CC');
    res.set('Access-Control-Allow-Credentials', 'true');
    res.set('Access-Control-Expose-Headers', 'Content-Disposition');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

// Toda la API exige sesión (salvo salud e inicio de sesión) y cada modificación, el permiso de su vista
app.use(proteger());

app.get('/api/salud', async (req, res) => {
  await pool.query('SELECT 1');
  res.json({ ok: true, hora: new Date().toISOString(), zona: process.env.TZ });
});
app.use('/api/auth', auth);
app.use('/api/admin', admin);
app.use('/api', ops);
app.use('/api/continuidad', continuidad);
app.use('/api/config', config);
app.use('/api/olas', olas);
app.use('/api/gestion', gestion);
app.use('/api/auditoria', auditoria);
// Modo publicado (SERVIR_WEB=1): este mismo proceso entrega la web compilada (frontend/dist),
// así los usuarios de la red entran a http://<IP de este equipo>:<puerto> sin otro servidor
const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../frontend/dist');
const servirWeb = process.env.SERVIR_WEB === '1' && fs.existsSync(path.join(WEB, 'index.html'));
if (servirWeb) {
  app.use(express.static(WEB, { index: false, maxAge: '7d', setHeaders: (res, f) => { if (f.endsWith('.html')) res.set('Cache-Control', 'no-cache'); } }));
  app.get(/^\/(?!api(\/|$)).*/, (req, res) => { res.set('Cache-Control', 'no-cache'); res.sendFile(path.join(WEB, 'index.html')); });
}
app.use((req, res) => res.status(404).json({ error: 'Ruta no encontrada' }));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  const status = err.status || (err.code === 'LIMIT_FILE_SIZE' ? 413 : 500);
  if (status >= 500) console.error(err);
  const msg = err.code === 'LIMIT_FILE_SIZE' ? 'El archivo supera el tamaño máximo permitido. Guárdalo como .xlsx (o .csv) solo con la hoja de datos e inténtalo de nuevo.' : err.message;
  res.status(status).json({ error: status >= 500 ? 'Error interno del servidor' : msg });
});

// PUERTO_WEB manda sobre PORT (el .env fija PORT para desarrollo)
const port = +process.env.PUERTO_WEB || +process.env.PORT || 3000;

// Las tareas periódicas corren en un solo proceso aunque haya dos instancias sobre la misma base
// (desarrollo y publicada): la que toma el candado de PostgreSQL es la que las ejecuta
let lider = null;
async function soyLider() {
  if (lider) return true;
  const c = await pool.connect();
  try {
    const { rows } = await c.query('SELECT pg_try_advisory_lock(7310421) AS ok');
    if (rows[0].ok) { lider = c; c.on('error', () => { lider = null; }); return true; }
  } catch { /* se reintenta en el siguiente ciclo */ }
  c.release();
  return false;
}
seed()   // aplica migraciones pendientes y catálogos base
  .then(() => {
    iniciarAutoCarga();   // carga automática de Active desde la carpeta del robot (si está encendida)
    iniciarOlasSql();     // Simulador de olas desde SQL Server (si está encendida)
    iniciarPedidosSql();  // Flujo de pedidos desde SQL Server, vista CCT_LITE_A (si está encendida)
    iniciarPendienteSql(); // Por almacenar desde SQL Server, vista Antiguedad (si está encendida)
    iniciarAlmacenadoSql(); // Almacenado desde SQL Server, tabla Reports.dbo.ALMACENADOS (si está encendida)
    iniciarVentaSql();    // Picking por CD desde SQL Server, tabla Reports.dbo.REPORTE_PKT_PICKING (si está encendida)
    iniciarTraspasosSql(); // Traspasos a tiendas desde SQL Server, tabla 100.dbo.TRASPASOS_100
    iniciarInventarioSql(); // Resultado de la toma de inventario desde SQL Server, vista Proyectos.VW_REPORTE_INVENTARIO_HISTORICO
    iniciarStockSql();    // Base de stock desde SQL Server, LOGISTICA_V2.mart.vw_StockActual (si está encendida)
    iniciarKisoftCarpetas(); // KiSoft: carga lo nuevo de C:CENCOSUDWarehouse_Capacity (Top_Articles, OSR_Capacity, Load units)
    iniciarCierreAuto();  // Gestión diaria: stock al cierre de cada turno desde SQL y conciliación automática
    iniciarRobots();      // robot de Active: una pasada por hora en el horario configurado (Administración · Robots)
    iniciarMerma();       // Base de merma desde la ruta configurada (si está encendida; solo carga si el archivo cambió)
    app.listen(port, () => console.log(servirWeb
      ? `Centro de control publicado en http://localhost:${port} (y en la red: http://<IP de este equipo>:${port}, zona ${process.env.TZ})`
      : `API del centro de control en http://localhost:${port}/api (zona ${process.env.TZ}, CORS: ${origenes.join(', ')})`));
    // Precarga en memoria la Base de stock y la clasificación ABC/XYZ (la primera consulta de Sloting tarda ~15 s si están frías)
    setTimeout(() => { import('./gestion/services/abastecimientoOsr.js').then((m) => m.baseSku()).catch(() => { /* sin Base: se carga al pedirla */ }); }, 3000);
    // Traspaso automático de tareas pendientes cada 5 minutos
    // y rotación semanal de turnos del personal (supervisores Paris y empresas externas)
    const tick = async () => {
      if (!(await soyLider().catch(() => false))) return;
      autoTraspaso().catch(e => console.error('Traspaso automático:', e.message));
      aplicarRotacion().catch(e => console.error('Rotación de turnos:', e.message));
    };
    tick(); setInterval(tick, 5 * 60 * 1000);
  })
  .catch(e => { console.error('No se pudo preparar la base de datos:', e.message); process.exit(1); });
