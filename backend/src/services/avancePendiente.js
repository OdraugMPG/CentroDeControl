// Avance por hora · Por almacenar: cómo varía lo pendiente por almacenar hora a hora, por turno o día operativo (mismos turnos que Control
// por hora). Cada lectura de Por almacenar (cada 30 min) deja su resumen en pendiente_hist (zona × origen × responsable × CD desde). Las
// lecturas anteriores a ese historial solo tienen el total (cargas.resumen) y, desde el 23-12, el total por zona (resumen.porZona): con esas
// lecturas se puede ver el total y filtrar por zona, pero no por origen, responsable ni CD desde.
import { q } from '../db.js';
import { cat } from '../lib/catalogos.js';
import { instancia, diaOperativo, inicioHora } from '../lib/turnos.js';

const H = 3600e3;
export const ZONAS_VISTA = ['DZI', 'ALM', 'DZD', '0INA'];   // el resto se agrupa en «Otras»
const FILTROS = { zona: 'zona', origen: 'origen', responsable: 'responsable', cdDesde: 'cd_desde' };
const zonaVista = (z) => (ZONAS_VISTA.includes(z) ? z : 'Otras');

/** Lecturas de Por almacenar entre dos momentos, con su total por zona según los filtros (null si la lectura no permite ese filtro). */
async function lecturas(desde, hasta, f) {
  const { rows: L } = await q(`SELECT id, corte, resumen FROM cargas WHERE tipo = 'pendiente' AND corte >= $1 AND corte < $2 ORDER BY corte`, [desde, hasta]);
  if (!L.length) return [];
  const p = [L.map((x) => x.id)], w = ['carga_id = ANY($1)'];
  for (const [k, col] of Object.entries(FILTROS)) if (f[k]?.length) { p.push(f[k]); w.push(`${col} = ANY($${p.length}::text[])`); }
  const { rows: Hh } = await q(`SELECT carga_id, zona, SUM(u)::int AS u, SUM(ilpns)::int AS ilpns, SUM(u24)::int AS u24 FROM pendiente_hist WHERE ${w.join(' AND ')} GROUP BY 1, 2`, p);
  const { rows: conHist } = await q('SELECT DISTINCT carga_id FROM pendiente_hist WHERE carga_id = ANY($1)', [L.map((x) => x.id)]);
  const tiene = new Set(conHist.map((x) => x.carga_id));
  const soloZona = !f.origen?.length && !f.responsable?.length && !f.cdDesde?.length;
  return L.map((l) => {
    const t = new Date(l.corte).getTime();
    const z = {};
    let ilpns = null, u24 = null, fuente;
    if (tiene.has(l.id)) {
      fuente = 'detalle'; ilpns = 0; u24 = 0;
      for (const r of Hh.filter((x) => x.carga_id === l.id)) { const k = zonaVista(r.zona); z[k] = (z[k] || 0) + r.u; ilpns += r.ilpns; u24 += r.u24; }
    } else if (soloZona && l.resumen?.porZona) {
      fuente = 'zona';
      for (const [zona, v] of Object.entries(l.resumen.porZona)) { if (f.zona?.length && !f.zona.includes(zona || '(vacío)')) continue; const k = zonaVista(zona); z[k] = (z[k] || 0) + (v.u || 0); }
    } else if (soloZona && !f.zona?.length && l.resumen?.unidades !== undefined) {
      fuente = 'total'; z.Total = Number(l.resumen.unidades) || 0; ilpns = Number(l.resumen.ilpns) || null;
    } else return { t, total: null, fuente: 'sin dato' };
    return { t, porZona: z, total: Object.values(z).reduce((s, v) => s + v, 0), ilpns, u24, fuente };
  }).filter((x) => x.total !== null);
}

