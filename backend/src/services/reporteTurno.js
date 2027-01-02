// Reporte del turno (empresas externas) y monitoreo (supervisores Paris).
// Cada turno se divide en cortes de N horas (parámetro horasCorte, 2 por defecto). En cada corte la empresa reporta por
// proceso las unidades, la dotación y los bloqueos; al lado se muestra lo que registró Active en esa misma ventana
// (movimientos de las etapas de despacho agrupados por fase, y lo almacenado). El supervisor Paris valida u observa cada
// corte; una observación vuelve a la empresa, que corrige y reporta de nuevo. Un corte vencido hace más de 20 min sin
// reporte queda atrasado.
import { q } from '../db.js';
import { cat } from '../lib/catalogos.js';
import { instancia, turnosDelDia } from '../lib/turnos.js';

export const PROCESOS = ['Picking', 'Consolidación', 'Empaque', 'Despacho', 'Almacenamiento', 'Inventario', 'Otro'];
const H = 3600e3, GRACIA = 20 * 60e3;
const TS = `COALESCE(f_mod, dia + make_interval(hours => COALESCE(hora, 0)))`;
const bad = (m, status = 400) => Object.assign(new Error(m), { status });
const txt = (v, n = 500) => { const s = String(v ?? '').trim().slice(0, n); return s || null; };
const ent = (v) => (v === '' || v === null || v === undefined || !Number.isFinite(+v) ? null : Math.max(0, Math.round(+v)));

/** Cortes del turno: ventanas de horasCorte horas desde el inicio del turno */
export function cortesDe(fecha, turno, c) {
  const inst = instancia(fecha, turno, c);
  const paso = Math.max(1, Math.min(8, Number(c.p.horasCorte) || 2)) * H;
  const cortes = [];
  for (let t = inst.start; t < inst.end; t += paso) cortes.push({ ini: t, fin: Math.min(t + paso, inst.end) });
  return { inst, cortes, horas: paso / H };
}

/** Empresas activas que operan el turno (sin regla de turnos = todos) */
export async function empresasDelTurno(turno) {
  return (await q(`SELECT e.id, e.nombre FROM empresas e LEFT JOIN rotacion_empresa r ON r.empresa_id = e.id
    WHERE e.activo AND (r.turnos IS NULL OR $1 = ANY(r.turnos)) ORDER BY e.nombre`, [turno])).rows;
}

/** Unidades de Active por corte y proceso: lo que salió de cada etapa de despacho (por fase) y lo almacenado */
async function activePorCorte(inst, cortes, c) {
  const [{ rows: mov }, { rows: alm }] = await Promise.all([
    q(`SELECT area_origen AS area, date_trunc('hour', fecha_hora) AS h, SUM(qty)::int AS u FROM movimientos_etapa
       WHERE fecha_hora >= $1 AND fecha_hora < $2 GROUP BY 1, 2`, [new Date(inst.start), new Date(inst.end)]),
    q(`SELECT date_trunc('hour', ${TS}) AS h, SUM(qty)::int AS u FROM recepcion_almacenado WHERE ${TS} >= $1 AND ${TS} < $2 GROUP BY 1`,
      [new Date(inst.start), new Date(inst.end)]).catch(() => ({ rows: [] })),
  ]);
  const m = {};
  const sumar = (t, proceso, u) => { const k = cortes.find((x) => t >= x.ini && t < x.fin); if (k) m[`${k.ini}|${proceso}`] = (m[`${k.ini}|${proceso}`] || 0) + (u || 0); };
  for (const r of mov) { const fase = c.etapa[r.area]?.fase; if (PROCESOS.includes(fase)) sumar(new Date(r.h).getTime(), fase, r.u); }
  for (const r of alm) sumar(new Date(r.h).getTime(), 'Almacenamiento', r.u);
  return m;
}

/** Estado de un corte para una empresa: futuro, en curso, por reportar, atrasado, reportado, validado u observado */
function estadoCorte(k, filas, ahora) {
  if (filas.length) return filas.some((f) => f.estado === 'observado') ? 'observado' : filas.every((f) => f.estado === 'validado') ? 'validado' : 'reportado';
  if (ahora < k.ini) return 'futuro';
  if (ahora < k.fin) return 'en_curso';
  return ahora >= k.fin + GRACIA ? 'atrasado' : 'por_reportar';
}

