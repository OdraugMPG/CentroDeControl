// Auditoría · Alertas tempranas: desviaciones del proceso en Active que pueden terminar en reclamo.
// Por orden y SKU se comparan las unidades de cada etapa (Pick → Putwall → Salida del putwall → Empaque → Carga). Cada
// diferencia es una desviación; se cruza con los reclamos de despacho incompleto o equivocado para medir cuánto más
// reclaman esas órdenes, y las que aún no tienen reclamo quedan en una lista para revisarlas antes.
import { q, pool } from '../db.js';
import { libro } from '../gestion/services/tareas.js';
import { reconstruirResumen, estadoResumen } from './diagnosticoReclamos.js';
import { cat } from '../lib/catalogos.js';
import { conEmpresas, mapaEmpresas, nombreEmpresa } from './usuariosEmpresa.js';

const SIS_SQL = `'^(system|parimheuser|sys|integra|interfaz|batch)'`;
const SUBTIPOS = `('Despacho Incompleto', 'Despacho Equivocado')`;
// horas que se dejan fuera al final de los datos: esas órdenes aún están en proceso y parecerían incompletas
// (salvo las que ya tienen todos sus cartones cargados: esas terminaron y entran siempre)
const MARGEN_H = 36;

export const TIPOS = [
  { k: 'putwall', col: 'd_putwall', nombre: 'No llega completo al putwall', etapa: 'Pick → Putwall', accion: 'Contar el tote contra la pantalla al ubicar; si falta una unidad, no cerrar la celda y buscarla antes de seguir.' },
  { k: 'salida', col: 'd_salida', nombre: 'Queda en el putwall', etapa: 'Putwall → Salida', accion: 'Barrido de celdas al cierre de cada ola y turno: ninguna celda con unidades puede quedar sin responsable.' },
  { k: 'empaque', col: 'd_empaque', nombre: 'No se empaca completo', etapa: 'Salida → Empaque', accion: 'Bloquear el cierre del cartón si las unidades empacadas no cuadran con las que salieron del putwall.' },
  { k: 'estaciones', col: 'd_estaciones', nombre: 'Cartón empacado en dos estaciones (más de 20 min abierto)', etapa: 'Empaque', accion: 'No partir un cartón entre estaciones: si falta un SKU, dejar la caja y sus unidades juntas en una estación o trasladarla con registro, y verificar el contenido antes de cerrarla.' },
  { k: 'carga', col: 'd_carga', nombre: 'Se carga con menos unidades', etapa: 'Empaque → Carga', accion: 'Revisar los cartones divididos antes de cargar: confirmar que el resto de las unidades también salió.' },
  { k: 'reubica', col: 'd_reubica', nombre: 'Se re-ubica en el putwall después de salir', etapa: 'Putwall → Salida', accion: 'La celda se cerró con una unidad registrada que no estaba: no confirmar la ubicación sin dejar la unidad en la celda y revisar quién hizo la primera ubicación.' },
  { k: 'cero', col: 'd_cero', nombre: 'Pick en cero (no se encontró)', etapa: 'Pick', accion: 'Conteo de la ubicación el mismo día y aviso a servicio al cliente antes del despacho.' },
];
const ALGUNA = `(${TIPOS.map((x) => x.col).join(' OR ')})`;
const DIMS = {
  muro: ['Muro del putwall', 'muros'],
  ubica: ['Quién ubica en el putwall', 'ops_putwall'],
  saca: ['Quién saca del putwall', 'ops_salida'],
  estacion: ['Estación de empaque', 'estaciones'],
  empacador: ['Empacador', 'empacadores'],
  picker: ['Picker', 'pickers'],
};

let construyendo = null;
let ultimoError = null;
export function reconstruirAlertas() {
  if (!construyendo) {
    ultimoError = null;
    construyendo = construir().catch((e) => { ultimoError = e.message; throw e; }).finally(() => { construyendo = null; });
  }
  return construyendo;
}

