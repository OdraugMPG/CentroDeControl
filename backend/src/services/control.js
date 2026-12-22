// Control por hora: unidades que salieron de cada etapa en cada hora, contra la meta.
import { q } from '../db.js';
import { cat } from '../lib/catalogos.js';
import { instancia, diaOperativo, inicioHora } from '../lib/turnos.js';

export async function ultimoCortePedidos() {
  const r = (await q(`SELECT corte FROM cargas WHERE tipo = 'pedidos' ORDER BY corte DESC LIMIT 1`)).rows[0];
  return r ? new Date(r.corte).getTime() : null;
}

// Momento de referencia: ahora, o el corte de la última extracción si es anterior
// (las horas posteriores al último dato se muestran como "sin datos", no como incumplidas).
export async function referencia() {
  const corte = await ultimoCortePedidos();
  const ahora = Date.now();
  return { ahora, corte, ref: corte ? Math.min(ahora, corte) : ahora };
}

export async function controlPorHora(fecha, turno, refInfo, { pendiente = false } = {}) {
  const c = await cat();
  const inst = turno === 'dia' ? diaOperativo(fecha, c) : instancia(fecha, turno, c);
  if (!inst) return { inst: null, rows: [] };
  const { ref, corte, ahora } = refInfo || await referencia();
  const [mov, pers] = await Promise.all([
    q(`SELECT area_origen AS area, date_trunc('hour', fecha_hora) AS h, SUM(qty) AS u
       FROM movimientos_etapa WHERE fecha_hora >= $1 AND fecha_hora < $2 GROUP BY 1, 2`, [new Date(inst.start), new Date(inst.end)]),
    q(`SELECT area_origen AS area, date_trunc('hour', fecha_hora) AS h, COUNT(DISTINCT usuario) AS p
       FROM movimientos_etapa WHERE fecha_hora >= $1 AND fecha_hora < $2 AND usuario IS NOT NULL GROUP BY 1, 2`, [new Date(inst.start), new Date(inst.end)])
  ]);
  // pendiente al cierre de cada hora: unidades en cada etapa según la última foto de pedidos de esa hora
  // (si en esa hora no hubo lectura, la última anterior de hasta 2 h antes; si no, sin dato)
  const pend = {}, fotoDe = {};
  if (pendiente) {
    const { rows: F } = await q(`SELECT id, corte FROM cargas WHERE tipo = 'pedidos' AND corte >= $1 AND corte < $2 AND corte <= $3 ORDER BY corte`,
      [new Date(inst.start - 2 * 3600e3), new Date(inst.end), new Date(ref)]);
    for (const h of inst.horas) {
      const f = F.filter((x) => new Date(x.corte).getTime() < h + 3600e3).at(-1);
      if (f && new Date(f.corte).getTime() >= h - 2 * 3600e3) fotoDe[h] = { id: f.id, corte: new Date(f.corte).getTime() };
    }
    const ids = [...new Set(Object.values(fotoDe).map((x) => x.id))];
    if (ids.length) {
      const { rows } = await q('SELECT carga_id, area, SUM(qty)::int AS u FROM pedido_tareas WHERE carga_id = ANY($1) GROUP BY 1, 2', [ids]);
      for (const r of rows) pend[r.carga_id + '|' + r.area] = r.u;
    }
  }
  const acc = {};
  mov.rows.forEach(r => { acc[r.area + '|' + new Date(r.h).getTime()] = { u: r.u, p: 0 }; });
  pers.rows.forEach(r => { const k = r.area + '|' + new Date(r.h).getTime(); if (acc[k]) acc[k].p = r.p; });

  const cur = inicioHora(ref), frac = Math.max(0.05, new Date(ref).getMinutes() / 60);
  const areas = [...c.etapas.map(e => e.area), ...new Set(mov.rows.map(r => r.area).filter(a => !c.etapa[a]))];
  const turnoDe = h => inst.turnoDeHora ? inst.turnoDeHora[h] : inst.turno;
  const umbral = c.p.umbralDesvio ?? 0.85;

  const rows = areas.map(a => {
    const e = c.etapa[a] || { nombre: a, fase: 'Despacho', orden: 99 };
    const cells = inst.horas.map(h => {
      const v = acc[a + '|' + h] || { u: 0, p: 0 };
      const metaH = (c.metas[a] || {})[turnoDe(h)] || 0;
      const estado = h > cur ? 'fut' : h === cur ? 'cur' : 'done';
      const meta = estado === 'fut' ? metaH : estado === 'cur' ? Math.round(metaH * frac) : metaH;
      const fo = estado !== 'fut' ? fotoDe[h] : null;
      return { t: h, u: v.u, p: v.p, estado, metaHora: metaH, meta, pct: meta && estado !== 'fut' ? v.u / meta : null,
        ...(pendiente ? { pend: fo ? pend[fo.id + '|' + a] || 0 : null, fotoT: fo ? fo.corte : null } : {}) };
    });
    const hechas = cells.filter(x => x.estado !== 'fut');
    const u = hechas.reduce((s, x) => s + x.u, 0), mAc = hechas.reduce((s, x) => s + x.meta, 0);
    const pHoras = hechas.reduce((s, x) => s + x.p, 0);
    const ult = cells.filter(x => x.estado === 'done').at(-1) || null;
    return { area: a, nombre: e.nombre, fase: e.fase, metaHora: inst.turnoDeHora ? null : (c.metas[a] || {})[inst.turno] || 0,
      cells, u, mAc, pct: mAc ? u / mAc : null, personasHora: pHoras, prod: pHoras ? u / pHoras : null, ult,
      bajo: ult && ult.pct !== null && ult.pct < umbral };
  });
  const u = rows.reduce((s, r) => s + r.u, 0), mAc = rows.reduce((s, r) => s + r.mAc, 0);
  const transcurridas = inst.horas.filter(h => h <= cur).length;
  const ultT = inst.horas.filter(h => h < cur).at(-1) || null;
  const balance = pendiente ? await balanceTurno(inst, ref, c, cur) : null;
  return { inst, ref, corte, ahora, cur, frac, rows, u, mAc, pct: mAc ? u / mAc : null, transcurridas, ultT, umbral, balance };
}

