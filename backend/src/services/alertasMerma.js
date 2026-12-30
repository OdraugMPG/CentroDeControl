// Auditoría · Tracking · Alertas con merma: cruza las órdenes con desviación de Alertas tempranas con la base de merma
// (BASE_MERMA). La merma no trae la orden ni el cartón: se vincula por SKU + ubicación del pick + fecha (la merma registrada en
// la misma ubicación de donde se pickeó el SKU, de 1 día antes a 3 días después del pick). Confianza alta: hasta 1 día después
// del pick; media: hasta 3 días. Sin ubicación en común solo queda «posible» (mismo SKU en esas fechas). También se sigue el LPI
// de la merma en Active (a dónde fue la unidad extraída) y se mide qué tanto se puede trazar cada tipo de desviación.
import { q } from '../db.js';
import { TIPOS, estadoAlertas } from './alertasProceso.js';
import { mapaEmpresas } from './usuariosEmpresa.js';
import { libro } from '../gestion/services/tareas.js';

const fechaOk = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : null);
const sumarDias = (f, n) => new Date(new Date(`${f}T12:00:00Z`).getTime() + n * 86400000).toISOString().slice(0, 10);
const ALGUNA = `(${TIPOS.map((x) => `o.${x.col}`).join(' OR ')})`;
const LIMITE = 500;
const cache = new Map();

// Qué tendría que registrar la base de merma para trazar cualquier desviación hasta la orden
export const CAMPOS_FALTAN = [
  ['Orden de Active (ID de la orden)', 'Une la merma con la orden sin depender de la ubicación: cubre las pérdidas en putwall, empaque y carga, que hoy no se pueden vincular.'],
  ['Cartón (OLPN) o tote de picking', 'Permite saber en qué contenedor faltó la unidad y seguirlo en Active (pick → putwall → empaque → carga).'],
  ['Etapa donde se detectó, con lista cerrada', 'Pick, putwall, salida del putwall, empaque, carga. Hoy «Zona» mezcla valores (Proceso, En proceso, Tránsito, Panal…) que no se pueden comparar con las etapas de Active.'],
  ['Usuario de Active de quien detecta', 'El código de usuario (cmb…, eh…) en vez del nombre, para cruzarlo con la actividad y la empresa.'],
  ['En «Ext para cumplir»: la orden que se cumple', 'La extracción genera un LPI nuevo que en Active solo tiene movimientos de almacenamiento: sin la orden no se sabe a qué cliente fue.'],
];

async function periodo(p) {
  const info = await estadoAlertas();
  const fin = String(info.hasta || new Date().toISOString()).slice(0, 10);
  const hasta = fechaOk(p.hasta) || fin;
  const desde = fechaOk(p.desde) || sumarDias(hasta, -13);
  return { info, desde, hasta, fin: sumarDias(hasta, 1) };
}