async function construir() {
  const r0 = await estadoResumen();
  if (r0.desactualizado) await reconstruirResumen();
  const c = await cat();
  const primero = Math.min(...c.turnos.map((x) => Number(x.hora_inicio)));
  const hh = `(CASE WHEN extract(hour FROM f.fp) < ${primero} THEN extract(hour FROM f.fp) + 24 ELSE extract(hour FROM f.fp) END)`;
  const turno = c.turnos.length
    ? `CASE ${c.turnos.map((x) => `WHEN ${hh} >= ${Number(x.hora_inicio)} AND ${hh} < ${Number(x.hora_inicio) + Number(x.duracion_h)} THEN '${String(x.id).replace(/'/g, "''")}'`).join(' ')} ELSE '—' END`
    : `'—'`;
  const cn = await pool.connect();
  try {
    await cn.query("SET work_mem = '256MB'");
    await cn.query('BEGIN');
    await cn.query(`CREATE TEMP TABLE _os ON COMMIT DROP AS SELECT orden, sku,
        coalesce(sum(cantidad) FILTER (WHERE trx IN ('Transaccion_Pick_Multi', 'Transaccion_OSR_Pick_Multi')), 0) AS pm,
        coalesce(sum(cantidad) FILTER (WHERE trx = 'Transaccion_Ubicar_Panal'), 0) AS ub,
        coalesce(sum(cantidad) FILTER (WHERE trx LIKE 'Transaccion_Salida_Panal%'), 0) AS sa,
        coalesce(sum(cantidad) FILTER (WHERE trx IN ('Pack From Tote', 'Empa_Tote_Mono')), 0) AS pk,
        coalesce(sum(cantidad) FILTER (WHERE tipo_trx = 'Pick'), 0) AS pick,
        count(*) FILTER (WHERE tipo_trx = 'Pick' AND cantidad = 0 AND usuario !~* ${SIS_SQL}) AS cero,
        min(fecha_act) FILTER (WHERE tipo_trx = 'Pick' AND cantidad > 0) AS fp,
        bool_or(trx LIKE 'Pick_Etiqueta%') AS et,
        -- re-ubicación: una ubicación en el putwall posterior a la primera salida del mismo SKU de la orden
        min(fecha_act) FILTER (WHERE trx LIKE 'Transaccion_Salida_Panal%') AS fsa,
        max(fecha_act) FILTER (WHERE trx = 'Transaccion_Ubicar_Panal') AS fub,
        (array_agg(usuario ORDER BY fecha_act) FILTER (WHERE trx = 'Transaccion_Ubicar_Panal'))[1] AS u_ub1,
        bool_or(trx ~ 'Multi') AS es_multi, bool_or(trx ~ 'Mono') AS es_mono
      FROM actividad_alm WHERE orden IS NOT NULL AND sku IS NOT NULL
        AND (tipo_trx = 'Pick' OR trx IN ('Pack From Tote', 'Empa_Tote_Mono', 'Transaccion_Ubicar_Panal') OR trx LIKE 'Transaccion_Salida_Panal%')
      GROUP BY 1, 2`);
    // una unidad que falta en un registro intermedio pero sí se empacó no está perdida (p. ej. pedidos en volumen que van
    // del pick directo a empaque, sin pasar por el putwall): se compara también contra lo empacado
    await cn.query(`CREATE TEMP TABLE _o ON COMMIT DROP AS SELECT orden, min(fp) AS fp,
        CASE WHEN bool_or(es_multi) THEN 'Multi' WHEN bool_or(es_mono) THEN 'Mono' WHEN bool_or(et) THEN 'Pick a etiqueta' ELSE 'Otro' END AS flujo,
        bool_or(pm > 0 AND pk < pm AND ub < pm) AS d_putwall,
        bool_or(pm > 0 AND ub >= pm AND sa < ub AND pk < ub) AS d_salida,
        bool_or(pm > 0 AND ub >= pm AND sa >= ub AND pk < sa AND NOT et) AS d_empaque,
        bool_or(cero > 0 AND pick = 0) AS d_cero,
        bool_or(fsa IS NOT NULL AND fub > fsa) AS d_reubica,
        array_agg(DISTINCT u_ub1) FILTER (WHERE fsa IS NOT NULL AND fub > fsa AND u_ub1 IS NOT NULL) AS ops_reubica,
        sum(CASE WHEN pm = 0 THEN 0 WHEN ub < pm THEN greatest(least(pm - ub, pm - pk), 0) WHEN sa < ub THEN greatest(least(ub - sa, ub - pk), 0) WHEN pk < sa AND NOT et THEN sa - pk ELSE 0 END) AS faltan,
        string_agg(sku, ', ') FILTER (WHERE (pm > 0 AND ((ub < pm AND pk < pm) OR (ub >= pm AND sa < ub AND pk < ub) OR (ub >= pm AND sa >= ub AND pk < sa AND NOT et))) OR (cero > 0 AND pick = 0) OR (fsa IS NOT NULL AND fub > fsa)) AS skus
      FROM _os GROUP BY 1`);
    await cn.query(`CREATE TEMP TABLE _c ON COMMIT DROP AS SELECT orden,
        array_agg(contenedor ORDER BY contenedor) AS cartones,
        bool_or(NOT cancelado AND u_load < unidades) AS d_carga,
        bool_or(NOT cancelado AND loads = 0) AS d_sinload,
        bool_or(cancelado) AS canc,
        sum(greatest(unidades - u_load, 0)) FILTER (WHERE NOT cancelado) AS f_carga
      FROM actividad_carton WHERE orden IS NOT NULL GROUP BY 1`);
    await cn.query('CREATE INDEX ON _c (orden)');
    // cartones empacados en dos o más estaciones con más de 20 min entre el primer y el último empaque
    await cn.query(`CREATE TEMP TABLE _pe ON COMMIT DROP AS SELECT orden, bool_or(n > 1 AND dur > interval '20 minutes') AS d FROM (
        SELECT orden, contenedor, count(DISTINCT ubic_obj) AS n, max(fecha_act) - min(fecha_act) AS dur FROM actividad_alm
        WHERE trx IN ('Pack From Tote', 'Empa_Tote_Mono') AND orden IS NOT NULL AND ubic_obj IS NOT NULL GROUP BY 1, 2) x GROUP BY 1`);
    await cn.query('CREATE INDEX ON _pe (orden)');
    // personas y lugares de cada orden (juntando todos sus cartones)
    const cols = Object.values(DIMS).map(([, col]) => col);
    for (const col of cols) {
      await cn.query(`CREATE TEMP TABLE _d_${col} ON COMMIT DROP AS SELECT orden, array_agg(DISTINCT v) AS l FROM actividad_carton a, unnest(a.${col}) v WHERE orden IS NOT NULL GROUP BY 1`);
    }
    await cn.query('TRUNCATE actividad_orden');
    const { rows: [fin] } = await cn.query('SELECT max(fecha_act) AS h FROM actividad_alm');
    // una orden con un cartón cancelado se vuelve a pickear: sus diferencias de putwall y empaque no son pérdidas
    await cn.query(`INSERT INTO actividad_orden (orden, f_pick, turno, d_putwall, d_salida, d_empaque, d_carga, d_cero, d_sinload, varios, faltan, skus, cartones, ${cols.join(', ')}, flujo, d_reubica, ops_reubica, d_estaciones)
      SELECT f.orden, f.fp, ${turno}, f.d_putwall AND NOT coalesce(x.canc, false), f.d_salida AND NOT coalesce(x.canc, false), f.d_empaque AND NOT coalesce(x.canc, false),
        coalesce(x.d_carga, false), f.d_cero, coalesce(x.d_sinload, false), coalesce(cardinality(x.cartones) > 1, false),
        CASE WHEN coalesce(x.canc, false) THEN 0 ELSE f.faltan END + coalesce(x.f_carga, 0), f.skus, x.cartones, ${cols.map((col) => `_d_${col}.l`).join(', ')}, f.flujo, coalesce(f.d_reubica, false), f.ops_reubica, coalesce(pe.d, false)
      FROM _o f LEFT JOIN _c x ON x.orden = f.orden LEFT JOIN _pe pe ON pe.orden = f.orden ${cols.map((col) => `LEFT JOIN _d_${col} ON _d_${col}.orden = f.orden`).join(' ')}
      WHERE f.fp IS NOT NULL AND (f.fp < (SELECT max(fecha_act) FROM actividad_alm) - interval '${MARGEN_H} hours'
        -- una orden con todos sus cartones ya cargados terminó su proceso: entra aunque sea reciente
        OR (x.orden IS NOT NULL AND NOT coalesce(x.d_sinload, true) AND coalesce(cardinality(x.cartones), 0) > 0))`);
    const { rows: [n] } = await cn.query('SELECT count(*)::int AS n, min(f_pick) AS d FROM actividad_orden');
    await cn.query('UPDATE actividad_orden_info SET construido = now(), ordenes = $1, desde = $2, hasta = $3 WHERE id = 1', [n.n, n.d, fin.h]);
    await cn.query('COMMIT');
    return n.n;
  } catch (e) {
    await cn.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    cn.release();
  }
}

