// Continuidad → Plan de trabajo: planes de mejora por ejes con actividades (carta Gantt), avance y seguimiento semanal.
// Estado de cada actividad respecto de hoy:
//  · completa: avance 100 %;  · atrasada: pasó su fecha de fin sin completarse;  · por iniciar: aún no empieza;
//  · en riesgo: en curso con un avance más de 25 puntos bajo el esperado (el esperado crece parejo entre inicio y fin);
//  · en curso: el resto.
// El avance del plan y del eje se pondera por la duración en días de cada actividad (los hitos no pesan).
import { q, tx } from '../db.js';

const DIA = 864e5;
const bad = (m, status = 400) => Object.assign(new Error(m), { status });
const txt = (v, n = 500) => { const s = String(v ?? '').trim().slice(0, n); return s || null; };
const fechaOk = (v, nombre = 'fecha') => { if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v || ''))) throw bad(`Fecha inválida: ${nombre}.`); return v; };
const iso = (d) => (d instanceof Date ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : String(d).slice(0, 10));
const dias = (a, b) => Math.round((new Date(`${b}T12:00:00`) - new Date(`${a}T12:00:00`)) / DIA);
const hoyIso = () => iso(new Date());
export const COLORES = ['--blue', '--yellow', '--green', '--violet', '--teal', '--red', '--slate'];

function estadoActividad(a, hoy) {
  if (a.avance >= 100) return { estado: 'completa', esperado: 100 };
  if (a.fin < hoy) return { estado: 'atrasada', esperado: 100 };
  if (a.inicio > hoy) return { estado: 'por_iniciar', esperado: 0 };
  const esperado = a.hito ? 0 : Math.round(((dias(a.inicio, hoy) + 1) / (dias(a.inicio, a.fin) + 1)) * 100);
  return { estado: esperado - a.avance > 25 ? 'en_riesgo' : 'en_curso', esperado };
}
const pondera = (l) => {
  const peso = l.filter((a) => !a.hito).reduce((s, a) => s + a.duracion, 0);
  if (!peso) return { avance: null, esperado: null };
  return { avance: Math.round(l.filter((a) => !a.hito).reduce((s, a) => s + a.avance * a.duracion, 0) / peso),
    esperado: Math.round(l.filter((a) => !a.hito).reduce((s, a) => s + a.esperado * a.duracion, 0) / peso) };
};

export async function planes() {
  return (await q(`SELECT p.*, p.inicio::text AS inicio, (SELECT count(*)::int FROM plan_actividad a WHERE a.plan_id = p.id) AS actividades
    FROM plan p ORDER BY p.estado = 'cerrado', p.inicio DESC, p.id DESC`)).rows;
}

