// Avance del almacenamiento por hora, con la misma lógica de Control por hora: por turno (o día operativo) y por CD, las unidades
// almacenadas en cada hora (recepcion_almacenado, por la hora de F_MOD) contra la meta por hora del CD en ese turno. Si el CD no tiene
// meta, se compara con su promedio de esa hora en los 7 días anteriores. Lo pendiente por almacenar al cierre de cada hora sale de las
// lecturas de Por almacenar (cada una deja su total en cargas.resumen) y con eso se arma el balance del turno:
// pendiente al inicio + ingresó − almacenado = pendiente al cierre.
import { q } from '../db.js';
import { cat } from '../lib/catalogos.js';
import { instancia, diaOperativo, inicioHora } from '../lib/turnos.js';

const H = 3600e3;
const TS = `COALESCE(f_mod, dia + make_interval(hours => COALESCE(hora, 0)))`;
const CD = `COALESCE(NULLIF(cd, ''), 'Sin CD')`;
/** Zonas que cuentan como pendiente por almacenar en el Avance por hora (el resto de las zonas de Por almacenar no entra). */
export const ZONAS_PEND = ['DZI', 'ALM', 'DZD', '0INA'];

/** Metas de almacenamiento por CD y turno: { cd: { turno: unidades/hora } }. */
export async function metasAlm() {
  const { rows } = await q('SELECT cd, turno_id, unidades_hora FROM alm_metas');
  const m = {};
  for (const r of rows) (m[r.cd] ||= {})[r.turno_id] = r.unidades_hora;
  return m;
}

export async function guardarMetaAlm(cd, turno, valor) {
  const c = await cat();
  if (!cd) throw Object.assign(new Error('Falta el CD.'), { status: 400 });
  if (!c.turno[turno]) throw Object.assign(new Error(`Turno inválido: ${turno}`), { status: 400 });
  const v = Math.max(0, Math.round(Number(valor) || 0));
  if (!v) await q('DELETE FROM alm_metas WHERE cd = $1 AND turno_id = $2', [cd, turno]);
  else await q(`INSERT INTO alm_metas (cd, turno_id, unidades_hora) VALUES ($1, $2, $3)
    ON CONFLICT (cd, turno_id) DO UPDATE SET unidades_hora = EXCLUDED.unidades_hora, actualizado = now()`, [cd, turno, v]);
  return { cd, turno, unidades_hora: v };
}

async function ventana(fecha, turno) {
  const c = await cat();
  const inst = turno === 'dia' ? diaOperativo(fecha, c) : instancia(fecha, turno, c);
  const { rows: [ult] } = await q(`SELECT corte FROM cargas WHERE tipo = 'almacenado' ORDER BY id DESC LIMIT 1`);
  const corte = ult?.corte ? new Date(ult.corte).getTime() : null;
  const ahora = Date.now();
  // las horas posteriores a la última lectura de almacenados quedan «sin datos», no como incumplidas
  return { c, inst, corte, ahora, ref: corte ? Math.min(ahora, corte) : ahora };
}