export async function estadoAlertas() {
  const { rows: [i] } = await q(`SELECT construido, ordenes, desde::text, hasta::text,
      (SELECT max(cargado_en) FROM actividad_archivo) AS ultima_carga FROM actividad_orden_info WHERE id = 1`);
  return { ...(i || {}), desactualizado: !i?.construido || (i.ultima_carga && new Date(i.ultima_carga) > new Date(i.construido)), construyendo: !!construyendo, error: ultimoError };
}

const fechaOk = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : null);
const sumarDias = (f, n) => new Date(new Date(`${f}T12:00:00Z`).getTime() + n * 86400000).toISOString().slice(0, 10);
// órdenes con reclamo de despacho incompleto o equivocado (por los cartones del reclamo)
const CTE_REC = `rec AS (SELECT DISTINCT a.orden FROM reclamo r CROSS JOIN LATERAL unnest(r.cartones) x
    JOIN actividad_carton a ON a.contenedor = upper(trim(x)) WHERE r.subtipo IN ${SUBTIPOS} AND a.orden IS NOT NULL)`;

async function periodo(p, info) {
  const fin = String(info.hasta).slice(0, 10);
  // por defecto: los últimos 14 días con datos
  const hasta = fechaOk(p.hasta) || fin;
  const desde = fechaOk(p.desde) || sumarDias(hasta, -13);
  return { desde, hasta, fin: sumarDias(hasta, 1) };
}

// CD de origen de cada picker: reparto de las unidades que pickeó en el período según la ubicación del pick. OSR y RCI por
// su prefijo; el resto por el pasillo en el maestro de ubicaciones (igual que en el diagnóstico de reclamos)
const cacheCd = new Map();
async function cdDePickers(pickers, per, version) {
  if (!pickers.length) return new Map();
  const k = JSON.stringify([pickers, per.desde, per.fin, version]);
  if (cacheCd.has(k)) return cacheCd.get(k);
  const [{ rows }, { rows: pm }] = await Promise.all([
    q(`SELECT usuario, upper(left(ubic_ant, 3)) AS p, sum(cantidad)::float8 AS u FROM actividad_alm
      WHERE fecha_act >= $1 AND fecha_act < $2 AND tipo_trx = 'Pick' AND cantidad > 0 AND usuario = ANY($3) GROUP BY 1, 2`, [per.desde, per.fin, pickers]),
    q('SELECT left(ubicacion, 3) AS p, min(upper(trim(cd))) AS cd FROM gestion.ubic_maestro WHERE cd IS NOT NULL GROUP BY 1'),
  ]);
  const pasillo = new Map(pm.map((x) => [x.p, x.cd]));
  const m = new Map();
  for (const x of rows) {
    const cd = !x.p ? 'Sin ubicación' : x.p === 'OSR' || x.p === 'RCI' ? x.p : pasillo.get(x.p) || x.p;
    const o = m.get(x.usuario) || m.set(x.usuario, new Map()).get(x.usuario);
    o.set(cd, (o.get(cd) || 0) + x.u);
  }
  // los CD con menos de 5% de las unidades del picker no se muestran
  const out = new Map([...m].map(([u, o]) => {
    const tot = [...o.values()].reduce((a, b) => a + b, 0) || 1;
    const l = [...o].sort((a, b) => b[1] - a[1]).filter(([, n], i) => i === 0 || n / tot >= 0.05);
    return [u, l.length === 1 && l[0][1] / tot >= 0.95 ? l[0][0] : l.map(([cd, n]) => `${cd} ${Math.round((n / tot) * 100)}%`).join(' · ')];
  }));
  if (cacheCd.size > 20) cacheCd.clear();
  cacheCd.set(k, out);
  return out;
}

// tipos de orden por los que se puede filtrar (lista cerrada: va directo en la consulta)
const FLUJOS = ['Mono', 'Multi', 'Pick a etiqueta'];

/**
 * «Dónde se concentra»: % de órdenes con desviación por muro, operario, estación o picker. Se calcula aparte (y se guarda unos
 * minutos) para que cambiar la dimensión no recalcule toda la vista.
 */
