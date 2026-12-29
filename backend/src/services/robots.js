// Administración · Robots: lanza desde el Centro de control los robots de descarga que trabajan con el navegador (hoy el de Active,
// tools/robot-active). Corren en este mismo equipo (el del servidor): Edge se abre aquí, con el perfil y la sesión del robot. El usuario
// y la clave van en backend/.env (ACTIVE_USUARIO, ACTIVE_CLAVE) y le llegan al robot por el entorno.
// Modos: «pasada» (hoy hasta la hora en punto; la primera automática del día completa también el día laboral anterior), «rango» (desde / hasta) y «probar» (solo inicia sesión).
// Automático: una pasada por hora (a las HH:05) los días y entre las horas configuradas. Los archivos los carga la carga automática de
// actividad de Active (Administración · Actualizaciones), como cuando se bajaban a mano.
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { q } from '../db.js';
import { revisarCarpetas } from './kisoftCarpetas.js';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const ROBOTS = {
  active: { nombre: 'Robot de Active', detalle: 'Seguimiento de la actividad del almacén (Manhattan Active), en tramos de 1 hora',
    dir: path.join(RAIZ, 'tools', 'robot-active'), script: 'descargar.mjs', destino: process.env.SEG_ALM_DESTINO || 'C:\\CENCOSUD\\SEG_ALM_ACTIVE',
    credenciales: () => !!(process.env.ACTIVE_USUARIO && process.env.ACTIVE_CLAVE), rango: true, falta: 'ACTIVE_USUARIO y ACTIVE_CLAVE',
    comando: (args) => [process.execPath, [ROBOTS.active.script, ...args, 'auto']], listo: () => fs.existsSync(path.join(ROBOTS.active.dir, 'node_modules', 'playwright-core')) },
  // KiSoft (aplicativo de escritorio): usa la sesión abierta o abre KiSoft con KISOFT_*; al terminar se cargan las carpetas
  kisoft: { nombre: 'Robot de KiSoft', detalle: 'Load units, Top articles (día de hoy) y OSR Capacity (Aisle capacity) desde el aplicativo KiSoft NAVIGATOR',
    dir: path.join(RAIZ, 'tools', 'robot-kisoft'), script: 'kisoft.ps1', destino: process.env.KISOFT_CARPETA || 'C:\\CENCOSUD\\Warehouse_Capacity',
    credenciales: () => !!(process.env.KISOFT_USUARIO && process.env.KISOFT_CLAVE), rango: false, falta: 'KISOFT_USUARIO y KISOFT_CLAVE',
    comando: (args) => ['powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ROBOTS.kisoft.script, ...args]], listo: () => true,
    alTerminar: () => new Promise((ok) => setTimeout(ok, 25000)).then(() => revisarCarpetas()).then((r) => r.filter((x) => x.estado === 'cargado').map((x) => `Cargado ${x.archivo}: ${x.resumen}`)) },
};
const MAX_LINEAS = 400;
const err = (m, status = 400) => Object.assign(new Error(m), { status });
const fechaOk = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));

// ejecución en curso o la última, por robot (en memoria del servidor)
const ejec = {};

