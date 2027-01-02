// Continuidad → Contingencia: matriz de polivalencia (roles críticos, titular y respaldos), fichas de contingencia por
// escenario y simulacros. Cobertura de un rol: cuántos respaldos capacitados tiene contra su mínimo (1 por defecto):
//  · cubierto: tiene al menos el mínimo;  · parcial: tiene alguno (o solo en formación);  · sin respaldo: ninguno.
// Punto único de falla: una persona que es la única titular o el único respaldo capacitado de varios roles.
import { q } from '../db.js';

const bad = (m, status = 400) => Object.assign(new Error(m), { status });
const txt = (v, n = 500) => { const s = String(v ?? '').trim().slice(0, n); return s || null; };
const fechaOpc = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? v : null);
const entOpc = (v) => (v === '' || v === null || v === undefined || !Number.isFinite(+v) ? null : Math.max(0, Math.round(+v)));
export const CATEGORIAS = { sistema: 'Caída de sistema', personas: 'Personas / ausentismo', volumen: 'Volumen / peak', equipo: 'Falla de equipo', otro: 'Otro' };
export const RESULTADOS = { exitoso: 'Exitoso', con_observaciones: 'Con observaciones', fallido: 'Fallido' };

/** Cobertura de los roles a una fecha (los respaldos capacitados después de esa fecha no cuentan) */
export async function coberturaRoles(fecha = null) {
  const [{ rows: roles }, { rows: asig }] = await Promise.all([
    q('SELECT * FROM rol_critico WHERE activo ORDER BY orden, nombre'),
    q(`SELECT rp.*, rp.capacitado_en::text AS capacitado_en, p.nombre AS persona, p.rol AS persona_rol, e.nombre AS empresa
       FROM rol_persona rp LEFT JOIN personas p ON p.id = rp.persona_id LEFT JOIN empresas e ON e.id = p.empresa_id ORDER BY rp.tipo DESC, rp.id`),
  ]);
  const lista = roles.map((r) => {
    const gente = asig.filter((a) => a.rol_id === r.id).map((a) => ({ ...a, nombre: a.persona || a.nombre_txt }));
    const respCap = gente.filter((a) => a.tipo === 'respaldo' && a.nivel === 'capacitado' && (!fecha || !a.capacitado_en || a.capacitado_en <= fecha));
    const enForm = gente.filter((a) => a.tipo === 'respaldo' && a.nivel === 'en_formacion');
    const min = r.minimo_respaldos;
    const cobertura = respCap.length >= Math.max(1, min) ? 'cubierto' : respCap.length || enForm.length ? 'parcial' : 'sin_respaldo';
    return { ...r, titulares: gente.filter((a) => a.tipo === 'titular'), respaldos: gente.filter((a) => a.tipo === 'respaldo'), capacitados: respCap.length, enFormacion: enForm.length, cobertura };
  });
  // puntos únicos de falla: persona que es la única titular o el único respaldo capacitado en 2 o más roles
  const unica = new Map();
  for (const r of lista) {
    const solos = [...(r.titulares.length === 1 ? r.titulares : []), ...(r.capacitados === 1 ? r.respaldos.filter((a) => a.nivel === 'capacitado') : [])];
    for (const a of solos) { const k = a.persona_id ? `p${a.persona_id}` : `t${a.nombre}`; const o = unica.get(k) || unica.set(k, { nombre: a.nombre, roles: new Set() }).get(k); o.roles.add(r.nombre); }
  }
  const puntosUnicos = [...unica.values()].filter((x) => x.roles.size >= 2).map((x) => ({ nombre: x.nombre, roles: [...x.roles] })).sort((a, b) => b.roles.length - a.roles.length);
  const criticos = lista.filter((r) => r.criticidad === 'alta');
  return { roles: lista, puntosUnicos,
    resumen: { total: lista.length, cubiertos: lista.filter((r) => r.cobertura === 'cubierto').length, parciales: lista.filter((r) => r.cobertura === 'parcial').length,
      sinRespaldo: lista.filter((r) => r.cobertura === 'sin_respaldo').length, criticos: criticos.length, criticosCubiertos: criticos.filter((r) => r.cobertura === 'cubierto').length } };
}

export async function contingencia() {
  const [cob, { rows: fichas }, { rows: sims }] = await Promise.all([
    coberturaRoles(),
    q(`SELECT f.*, (SELECT max(s.fecha)::text FROM simulacro s WHERE s.ficha_id = f.id) AS ultimo_simulacro,
        (SELECT count(*)::int FROM simulacro s WHERE s.ficha_id = f.id) AS simulacros FROM contingencia_ficha f ORDER BY f.activa DESC, f.categoria, f.escenario`),
    q(`SELECT s.*, s.fecha::text AS fecha FROM simulacro s ORDER BY s.fecha DESC, s.id DESC LIMIT 100`),
  ]);
  return { ...cob, fichas: fichas.map((f) => ({ ...f, completa: !!(f.pasos && f.responsable) })), simulacros: sims, categorias: CATEGORIAS, resultados: RESULTADOS };
}

