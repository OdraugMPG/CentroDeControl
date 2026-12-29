// Credenciales de los robots (Active, KiSoft) de cada trabajador: cifradas con AES-256-GCM y de uso exclusivo de su dueño.
// Llave de cifrado: ROBOT_LLAVE en backend/.env (64 caracteres hex) o, si no está, una llave aleatoria que se crea la primera vez y
// se guarda protegida con Windows (DPAPI, solo este usuario de Windows en este equipo) en %LOCALAPPDATA%\centro-control\robot-llave.dat.
// La clave nunca sale hacia el navegador: solo la descifra el servidor al lanzar el robot de su dueño.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { q } from '../db.js';

const err = (m, status = 400) => Object.assign(new Error(m), { status });
const ARCH = path.join(process.env.LOCALAPPDATA || process.cwd(), 'centro-control', 'robot-llave.dat');

function dpapi(proteger, b64) {
  const s = proteger
    ? '$b=[Convert]::FromBase64String([Console]::In.ReadLine()); Add-Type -AssemblyName System.Security; [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($b,$null,"CurrentUser"))'
    : '$b=[Convert]::FromBase64String([Console]::In.ReadLine()); Add-Type -AssemblyName System.Security; [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect($b,$null,"CurrentUser"))';
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(s, 'utf16le').toString('base64')], { input: `${b64}\n`, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw err('No pude usar la protección de Windows para la llave de las credenciales.', 500);
  return r.stdout.trim();
}

let llave = null;
function llaveCifrado() {
  if (llave) return llave;
  const env = (process.env.ROBOT_LLAVE || '').trim();
  if (/^[0-9a-f]{64}$/i.test(env)) return (llave = Buffer.from(env, 'hex'));
  if (fs.existsSync(ARCH)) return (llave = Buffer.from(dpapi(false, fs.readFileSync(ARCH, 'utf8').trim()), 'base64'));
  const nueva = crypto.randomBytes(32);
  fs.mkdirSync(path.dirname(ARCH), { recursive: true });
  fs.writeFileSync(ARCH, dpapi(true, nueva.toString('base64')));
  return (llave = nueva);
}

const cifrar = (texto) => {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', llaveCifrado(), iv);
  const d = Buffer.concat([c.update(String(texto), 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), d].map((b) => b.toString('base64')).join(':');
};
const descifrar = (s) => {
  const [iv, tag, d] = String(s).split(':').map((x) => Buffer.from(x, 'base64'));
  const c = crypto.createDecipheriv('aes-256-gcm', llaveCifrado(), iv);
  c.setAuthTag(tag);
  return Buffer.concat([c.update(d), c.final()]).toString('utf8');
};

/** Qué credenciales tiene registradas un usuario (sin la clave). */
export async function misCredenciales(usuarioId) {
  const { rows } = await q('SELECT robot, login, guardado, usado FROM robot_credenciales WHERE usuario_id = $1', [usuarioId]);
  return Object.fromEntries(rows.map((r) => [r.robot, { login: r.login, guardado: r.guardado, usado: r.usado }]));
}

export async function guardarCredencial(usuarioId, robot, { login, clave } = {}) {
  const l = String(login || '').trim(), c = String(clave || '');
  if (!usuarioId) throw err('Inicia sesión para guardar tu credencial.', 401);
  if (!l || !c) throw err('Escribe el usuario y la clave.');
  if (l.length > 200 || c.length > 200) throw err('Usuario o clave demasiado largos.');
  await q(`INSERT INTO robot_credenciales (usuario_id, robot, login, cifrado, guardado) VALUES ($1, $2, $3, $4, now())
    ON CONFLICT (usuario_id, robot) DO UPDATE SET login = EXCLUDED.login, cifrado = EXCLUDED.cifrado, guardado = now()`, [usuarioId, robot, l, cifrar(c)]);
  return misCredenciales(usuarioId);
}

export async function borrarCredencial(usuarioId, robot) {
  await q('DELETE FROM robot_credenciales WHERE usuario_id = $1 AND robot = $2', [usuarioId, robot]);
  // si era el responsable del automático de ese robot, el automático queda sin credencial (se apaga)
  await q('UPDATE robot_auto SET activo = false WHERE robot = $1 AND responsable_id = $2', [robot, usuarioId]);
  return misCredenciales(usuarioId);
}

/** Usuario y clave en claro de un usuario para un robot (solo uso interno del servidor al lanzarlo), o null. */
export async function credencialDe(usuarioId, robot) {
  if (!usuarioId) return null;
  const { rows: [r] } = await q('SELECT login, cifrado FROM robot_credenciales WHERE usuario_id = $1 AND robot = $2', [usuarioId, robot]);
  if (!r) return null;
  try { return { login: r.login, clave: descifrar(r.cifrado) }; } catch { throw err('No pude leer tu credencial guardada (¿cambió la llave del servidor?). Vuelve a registrarla.', 409); }
}

export async function marcarUso(usuarioId, robot) {
  await q('UPDATE robot_credenciales SET usado = now() WHERE usuario_id = $1 AND robot = $2', [usuarioId, robot]).catch(() => {});
}