async function calcular(p = {}) {
  const per = await periodo(p);
  if (!per.info.construido) return { sinDatos: true };
  const tipoSel = TIPOS.find((x) => x.k === p.tipo) || null;
  const k = JSON.stringify([per.desde, per.fin, tipoSel?.k || '', String(per.info.construido)]);
  const c = cache.get(k);
  if (c && Date.now() - c.t < 10 * 60000) return c.r;
  const cond = tipoSel ? `o.${tipoSel.col}` : ALGUNA;
  // líneas orden + SKU con desviación, su pick en Active y la merma en la misma ubicación cerca del pick
  const { rows } = await q(`
    WITH ao AS (SELECT o.orden, o.f_pick, o.flujo, o.turno, s.sku, ${TIPOS.map((x) => `o.${x.col}`).join(', ')}
        FROM actividad_orden o, unnest(string_to_array(o.skus, ', ')) s(sku)
        WHERE o.f_pick >= $1 AND o.f_pick < $2 AND o.skus IS NOT NULL AND ${cond}),
      ap AS (SELECT a.orden, a.sku, min(a.ubic_ant) AS ubic, replace(min(a.ubic_ant), '-', '') AS ub, min(a.contenedor) AS tote, min(a.usuario) AS picker,
          min(a.fecha_act) AS f, sum(a.cantidad)::float8 AS u
        FROM actividad_alm a JOIN ao USING (orden, sku) WHERE a.tipo_trx = 'Pick' GROUP BY 1, 2),
      mm AS (SELECT id_registro, fecha, lpn, sku, replace(ubicacion, '-', '') AS ub, ubicacion, motivo, zona, area, cantidad::float8 AS cantidad, generador, supervisor, ingresador,
          num_acta, empresa, estado FROM merma WHERE fecha >= $1::date - 2 AND fecha < $2::date + 4),
      -- mermas del mismo SKU en esas fechas pero en otra ubicación (vínculo solo posible)
      px AS (SELECT ap.orden, ap.sku, count(*)::int AS n FROM ap JOIN mm ON mm.sku = ap.sku AND mm.fecha BETWEEN ap.f - interval '1 day' AND ap.f + interval '3 days'
          AND mm.ub IS DISTINCT FROM ap.ub GROUP BY 1, 2)
    SELECT ao.*, to_char(ao.f_pick, 'YYYY-MM-DD HH24:MI') AS fp, ap.ubic, ap.tote, ap.picker, to_char(ap.f, 'YYYY-MM-DD HH24:MI') AS fpick, ap.u AS upick,
      m.id_registro, to_char(m.fecha, 'YYYY-MM-DD HH24:MI') AS fmerma, m.lpn, m.motivo, m.zona, m.area, m.cantidad, m.generador, m.supervisor, m.ingresador, m.num_acta, m.empresa AS emp_merma, m.estado,
      CASE WHEN m.id_registro IS NULL THEN NULL WHEN m.fecha <= ap.f + interval '1 day' THEN 'Alta' ELSE 'Media' END AS conf,
      coalesce(px.n, 0) AS posibles
    FROM ao LEFT JOIN ap USING (orden, sku) LEFT JOIN px USING (orden, sku)
      LEFT JOIN LATERAL (SELECT * FROM mm WHERE mm.sku = ao.sku AND mm.ub = ap.ub AND mm.fecha BETWEEN ap.f - interval '1 day' AND ap.f + interval '3 days' ORDER BY abs(extract(epoch FROM mm.fecha - ap.f)) LIMIT 1) m ON true
    ORDER BY ao.f_pick DESC`, [per.desde, per.fin]);

  // a dónde fue en Active el LPI de cada merma vinculada (la unidad extraída)
  const lpns = [...new Set(rows.filter((x) => x.lpn).map((x) => x.lpn))];
  const { rows: mov } = lpns.length ? await q(`SELECT DISTINCT ON (contenedor) contenedor, trx, ubic_obj, usuario, to_char(fecha_act, 'YYYY-MM-DD HH24:MI') AS f
      FROM actividad_alm WHERE contenedor = ANY($1) ORDER BY contenedor, fecha_act DESC`, [lpns]) : { rows: [] };
  const destino = new Map(mov.map((x) => [x.contenedor, x]));
  const emp = await mapaEmpresas();
  const empresa = (u) => (u ? emp.get(String(u).toLowerCase()) || 'Sin empresa' : '—');

  const filas = rows.map((x) => {
    const d = x.lpn ? destino.get(x.lpn) : null;
    return {
      orden: x.orden, fecha: x.fp, flujo: x.flujo, turno: x.turno, sku: x.sku,
      desvio: TIPOS.filter((t) => x[t.col]).map((t) => t.nombre).join(' · '), tipos: TIPOS.filter((t) => x[t.col]).map((t) => t.k),
      ubic: x.ubic, tote: x.tote, picker: x.picker, empPicker: empresa(x.picker), fpick: x.fpick, upick: x.upick,
      conf: x.conf, merma: x.id_registro ? { fecha: x.fmerma, lpn: x.lpn, motivo: x.motivo, zona: x.zona, area: x.area, cantidad: x.cantidad, generador: x.generador, supervisor: x.supervisor,
        ingresador: x.ingresador, acta: x.num_acta, empresa: x.emp_merma, estado: x.estado,
        destino: d ? `${d.f} · ${d.trx}${d.ubic_obj ? ` → ${d.ubic_obj}` : ''}${d.usuario ? ` · ${d.usuario}` : ''}` : 'sin movimientos en Active' } : null,
      posibles: x.posibles || 0, sinPick: !x.fpick,
    };
  });

  // resumen
  const ord = (l) => new Set(l.map((x) => x.orden)).size;
  const con = filas.filter((x) => x.merma);
  const tot = { ordenes: ord(filas), lineas: filas.length, conMerma: ord(con), lineasConMerma: con.length, alta: con.filter((x) => x.conf === 'Alta').length,
    media: con.filter((x) => x.conf === 'Media').length, posibles: filas.filter((x) => !x.merma && x.posibles > 0).length, sinPick: filas.filter((x) => x.sinPick).length };
  const porTipo = TIPOS.map((t) => {
    const l = filas.filter((x) => x.tipos.includes(t.k));
    return { k: t.k, nombre: t.nombre, etapa: t.etapa, ordenes: ord(l), conMerma: ord(l.filter((x) => x.merma)), pct: ord(l) ? ord(l.filter((x) => x.merma)) / ord(l) : 0 };
  }).filter((x) => x.ordenes);
  const agr = (l, f) => {
    const m = new Map();
    for (const x of l) { const kk = f(x) || '—'; m.set(kk, (m.get(kk) || 0) + 1); }
    return [...m].map(([kk, n]) => ({ k: kk, n })).sort((a, b) => b.n - a.n);
  };
  const r = {
    desde: per.desde, hasta: per.hasta, tipo: tipoSel?.k || '', tipos: TIPOS.map((t) => [t.k, t.nombre]), tot, porTipo,
    porMotivo: agr(con, (x) => x.merma.motivo), porZona: agr(con, (x) => [x.merma.zona, x.merma.area].filter(Boolean).join(' · ')),
    porDestino: agr(con, (x) => (x.merma.destino === 'sin movimientos en Active' ? 'Sin movimientos en Active' : x.merma.destino.split(' · ')[1]?.split(' → ')[0])),
    porGenerador: agr(con, (x) => x.merma.generador).slice(0, 15),
    filas, campos: CAMPOS_FALTAN,
  };
  if (cache.size > 30) cache.clear();
  cache.set(k, { t: Date.now(), r });
  return r;
}