const cacheDim = new Map();
async function concentracionDe(p, info, per) {
  const flujo = FLUJOS.includes(p.flujo) ? p.flujo : '';
  const tipoSel = TIPOS.find((x) => x.k === p.tipo) || null;
  const colSel = tipoSel ? tipoSel.col : ALGUNA;
  const dimK = DIMS[p.dim] ? p.dim : 'muro';
  const [dimNombre, dimCol] = DIMS[dimK];
  const k = JSON.stringify([per.desde, per.fin, flujo, tipoSel?.k || '', dimK, String(info.construido)]);
  const c = cacheDim.get(k);
  if (c && Date.now() - c.t < 10 * 60000) return c.r;
  const { rows: dim } = await q(`SELECT v AS k, count(*)::int AS ordenes, count(*) FILTER (WHERE ${colSel})::int AS desvios
      FROM actividad_orden o, unnest(o.${dimCol}) v WHERE o.f_pick >= $1 AND o.f_pick < $2${flujo ? ` AND o.flujo = '${flujo}'` : ''} GROUP BY 1`, [per.desde, per.fin]);
  const mediaDim = dim.reduce((a, x) => a + x.desvios, 0) / (dim.reduce((a, x) => a + x.ordenes, 0) || 1);
  let concentracion = dim.filter((x) => x.ordenes >= 100 && x.desvios > 0)
    .map((x) => ({ ...x, pct: x.ordenes ? x.desvios / x.ordenes : 0, veces: mediaDim ? x.desvios / x.ordenes / mediaDim : null, exceso: x.desvios - x.ordenes * mediaDim }))
    .sort((a, b) => b.exceso - a.exceso).slice(0, 15);
  if (dimK === 'picker') {
    const cds = await cdDePickers(concentracion.map((x) => x.k), per, info.construido);
    concentracion = concentracion.map((x) => ({ ...x, cd: cds.get(x.k) || '—' }));
  }
  if (['picker', 'ubica', 'saca', 'empacador'].includes(dimK)) {
    const emp = await mapaEmpresas();
    concentracion = concentracion.map((x) => ({ ...x, empresa: emp.get(String(x.k).toLowerCase()) || '—' }));
  }
  const r = { dim: dimK, dimNombre, dims: Object.entries(DIMS).map(([kk, [n]]) => [kk, n]), concentracion, mediaDim };
  if (cacheDim.size > 60) cacheDim.clear();
  cacheDim.set(k, { t: Date.now(), r });
  return r;
}

/** Solo «Dónde se concentra» (la pantalla lo pide aparte al cambiar de dimensión) */
export async function concentracion(p = {}) {
  const info = await estadoAlertas();
  if (!info.construido) return { sinDatos: true };
  return { ...(await concentracionDe(p, info, await periodo(p, info))), tipo: TIPOS.find((x) => x.k === p.tipo)?.k || '' };
}

