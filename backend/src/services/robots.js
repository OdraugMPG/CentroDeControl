// Administración · Robots: lanza desde el Centro de control los robots de descarga (Active con el navegador, KiSoft con el aplicativo
// de escritorio). Corren en este mismo equipo (el del servidor).
// Credenciales: las de cada trabajador autorizado, guardadas cifradas en el portal y de uso exclusivo de su dueño (credencialesRobot.js).
//   · Ejecución manual: con la credencial de quien la lanza (si no la registró, se le pide).
//   · Pasada automática: con la credencial del responsable (quien encendió el automático).
// La credencial le llega al robot solo por el entorno de esa ejecución; cada ejecución queda registrada en robot_uso.
// Modos: «pasada» (hoy hasta la hora en punto; en Active la primera automática del día completa también el día laboral anterior),
// «rango» (desde / hasta, solo Active) y «probar» (solo inicia sesión / revisa la sesión).
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { q } from '../db.js';
import { revisarCarpetas } from './kisoftCarpetas.js';
import { credencialDe, misCredenciales, marcarUso } from './credencialesRobot.js';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const ROBOTS = {
  active: { nombre: 'Robot de Active', sistema: 'Active', detalle: 'Seguimiento de la actividad del almacén (Manhattan Active), en tramos de 1 hora',
    dir: path.join(RAIZ, 'tools', 'robot-active'), script: 'descargar.mjs', destino: process.env.SEG_ALM_DESTINO || 'C:\\CENCOSUD\\SEG_ALM_ACTIVE', rango: true,
    ayudaLogin: 'Tu correo de Cencosud (o cencosud\\usuario) y tu clave, los mismos con que entras a Active por «PARI Users».',
    env: (c) => ({ ACTIVE_USUARIO: c.login, ACTIVE_CLAVE: c.clave }),
    comando: (args) => [process.execPath, [ROBOTS.active.script, ...args, 'auto']], listo: () => fs.existsSync(path.join(ROBOTS.active.dir, 'node_modules', 'playwright-core')) },
  // KiSoft (aplicativo de escritorio): si ya hay una sesión abierta en el equipo, la usa; si no, abre KiSoft con la credencial
  kisoft: { nombre: 'Robot de KiSoft', sistema: 'KiSoft', detalle: 'Load units, Top articles (día de hoy) y OSR Capacity (Aisle capacity) desde el aplicativo KiSoft NAVIGATOR',
    dir: path.join(RAIZ, 'tools', 'robot-kisoft'), script: 'kisoft.ps1', destino: process.env.KISOFT_CARPETA || 'C:\\CENCOSUD\\Warehouse_Capacity', rango: false,
    ayudaLogin: 'Tu usuario y clave de KiSoft NAVIGATOR. Si KiSoft ya está abierto en el equipo del robot, se usa esa sesión.',
    env: (c) => ({ KISOFT_USUARIO: c.login, KISOFT_CLAVE: c.clave }),
    comando: (args) => ['powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ROBOTS.kisoft.script, ...args]], listo: () => true,
    alTerminar: () => new Promise((ok) => setTimeout(ok, 25000)).then(() => revisarCarpetas()).then((r) => r.filter((x) => x.estado === 'cargado').map((x) => `Cargado ${x.archivo}: ${x.resumen}`)) },
};
// variables de credenciales que nunca se heredan del servidor: cada ejecución recibe solo la suya
const VARS_CRED = ['ACTIVE_USUARIO', 'ACTIVE_CLAVE', 'KISOFT_USUARIO', 'KISOFT_CLAVE'];
export const esRobot = (k) => !!ROBOTS[k];
const MAX_LINEAS = 400;
const err = (m, status = 400) => Object.assign(new Error(m), { status });
const fechaOk = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));

// ejecución en curso o la última, por robot (en memoria del servidor)
const ejec = {};

/**
 * Lanza un robot. quien = { id, nombre } de quien lo ejecuta; cred = { id, nombre } del dueño de la credencial que se usa
 * (en una ejecución manual es el mismo; en la automática, el responsable).
 */