export async function alertasMerma(p = {}) {
  const r = await calcular(p);
  if (r.sinDatos) return r;
  const ver = p.ver === 'sin' ? r.filas.filter((x) => !x.merma) : p.ver === 'posibles' ? r.filas.filter((x) => !x.merma && x.posibles > 0) : r.filas.filter((x) => x.merma);
  return { ...r, filas: ver.slice(0, LIMITE), nFilas: ver.length, limite: LIMITE, ver: p.ver || 'con' };
}

export async function archivoAlertasMerma(p = {}) {
  const r = await calcular(p);
  if (r.sinDatos) throw Object.assign(new Error('Las alertas aún se están calculando.'), { status: 404 });
  const enc = ['Orden', 'Fecha pick', 'Tipo de orden', 'Turno', 'SKU', 'Desviación', 'Ubicación del pick', 'Tote', 'Picker', 'Empresa del picker', 'Unidades pickeadas',
    'Vínculo con la merma', 'Merma: fecha', 'Merma: LPN', 'Merma: motivo', 'Merma: zona', 'Merma: área', 'Merma: cantidad', 'Merma: generador', 'Merma: supervisor', 'Merma: N° acta',
    'Merma: empresa', 'Merma: estado', 'LPI de la merma en Active (último movimiento)', 'Mermas del mismo SKU en otra ubicación (posibles)'];
  const fila = (x) => [x.orden, x.fpick || x.fecha, x.flujo, x.turno, x.sku, x.desvio, x.ubic || '', x.tote || '', x.picker || '', x.empPicker, x.upick ?? '',
    x.merma ? `Confianza ${x.conf.toLowerCase()} (SKU + ubicación + fecha)` : x.posibles ? 'Solo posible (mismo SKU, otra ubicación)' : 'Sin merma',
    x.merma?.fecha || '', x.merma?.lpn || '', x.merma?.motivo || '', x.merma?.zona || '', x.merma?.area || '', x.merma?.cantidad ?? '', x.merma?.generador || '', x.merma?.supervisor || '',
    x.merma?.acta || '', x.merma?.empresa || '', x.merma?.estado || '', x.merma?.destino || '', x.posibles || ''];
  const res = [[`Alertas tempranas con registro en la base de merma · órdenes pickeadas del ${r.desde} al ${r.hasta}`], [],
    ['Órdenes con desviación', r.tot.ordenes], ['Con merma vinculada', r.tot.conMerma], ['Líneas SKU con merma (confianza alta)', r.tot.alta], ['Líneas SKU con merma (confianza media)', r.tot.media],
    ['Líneas solo con merma posible (mismo SKU, otra ubicación)', r.tot.posibles], [],
    ['Desviación', 'Órdenes', 'Con merma vinculada', '% trazable'], ...r.porTipo.map((x) => [x.nombre, x.ordenes, x.conMerma, Math.round(x.pct * 1000) / 10]), [],
    ['Qué falta registrar en la base de merma', 'Para qué'], ...r.campos];
  // misma vista «Ver» de la pantalla: con merma (defecto), sin merma o solo posibles
  const anchos = [12, 16, 10, 8, 11, 34, 18, 9, 12, 14, 8, 30, 16, 13, 18, 14, 12, 8, 22, 22, 10, 14, 12, 40, 10];
  const hojaVer = p.ver === 'sin' ? ['Sin merma', r.filas.filter((x) => !x.merma)] : p.ver === 'posibles' ? ['Posibles', r.filas.filter((x) => !x.merma && x.posibles > 0)] : ['Con merma', r.filas.filter((x) => x.merma)];
  return {
    buffer: libro([['Resumen', res, [50, 12, 18, 12]], [hojaVer[0], [enc, ...hojaVer[1].map(fila)], anchos]]),
    nombre: `Alertas_con_merma_${r.desde}_${r.hasta}.xlsx`,
  };
}