const cacheAl = new Map();
export async function alertas(p = {}) {
  const info = await estadoAlertas();
  // la primera vez (o con actividad nueva) se arma en segundo plano
  if (info.desactualizado && !info.construyendo && !info.error) reconstruirAlertas().catch((e) => console.error('alertas del proceso:', e.message));
  if (!info.construido) return { sinDatos: true, info: { ...info, construyendo: !!construyendo } };
  const per = await periodo(p, info);
  const kAl = JSON.stringify([per.desde, per.fin, p.flujo || '', p.tipo || '', p.dim || '', p.limite || '', String(info.construido), !!construyendo]);
  const cAl = cacheAl.get(kAl);
  if (cAl && Date.now() - cAl.t < 5 * 60000) return cAl.r;
  const arg = [per.desde, per.fin];
  const flujo = FLUJOS.includes(p.flujo) ? p.flujo : '';
  const soloFlujo = flujo ? ` AND o.flujo = '${flujo}'` : '';
  const W = `o.f_pick >= $1 AND o.f_pick < $2${soloFlujo}`;
  const tipoSel = TIPOS.find((x) => x.k === p.tipo) || null;
  const colSel = tipoSel ? tipoSel.col : ALGUNA;

  const cont = TIPOS.map((x) => `count(*) FILTER (WHERE ${x.col})::int AS "${x.k}"`).join(', ');
  const [{ rows: [tot] }, { rows: dias }, { rows: turnos }, C, { rows: efecto }, { rows: lista }, { rows: semanas }, { rows: porFlujo }] = await Promise.all([
    q(`WITH ${CTE_REC} SELECT count(*)::int AS ordenes, count(*) FILTER (WHERE ${ALGUNA})::int AS con_desvio, ${cont},
        coalesce(sum(faltan) FILTER (WHERE ${ALGUNA}), 0)::int AS faltan,
        count(*) FILTER (WHERE ${ALGUNA} AND r.orden IS NULL)::int AS sin_reclamo,
        count(*) FILTER (WHERE ${ALGUNA} AND r.orden IS NOT NULL)::int AS con_reclamo,
        count(*) FILTER (WHERE d_sinload)::int AS sinload, count(*) FILTER (WHERE varios)::int AS varios
      FROM actividad_orden o LEFT JOIN rec r ON r.orden = o.orden WHERE ${W}`, arg),
    q(`SELECT f_pick::date::text AS d, count(*)::int AS ordenes, count(*) FILTER (WHERE ${ALGUNA})::int AS con_desvio, ${cont}
      FROM actividad_orden o WHERE ${W} GROUP BY 1 ORDER BY 1`, arg),
    q(`SELECT turno AS k, count(*)::int AS ordenes, count(*) FILTER (WHERE ${colSel})::int AS desvios FROM actividad_orden o WHERE ${W} GROUP BY 1 ORDER BY 1`, arg),
    concentracionDe(p, info, per),
    // cuánto más reclaman las órdenes con cada desviación: todo el historial con tiempo suficiente para que llegue el reclamo
    q(`WITH ${CTE_REC}, lim AS (SELECT max(fecha_reclamo) - 6 AS f FROM reclamo)
      SELECT ${[...TIPOS.map((x) => [x.k, x.col]), ['varios', 'varios'], ['normal', `NOT ${ALGUNA}`]].map(([k, c]) => `count(*) FILTER (WHERE ${c})::int AS "${k}_n", count(*) FILTER (WHERE (${c}) AND r.orden IS NOT NULL)::int AS "${k}_r"`).join(', ')}
      FROM actividad_orden o LEFT JOIN rec r ON r.orden = o.orden, lim WHERE o.f_pick < lim.f${soloFlujo}`),
    q(`WITH ${CTE_REC} SELECT o.orden, o.flujo, to_char(o.f_pick, 'YYYY-MM-DD HH24:MI') AS fecha, o.turno, ${TIPOS.map((x) => x.col).join(', ')}, o.faltan::int AS faltan, o.skus, o.cartones, o.muros, o.estaciones, o.ops_putwall, o.ops_salida, o.empacadores, o.varios, o.ops_reubica
      FROM actividad_orden o LEFT JOIN rec r ON r.orden = o.orden WHERE ${W} AND ${colSel} AND r.orden IS NULL ORDER BY o.f_pick DESC LIMIT $3`, [...arg, Number(p.limite) || 200]),
    q(`SELECT date_trunc('week', fecha_reclamo)::date::text AS semana, count(*)::int AS n, max(fecha_reclamo)::text AS ultima
      FROM reclamo WHERE subtipo = 'Despacho Incompleto' AND fecha_reclamo >= (SELECT max(fecha_reclamo) - 62 FROM reclamo) GROUP BY 1 ORDER BY 1`),
    // apertura por tipo de orden: siempre con todos los tipos, aunque haya uno filtrado
    q(`WITH ${CTE_REC} SELECT coalesce(o.flujo, 'Otro') AS k, count(*)::int AS ordenes, count(*) FILTER (WHERE ${ALGUNA})::int AS con_desvio, ${cont},
        coalesce(sum(faltan) FILTER (WHERE ${ALGUNA}), 0)::int AS faltan, count(*) FILTER (WHERE ${ALGUNA} AND r.orden IS NULL)::int AS sin_reclamo
      FROM actividad_orden o LEFT JOIN rec r ON r.orden = o.orden WHERE o.f_pick >= $1 AND o.f_pick < $2 GROUP BY 1 ORDER BY 2 DESC`, arg),
  ]);

  const E = efecto[0];
  const tasa = (k) => (E[`${k}_n`] ? (E[`${k}_r`] / E[`${k}_n`]) * 1000 : 0);
  const normal = tasa('normal');
  const tipos = TIPOS.map((x) => ({
    k: x.k, nombre: x.nombre, etapa: x.etapa, accion: x.accion, ordenes: tot[x.k], porMil: tot.ordenes ? (tot[x.k] / tot.ordenes) * 1000 : 0,
    reclamosPorMil: tasa(x.k), veces: normal && E[`${x.k}_n`] ? tasa(x.k) / normal : null, casos: E[`${x.k}_n`], reclamados: E[`${x.k}_r`],
  })).sort((a, b) => b.ordenes - a.ordenes);
  const media = tot.ordenes ? (tipoSel ? tot[tipoSel.k] : tot.con_desvio) / tot.ordenes : 0;
  const conPct = (l, m = media) => l.map((x) => ({ ...x, pct: x.ordenes ? x.desvios / x.ordenes : 0, veces: m ? x.desvios / x.ordenes / m : null, exceso: x.desvios - x.ordenes * m }));
  const txt = (l) => (l || []).join(', ');
  const { dim: dimK, dimNombre, concentracion, mediaDim } = C;
  const out = {
    info: { ...info, construyendo: !!construyendo }, desde: per.desde, hasta: per.hasta, tipo: tipoSel?.k || '', dim: dimK, dimNombre, flujo, flujos: FLUJOS,
    porFlujo: porFlujo.map((x) => ({ ...x, pct: x.ordenes ? x.con_desvio / x.ordenes : 0 })),
    dims: C.dims, tot, tipos, normalPorMil: normal, variosVeces: normal ? tasa('varios') / normal : null,
    dias, turnos: conPct(turnos), concentracion, media, mediaDim, semanas,
    lista: lista.map((x) => ({
      orden: x.orden, flujo: x.flujo, fecha: x.fecha, turno: x.turno, desvio: TIPOS.filter((t) => x[t.col]).map((t) => t.nombre).join(' · '), faltan: x.faltan, skus: x.skus || '',
      cartones: txt(x.cartones), muros: txt(x.muros), estaciones: txt(x.estaciones), ubica: txt(x.ops_putwall), saca: txt(x.ops_salida), empacadores: txt(x.empacadores), primeraUbica: txt(x.ops_reubica),
    })),
    totalLista: tipoSel ? tot[tipoSel.k] : tot.sin_reclamo,
  };
  if (cacheAl.size > 30) cacheAl.clear();
  cacheAl.set(kAl, { t: Date.now(), r: out });
  return out;
}