async function lanzar(k, modo, args, quien, cred) {
  const R = ROBOTS[k];
  if (!R) throw err('Robot desconocido.', 404);
  if (ejec[k] && !ejec[k].fin) throw err(`${R.nombre} ya está trabajando (${ejec[k].modo}, desde las ${new Date(ejec[k].inicio).toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' })}).`, 409);
  if (!fs.existsSync(path.join(R.dir, R.script))) throw err(`No encuentro el robot en ${R.dir}.`, 500);
  if (!R.listo()) throw err(`Al robot le faltan sus librerías: ejecuta una vez ${path.join(R.dir, 'robot-active.bat')}.`, 500);
  const c = await credencialDe(cred?.id, k);
  if (!c) throw Object.assign(err(cred?.id === quien?.id ? `Registra primero tu credencial de ${R.sistema} para ejecutar el robot.` : `El responsable del automático (${cred?.nombre || 'sin responsable'}) no tiene su credencial de ${R.sistema} registrada.`, 428), { falta: 'credencial' });
  const e = { modo, args, usuario: quien?.nombre || 'automático', credencial: cred?.nombre || null, inicio: new Date().toISOString(), fin: null, codigo: null, lineas: [], pid: null };
  const linea = (t) => { for (const l of String(t).split(/\r?\n/)) if (l.trim()) { e.lineas.push(l.replace(/\u001b\[[0-9;]*m/g, '')); if (e.lineas.length > MAX_LINEAS) e.lineas.shift(); } };
  const env = { ...process.env, ROBOT_AUTO: '1' };
  for (const v of VARS_CRED) delete env[v];
  Object.assign(env, R.env(c));
  const { rows: [uso] } = await q('INSERT INTO robot_uso (robot, usuario_id, usuario, credencial, modo) VALUES ($1, $2, $3, $4, $5) RETURNING id', [k, quien?.id || null, e.usuario, e.credencial, modo]);
  await marcarUso(cred.id, k);
  const [exe, argv] = R.comando(args);
  linea(`Credencial de ${R.sistema}: ${e.credencial}${quien?.id && quien.id !== cred.id ? ` (lanzado por ${e.usuario})` : ''}`);
  const hijo = spawn(exe, argv, { cwd: R.dir, env, windowsHide: true });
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
    q('UPDATE robot_auto SET ultimo = $2::jsonb WHERE robot = $1', [k, JSON.stringify({ en: e.fin, modo, ok, codigo, usuario: e.usuario, credencial: e.credencial, resumen })]).catch(() => {});
    q('UPDATE robot_uso SET fin = now(), codigo = $2, resumen = $3 WHERE id = $1', [uso.id, codigo, resumen.slice(0, 500)]).catch(() => {});
  });
  ejec[k] = e;
  return e;
}

/** Ejecuta un robot a pedido con la credencial de quien lo ejecuta: modo «pasada», «rango» (desde, hasta) o «probar». */
export async function ejecutarRobot(k, { modo = 'pasada', desde, hasta } = {}, quien) {
  if (!quien?.id) throw err('Inicia sesión para ejecutar el robot.', 401);
  if (modo === 'rango' && !ROBOTS[k]?.rango) throw err('Este robot no descarga por rango de fechas.');
  if (modo === 'rango') {
    if (!fechaOk(desde) || !fechaOk(hasta || desde)) throw err('Indica las fechas desde y hasta (AAAA-MM-DD).');
    if ((hasta || desde) < desde) throw err('La fecha hasta no puede ser anterior a la fecha desde.');
    return vista(k, await lanzar(k, 'rango', [desde, hasta || desde], quien, quien));
  }
  if (modo === 'probar') return vista(k, await lanzar(k, 'probar', ['probar'], quien, quien));
  return vista(k, await lanzar(k, 'pasada', ['pasada'], quien, quien));
}

/** Detiene el robot y su navegador (taskkill del árbol de procesos). */
export function detenerRobot(k, usuario) {
  const e = ejec[k];
  if (!e || e.fin) throw err('El robot no está trabajando.');
  spawnSync('taskkill', ['/PID', String(e.pid), '/T', '/F'], { windowsHide: true });
  e.lineas.push(`■ Detenido por ${usuario || 'un usuario'}.`);
  return vista(k, e);
}

const vista = (k, e) => (e ? { modo: e.modo, args: e.args, usuario: e.usuario, credencial: e.credencial, inicio: e.inicio, fin: e.fin, codigo: e.codigo, trabajando: !e.fin, lineas: e.lineas.slice(-150) } : null);