/** Cortes de un turno con lo reportado por una o varias empresas, lo de Active y la asistencia de cada empresa */
export async function cortesTurno(fecha, turno, empresas) {
  const c = await cat();
  const { inst, cortes, horas } = cortesDe(fecha, turno, c);
  const ids = empresas.map((e) => e.id);
  const [act, { rows: rep }, { rows: asis }] = await Promise.all([
    activePorCorte(inst, cortes, c),
    q('SELECT * FROM reporte_corte WHERE fecha = $1 AND turno_id = $2 AND empresa_id = ANY($3) ORDER BY corte_ini, proceso', [fecha, turno, ids]),
    q('SELECT * FROM asistencia_empresa WHERE fecha = $1 AND turno_id = $2 AND empresa_id = ANY($3)', [fecha, turno, ids]),
  ]);
  const ahora = Date.now();
  const porEmpresa = empresas.map((e) => {
    const lista = cortes.map((k) => {
      const filas = rep.filter((r) => r.empresa_id === e.id && new Date(r.corte_ini).getTime() === k.ini)
        .map((r) => ({ ...r, active: act[`${k.ini}|${r.proceso}`] ?? null }));
      return { ...k, estado: estadoCorte(k, filas, ahora), filas,
        active: Object.fromEntries(PROCESOS.map((p) => [p, act[`${k.ini}|${p}`] ?? null]).filter(([, v]) => v !== null)) };
    });
    const vencidos = lista.filter((k) => k.fin <= ahora);
    return { empresa: e, cortes: lista, asistencia: asis.find((a) => a.empresa_id === e.id) || null,
      resumen: { esperados: vencidos.length, reportados: vencidos.filter((k) => k.filas.length).length, atrasados: lista.filter((k) => k.estado === 'atrasado').length,
        observados: lista.filter((k) => k.estado === 'observado').length, validados: lista.filter((k) => k.estado === 'validado').length } };
  });
  return { fecha, turno, inst: { start: inst.start, end: inst.end, programado: inst.programado }, horasCorte: horas, procesos: PROCESOS, causas: c.causas.map((x) => x.nombre), porEmpresa };
}

/** Panel de monitoreo: todos los turnos del día y cada empresa que los opera */
export async function monitoreo(fecha) {
  const c = await cat();
  const turnos = turnosDelDia(fecha, c);
  const out = [];
  for (const t of turnos) {
    const empresas = await empresasDelTurno(t);
    const [r, { rows: tar }, { rows: hos }] = await Promise.all([
      cortesTurno(fecha, t, empresas),
      q(`SELECT t.id, t.titulo, t.categoria, t.estado, t.resultado, t.motivo, t.plazo, t.cerrado_por, t.cerrado_en, t.revision, t.revisado_por, t.observacion_rev,
          e.nombre AS empresa FROM tareas t LEFT JOIN usuarios u ON u.id = COALESCE(t.resultado_usuario, t.cerrado_por_usuario)
          LEFT JOIN personas p ON p.id = u.persona_id LEFT JOIN empresas e ON e.id = p.empresa_id
         WHERE t.fecha = $1 AND t.turno_id = $2 AND t.estado <> 'traspasada' ORDER BY t.id`, [fecha, t]),
      q(`SELECT h.id, h.estado, h.jefe, h.entregado_en, h.jefe_entrante, h.confirmado_en, e.nombre AS empresa FROM handovers h
         LEFT JOIN empresas e ON e.id = h.empresa_id WHERE h.fecha = $1 AND h.turno_id = $2 ORDER BY h.entregado_en`, [fecha, t]),
    ]);
    const ahora = Date.now();
    out.push({ ...r, tareas: { total: tar.length, cerradas: tar.filter((x) => x.estado === 'cerrada').length,
      noEjecutadas: tar.filter((x) => x.resultado === 'no_ejecutada').length,
      vencidas: tar.filter((x) => x.estado === 'abierta' && x.plazo && new Date(x.plazo).getTime() < ahora).length,
      porValidar: tar.filter((x) => x.resultado && !x.revision).length, lista: tar }, entregas: hos });
  }
  return { fecha, turnos: out };
}