export async function avancePendiente(fecha, turno, filtros = {}) {
  const c = await cat();
  const inst = turno === 'dia' ? diaOperativo(fecha, c) : instancia(fecha, turno, c);
  if (!inst) return { inst: null };
  const f = Object.fromEntries(Object.keys(FILTROS).map((k) => [k, Array.isArray(filtros[k]) ? filtros[k].map(String).filter(Boolean) : []]));
  const ahora = Date.now(), cur = inicioHora(ahora);
  const L = await lecturas(new Date(inst.start - 2 * H), new Date(Math.min(inst.end, ahora + 60e3)), f);
  // pendiente al cierre de cada hora: la última lectura de esa hora (o de hasta 2 h antes); las horas futuras quedan vacías
  const horas = inst.horas.map((h) => {
    if (h > cur) return { t: h, estado: 'fut', total: null };
    const l = L.filter((x) => x.t < h + H).at(-1);
    if (!l || l.t < h - 2 * H) return { t: h, estado: h === cur ? 'cur' : 'done', total: null };
    return { t: h, estado: h === cur ? 'cur' : 'done', total: l.total, porZona: l.porZona, ilpns: l.ilpns, u24: l.u24, lectura: l.t, fuente: l.fuente };
  });
  // comparación: pendiente a la misma hora (reloj) en los 7 días anteriores, promedio de los días con lectura
  const Lp = await lecturas(new Date(inst.start - 7 * 24 * H - 2 * H), new Date(inst.start), f);
  for (const x of horas) {
    const vs = [];
    for (let d = 1; d <= 7; d++) { const h = x.t - d * 24 * H; const l = Lp.filter((y) => y.t < h + H).at(-1); if (l && l.t >= h - 2 * H) vs.push(l.total); }
    x.prom7 = vs.length ? Math.round(vs.reduce((s, v) => s + v, 0) / vs.length) : null; x.dias7 = vs.length;
  }
  const enVentana = L.filter((x) => x.t >= inst.start && x.t <= Math.min(inst.end, ahora));
  const inicio = L.filter((x) => x.t <= inst.start).at(-1) || enVentana[0] || null;
  const actual = enVentana.at(-1) || null;
  const max = enVentana.reduce((m, x) => (!m || x.total > m.total ? x : m), null);
  // opciones de los filtros: lo que hay en el historial de los últimos 14 días
  const { rows: op } = await q(`SELECT DISTINCT zona, origen, responsable, cd_desde FROM pendiente_hist WHERE corte >= now() - interval '14 days'`);
  const uniq = (k) => [...new Set(op.map((r) => r[k]))].sort((a, b) => a.localeCompare(b, 'es', { numeric: true }));
  const { rows: [desde] } = await q('SELECT min(corte) AS t FROM pendiente_hist');
  return {
    inst: { ...inst, turnoDeHora: undefined }, cur, ahora, zonas: [...ZONAS_VISTA, 'Otras'], filtros: f,
    opciones: { zona: uniq('zona'), origen: uniq('origen'), responsable: uniq('responsable'), cdDesde: uniq('cd_desde') },
    detalleDesde: desde?.t || null, lecturas: enVentana.length,
    kpi: { inicio: inicio && { t: inicio.t, total: inicio.total }, actual: actual && { t: actual.t, total: actual.total, ilpns: actual.ilpns, u24: actual.u24 },
      variacion: inicio && actual ? actual.total - inicio.total : null, max: max && { t: max.t, total: max.total } },
    horas,
  };
}

/** Excel: pendiente al cierre de cada hora por zona, con la variación y el promedio de los 7 días anteriores. */
export async function archivoAvancePendiente(fecha, turno, filtros = {}) {
  const { libro } = await import('../gestion/services/tareas.js');
  const d = await avancePendiente(fecha, turno, filtros);
  if (!d.inst) throw Object.assign(new Error('No hay turnos programados ese día.'), { status: 404 });
  const hh = (t) => new Date(t).toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const fil = d.horas.filter((x) => x.estado !== 'fut');
  const enc = ['Hora', 'Lectura', ...d.zonas, 'Total', 'Cambio vs hora anterior', 'iLPN', '24 h o más', 'Promedio 7 días', 'Fuente'];
  let prev = null;
  const filas = fil.map((x) => {
    const cambio = x.total !== null && prev !== null ? x.total - prev : '';
    if (x.total !== null) prev = x.total;
    return [hh(x.t), x.lectura ? hh(x.lectura) : '', ...d.zonas.map((z) => (x.porZona ? x.porZona[z] ?? (x.fuente === 'total' ? '' : 0) : '')), x.total ?? '', cambio, x.ilpns ?? '', x.u24 ?? '', x.prom7 ?? '',
      x.fuente === 'detalle' ? 'Detalle' : x.fuente === 'zona' ? 'Total por zona' : x.fuente === 'total' ? 'Solo total' : 'Sin lectura'];
  });
  const nom = { zona: 'Zona', origen: 'Origen', responsable: 'Responsable', cdDesde: 'CD desde' };
  const fl = Object.entries(d.filtros).filter(([, v]) => v.length);
  const info = [[`Por almacenar por hora · ${turno === 'dia' ? 'día operativo' : `turno ${turno}`} del ${fecha}`], [], ['Filtro', 'Valores'],
    ...(fl.length ? fl.map(([k, v]) => [nom[k], v.join(', ')]) : [['(sin filtros)', 'Todo lo pendiente']])];
  return { buffer: libro([['Por hora', [enc, ...filas], [8, 9, ...d.zonas.map(() => 9), 10, 12, 9, 10, 12, 14]], ['Filtros', info, [24, 60]]]),
    nombre: `Por_almacenar_por_hora_${fecha}_${turno}.xlsx` };
}