/** Estado de los robots para la vista; quien = usuario conectado (para mostrarle si tiene su credencial registrada). */
export async function estadoRobots(quien) {
  const [{ rows }, mias, { rows: usos }] = await Promise.all([
    q('SELECT * FROM robot_auto'),
    quien?.id ? misCredenciales(quien.id) : {},
    q(`SELECT robot, usuario, credencial, modo, inicio, fin, codigo, resumen FROM (SELECT *, row_number() OVER (PARTITION BY robot ORDER BY inicio DESC) AS n FROM robot_uso) x WHERE n <= 8 ORDER BY inicio DESC`),
  ]);
  const cfg = Object.fromEntries(rows.map((r) => [r.robot, r]));
  return Object.entries(ROBOTS).map(([k, R]) => {
    const c = cfg[k] || { activo: false, hora_ini: 7, hora_fin: 16, dias: [1, 2, 3, 4, 5] };
    return { k, nombre: R.nombre, sistema: R.sistema, detalle: R.detalle, destino: R.destino, rango: R.rango, ayudaLogin: R.ayudaLogin,
      miCredencial: mias[k] || null,
      auto: { activo: c.activo, horaIni: c.hora_ini, horaFin: c.hora_fin, dias: c.dias, responsable: c.responsable || null, soyResponsable: !!quien?.id && c.responsable_id === quien.id,
        cambiadoPor: c.cambiado_por, cambiadoEn: c.cambiado_en, proxima: proxima(c) },
      ultimo: c.ultimo || null, ejecucion: vista(k, ejec[k]), usos: usos.filter((u) => u.robot === k) };
  });
}

/** Horario del automático. Al encenderlo, quien lo enciende queda como responsable (debe tener su credencial registrada). */
export async function configurarRobot(k, { activo, horaIni, horaFin, dias } = {}, quien) {
  if (!ROBOTS[k]) throw err('Robot desconocido.', 404);
  const hi = Math.round(Number(horaIni)), hf = Math.round(Number(horaFin));
  if (!(hi >= 0 && hi <= 23 && hf >= 0 && hf <= 23 && hf >= hi)) throw err('Revisa el horario: la hora de término debe ser igual o posterior a la de inicio (0 a 23).');
  const d = Array.isArray(dias) ? [...new Set(dias.map(Number).filter((x) => x >= 0 && x <= 6))].sort() : [1, 2, 3, 4, 5];
  const { rows: [act] } = await q('SELECT activo, responsable_id FROM robot_auto WHERE robot = $1', [k]);
  let resp = act?.responsable_id || null;
  if (activo && (!act?.activo || !resp)) {   // se enciende (o no tenía responsable): pasa a ser responsable quien lo enciende
    if (!(await misCredenciales(quien?.id))[k]) throw Object.assign(err(`Para encender el automático registra primero tu credencial de ${ROBOTS[k].sistema}: las pasadas automáticas usan la credencial del responsable.`, 428), { falta: 'credencial' });
    resp = quien.id;
  }
  await q(`UPDATE robot_auto SET activo = $2, hora_ini = $3, hora_fin = $4, dias = $5, cambiado_por = $6, cambiado_en = now(),
      responsable_id = $7, responsable = CASE WHEN $7::int IS NULL THEN NULL WHEN $7::int = $8::int THEN $6 ELSE responsable END WHERE robot = $1`,
  [k, !!activo, hi, hf, d, quien?.nombre || null, resp, quien?.id || null]);
  return (await estadoRobots(quien)).find((x) => x.k === k);
}

// ---- automático: una pasada por hora, a las HH:05, con la credencial del responsable ----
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
        if (!ROBOTS[c.robot] || !c.responsable_id) continue;
        if (!c.dias.includes(ahora.getDay()) || ahora.getHours() < c.hora_ini || ahora.getHours() > c.hora_fin || ahora.getMinutes() < MIN_PASADA) continue;
        const hora = new Date(ahora); hora.setMinutes(0, 0, 0);
        if (c.ultima_hora && new Date(c.ultima_hora).getTime() >= hora.getTime()) continue;
        if (ejec[c.robot] && !ejec[c.robot].fin) continue;   // sigue trabajando la pasada anterior
        await q('UPDATE robot_auto SET ultima_hora = $2 WHERE robot = $1', [c.robot, hora]);
        // en Active la primera pasada del día completa también el día laboral anterior; las demás bajan solo hoy
        const args = c.robot === 'active' && ahora.getHours() === c.hora_ini ? ['pasada', 'anterior'] : ['pasada'];
        try { await lanzar(c.robot, 'pasada', args, { id: null, nombre: 'automático' }, { id: c.responsable_id, nombre: c.responsable }); }
        catch (e) {
          console.error(`${c.robot}: ${e.message}`);
          q('UPDATE robot_auto SET ultimo = $2::jsonb WHERE robot = $1', [c.robot, JSON.stringify({ en: new Date().toISOString(), modo: 'pasada', ok: false, usuario: 'automático', credencial: c.responsable, resumen: `⚠ ${e.message}` })]).catch(() => {});
        }
      }
    } catch (e) { console.error('Robots:', e.message); }
  };
  reloj = setInterval(tic, 60000);
  setTimeout(tic, 45000);
}