export async function porOperacion(fecha, turno, area, hora) {
  const c = await cat();
  const inst = turno === 'dia' ? diaOperativo(fecha, c) : instancia(fecha, turno, c);
  const desde = hora ? new Date(+hora) : new Date(inst.start);
  const hasta = hora ? new Date(+hora + 3600000) : new Date(inst.end);
  const { rows } = await q(`SELECT COALESCE(operacion, '(sin operación)') AS operacion, SUM(qty) AS unidades,
      COUNT(DISTINCT (date_trunc('hour', fecha_hora), usuario)) FILTER (WHERE usuario IS NOT NULL) AS personas_hora
    FROM movimientos_etapa WHERE area_origen = $1 AND fecha_hora >= $2 AND fecha_hora < $3
    GROUP BY 1 ORDER BY 2 DESC`, [area, desde, hasta]);
  return rows;
}

// ---- Balance del turno: picking realizado y entregado (sale del área de Picking, Consolidación y Empaque) ----
// La vista de pedidos deja de mostrar un cartón cuando se empaca o se paletiza, mucho antes de Palid: lo entregado es lo que sale
// de la vista o pasa a Despacho desde las etapas del área. El picking realizado es lo que sale de Picking pendiente.
export const FASES_AREA = ['Picking', 'Consolidación', 'Empaque'];
const PENDIENTE = '01_Picking_Pendiente';
async function balanceTurno(inst, ref, c, cur) {
  const delArea = (a) => FASES_AREA.includes(c.etapa[a]?.fase);
  const fin = Math.min(ref, inst.end);
  // foto de inicio: la última hasta el comienzo del turno (de hasta 3 h antes) o, si no hay, la primera del turno; de cierre: la última hasta ahora
  const { rows: F } = await q(`SELECT id, corte FROM cargas WHERE tipo = 'pedidos' AND corte >= $1 AND corte <= $2 ORDER BY corte`,
    [new Date(inst.start - 3 * 3600e3), new Date(fin)]);
  if (!F.length) return null;
  const ini = F.filter((x) => new Date(x.corte).getTime() <= inst.start).at(-1) || F[0], ult = F.at(-1);
  const enTurno = F.filter((x) => new Date(x.corte).getTime() >= new Date(ini.corte).getTime());
  const ids = enTurno.map((x) => x.id);
  const [{ rows: W }, { rows: N }, { rows: M }] = await Promise.all([
    q('SELECT carga_id, area, SUM(qty)::int AS u FROM pedido_tareas WHERE carga_id = ANY($1) GROUP BY 1, 2', [[ini.id, ult.id]]),
    // tareas nuevas en cada lectura (no estaban en la anterior): lo liberado en el turno
    q(`WITH f AS (SELECT id, lag(id) OVER (ORDER BY corte) AS prev FROM cargas WHERE id = ANY($1))
      SELECT b.area, SUM(b.qty)::int AS u FROM f JOIN pedido_tareas b ON b.carga_id = f.id
      WHERE f.prev IS NOT NULL AND NOT EXISTS (SELECT 1 FROM pedido_tareas a WHERE a.carga_id = f.prev AND a.task_key = b.task_key) GROUP BY 1`, [ids]),
    q(`SELECT area_origen, area_destino, date_trunc('hour', fecha_hora) AS h, SUM(qty)::int AS u FROM movimientos_etapa
      WHERE fecha_hora > $1 AND fecha_hora <= $2 GROUP BY 1, 2, 3`, [ini.corte, ult.corte]),
  ]);
  const wip = (id, f) => W.filter((r) => r.carga_id === id && f(r.area)).reduce((s, r) => s + r.u, 0);
  const proceso = (a) => a !== PENDIENTE && delArea(a);
  const entregaPorHora = {};
  let picking = 0, entregado = 0, aDespacho = 0;
  for (const m of M) {
    const h = new Date(m.h).getTime();
    if (m.area_origen === PENDIENTE) picking += m.u;
    if (delArea(m.area_origen) && (m.area_destino === 'SALIDA' || c.etapa[m.area_destino]?.fase === 'Despacho')) {
      entregado += m.u; entregaPorHora[h] = (entregaPorHora[h] || 0) + m.u;
      if (m.area_destino !== 'SALIDA') aDespacho += m.u;
    }
  }
  return {
    desde: new Date(ini.corte).getTime(), hasta: new Date(ult.corte).getTime(), lecturas: enTurno.length,
    pendIni: wip(ini.id, (a) => a === PENDIENTE), pendFin: wip(ult.id, (a) => a === PENDIENTE),
    procIni: wip(ini.id, proceso), procFin: wip(ult.id, proceso),
    liberado: N.filter((r) => r.area === PENDIENTE).reduce((s, r) => s + r.u, 0),
    nuevasEnProceso: N.filter((r) => proceso(r.area)).reduce((s, r) => s + r.u, 0),
    picking, entregado, aDespacho, salioDeVista: entregado - aDespacho,
    entregaPorHora: inst.horas.map((h) => ({ t: h, u: h > cur ? null : entregaPorHora[h] || 0 })),
  };
}