// Cancelaciones (CancelOlpn) y descargas (UNLOAD_OLPN) de cartones en el período, por fecha de la cancelación. Las órdenes
// con un cartón cancelado y sin otro cartón cargado quedan en una lista para revisar: pueden no haber salido nunca.
const cacheCan = new Map();
export async function cancelaciones(p = {}) {
  const info = await estadoAlertas();
  if (!info.construido) return { sinDatos: true };
  const per = await periodo(p, info);
  const sel = FLUJOS.includes(p.flujo) ? p.flujo : '';
  const k = JSON.stringify([per.desde, per.fin, info.ultima_carga, sel]);
  const c = cacheCan.get(k);
  if (c && Date.now() - c.t < 600000) return c.r;
  const arg = [per.desde, per.fin];
  const base = `FROM actividad_alm WHERE fecha_act >= $1 AND fecha_act < $2 AND tipo_trx IN ('CancelOlpn', 'UNLOAD_OLPN')`;
  // apertura por tipo de orden (según sus transacciones en Active)
  const { rows: movs } = await q(`SELECT orden, contenedor, tipo_trx, coalesce(cantidad, 0)::float8 AS u ${base}`, arg);
  const ids = [...new Set(movs.map((x) => x.orden).filter(Boolean))];
  const { rows: tp } = ids.length ? await q(`SELECT orden, CASE WHEN bool_or(trx ~ 'Multi') THEN 'Multi' WHEN bool_or(trx ~ 'Mono') THEN 'Mono'
      WHEN bool_or(trx LIKE 'Pick_Etiqueta%') THEN 'Pick a etiqueta' ELSE 'Sin picking registrado' END AS tipo FROM actividad_alm WHERE orden = ANY($1) GROUP BY 1`, [ids]) : { rows: [] };
  const tipoDe = new Map(tp.map((x) => [x.orden, x.tipo]));
  const filtrada = sel ? `${base} AND orden = ANY($3)` : base;
  const argF = sel ? [...arg, ids.filter((o) => tipoDe.get(o) === sel)] : arg;
  const [{ rows: [tot] }, { rows: dias }, { rows: usuarios }, { rows: ords }] = await Promise.all([
    q(`SELECT count(DISTINCT contenedor) FILTER (WHERE tipo_trx = 'CancelOlpn')::int AS cartones,
        count(DISTINCT orden) FILTER (WHERE tipo_trx = 'CancelOlpn')::int AS ordenes,
        coalesce(sum(cantidad) FILTER (WHERE tipo_trx = 'CancelOlpn'), 0)::int AS unidades,
        count(DISTINCT contenedor) FILTER (WHERE tipo_trx = 'UNLOAD_OLPN')::int AS descargados,
        coalesce(sum(cantidad) FILTER (WHERE tipo_trx = 'UNLOAD_OLPN'), 0)::int AS u_descargadas ${filtrada}`, argF),
    q(`SELECT fecha_act::date::text AS d, count(DISTINCT contenedor) FILTER (WHERE tipo_trx = 'CancelOlpn')::int AS cancelados,
        count(DISTINCT contenedor) FILTER (WHERE tipo_trx = 'UNLOAD_OLPN')::int AS descargados ${filtrada} GROUP BY 1 ORDER BY 1`, argF),
    q(`SELECT coalesce(usuario, '—') AS k, count(DISTINCT contenedor)::int AS cartones, coalesce(sum(cantidad), 0)::int AS unidades
        ${filtrada} AND tipo_trx = 'CancelOlpn' GROUP BY 1 ORDER BY 2 DESC LIMIT 10`, argF),
    q(`WITH x AS (SELECT orden, min(fecha_act) AS f, count(DISTINCT contenedor)::int AS n, string_agg(DISTINCT contenedor, ', ') AS cartones,
          coalesce(sum(cantidad), 0)::int AS unidades, string_agg(DISTINCT sku, ', ') AS skus, string_agg(DISTINCT usuario, ', ') AS usuario,
          string_agg(DISTINCT ubic_ant, ', ') AS ubicacion ${base} AND tipo_trx = 'CancelOlpn' AND orden IS NOT NULL GROUP BY 1),
        rec AS (SELECT DISTINCT a.orden FROM reclamo r CROSS JOIN LATERAL unnest(r.cartones) c JOIN actividad_carton a ON a.contenedor = upper(trim(c)) WHERE a.orden IS NOT NULL)
      SELECT x.orden, to_char(x.f, 'YYYY-MM-DD HH24:MI') AS fecha, x.n, x.cartones, x.unidades, x.skus, x.usuario, x.ubicacion,
        EXISTS (SELECT 1 FROM actividad_carton a WHERE a.orden = x.orden AND NOT a.cancelado AND a.loads > 0) AS salio,
        EXISTS (SELECT 1 FROM rec WHERE rec.orden = x.orden) AS reclamo
      FROM x ORDER BY x.f DESC`, arg),
  ]);
  const T = new Map();
  const grupo = (orden) => {
    const n = tipoDe.get(orden) || 'Sin picking registrado';
    return T.get(n) || T.set(n, { k: n, cartones: new Set(), ordenes: new Set(), unidades: 0, salieron: 0, sinSalir: 0, descargados: new Set() }).get(n);
  };
  for (const x of movs) {
    const g = grupo(x.orden);
    if (x.tipo_trx === 'CancelOlpn') { g.cartones.add(x.contenedor); if (x.orden) g.ordenes.add(x.orden); g.unidades += x.u; } else g.descargados.add(x.contenedor);
  }
  for (const x of ords) { x.tipo = tipoDe.get(x.orden) || 'Sin picking registrado'; grupo(x.orden)[x.salio ? 'salieron' : 'sinSalir']++; }
  const ORDEN_T = ['Mono', 'Multi', 'Pick a etiqueta', 'Sin picking registrado'];
  const totalCan = new Set(movs.filter((x) => x.tipo_trx === 'CancelOlpn').map((x) => x.contenedor)).size;
  const porTipo = [...T.values()].sort((a, b) => ORDEN_T.indexOf(a.k) - ORDEN_T.indexOf(b.k)).map((g) => ({
    ...g, cartones: g.cartones.size, ordenes: g.ordenes.size, descargados: g.descargados.size, unidades: Math.round(g.unidades), pct: totalCan ? g.cartones.size / totalCan : 0,
  }));
  const elegidas = sel ? ords.filter((x) => x.tipo === sel) : ords;
  const revisar = elegidas.filter((x) => !x.salio);
  const r = {
    desde: per.desde, hasta: per.hasta, tot: { ...tot, salieron: elegidas.length - revisar.length, sinSalir: revisar.length, conReclamo: elegidas.filter((x) => x.reclamo).length },
    porTipo, dias, usuarios: usuarios.map((x) => ({ ...x, pct: tot.cartones ? x.cartones / tot.cartones : 0 })), revisar,
  };
  if (cacheCan.size > 20) cacheCan.clear();
  cacheCan.set(k, { t: Date.now(), r });
  return r;
}