export async function avanceAlmacenamiento(fecha, turno) {
  const { c, inst, corte, ahora, ref } = await ventana(fecha, turno);
  if (!inst) return { inst: null, rows: [] };
  const ini = new Date(inst.start), fin = new Date(inst.end);
  const turnoDe = (h) => (inst.turnoDeHora ? inst.turnoDeHora[h] : inst.turno);
  const [{ rows: mov }, { rows: prev }, { rows: lect }, metas] = await Promise.all([
    q(`SELECT ${CD} AS cd, date_trunc('hour', ${TS}) AS h, SUM(qty)::int AS u, COUNT(DISTINCT usuario)::int AS p, COUNT(DISTINCT lpn)::int AS lpns
       FROM recepcion_almacenado WHERE ${TS} >= $1 AND ${TS} < $2 GROUP BY 1, 2`, [ini, fin]),
    // promedio de referencia: misma hora del día en los 7 días anteriores (los días con algo almacenado en esas horas)
    q(`WITH x AS (SELECT ${CD} AS cd, ${TS} AS t, qty FROM recepcion_almacenado WHERE ${TS} >= $1 AND ${TS} < $2)
       SELECT cd, extract(hour FROM t)::int AS hh, SUM(qty)::float8 AS u, (SELECT COUNT(DISTINCT (t - make_interval(hours => $3::int))::date) FROM x)::int AS dias
       FROM x GROUP BY 1, 2`, [new Date(inst.start - 7 * 24 * H), ini, Math.min(...c.turnos.map((t) => t.hora_inicio))]),
    // lecturas de Por almacenar con el detalle por zona (las anteriores a ese detalle no sirven: solo traen el total de todas las zonas)
    q(`SELECT corte, resumen->'porZona' AS pz FROM cargas
       WHERE tipo = 'pendiente' AND corte >= $1 AND corte < $2 AND resumen ? 'porZona' ORDER BY corte`, [new Date(inst.start - 2 * H), fin]),
    metasAlm(),
  ]);
  const lecturas = lect.map((l) => ({ t: new Date(l.corte).getTime(), u: ZONAS_PEND.reduce((s, z) => s + (l.pz?.[z]?.u || 0), 0), ilpns: ZONAS_PEND.reduce((s, z) => s + (l.pz?.[z]?.ilpns || 0), 0) }))
    .filter((l) => l.t <= ahora);
  const acc = {};
  for (const r of mov) acc[`${r.cd}|${new Date(r.h).getTime()}`] = r;
  const promDe = {};
  for (const r of prev) promDe[`${r.cd}|${r.hh}`] = r.dias ? r.u / r.dias : 0;
  const diasRef = prev[0]?.dias || 0;
  const cur = inicioHora(ref), frac = Math.max(0.05, new Date(ref).getMinutes() / 60);
  const umbral = c.p.umbralDesvio ?? 0.85;

  // CD con almacenado en la ventana, con meta o con promedio de referencia; los de más volumen primero
  const cds = [...new Set([...mov.map((r) => r.cd), ...Object.keys(metas), ...prev.map((r) => r.cd)])];
  const rows = cds.map((cd) => {
    const cells = inst.horas.map((h) => {
      const v = acc[`${cd}|${h}`] || { u: 0, p: 0, lpns: 0 };
      const metaConf = (metas[cd] || {})[turnoDe(h)] || 0;
      const prom = Math.round(promDe[`${cd}|${new Date(h).getHours()}`] || 0);
      const metaH = metaConf || prom;
      const estado = h > cur ? 'fut' : h === cur ? 'cur' : 'done';
      const meta = estado === 'cur' ? Math.round(metaH * frac) : metaH;
      return { t: h, u: v.u, p: v.p, lpns: v.lpns, estado, metaHora: metaH, metaTipo: metaConf ? 'meta' : 'prom', meta, pct: meta && estado !== 'fut' ? v.u / meta : null };
    });
    const hechas = cells.filter((x) => x.estado !== 'fut');
    const u = hechas.reduce((s, x) => s + x.u, 0), mAc = hechas.reduce((s, x) => s + x.meta, 0);
    const pHoras = hechas.reduce((s, x) => s + x.p, 0);
    const ult = cells.filter((x) => x.estado === 'done').at(-1) || null;
    const metaConf = inst.turnoDeHora ? null : (metas[cd] || {})[inst.turno] || 0;
    return { cd, cells, u, lpns: hechas.reduce((s, x) => s + x.lpns, 0), mAc, pct: mAc ? u / mAc : null, metaHora: metaConf, conMeta: inst.turnoDeHora ? Object.keys(metas[cd] || {}).length > 0 : !!metaConf,
      personasHora: pHoras, prod: pHoras ? u / pHoras : null, ult, bajo: !!(ult && ult.pct !== null && ult.pct < umbral) };
  }).filter((r) => r.u > 0 || r.mAc > 0).sort((a, b) => b.u - a.u || b.mAc - a.mAc);

  // pendiente al cierre de cada hora: la última lectura de esa hora (o de hasta 2 h antes)
  const pendHora = inst.horas.map((h) => {
    if (h > cur) return { t: h, u: null };
    const l = lecturas.filter((x) => x.t < h + H).at(-1);
    return l && l.t >= h - 2 * H ? { t: h, u: l.u, ilpns: l.ilpns, fotoT: l.t } : { t: h, u: null };
  });

  // balance: entre la lectura del inicio (la última antes de empezar, o la primera del turno) y la última hasta ahora
  let balance = null;
  const lIni = lecturas.filter((x) => x.t <= inst.start).at(-1) || lecturas.find((x) => x.t >= inst.start);
  const lFin = lecturas.filter((x) => x.t <= Math.min(ahora, inst.end)).at(-1);
  if (lIni && lFin && lFin.t > lIni.t) {
    // almacenado desde las zonas del pendiente (DESDE = ubicación de origen, p. ej. ALM-00-000-14); el resto viene de otras zonas o sin origen
    const { rows: [a] } = await q(`SELECT COALESCE(SUM(qty) FILTER (WHERE upper(split_part(desde, '-', 1)) = ANY($3)), 0)::int AS u,
        COUNT(DISTINCT lpn) FILTER (WHERE upper(split_part(desde, '-', 1)) = ANY($3))::int AS lpns, COALESCE(SUM(qty), 0)::int AS total
      FROM recepcion_almacenado WHERE ${TS} > $1 AND ${TS} <= $2`, [new Date(lIni.t), new Date(lFin.t), ZONAS_PEND]);
    balance = { desde: lIni.t, hasta: lFin.t, lecturas: lecturas.filter((x) => x.t >= lIni.t && x.t <= lFin.t).length,
      pendIni: lIni.u, pendFin: lFin.u, ilpnIni: lIni.ilpns, ilpnFin: lFin.ilpns, almacenado: a.u, lpns: a.lpns, almacenadoTotal: a.total, ingreso: lFin.u - lIni.u + a.u, zonas: ZONAS_PEND,
      // si lo almacenado llega solo hasta una hora anterior a la última lectura del pendiente, el ingreso calculado queda corto
      almHasta: corte };
  }

  const u = rows.reduce((s, r) => s + r.u, 0), mAc = rows.reduce((s, r) => s + r.mAc, 0);
  const transcurridas = inst.horas.filter((h) => h <= cur).length;
  const pendActual = lecturas.at(-1) || null;
  return { inst: { ...inst, turnoDeHora: undefined }, cur, ref, corte, ahora, transcurridas, umbral, diasRef, rows, u, mAc, pct: mAc ? u / mAc : null,
    lpns: rows.reduce((s, r) => s + r.lpns, 0), ultT: inst.horas.filter((h) => h < cur).at(-1) || null,
    zonasPend: ZONAS_PEND, pendHora, balance, pendActual: pendActual ? { t: pendActual.t, u: pendActual.u, ilpns: pendActual.ilpns } : null };
}

/** Detalle por operación de un CD (todo el turno o una hora): unidades, LPN y personas-hora. */
export async function avanceOperaciones(fecha, turno, cd, hora) {
  const { inst } = await ventana(fecha, turno);
  if (!inst) return [];
  const desde = hora ? new Date(hora) : new Date(inst.start), hasta = hora ? new Date(hora + H) : new Date(inst.end);
  const { rows } = await q(`WITH x AS (SELECT COALESCE(NULLIF(operacion, ''), 'Sin operación') AS operacion, date_trunc('hour', ${TS}) AS h, usuario, lpn, qty
      FROM recepcion_almacenado WHERE ${CD} = $1 AND ${TS} >= $2 AND ${TS} < $3)
    SELECT operacion, SUM(qty)::int AS unidades, COUNT(DISTINCT lpn)::int AS lpns,
      (SELECT COUNT(*) FROM (SELECT DISTINCT h, usuario FROM x x2 WHERE x2.operacion = x.operacion AND usuario IS NOT NULL) y)::int AS personas_hora
    FROM x GROUP BY 1 ORDER BY 2 DESC`, [cd, desde, hasta]);
  return rows;
}
