// Plan de trabajo, paso 2: indicadores por eje. Los automáticos se calculan con los datos de la aplicación entre el inicio del
// plan y hoy (acumulado) y por cada semana del plan (tendencia); los manuales se cargan con fecha y se toma el último valor.
//  · entregas_a_tiempo: turnos programados ya terminados con entrega registrada hasta 60 min después del cierre del turno.
//  · entregas_confirmadas: entregas confirmadas por el jefe del turno siguiente.
//  · cortes_a_tiempo / cortes_validados: cortes de avance de las empresas externas (Reporte del turno / Monitoreo).
//  · asistencia_empresas: personas presentes sobre las comprometidas por las empresas externas.
//  · actividades_turno: actividades del turno (Continuidad) cerradas sobre las asignadas.
import { q } from '../db.js';
import { cat } from '../lib/catalogos.js';
import { instancia, turnosDelDia } from '../lib/turnos.js';
import { indicadoresEmpresas } from './reporteTurno.js';
import { coberturaRoles } from './contingencia.js';

export const FUENTES = {
  manual: 'Carga manual',
  entregas_a_tiempo: 'Turnos con entrega a tiempo (hasta 60 min después del cierre)',
  entregas_confirmadas: 'Entregas confirmadas por el turno siguiente',
  cortes_a_tiempo: 'Cortes de avance reportados a tiempo (empresas externas)',
  cortes_validados: 'Cortes de avance validados por Paris',
  asistencia_empresas: 'Asistencia de las empresas sobre lo comprometido',
  actividades_turno: 'Actividades del turno cerradas',
  roles_respaldo: 'Roles críticos con respaldo capacitado (matriz de polivalencia)',
  tiempo_recuperacion: 'Tiempo de recuperación promedio en simulacros (min)',
};
// unidad de las fuentes automáticas que no son porcentaje
const UNIDAD_FUENTE = { tiempo_recuperacion: 'min' };
const DIA = 864e5;
const bad = (m, status = 400) => Object.assign(new Error(m), { status });
const iso = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const t = (f) => new Date(`${f}T12:00:00`).getTime();
const txt = (v, n = 300) => { const s = String(v ?? '').trim().slice(0, n); return s || null; };

/** Valor de una fuente automática entre dos fechas (ambas incluidas): { valor (0-100), num, den } o null sin datos */
async function valorAuto(fuente, desde, hasta, c) {
  if (hasta < desde) return null;
  const pct = (num, den) => (den ? { valor: Math.round((num / den) * 1000) / 10, num, den } : null);
  if (fuente === 'entregas_a_tiempo' || fuente === 'entregas_confirmadas') {
    const { rows: hos } = await q(`SELECT fecha::text AS fecha, turno_id, min(entregado_en) AS entregado, bool_or(estado = 'confirmado') AS confirmado
      FROM handovers WHERE fecha BETWEEN $1 AND $2 GROUP BY 1, 2`, [desde, hasta]);
    const ahora = Date.now();
    let den = 0, num = 0;
    for (let d = t(desde); d <= t(hasta); d += DIA) {
      const f = iso(d);
      for (const turno of turnosDelDia(f, c)) {
        const inst = instancia(f, turno, c);
        if (inst.end > ahora) continue;
        const h = hos.find((x) => x.fecha === f && x.turno_id === turno);
        if (fuente === 'entregas_a_tiempo') { den++; if (h && new Date(h.entregado).getTime() <= inst.end + 60 * 60e3) num++; }
        else if (h) { den++; if (h.confirmado) num++; }
      }
    }
    return pct(num, den);
  }
  if (fuente === 'cortes_a_tiempo' || fuente === 'cortes_validados') {
    const dias = Math.round((t(hasta) - t(desde)) / DIA) + 1;
    const r = await indicadoresEmpresas({ dias, hasta });
    if (r.desde > hasta) return null;
    const s = (k) => r.empresas.reduce((a, e) => a + e[k], 0);
    return fuente === 'cortes_a_tiempo' ? pct(s('aTiempo'), s('esperados')) : pct(s('validados'), s('esperados') - s('sinReporte'));
  }
  if (fuente === 'asistencia_empresas') {
    const { rows: [a] } = await q('SELECT COALESCE(sum(presentes), 0)::int AS p, COALESCE(sum(comprometida), 0)::int AS c FROM asistencia_empresa WHERE fecha BETWEEN $1 AND $2', [desde, hasta]);
    return pct(a.p, a.c);
  }
  if (fuente === 'roles_respaldo') {
    // foto de la matriz al cierre del período: roles de criticidad alta cubiertos (sin roles, sin dato)
    const r = await coberturaRoles(hasta);
    return pct(r.resumen.criticosCubiertos, r.resumen.criticos);
  }
  if (fuente === 'tiempo_recuperacion') {
    const { rows: [a] } = await q('SELECT avg(recuperacion_min)::float8 AS m, count(recuperacion_min)::int AS n FROM simulacro WHERE fecha BETWEEN $1 AND $2', [desde, hasta]);
    return a.n ? { valor: Math.round(a.m * 10) / 10, num: a.n, den: null } : null;
  }
  if (fuente === 'actividades_turno') {
    const { rows: [a] } = await q(`SELECT count(*) FILTER (WHERE estado = 'cerrada')::int AS c, count(*)::int AS n FROM tareas WHERE fecha BETWEEN $1 AND $2 AND estado <> 'traspasada'`, [desde, hasta]);
    return pct(a.c, a.n);
  }
  return null;
}