/** La empresa reporta (o corrige) un corte: una fila por proceso con algo informado */
export async function guardarCorte(b, { empresaId, quien, usuarioId }) {
  const c = await cat();
  const fecha = b.fecha, turno = b.turno;
  const { cortes } = cortesDe(fecha, turno, c);
  const k = cortes.find((x) => x.ini === Number(b.corte_ini));
  if (!k) throw bad('El corte no corresponde a ese turno.');
  if (Date.now() < k.ini) throw bad('Ese corte aún no empieza.');
  const filas = (Array.isArray(b.filas) ? b.filas : []).filter((f) => PROCESOS.includes(f.proceso))
    .map((f) => ({ proceso: f.proceso, unidades: ent(f.unidades), dotacion: ent(f.dotacion), bloqueos: txt(f.bloqueos, 120), comentario: txt(f.comentario, 500) }))
    .filter((f) => f.unidades !== null || f.dotacion !== null || f.bloqueos || f.comentario);
  if (!filas.length) throw bad('Informa al menos un proceso: unidades, dotación, bloqueo o comentario.');
  const { rows: val } = await q(`SELECT proceso FROM reporte_corte WHERE fecha = $1 AND turno_id = $2 AND empresa_id = $3 AND corte_ini = $4 AND estado = 'validado'`,
    [fecha, turno, empresaId, new Date(k.ini)]);
  const bloqueados = new Set(val.map((x) => x.proceso));
  let n = 0;
  for (const f of filas) {
    if (bloqueados.has(f.proceso)) continue;   // lo validado por Paris ya no se modifica
    await q(`INSERT INTO reporte_corte (fecha, turno_id, empresa_id, corte_ini, corte_fin, proceso, unidades, dotacion, bloqueos, comentario, reportado_por, usuario_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
      ON CONFLICT (fecha, turno_id, empresa_id, corte_ini, proceso) DO UPDATE SET unidades = $7, dotacion = $8, bloqueos = $9, comentario = $10,
        reportado_por = $11, usuario_id = $12, reportado_en = now(), estado = 'reportado', revisado_por = NULL, revisado_usuario = NULL, revisado_en = NULL`,
    [fecha, turno, empresaId, new Date(k.ini), new Date(k.fin), f.proceso, f.unidades, f.dotacion, f.bloqueos, f.comentario, quien, usuarioId]);
    n++;
  }
  return { guardadas: n, validadasSinCambio: bloqueados.size };
}

/** Personas comprometidas y presentes de la empresa en el turno */
export async function guardarAsistenciaEmpresa(b, { empresaId, quien, usuarioId }) {
  const comp = ent(b.comprometida) ?? 0, pres = ent(b.presentes) ?? 0;
  await q(`INSERT INTO asistencia_empresa (fecha, turno_id, empresa_id, comprometida, presentes, comentario, confirmado_por, usuario_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
    ON CONFLICT (fecha, turno_id, empresa_id) DO UPDATE SET comprometida = $4, presentes = $5, comentario = $6, confirmado_por = $7, usuario_id = $8, confirmado_en = now()`,
  [b.fecha, b.turno, empresaId, comp, pres, txt(b.comentario, 500), quien, usuarioId]);
  return { ok: true };
}

/** El supervisor Paris valida u observa un corte de una empresa (todas sus filas) */
export async function revisarCorte(b, { quien, usuarioId }) {
  const accion = b.accion === 'observar' ? 'observado' : b.accion === 'validar' ? 'validado' : null;
  if (!accion) throw bad('Acción inválida.');
  const obs = txt(b.observacion, 500);
  if (accion === 'observado' && !obs) throw bad('Escribe qué hay que corregir.');
  const { rowCount } = await q(`UPDATE reporte_corte SET estado = $6, revisado_por = $7, revisado_usuario = $8, revisado_en = now(),
      observacion = CASE WHEN $6 = 'observado' THEN $9 ELSE observacion END
    WHERE fecha = $1 AND turno_id = $2 AND empresa_id = $3 AND corte_ini = $4 AND ($5::text IS NULL OR proceso = $5)`,
  [b.fecha, b.turno, +b.empresa_id, new Date(Number(b.corte_ini)), txt(b.proceso, 40), accion, quien, usuarioId, obs]);
  if (!rowCount) throw bad('No hay nada reportado en ese corte.', 404);
  return { revisadas: rowCount, estado: accion };
}