function lanzar(k, modo, args, usuario) {
  const R = ROBOTS[k];
  if (!R) throw err('Robot desconocido.', 404);
  if (ejec[k] && !ejec[k].fin) throw err(`${R.nombre} ya está trabajando (${ejec[k].modo}, desde las ${new Date(ejec[k].inicio).toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' })}).`, 409);
  if (!fs.existsSync(path.join(R.dir, R.script))) throw err(`No encuentro el robot en ${R.dir}.`, 500);
  if (!R.listo()) throw err(`Al robot le faltan sus librerías: ejecuta una vez ${path.join(R.dir, 'robot-active.bat')}.`, 500);
  const e = { modo, args, usuario, inicio: new Date().toISOString(), fin: null, codigo: null, lineas: [], pid: null };
  const linea = (t) => { for (const l of String(t).split(/\r?\n/)) if (l.trim()) { e.lineas.push(l.replace(/\u001b\[[0-9;]*m/g, '')); if (e.lineas.length > MAX_LINEAS) e.lineas.shift(); } };
  const [exe, argv] = R.comando(args);
  const hijo = spawn(exe, argv, { cwd: R.dir, env: { ...process.env, ROBOT_AUTO: '1' }, windowsHide: true });
  e.pid = hijo.pid;
  hijo.stdout.on('data', linea);
  hijo.stderr.on('data', linea);
  hijo.on('error', (x) => { linea(`⚠ No se pudo iniciar el robot: ${x.message}`); });
  hijo.on('close', async (codigo) => {
    // código 2 = pasada parcial (algún reporte no se pudo descargar)
    if (R.alTerminar && codigo !== 1) { try { for (const l of await R.alTerminar()) linea(`✔ ${l}`); } catch (x) { linea(`⚠ No pude cargar los archivos: ${x.message}`); } }
    e.fin = new Date().toISOString(); e.codigo = codigo;
    const ok = codigo === 0;
    const resumen = e.lineas.slice().reverse().find((l) => /Pasada lista|Pasada con faltas|Terminado|✔ Entró|✔ KiSoft listo|⚠/.test(l)) || '';
    q('UPDATE robot_auto SET ultimo = $2::jsonb WHERE robot = $1', [k, JSON.stringify({ en: e.fin, modo, ok, codigo, usuario, resumen })]).catch(() => {});
  });
  ejec[k] = e;
  return e;
}

/** Ejecuta un robot a pedido: modo «pasada», «rango» (desde, hasta) o «probar». */
export function ejecutarRobot(k, { modo = 'pasada', desde, hasta } = {}, usuario) {
  if (modo === 'rango' && !ROBOTS[k]?.rango) throw err('Este robot no descarga por rango de fechas.');
  if (modo === 'rango') {
    if (!fechaOk(desde) || !fechaOk(hasta || desde)) throw err('Indica las fechas desde y hasta (AAAA-MM-DD).');
    if ((hasta || desde) < desde) throw err('La fecha hasta no puede ser anterior a la fecha desde.');
    return vista(k, lanzar(k, 'rango', [desde, hasta || desde], usuario));
  }
  if (modo === 'probar') return vista(k, lanzar(k, 'probar', ['probar'], usuario));
  return vista(k, lanzar(k, 'pasada', ['pasada'], usuario));
}

/** Detiene el robot y su navegador (taskkill del árbol de procesos). */
export function detenerRobot(k, usuario) {
  const e = ejec[k];
  if (!e || e.fin) throw err('El robot no está trabajando.');
  spawnSync('taskkill', ['/PID', String(e.pid), '/T', '/F'], { windowsHide: true });
  e.lineas.push(`■ Detenido por ${usuario || 'un usuario'}.`);
  return vista(k, e);
}

const vista = (k, e) => (e ? { modo: e.modo, args: e.args, usuario: e.usuario, inicio: e.inicio, fin: e.fin, codigo: e.codigo, trabajando: !e.fin, lineas: e.lineas.slice(-150) } : null);

export async function estadoRobots() {
  const { rows } = await q('SELECT * FROM robot_auto');
  const cfg = Object.fromEntries(rows.map((r) => [r.robot, r]));
  return Object.entries(ROBOTS).map(([k, R]) => {
    const c = cfg[k] || { activo: false, hora_ini: 7, hora_fin: 16, dias: [1, 2, 3, 4, 5] };
    return { k, nombre: R.nombre, detalle: R.detalle, destino: R.destino, credenciales: R.credenciales(), rango: R.rango, falta: R.falta,
      auto: { activo: c.activo, horaIni: c.hora_ini, horaFin: c.hora_fin, dias: c.dias, cambiadoPor: c.cambiado_por, cambiadoEn: c.cambiado_en, proxima: proxima(c) },
      ultimo: c.ultimo || null, ejecucion: vista(k, ejec[k]) };
  });
}

export async function configurarRobot(k, { activo, horaIni, horaFin, dias } = {}, usuario) {
  if (!ROBOTS[k]) throw err('Robot desconocido.', 404);
  const hi = Math.round(Number(horaIni)), hf = Math.round(Number(horaFin));
  if (!(hi >= 0 && hi <= 23 && hf >= 0 && hf <= 23 && hf >= hi)) throw err('Revisa el horario: la hora de término debe ser igual o posterior a la de inicio (0 a 23).');
  const d = Array.isArray(dias) ? [...new Set(dias.map(Number).filter((x) => x >= 0 && x <= 6))].sort() : [1, 2, 3, 4, 5];
  await q(`UPDATE robot_auto SET activo = $2, hora_ini = $3, hora_fin = $4, dias = $5, cambiado_por = $6, cambiado_en = now() WHERE robot = $1`, [k, !!activo, hi, hf, d, usuario]);
  return (await estadoRobots()).find((x) => x.k === k);
}

// ---- automático: una pasada por hora, a las HH:05 ----
const MIN_PASADA = 5;
function proxima(c, desde = new Date()) {
  if (!c.activo) return null;
  const t = new Date(desde); t.setSeconds(0, 0);
  for (let i = 0; i < 24 * 8; i++) {
    const h = new Date(t); h.setMinutes(MIN_PASADA); h.setHours(t.getHours() + i);
    if (h <= desde) continue;
    if (c.dias.includes(h.getDay()) && h.getHours() >= c.hora_ini && h.getHours() <= c.hora_fin) return h.toISOString();
  }
  return null;
}
let reloj = null;
export function iniciarRobots() {
  if (reloj) return;
  const tic = async () => {
    try {
      const { rows } = await q('SELECT * FROM robot_auto WHERE activo');
      const ahora = new Date();
      for (const c of rows) {
        if (!ROBOTS[c.robot] || !ROBOTS[c.robot].credenciales()) continue;
        if (!c.dias.includes(ahora.getDay()) || ahora.getHours() < c.hora_ini || ahora.getHours() > c.hora_fin || ahora.getMinutes() < MIN_PASADA) continue;
        const hora = new Date(ahora); hora.setMinutes(0, 0, 0);
        if (c.ultima_hora && new Date(c.ultima_hora).getTime() >= hora.getTime()) continue;
        if (ejec[c.robot] && !ejec[c.robot].fin) continue;   // sigue trabajando la pasada anterior
        await q('UPDATE robot_auto SET ultima_hora = $2 WHERE robot = $1', [c.robot, hora]);
        // la primera pasada del día completa también el día laboral anterior; las demás bajan solo hoy
        const args = ahora.getHours() === c.hora_ini ? ['pasada', 'anterior'] : ['pasada'];
        try { lanzar(c.robot, 'pasada', args, 'automático'); } catch (e) { console.error(`${c.robot}: ${e.message}`); }
      }
    } catch (e) { console.error('Robots:', e.message); }
  };
  reloj = setInterval(tic, 60000);
  setTimeout(tic, 45000);
}