const semaforo = (i, v) => {
  if (v === null || v === undefined || i.meta === null || i.meta === undefined) return null;
  const meta = Number(i.meta);
  const ok = i.sentido === 'menor' ? v <= meta : v >= meta;
  if (ok) return 'ok';
  const brecha = Math.abs(v - meta) / Math.max(1, Math.abs(meta));
  return brecha <= 0.1 ? 'cerca' : 'lejos';
};

/** Indicadores del plan con su valor acumulado, semáforo y la serie por semana */
export async function indicadoresPlan(planId) {
  const { rows: [p] } = await q('SELECT id, inicio::text AS inicio, semanas FROM plan WHERE id = $1', [planId]);
  if (!p) throw bad('Plan no encontrado.', 404);
  const c = await cat();
  const hoy = iso(Date.now());
  const finPlan = iso(t(p.inicio) + (p.semanas * 7 - 1) * DIA);
  const hasta = hoy < finPlan ? hoy : finPlan;
  const semanas = [];
  for (let s = 0; s < p.semanas; s++) { const a = iso(t(p.inicio) + s * 7 * DIA); if (a > hoy) break; const b = iso(t(a) + 6 * DIA); semanas.push({ s: s + 1, desde: a, hasta: b < hasta ? b : hasta }); }
  const [{ rows: inds }, { rows: vals }] = await Promise.all([
    q('SELECT * FROM plan_indicador WHERE plan_id = $1 ORDER BY eje_id NULLS LAST, orden, id', [planId]),
    q(`SELECT v.*, v.fecha::text AS fecha FROM plan_indicador_valor v JOIN plan_indicador i ON i.id = v.indicador_id WHERE i.plan_id = $1 ORDER BY v.fecha, v.id`, [planId]),
  ]);
  const cache = new Map();
  const auto = async (f, a, b) => { const k = `${f}|${a}|${b}`; if (!cache.has(k)) cache.set(k, await valorAuto(f, a, b, c)); return cache.get(k); };
  const out = [];
  for (const i of inds) {
    const meta = i.meta === null ? null : Number(i.meta);
    let actual = null, serie = [], registros = [];
    if (i.fuente === 'manual') {
      registros = vals.filter((v) => v.indicador_id === i.id).map((v) => ({ ...v, valor: Number(v.valor) }));
      const ult = registros.at(-1);
      actual = ult ? { valor: ult.valor, fecha: ult.fecha } : null;
      serie = semanas.map((w) => { const v = registros.filter((x) => x.fecha <= w.hasta).at(-1); return { s: w.s, valor: v && v.fecha >= w.desde ? v.valor : null }; });
    } else if (FUENTES[i.fuente]) {
      actual = p.inicio <= hasta ? await auto(i.fuente, p.inicio, hasta) : null;
      for (const w of semanas) serie.push({ s: w.s, ...((await auto(i.fuente, w.desde, w.hasta)) || { valor: null }) });
    }
    out.push({ ...i, meta, fuenteNombre: FUENTES[i.fuente] || i.fuente, actual, estado: semaforo({ ...i, meta }, actual?.valor), serie, registros: registros.slice(-10).reverse() });
  }
  return { planId, desde: p.inicio, hasta, fuentes: FUENTES, indicadores: out };
}

export async function guardarIndicador(planId, id, b) {
  const nombre = txt(b.nombre, 200); if (!nombre) throw bad('Ingresa el nombre del indicador.');
  const fuente = FUENTES[b.fuente] ? b.fuente : 'manual';
  const meta = b.meta === '' || b.meta === null || b.meta === undefined || !Number.isFinite(+b.meta) ? null : +b.meta;
  const v = [+b.eje_id || null, nombre, fuente, fuente === 'manual' ? txt(b.unidad, 20) || '%' : UNIDAD_FUENTE[fuente] || '%', b.sentido === 'menor' ? 'menor' : 'mayor', meta, Math.round(+b.orden || 0)];
  if (id) return (await q('UPDATE plan_indicador SET eje_id=$2, nombre=$3, fuente=$4, unidad=$5, sentido=$6, meta=$7, orden=$8 WHERE id = $1 RETURNING id', [id, ...v])).rows[0];
  return (await q('INSERT INTO plan_indicador (plan_id, eje_id, nombre, fuente, unidad, sentido, meta, orden) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id', [planId, ...v])).rows[0];
}
export async function borrarIndicador(id) { await q('DELETE FROM plan_indicador WHERE id = $1', [id]); return { ok: true }; }

export async function registrarValor(id, b, { quien, usuarioId }) {
  const { rows: [i] } = await q('SELECT fuente FROM plan_indicador WHERE id = $1', [id]);
  if (!i) throw bad('Indicador no encontrado.', 404);
  if (i.fuente !== 'manual') throw bad('Este indicador se calcula solo con los datos de la aplicación.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.fecha || ''))) throw bad('Fecha inválida.');
  if (b.valor === '' || b.valor === null || b.valor === undefined || !Number.isFinite(+b.valor)) throw bad('Ingresa el valor.');
  await q('INSERT INTO plan_indicador_valor (indicador_id, fecha, valor, comentario, registrado_por, usuario_id) VALUES ($1,$2,$3,$4,$5,$6)', [id, b.fecha, +b.valor, txt(b.comentario, 500), quien, usuarioId]);
  return { ok: true };
}