/** Plan completo: ejes, actividades con su estado, resumen, reuniones y compromisos */
export async function plan(id) {
  const { rows: [p] } = await q(`SELECT *, inicio::text AS inicio FROM plan WHERE id = $1`, [id]);
  if (!p) throw bad('Plan no encontrado.', 404);
  const [{ rows: ejes }, { rows: acts }, { rows: reus }, { rows: comps }] = await Promise.all([
    q('SELECT * FROM plan_eje WHERE plan_id = $1 ORDER BY orden, id', [id]),
    q(`SELECT a.*, a.inicio::text AS inicio, a.fin::text AS fin, pe.nombre AS responsable_nombre, pe.rol AS responsable_rol, em.nombre AS responsable_empresa
       FROM plan_actividad a LEFT JOIN personas pe ON pe.id = a.responsable_id LEFT JOIN empresas em ON em.id = pe.empresa_id
       WHERE a.plan_id = $1 ORDER BY a.orden, a.inicio, a.id`, [id]),
    q(`SELECT r.*, r.fecha::text AS fecha FROM plan_reunion r WHERE r.plan_id = $1 ORDER BY r.fecha DESC, r.id DESC`, [id]),
    q(`SELECT c.*, c.plazo::text AS plazo FROM plan_compromiso c WHERE c.plan_id = $1 ORDER BY c.estado, c.plazo NULLS LAST, c.id`, [id]),
  ]);
  const hoy = hoyIso();
  const actividades = acts.map((a) => ({ ...a, duracion: dias(a.inicio, a.fin) + 1, semanaIni: Math.floor(dias(p.inicio, a.inicio) / 7) + 1, semanaFin: Math.floor(dias(p.inicio, a.fin) / 7) + 1,
    responsable: a.responsable_nombre || a.responsable_txt || null, ...estadoActividad(a, hoy) }));
  const cuenta = (l, e) => l.filter((a) => a.estado === e).length;
  const ejesR = ejes.map((e) => { const l = actividades.filter((a) => a.eje_id === e.id); return { ...e, ...pondera(l), actividades: l.length, atrasadas: cuenta(l, 'atrasada'), enRiesgo: cuenta(l, 'en_riesgo') }; });
  const fin = iso(new Date(new Date(`${p.inicio}T12:00:00`).getTime() + (p.semanas * 7 - 1) * DIA));
  return {
    ...p, fin, hoy, semanaHoy: hoy >= p.inicio && hoy <= fin ? Math.floor(dias(p.inicio, hoy) / 7) + 1 : null, colores: COLORES,
    ejes: ejesR, actividades, reuniones: reus.map((r) => ({ ...r, compromisos: comps.filter((c) => c.reunion_id === r.id) })), compromisos: comps,
    resumen: { ...pondera(actividades), total: actividades.length, completas: cuenta(actividades, 'completa'), atrasadas: cuenta(actividades, 'atrasada'), enRiesgo: cuenta(actividades, 'en_riesgo'),
      proximosHitos: actividades.filter((a) => a.hito && a.avance < 100).sort((a, b) => a.inicio.localeCompare(b.inicio)).slice(0, 3).map((a) => ({ id: a.id, nombre: a.nombre, fecha: a.inicio, estado: a.estado })),
      compromisosAbiertos: comps.filter((c) => c.estado === 'abierto').length,
      compromisosVencidos: comps.filter((c) => c.estado === 'abierto' && c.plazo && c.plazo < hoy).length },
  };
}

