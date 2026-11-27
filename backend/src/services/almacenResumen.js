// Resumen de almacenamiento para la tarjeta del Resumen (se consulta con la foto cada 5 minutos), con las bases reales:
// - Por almacenar: última foto del WMS (alm_pendiente); la antigüedad se mide desde FECHA_CREAC (o FECHA_MOD) al corte de la foto.
// - Almacenado: últimos 7 días de recepcion_almacenado (unidades y LPN por día; por hora del último) y el día anterior para comparar.
// - Agendado (solo el local 100, el CD): unidades, OC, proveedores y SKU con cita en la fecha operativa y los 6 días siguientes (última versión del agendamiento).
import { q } from '../db.js';

export async function almacenResumen(fecha, minUbicar = 90) {
  const nada = { rows: [] };
  const [pend, porOrigen, dias, agenda, cargaAg] = await Promise.all([
    q(`WITH c AS (SELECT id, corte FROM cargas WHERE tipo = 'pendiente' ORDER BY id DESC LIMIT 1),
        a AS (SELECT p.qty, EXTRACT(EPOCH FROM (c.corte - COALESCE(p.fecha_creac, p.fecha_mod))) / 60 AS min FROM alm_pendiente p JOIN c ON c.id = p.carga_id)
      SELECT (SELECT corte FROM c) AS corte, COUNT(*)::int AS lpn, COALESCE(SUM(qty), 0)::float AS u,
        COUNT(*) FILTER (WHERE min > $1)::int AS antiguos, COALESCE(SUM(qty) FILTER (WHERE min > $1), 0)::float AS u_antiguos, MAX(min)::float AS max_min,
        COUNT(*) FILTER (WHERE min <= 120)::int AS t0, COUNT(*) FILTER (WHERE min > 120 AND min <= 1440)::int AS t1,
        COUNT(*) FILTER (WHERE min > 1440 AND min <= 4320)::int AS t2, COUNT(*) FILTER (WHERE min > 4320)::int AS t3, COUNT(*) FILTER (WHERE min IS NULL)::int AS t4 FROM a`, [minUbicar]).catch(() => nada),
    q(`SELECT COALESCE(NULLIF(trim(origen), ''), 'Sin origen') AS origen, COUNT(*)::int AS lpn, SUM(qty)::float AS u
      FROM alm_pendiente WHERE carga_id = (SELECT id FROM cargas WHERE tipo = 'pendiente' ORDER BY id DESC LIMIT 1) GROUP BY 1 ORDER BY u DESC`).catch(() => nada),
    q(`WITH d AS (SELECT DISTINCT dia FROM recepcion_almacenado ORDER BY dia DESC LIMIT 7)
      SELECT r.dia::text AS dia, COALESCE(r.hora, EXTRACT(HOUR FROM r.f_mod)::int) AS h, SUM(r.qty)::float AS u, COUNT(DISTINCT r.lpn)::int AS lpn
      FROM recepcion_almacenado r JOIN d USING (dia) GROUP BY 1, 2 ORDER BY 1, 2`).catch(() => nada),
    q(`SELECT fecha_cita::text AS fecha, COUNT(DISTINCT coalesce(nullif(trim(oc), ''), '(sin OC)'))::int AS ocs, COUNT(DISTINCT proveedor)::int AS proveedores,
        COUNT(DISTINCT sku)::int AS skus, COALESCE(SUM(unidades), 0)::float AS u
      FROM agenda_linea WHERE carga_id = (SELECT id FROM cargas WHERE tipo = 'agenda' ORDER BY id DESC LIMIT 1) AND fecha_cita BETWEEN $1::date AND $1::date + 6 AND coalesce(local, cod_local) = '100'
      GROUP BY 1 ORDER BY 1`, [fecha]).catch(() => nada),
    q("SELECT id, archivo, corte FROM cargas WHERE tipo = 'agenda' ORDER BY id DESC LIMIT 1").catch(() => nada),
  ]);
  const P = pend.rows[0];
  const diasL = [...new Set(dias.rows.map((r) => r.dia))].sort();
  const ult = diasL[diasL.length - 1] || null, ant = diasL.length > 1 ? diasL[diasL.length - 2] : null;
  const delDia = (d) => dias.rows.filter((r) => r.dia === d);
  const tot = (d) => delDia(d).reduce((s, r) => ({ u: s.u + r.u, lpn: s.lpn + r.lpn }), { u: 0, lpn: 0 });
  const A = agenda.rows.find((r) => r.fecha === fecha), CA = cargaAg.rows[0];
  return {
    minUbicar,
    pendiente: P && P.lpn ? { corte: new Date(P.corte).getTime(), lpn: P.lpn, u: P.u, antiguos: P.antiguos, uAntiguos: P.u_antiguos, maxMin: P.max_min, porOrigen: porOrigen.rows,
      tramos: [['Hasta 2 h', P.t0], ['2 a 24 h', P.t1], ['1 a 3 días', P.t2], ['Más de 3 días', P.t3], ['Sin fecha', P.t4]].filter(([, n], i) => i < 4 || n).map(([t, n]) => ({ t, n })) } : null,
    almacenado: ult ? { dia: ult, ...tot(ult), porHora: delDia(ult).filter((r) => r.h !== null).map((r) => ({ h: r.h, u: r.u })), anterior: ant ? { dia: ant, ...tot(ant) } : null,
      porDia: diasL.map((d) => ({ dia: d, ...tot(d) })) } : null,
    agenda: CA ? { fecha, corte: new Date(CA.corte).getTime(), archivo: CA.archivo, hoy: A || { fecha, ocs: 0, proveedores: 0, skus: 0, u: 0 },
      porDia: agenda.rows.map((r) => ({ fecha: r.fecha, u: r.u, ocs: r.ocs })) } : null,
  };
}
