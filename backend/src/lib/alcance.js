// Alcance de un usuario de empresa externa: qué turnos y CD puede ver y registrar, según la persona del Equipo vinculada a
// su usuario (Administración → Usuarios). Los usuarios Paris (o sin persona externa) no tienen límite: alcance = null.
//  · Jefe de Operaciones Empresa: todos los turnos que opera su empresa (Configuración → rotación de la empresa).
//  · Jefe de Turno Empresa: su turno de esta semana (personas.turno_id, que actualiza la rotación).
//  · Supervisor Empresa: su turno de esta semana y su CD (si tiene uno).
import { q } from '../db.js';

export const ROLES_EXTERNOS = ['Jefe de Operaciones Empresa', 'Jefe de Turno Empresa', 'Supervisor Empresa'];
const prohibido = (m) => Object.assign(new Error(m), { status: 403 });

export async function alcanceDe(usuario) {
  const p = usuario?.persona;
  if (!p || !ROLES_EXTERNOS.includes(p.rol)) return null;
  let turnos = p.turno_id ? [p.turno_id] : [];
  if (p.rol === 'Jefe de Operaciones Empresa') {
    const { rows: [r] } = await q('SELECT turnos FROM rotacion_empresa WHERE empresa_id = $1', [p.empresa_id]);
    turnos = r?.turnos || (await q('SELECT id FROM turnos ORDER BY orden')).rows.map((x) => x.id);
  }
  return { rol: p.rol, empresa_id: p.empresa_id || null, empresa: p.empresa || null, cd: p.rol === 'Supervisor Empresa' ? p.cd || null : null, turnos };
}

/** Lanza 403 si el turno está fuera del alcance del usuario externo. */
export function exigirTurno(a, turno) {
  if (!a || a.turnos.includes(turno)) return;
  throw prohibido(a.turnos.length
    ? `Tu usuario solo puede registrar en el turno ${a.turnos.join(', ')}.`
    : 'Tu usuario no tiene turno asignado esta semana: pide que te lo asignen en Administración → Configuración.');
}