// ---------- roles críticos ----------
export async function guardarRol(id, b) {
  const nombre = txt(b.nombre, 150); if (!nombre) throw bad('Ingresa el nombre del rol.');
  const v = [nombre, txt(b.proceso, 120), txt(b.cd, 60), txt(b.turno_id, 20), b.criticidad === 'media' ? 'media' : 'alta', txt(b.descripcion, 500),
    Math.min(5, Math.max(0, Math.round(+b.minimo_respaldos || 1))), b.activo !== false, Math.round(+b.orden || 0)];
  if (id) return (await q('UPDATE rol_critico SET nombre=$2, proceso=$3, cd=$4, turno_id=$5, criticidad=$6, descripcion=$7, minimo_respaldos=$8, activo=$9, orden=$10 WHERE id=$1 RETURNING id', [id, ...v])).rows[0];
  return (await q('INSERT INTO rol_critico (nombre, proceso, cd, turno_id, criticidad, descripcion, minimo_respaldos, activo, orden) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id', v)).rows[0];
}
export async function borrarRol(id) { await q('DELETE FROM rol_critico WHERE id = $1', [id]); return { ok: true }; }

export async function asignarPersonaRol(rolId, b) {
  const persona = +b.persona_id || null, nombreTxt = persona ? null : txt(b.nombre_txt, 150);
  if (!persona && !nombreTxt) throw bad('Elige una persona del Equipo o escribe el nombre.');
  const tipo = b.tipo === 'titular' ? 'titular' : 'respaldo';
  const nivel = tipo === 'titular' ? 'capacitado' : b.nivel === 'en_formacion' ? 'en_formacion' : 'capacitado';
  return (await q('INSERT INTO rol_persona (rol_id, persona_id, nombre_txt, tipo, nivel, capacitado_en) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
    [rolId, persona, nombreTxt, tipo, nivel, nivel === 'capacitado' ? fechaOpc(b.capacitado_en) || new Date().toISOString().slice(0, 10) : null])).rows[0];
}
export async function actualizarPersonaRol(id, b) {
  const nivel = b.nivel === 'en_formacion' ? 'en_formacion' : 'capacitado';
  await q('UPDATE rol_persona SET nivel = $2, capacitado_en = CASE WHEN $2 = \'capacitado\' THEN COALESCE($3::date, capacitado_en, current_date) ELSE NULL END WHERE id = $1', [id, nivel, fechaOpc(b.capacitado_en)]);
  return { ok: true };
}
export async function quitarPersonaRol(id) { await q('DELETE FROM rol_persona WHERE id = $1', [id]); return { ok: true }; }

// ---------- fichas ----------
export async function guardarFicha(id, b, quien) {
  const escenario = txt(b.escenario, 200); if (!escenario) throw bad('Ingresa el escenario.');
  const v = [escenario, CATEGORIAS[b.categoria] ? b.categoria : 'otro', txt(b.disparador, 500), txt(b.impacto, 500), txt(b.pasos, 6000), txt(b.responsable, 200),
    txt(b.contacto, 300), entOpc(b.objetivo_min), b.activa !== false, quien];
  if (id) return (await q(`UPDATE contingencia_ficha SET escenario=$2, categoria=$3, disparador=$4, impacto=$5, pasos=$6, responsable=$7, contacto=$8, objetivo_min=$9, activa=$10,
    actualizado_por=$11, actualizado_en=now() WHERE id=$1 RETURNING id`, [id, ...v])).rows[0];
  return (await q(`INSERT INTO contingencia_ficha (escenario, categoria, disparador, impacto, pasos, responsable, contacto, objetivo_min, activa, actualizado_por)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`, v)).rows[0];
}
export async function borrarFicha(id) { await q('DELETE FROM contingencia_ficha WHERE id = $1', [id]); return { ok: true }; }

// ---------- simulacros ----------
export async function registrarSimulacro(b, { quien, usuarioId }) {
  const fecha = fechaOpc(b.fecha); if (!fecha) throw bad('Fecha inválida.');
  const ficha = +b.ficha_id || null;
  let escenario = txt(b.escenario, 200), objetivo = entOpc(b.objetivo_min);
  if (ficha) { const { rows: [f] } = await q('SELECT escenario, objetivo_min FROM contingencia_ficha WHERE id = $1', [ficha]); if (!f) throw bad('Ficha no encontrada.', 404); escenario = escenario || f.escenario; objetivo = objetivo ?? f.objetivo_min; }
  if (!escenario) throw bad('Elige la ficha o escribe el escenario.');
  return (await q(`INSERT INTO simulacro (ficha_id, escenario, fecha, turno_id, participantes, recuperacion_min, objetivo_min, resultado, hallazgos, acciones, registrado_por, usuario_id)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
  [ficha, escenario, fecha, txt(b.turno_id, 20), txt(b.participantes, 1000), entOpc(b.recuperacion_min), objetivo, RESULTADOS[b.resultado] ? b.resultado : 'con_observaciones',
    txt(b.hallazgos, 3000), txt(b.acciones, 3000), quien, usuarioId])).rows[0];
}
export async function borrarSimulacro(id) { await q('DELETE FROM simulacro WHERE id = $1', [id]); return { ok: true }; }