// ---------- Fase 3: entrega con cifras, validación de actividades e indicadores por empresa ----------
const fmtN = (v) => Number(v || 0).toLocaleString('es-CL');

/** Cifras del turno para prellenar la entrega: asistencia por empresa, avance reportado contra Active, cortes y actividades */
export async function resumenTurno(fecha, turno) {
  const empresas = await empresasDelTurno(turno);
  const r = await cortesTurno(fecha, turno, empresas);
  const { rows: tar } = await q(`SELECT titulo, estado, resultado, motivo FROM tareas WHERE fecha = $1 AND turno_id = $2 AND estado <> 'traspasada'`, [fecha, turno]);
  // Active es del CD completo: es el mismo en todas las empresas, se toma de la primera
  const active = {};
  for (const k of r.porEmpresa[0]?.cortes || []) for (const [p, u] of Object.entries(k.active)) active[p] = (active[p] || 0) + u;
  const empresasC = r.porEmpresa.map((e) => {
    const rep = {};
    for (const k of e.cortes) for (const f of k.filas) if (f.unidades !== null) rep[f.proceso] = (rep[f.proceso] || 0) + f.unidades;
    const bloqueos = [...new Set(e.cortes.flatMap((k) => k.filas.map((f) => f.bloqueos).filter(Boolean)))];
    return { empresa: e.empresa.nombre, asistencia: e.asistencia ? { comprometida: e.asistencia.comprometida, presentes: e.asistencia.presentes } : null,
      cortes: { total: e.cortes.length, ...e.resumen }, reportado: rep, bloqueos };
  });
  const act = { total: tar.length, hechas: tar.filter((x) => x.estado === 'cerrada').length,
    noEjecutadas: tar.filter((x) => x.resultado === 'no_ejecutada').map((x) => ({ titulo: x.titulo, motivo: x.motivo })) };
  const cifras = { fecha, turno, generado: new Date().toISOString(), empresas: empresasC, active, actividades: act };
  const procesos = [...new Set([...Object.keys(active), ...empresasC.flatMap((e) => Object.keys(e.reportado))])];
  const lineas = [
    ...empresasC.map((e) => `${e.empresa}: asistencia ${e.asistencia ? `${e.asistencia.presentes}/${e.asistencia.comprometida}` : 'sin confirmar'} · cortes reportados ${e.cortes.reportados}/${e.cortes.esperados}`
      + `${e.cortes.atrasados ? `, ${e.cortes.atrasados} atrasados` : ''}${e.cortes.observados ? `, ${e.cortes.observados} observados` : ''}`
      + `${Object.keys(e.reportado).length ? ` · reportó ${Object.entries(e.reportado).map(([p, u]) => `${p} ${fmtN(u)}`).join(', ')}` : ''}`
      + `${e.bloqueos.length ? ` · bloqueos: ${e.bloqueos.join(', ')}` : ''}.`),
    procesos.length ? `Active (todo el CD): ${procesos.map((p) => `${p} ${fmtN(active[p])}`).join(', ')}.` : '',
    `Actividades: ${act.hechas}/${act.total} hechas${act.noEjecutadas.length ? `; no se pudieron ${act.noEjecutadas.length}: ${act.noEjecutadas.map((x) => `${x.titulo} (${x.motivo})`).join('; ')}` : ''}.`,
  ].filter(Boolean);
  return { texto: lineas.join('\n'), cifras };
}