// Participación de cada empresa en las órdenes y en las desviaciones, según los usuarios que intervinieron en cada etapa.
// Una orden en la que trabajan dos empresas cuenta para las dos.
const ROLES = [['picker', 'Picking'], ['putwall', 'Ubica en putwall'], ['salida', 'Saca del putwall'], ['empaque', 'Empaque']];
const cacheEmp = new Map();
export async function porEmpresa(p = {}) {
  const info = await estadoAlertas();
  if (!info.construido) return { sinDatos: true };
  const per = await periodo(p, info);
  const flujo = FLUJOS.includes(p.flujo) ? p.flujo : '';
  const tipoSel = TIPOS.find((x) => x.k === p.tipo) || null;
  const { rows: [v] } = await q('SELECT max(actualizado_en) AS v, count(*)::int AS n FROM usuario_empresa');
  const k = JSON.stringify([per.desde, per.fin, flujo, tipoSel?.k, info.construido, v.v, v.n]);
  if (cacheEmp.has(k)) return cacheEmp.get(k);
  // se quitan los repetidos por pasos (GROUP BY) en vez de count(DISTINCT), que con un millón de filas es mucho más lento
  const cn = await pool.connect();
  let rows;
  try {
    await cn.query('BEGIN');
    await cn.query("SET LOCAL work_mem = '192MB'");
    ({ rows } = await cn.query(`WITH x AS MATERIALIZED (SELECT o.orden, (${tipoSel ? tipoSel.col : ALGUNA}) AS desvio, r.rol, u
        FROM actividad_orden o,
          LATERAL (VALUES ('picker', o.pickers), ('putwall', o.ops_putwall), ('salida', o.ops_salida), ('empaque', o.empacadores)) r(rol, us),
          unnest(r.us) u
        WHERE o.f_pick >= $1 AND o.f_pick < $2${flujo ? ` AND o.flujo = '${flujo}'` : ''}),
      gente AS (SELECT u, CASE WHEN e.empresa ~* 'identificad|sin.?empresa' THEN NULL ELSE e.empresa END AS empresa, (e.usuario IS NOT NULL) AS en_base FROM (SELECT u FROM x GROUP BY u) p LEFT JOIN usuario_empresa e ON e.usuario = lower(p.u)),
      porRol AS MATERIALIZED (SELECT g.empresa, g.en_base, x.rol, x.orden, bool_or(x.desvio) AS desvio FROM x JOIN gente g USING (u) GROUP BY 1, 2, 3, 4),
      porEmp AS (SELECT empresa, en_base, orden, bool_or(desvio) AS desvio FROM porRol GROUP BY 1, 2, 3)
      SELECT empresa, en_base, rol, 0 AS personas, count(*)::int AS ordenes, count(*) FILTER (WHERE desvio)::int AS desvios FROM porRol GROUP BY 1, 2, 3
      UNION ALL SELECT empresa, en_base, NULL, 0, count(*)::int, count(*) FILTER (WHERE desvio)::int FROM porEmp GROUP BY 1, 2
      UNION ALL SELECT empresa, en_base, 'personas', count(*)::int, 0, 0 FROM gente GROUP BY 1, 2`, [per.desde, per.fin]));
    await cn.query('COMMIT');
  } catch (e) {
    await cn.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    cn.release();
  }
  // varias formas de «sin empresa» en la base se juntan en una
  const m = new Map();
  for (const x of rows) {
    const nombre = x.en_base ? nombreEmpresa(x.empresa) : 'No está en la base';
    const o = m.get(nombre) || m.set(nombre, { k: nombre, personas: 0, ordenes: 0, desvios: 0, roles: {} }).get(nombre);
    if (x.rol === 'personas') { o.personas += x.personas; continue; }
    const d = x.rol ? (o.roles[x.rol] || (o.roles[x.rol] = { ordenes: 0, desvios: 0 })) : o;
    d.ordenes += x.ordenes; d.desvios += x.desvios;
  }
  const pc = (d) => (d?.ordenes ? d.desvios / d.ordenes : null);
  const filas = [...m.values()].map(({ roles, ...o }) => ({ ...o, pct: pc(o), ...Object.fromEntries(ROLES.map(([rol]) => [rol, pc(roles[rol])])) }))
    .sort((a, b) => b.desvios - a.desvios);
  const r = { desde: per.desde, hasta: per.hasta, roles: ROLES, filas };
  if (cacheEmp.size > 20) cacheEmp.clear();
  cacheEmp.set(k, r);
  return r;
}