// ---------- edición (co.plan.editar) ----------
export async function guardarPlan(id, b, quien) {
  const nombre = txt(b.nombre, 200); if (!nombre) throw bad('Ingresa el nombre del plan.');
  const inicio = fechaOk(b.inicio, 'inicio'), semanas = Math.min(104, Math.max(1, Math.round(+b.semanas || 12)));
  const estado = ['borrador', 'vigente', 'cerrado'].includes(b.estado) ? b.estado : 'borrador';
  if (id) return (await q('UPDATE plan SET nombre = $2, objetivo = $3, inicio = $4, semanas = $5, estado = $6 WHERE id = $1 RETURNING id', [id, nombre, txt(b.objetivo, 2000), inicio, semanas, estado])).rows[0];
  return (await q('INSERT INTO plan (nombre, objetivo, inicio, semanas, estado, creado_por) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [nombre, txt(b.objetivo, 2000), inicio, semanas, estado, quien])).rows[0];
}
export async function borrarPlan(id) { await q('DELETE FROM plan WHERE id = $1', [id]); return { ok: true }; }

export async function guardarEje(planId, id, b) {
  const nombre = txt(b.nombre, 120); if (!nombre) throw bad('Ingresa el nombre del eje.');
  const color = COLORES.includes(b.color) ? b.color : '--blue';
  const v = [nombre, color, txt(b.objetivo, 1000), txt(b.entregable, 500), txt(b.indicador, 500), txt(b.meta, 200), txt(b.responsable, 200), Math.round(+b.orden || 0)];
  if (id) return (await q('UPDATE plan_eje SET nombre=$2, color=$3, objetivo=$4, entregable=$5, indicador=$6, meta=$7, responsable=$8, orden=$9 WHERE id = $1 RETURNING id', [id, ...v])).rows[0];
  return (await q('INSERT INTO plan_eje (plan_id, nombre, color, objetivo, entregable, indicador, meta, responsable, orden) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id', [planId, ...v])).rows[0];
}
export async function borrarEje(id) { await q('DELETE FROM plan_eje WHERE id = $1', [id]); return { ok: true }; }

export async function guardarActividad(planId, id, b, quien) {
  const nombre = txt(b.nombre, 300); if (!nombre) throw bad('Ingresa el nombre de la actividad.');
  const inicio = fechaOk(b.inicio, 'inicio');
  const hito = !!b.hito;
  const fin = hito ? inicio : fechaOk(b.fin, 'fin');
  if (fin < inicio) throw bad('La fecha de fin no puede ser anterior al inicio.');
  const eje = +b.eje_id || null, resp = +b.responsable_id || null, dep = +b.depende_de || null;
  if (dep && dep === id) throw bad('Una actividad no puede depender de sí misma.');
  const v = [eje, nombre, inicio, fin, hito, resp, resp ? null : txt(b.responsable_txt, 200), txt(b.entregable, 500), dep, Math.round(+b.orden || 0)];
  if (id) return (await q(`UPDATE plan_actividad SET eje_id=$2, nombre=$3, inicio=$4, fin=$5, hito=$6, responsable_id=$7, responsable_txt=$8, entregable=$9, depende_de=$10, orden=$11
    WHERE id = $1 RETURNING id`, [id, ...v])).rows[0];
  return (await q(`INSERT INTO plan_actividad (plan_id, eje_id, nombre, inicio, fin, hito, responsable_id, responsable_txt, entregable, depende_de, orden, actualizado_por, actualizado_en)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,now()) RETURNING id`, [planId, ...v, quien])).rows[0];
}
export async function borrarActividad(id) { await q('DELETE FROM plan_actividad WHERE id = $1', [id]); return { ok: true }; }

/** Avance de una actividad: el responsable (su persona del Equipo) o quien edita el plan. Queda en el historial. */
export async function registrarAvance(id, b, { quien, usuarioId, personaId, editor }) {
  const { rows: [a] } = await q('SELECT responsable_id FROM plan_actividad WHERE id = $1', [id]);
  if (!a) throw bad('Actividad no encontrada.', 404);
  if (!editor && (!personaId || a.responsable_id !== personaId)) throw bad('Solo el responsable de la actividad o quien edita el plan puede actualizar su avance.', 403);
  const avance = Math.min(100, Math.max(0, Math.round(+b.avance)));
  if (!Number.isFinite(avance)) throw bad('Indica el avance (0 a 100).');
  const comentario = txt(b.comentario, 1000);
  await tx(async (c) => {
    await c.query('UPDATE plan_actividad SET avance = $2, comentario = COALESCE($3, comentario), actualizado_por = $4, actualizado_en = now() WHERE id = $1', [id, avance, comentario, quien]);
    await c.query('INSERT INTO plan_avance (actividad_id, avance, comentario, por, usuario_id) VALUES ($1,$2,$3,$4,$5)', [id, avance, comentario, quien, usuarioId]);
  });
  return { ok: true };
}
export async function historialAvance(id) {
  return (await q('SELECT avance, comentario, por, en FROM plan_avance WHERE actividad_id = $1 ORDER BY en DESC LIMIT 50', [id])).rows;
}

// ---------- seguimiento semanal ----------
export async function registrarReunion(planId, b, { quien, usuarioId }) {
  const fecha = fechaOk(b.fecha, 'fecha');
  const comps = (Array.isArray(b.compromisos) ? b.compromisos : []).map((x) => ({ texto: txt(x.texto, 500), responsable: txt(x.responsable, 200), plazo: /^\d{4}-\d{2}-\d{2}$/.test(x.plazo || '') ? x.plazo : null })).filter((x) => x.texto);
  if (!txt(b.acuerdos) && !comps.length) throw bad('Registra los acuerdos o al menos un compromiso.');
  return tx(async (c) => {
    const { rows: [r] } = await c.query('INSERT INTO plan_reunion (plan_id, fecha, asistentes, acuerdos, registrado_por, usuario_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
      [planId, fecha, txt(b.asistentes, 1000), txt(b.acuerdos, 4000), quien, usuarioId]);
    for (const x of comps) await c.query('INSERT INTO plan_compromiso (plan_id, reunion_id, texto, responsable, plazo) VALUES ($1,$2,$3,$4,$5)', [planId, r.id, x.texto, x.responsable, x.plazo]);
    return { id: r.id, compromisos: comps.length };
  });
}
export async function estadoCompromiso(id, estado, quien) {
  if (!['abierto', 'cerrado'].includes(estado)) throw bad('Estado inválido.');
  const { rowCount } = await q(`UPDATE plan_compromiso SET estado = $2, cerrado_por = CASE WHEN $2 = 'cerrado' THEN $3 END, cerrado_en = CASE WHEN $2 = 'cerrado' THEN now() END WHERE id = $1`, [id, estado, quien]);
  if (!rowCount) throw bad('Compromiso no encontrado.', 404);
  return { ok: true };
}