/** Indicadores por empresa en los últimos «dias» días: puntualidad de los cortes, revisión de Paris, asistencia y actividades */
export async function indicadoresEmpresas({ dias = 30, hasta } = {}) {
  const c = await cat();
  const D = Math.min(120, Math.max(1, Math.round(+dias || 30)));
  const fin = /^\d{4}-\d{2}-\d{2}$/.test(hasta || '') ? hasta : new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
  // se mide desde que empezó el reporte (parámetro reporteDesde o el primer corte reportado): antes no había a quién exigirle
  const { rows: [pr] } = await q('SELECT min(fecha)::text AS f FROM reporte_corte');
  const desdeReporte = /^\d{4}-\d{2}-\d{2}$/.test(c.p.reporteDesde || '') ? c.p.reporteDesde : pr?.f || fin;
  const ini0 = new Date(new Date(`${fin}T12:00:00Z`).getTime() - (D - 1) * 864e5).toISOString().slice(0, 10);
  const ini = ini0 < desdeReporte ? desdeReporte : ini0;
  const [{ rows: emps }, { rows: rep }, { rows: asis }, { rows: tar }] = await Promise.all([
    q(`SELECT e.id, e.nombre, r.turnos FROM empresas e LEFT JOIN rotacion_empresa r ON r.empresa_id = e.id WHERE e.activo ORDER BY e.nombre`),
    q(`SELECT fecha::text AS fecha, turno_id, empresa_id, corte_ini, corte_fin, min(primer_reporte_en) AS primero,
         bool_and(estado = 'validado') AS validado, bool_or(estado = 'observado') AS observado, array_remove(array_agg(DISTINCT bloqueos), NULL) AS bloqueos
       FROM reporte_corte WHERE fecha BETWEEN $1 AND $2 GROUP BY 1, 2, 3, 4, 5`, [ini, fin]),
    q(`SELECT fecha::text AS fecha, turno_id, empresa_id, comprometida, presentes FROM asistencia_empresa WHERE fecha BETWEEN $1 AND $2`, [ini, fin]),
    q(`SELECT t.fecha::text AS fecha, t.turno_id, t.resultado, t.motivo, t.revision, p.empresa_id FROM tareas t
         JOIN usuarios u ON u.id = COALESCE(t.resultado_usuario, t.cerrado_por_usuario) JOIN personas p ON p.id = u.persona_id
       WHERE t.fecha BETWEEN $1 AND $2 AND p.empresa_id IS NOT NULL AND t.resultado IS NOT NULL`, [ini, fin]),
  ]);
  const ahora = Date.now();
  const detalle = [];
  const out = emps.map((e) => ({ empresa: e.nombre, id: e.id, turnos: 0, esperados: 0, aTiempo: 0, tarde: 0, sinReporte: 0, validados: 0, observados: 0,
    comprometida: 0, presentes: 0, conAsistencia: 0, hechas: 0, noEjecutadas: 0, actObservadas: 0, bloqueos: {}, motivos: {} }));
  const porId = new Map(out.map((o) => [o.id, o]));
  for (let t = new Date(`${ini}T12:00:00Z`).getTime(); t <= new Date(`${fin}T12:00:00Z`).getTime(); t += 864e5) {
    const f = new Date(t).toISOString().slice(0, 10);
    for (const turno of turnosDelDia(f, c)) {
      const { cortes } = cortesDe(f, turno, c);
      const vencidos = cortes.filter((k) => k.fin + GRACIA <= ahora);
      if (!vencidos.length) continue;
      for (const e of emps.filter((x) => !x.turnos || x.turnos.includes(turno))) {
        const o = porId.get(e.id);
        const d = { fecha: f, turno, empresa: e.nombre, esperados: vencidos.length, aTiempo: 0, tarde: 0, sinReporte: 0, observados: 0, validados: 0, comprometida: null, presentes: null };
        for (const k of vencidos) {
          const g = rep.find((x) => x.fecha === f && x.turno_id === turno && x.empresa_id === e.id && new Date(x.corte_ini).getTime() === k.ini);
          if (!g) { d.sinReporte++; continue; }
          if (new Date(g.primero).getTime() <= k.fin + GRACIA) d.aTiempo++; else d.tarde++;
          if (g.validado) d.validados++;
          if (g.observado) d.observados++;
          for (const b of g.bloqueos || []) o.bloqueos[b] = (o.bloqueos[b] || 0) + 1;
        }
        const a = asis.find((x) => x.fecha === f && x.turno_id === turno && x.empresa_id === e.id);
        if (a) { d.comprometida = a.comprometida; d.presentes = a.presentes; o.conAsistencia++; o.comprometida += a.comprometida; o.presentes += a.presentes; }
        o.turnos++;
        for (const kk of ['esperados', 'aTiempo', 'tarde', 'sinReporte', 'validados', 'observados']) o[kk] += d[kk];
        detalle.push(d);
      }
    }
  }
  for (const x of tar) {
    const o = porId.get(x.empresa_id); if (!o) continue;
    if (x.resultado === 'ejecutada') o.hechas++; else { o.noEjecutadas++; if (x.motivo) o.motivos[x.motivo] = (o.motivos[x.motivo] || 0) + 1; }
    if (x.revision === 'observada') o.actObservadas++;
  }
  const top = (m) => Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, n]) => ({ k, n }));
  const empresas = out.filter((o) => o.turnos).map((o) => ({ ...o, bloqueos: top(o.bloqueos), motivos: top(o.motivos),
    pctATiempo: o.esperados ? o.aTiempo / o.esperados : null, pctSinReporte: o.esperados ? o.sinReporte / o.esperados : null,
    pctValidados: o.esperados - o.sinReporte ? o.validados / (o.esperados - o.sinReporte) : null,
    pctAsistencia: o.comprometida ? o.presentes / o.comprometida : null, pctConAsistencia: o.turnos ? o.conAsistencia / o.turnos : null }));
  return { desde: ini, hasta: fin, dias: D, empresas, detalle };
}