export async function archivoAlertas(p = {}) {
  const r = await conEmpresas(await alertas({ ...p, limite: 100000 }));
  if (r.sinDatos) throw Object.assign(new Error('Las alertas aún se están calculando.'), { status: 404 });
  const r1 = (v) => (v === null || v === undefined ? '' : Math.round(v * 10) / 10);
  const hojas = [
    ['Resumen', [[`Desviaciones del proceso en Active · órdenes pickeadas del ${r.desde} al ${r.hasta}${r.flujo ? ` · solo órdenes ${r.flujo}` : ''}`], [],
      ['Órdenes analizadas', r.tot.ordenes], ['Órdenes con desviación', r.tot.con_desvio], ['…sin reclamo todavía', r.tot.sin_reclamo], ['Unidades con diferencia', r.tot.faltan], [],
      ['Desviación', 'Etapa', 'Órdenes', 'Por cada 1.000 órdenes', 'Veces más reclamos que una orden normal', 'Acción sugerida'],
      ...r.tipos.map((x) => [x.nombre, x.etapa, x.ordenes, r1(x.porMil), r1(x.veces), x.accion])], [34, 20, 12, 18, 22, 100]],
    ['Por tipo de orden', [['Tipo de orden', 'Órdenes', 'Con desviación', '% con desviación', ...TIPOS.map((x) => x.nombre), 'Unidades con diferencia', 'Sin reclamo todavía'],
      ...r.porFlujo.map((x) => [x.k, x.ordenes, x.con_desvio, r1(x.pct * 100), ...TIPOS.map((t) => x[t.k]), x.faltan, x.sin_reclamo])], [18, 10, 14, 16, 28, 20, 22, 26, 28, 20, 18]],
    ['Órdenes a revisar', [['Orden', 'Tipo de orden', 'Fecha pick', 'Turno', 'Desviación', 'Unidades', 'SKU', 'Cartones', 'Muro putwall', 'Estación empaque', 'Ubica en putwall', 'Saca del putwall', 'Empacador', 'Primera ubicación (re-ubicado)'],
      ...r.lista.map((x) => [x.orden, x.flujo, x.fecha, x.turno, x.desvio, x.faltan, x.skus, x.cartones, x.muros, x.estaciones, x.ubica, x.saca, x.empacadores, x.primeraUbica])], [14, 15, 17, 8, 40, 9, 30, 40, 14, 16, 20, 20, 20, 22]],
    ['Dónde se concentra', [[r.dimNombre, 'Órdenes', 'Con desviación', '% con desviación', 'Veces el promedio', ...(r.dim === 'picker' ? ['CD de origen'] : []), ...(r.concentracion[0]?.empresa ? ['Empresa'] : [])],
      ...r.concentracion.map((x) => [x.k, x.ordenes, x.desvios, r1(x.pct * 100), r1(x.veces), ...(r.dim === 'picker' ? [x.cd] : []), ...(x.empresa ? [x.empresa] : [])])], [28, 10, 14, 16, 16, 30, 18]],
    ['Por día', [['Día', 'Órdenes', 'Con desviación', ...TIPOS.map((x) => x.nombre)], ...r.dias.map((x) => [x.d, x.ordenes, x.con_desvio, ...TIPOS.map((t) => x[t.k])])], [12, 10, 14, 28, 20, 22, 26, 28]],
  ];
  const C = await conEmpresas(await cancelaciones(p));
  const PE = await porEmpresa(p);
  const p1 = (v) => (v === null ? '' : Math.round(v * 1000) / 10);
  hojas.splice(1, 0, ['Por empresa', [['Empresa', 'Personas', 'Órdenes en que participa', 'Con desviación', '% con desviación', ...PE.roles.map(([, n]) => `% ${n}`)],
    ...PE.filas.map((x) => [x.k, x.personas, x.ordenes, x.desvios, p1(x.pct), ...PE.roles.map(([k]) => p1(x[k]))])], [22, 10, 22, 15, 16, 14, 20, 20, 14]]);
  hojas.push(['Cancelaciones', [[`Cancelaciones y descargas de cartones del ${C.desde} al ${C.hasta}`], [],
    ['Cartones cancelados', C.tot.cartones], ['Órdenes con cartón cancelado', C.tot.ordenes], ['Unidades canceladas', C.tot.unidades],
    ['…órdenes que salieron en otro cartón', C.tot.salieron], ['…órdenes sin otro cartón cargado (revisar)', C.tot.sinSalir],
    ['Cartones descargados (UNLOAD)', C.tot.descargados], ['Unidades descargadas', C.tot.u_descargadas], [],
    ['Tipo de orden', 'Cartones cancelados', '% de los cancelados', 'Órdenes', 'Unidades', 'Salieron en otro cartón', 'Órdenes a revisar', 'Cartones descargados'],
    ...C.porTipo.map((x) => [x.k, x.cartones, r1(x.pct * 100), x.ordenes, x.unidades, x.salieron, x.sinSalir, x.descargados]), [],
    ['Día', 'Cancelados', 'Descargados'], ...C.dias.map((x) => [x.d, x.cancelados, x.descargados]), [],
    ['Usuario que cancela', 'Cartones', 'Unidades', 'Empresa'], ...C.usuarios.map((x) => [x.k, x.cartones, x.unidades, x.empresa || ''])], [44, 18, 18, 12, 12, 22, 18, 20]]);
  hojas.push(['Canceladas a revisar', [['Orden', 'Tipo de orden', 'Fecha cancelación', 'Cartones cancelados', 'Unidades', 'SKU', 'Usuario', 'Ubicación', 'Tiene reclamo'],
    ...C.revisar.map((x) => [x.orden, x.tipo, x.fecha, x.cartones, x.unidades, x.skus, x.usuario, x.ubicacion, x.reclamo ? 'Sí' : ''])], [14, 15, 17, 40, 10, 30, 22, 18, 12]]);
  return { buffer: libro(hojas), nombre: `Alertas_proceso_${r.desde}_${r.hasta}.xlsx` };
}