/** Excel de indicadores por empresa: resumen y detalle por día y turno (base para revisar cumplimiento y cobros) */
export async function archivoIndicadoresEmpresas(p = {}) {
  const { libro } = await import('../gestion/services/tareas.js');
  const r = await indicadoresEmpresas(p);
  const P = (v) => (v === null || v === undefined ? '' : Math.round(v * 1000) / 10);
  const res = [[`Indicadores por empresa externa del ${r.desde} al ${r.hasta}`], [],
    ['Empresa', 'Turnos operados', 'Cortes esperados', 'A tiempo', 'Tarde', 'Sin reporte', '% a tiempo', '% sin reporte', 'Validados', 'Observados', '% validados',
      'Turnos con asistencia', 'Comprometidas', 'Presentes', '% asistencia', 'Actividades hechas', 'No se pudieron', 'Actividades observadas', 'Bloqueos más frecuentes', 'Motivos más frecuentes'],
    ...r.empresas.map((e) => [e.empresa, e.turnos, e.esperados, e.aTiempo, e.tarde, e.sinReporte, P(e.pctATiempo), P(e.pctSinReporte), e.validados, e.observados, P(e.pctValidados),
      e.conAsistencia, e.comprometida, e.presentes, P(e.pctAsistencia), e.hechas, e.noEjecutadas, e.actObservadas,
      e.bloqueos.map((x) => `${x.k} (${x.n})`).join('; '), e.motivos.map((x) => `${x.k} (${x.n})`).join('; ')])];
  const det = [['Fecha', 'Turno', 'Empresa', 'Cortes esperados', 'A tiempo', 'Tarde', 'Sin reporte', 'Validados', 'Observados', 'Comprometidas', 'Presentes', 'Faltan'],
    ...r.detalle.map((d) => [d.fecha, d.turno, d.empresa, d.esperados, d.aTiempo, d.tarde, d.sinReporte, d.validados, d.observados, d.comprometida ?? '', d.presentes ?? '',
      d.comprometida !== null ? Math.max(0, d.comprometida - d.presentes) : ''])];
  return { buffer: libro([['Resumen', res, [16, 10, 10, 9, 8, 10, 10, 11, 10, 10, 11, 12, 12, 10, 11, 12, 11, 12, 40, 40]], ['Detalle', det, [11, 8, 16, 10, 9, 8, 10, 10, 10, 12, 10, 8]]]),
    nombre: `Indicadores_empresas_${r.desde}_${r.hasta}.xlsx` };
}
