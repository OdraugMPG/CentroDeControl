// Abastecimiento del OSR desde el agendamiento de recepción: de lo que llega en las citas (versión de la agenda y rango de
// fechas), qué SKU conviene llevar directo al OSR al recibirlos y cuántas unidades.
// Un SKU va al OSR si es apto (Logística OSR), su depto se trabaja en OSR, su clase ABC/XYZ está entre las elegidas y al OSR le
// falta stock para cubrir N días de venta: va lo que falta (tope: lo que llega). Lo demás llega a los otros CD.
// Los SKU que no están en la Base de stock (nuevos) no tienen aptitud ni venta: se excluyen salvo que se pida incluirlos; en ese
// caso entran solo los de deptos OSR y cada uno con un tope (por defecto, un tote entero de su depto).
// Los totes salen de la capacidad por depto del OSR (percentil 90) con el empaque automático (enteros + half / quarter).
import { q } from '../db.js';
import { baseSku, deptosPrioritarios, DIAS_VENTAS } from './abastecimientoOsr.js';
import { capacidadTotes, empaque } from './potencialOsr.js';
import { capacidadOsr } from './totesOsr.js';
import { cmp } from '../engine/util.js';

const CLASES = ['AX', 'AY', 'AZ', 'BX', 'BY', 'BZ', 'CX', 'CY', 'CZ'];
const lista = (v) => (Array.isArray(v) ? v : String(v || '').split(/[,|]/)).map((x) => String(x).trim()).filter(Boolean);
const n0 = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const skuKey = (s) => String(s ?? '').trim().replace(/\.0+$/, '').replace(/^0+(?=\d)/, '');
const hoyIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const masDias = (iso, n) => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const MOTIVOS = { OSR: 'Al OSR', PARCIAL: 'Al OSR (parcial)', CUBIERTO: 'OSR ya cubierto', NO_Y: 'Sin marca Y', DEPTO: 'Depto no OSR', CLASE: 'Clase excluida', MIN: 'Bajo el mínimo', NUEVO: 'Nuevo (no está en la Base)', NUEVO_OSR: 'Nuevo al OSR', SIN_VENTA: 'Sin venta' };

export async function agendaOsr(params = {}) {
  const { rows: [carga] } = params.carga
    ? await q("SELECT id, archivo, corte FROM public.cargas WHERE tipo = 'agenda' AND id = $1", [Number(params.carga)])
    : await q("SELECT id, archivo, corte FROM public.cargas WHERE tipo = 'agenda' ORDER BY id DESC LIMIT 1");
  if (!carga) return { sinAgenda: true };
  const { rows: vers } = await q("SELECT id, archivo, corte FROM public.cargas WHERE tipo = 'agenda' ORDER BY id DESC LIMIT 30");
  const { rows: [rng] } = await q('SELECT min(fecha_cita)::text AS desde, max(fecha_cita)::text AS hasta FROM public.agenda_linea WHERE carga_id = $1', [carga.id]);
  const hoy = hoyIso();
  const desde = /^\d{4}-\d{2}-\d{2}$/.test(params.desde || '') ? params.desde : hoy > rng.desde ? hoy : rng.desde;
  const hasta = /^\d{4}-\d{2}-\d{2}$/.test(params.hasta || '') ? params.hasta : masDias(desde, 7);

  const { carga: base, p, osr, skus } = await baseSku();
  const porSku = new Map(skus.map((x) => [skuKey(x.sku), x]));
  const listaOsr = deptosPrioritarios(p.deptosOsr);
  const sel = new Set(lista(params.clases).filter((c) => CLASES.includes(c)).length ? lista(params.clases) : ['AX', 'AY', 'BX', 'BY']);
  const apt = ['Y', 'REV', 'TODOS'].includes(params.aptitud) ? params.aptitud : 'Y';
  const soloOsr = params.soloDeptosOsr === undefined || params.soloDeptosOsr === '' ? true : params.soloDeptosOsr === true || params.soloDeptosOsr === 'true' || params.soloDeptosOsr === '1';
  const dias = params.dias === undefined || params.dias === '' ? 14 : Math.max(0, n0(params.dias));
  const minUnid = Math.max(0, n0(params.minUnid));
  const nuevos = params.nuevos === true || params.nuevos === 'true' || params.nuevos === '1';
  const topeNuevo = Math.max(0, n0(params.topeNuevo));   // 0 = un tote entero del depto
  const okApt = (log) => apt === 'TODOS' || log === 'Y' || (apt === 'REV' && log === 'REVISION');

  // lo que llega: por SKU y día de cita
  const { rows: ag } = await q(`SELECT a.sku, a.fecha_cita::text AS fecha, sum(a.unidades)::float AS u, max(a.dpto) AS dpto, max(a.departamento) AS departamento,
      string_agg(DISTINCT a.oc, ' · ') AS oc, max(a.proveedor) AS proveedor, string_agg(DISTINCT coalesce(a.local, a.cod_local), ' · ') AS local
    FROM public.agenda_linea a WHERE a.carga_id = $1 AND a.fecha_cita BETWEEN $2 AND $3 GROUP BY 1, 2`, [carga.id, desde, hasta]);
  const llegan = new Map();
  for (const r of ag) {
    const k = skuKey(r.sku);
    const x = llegan.get(k) || { sku: r.sku, u: 0, dias: [], dpto: r.dpto, departamento: r.departamento, oc: new Set(), proveedor: r.proveedor, local: new Set() };
    x.u += r.u; x.dias.push([r.fecha, r.u]);
    for (const o of String(r.oc || '').split(' · ').filter(Boolean)) x.oc.add(o);
    for (const l of String(r.local || '').split(' · ').filter(Boolean)) x.local.add(l);
    llegan.set(k, x);
  }

  const caps = await capacidadTotes(base, osr, skus);
  const filas = [];
  for (const [k, l] of llegan) {
    const b = porSku.get(k);
    const cod = String(l.dpto || '').replace(/\D/g, '') || b?.cod || '';
    const depto = b?.depto || `${l.dpto || ''} ${l.departamento || ''}`.trim();
    const ventaDia = b ? b.vta / DIAS_VENTAS : 0;
    const osrStock = b?.osr || 0;
    const capDep = caps.porDepto.get(b?.depto) || caps.global;
    let motivo = null, aOsr = 0;
    if (!b) motivo = !nuevos ? MOTIVOS.NUEVO : soloOsr && !listaOsr.has(cod) ? MOTIVOS.DEPTO : null;
    else if (!okApt(b.log)) motivo = MOTIVOS.NO_Y;
    else if (soloOsr && !listaOsr.has(cod)) motivo = MOTIVOS.DEPTO;
    else if (!sel.has(b.matriz)) motivo = MOTIVOS.CLASE;
    if (!motivo) {
      // lo que le falta al OSR para cubrir N días de venta; un SKU nuevo (incluido) lleva hasta su tope
      const necesidad = !b ? topeNuevo || capDep : dias > 0 ? Math.max(0, Math.ceil(ventaDia * dias) - osrStock) : l.u;
      aOsr = Math.min(l.u, necesidad);
      if (b && dias > 0 && !(ventaDia > 0)) motivo = MOTIVOS.SIN_VENTA, aOsr = 0;
      else if (!aOsr) motivo = MOTIVOS.CUBIERTO;
      else if (aOsr < minUnid) motivo = MOTIVOS.MIN, aOsr = 0;
      else motivo = !b ? MOTIVOS.NUEVO_OSR : aOsr < l.u ? MOTIVOS.PARCIAL : MOTIVOS.OSR;
    }
    // lo que va al OSR se toma de las primeras citas
    const dl = l.dias.sort((x, y) => cmp(x[0], y[0]));
    let resta = aOsr;
    const porDia = dl.map(([fecha, u]) => { const t = Math.min(u, resta); resta -= t; return { fecha, u, osr: t }; });
    const cap = capDep;
    const emp = aOsr > 0 ? empaque(aOsr, cap, 'AUTO') : null;
    filas.push({ sku: l.sku, desc: b?.desc || null, depto, cod, matriz: b?.matriz || null, log: b ? b.log || 'SIN DATO' : 'NUEVO', ventaDia, osrStock, fuera: b?.fuera || 0,
      llegan: l.u, aOsr, resto: l.u - aOsr, cobertura: ventaDia > 0 ? (osrStock + aOsr) / ventaDia : null, motivo, primera: dl[0][0], porDia,
      oc: [...l.oc].join(' · '), proveedor: l.proveedor, local: [...l.local].join(' · '), cap, totes: emp?.totes || 0, almac: emp?.almac || '' });
  }

  // resúmenes
  const sum = (l, k) => l.reduce((s, x) => s + x[k], 0);
  const porMotivo = Object.values(MOTIVOS).map((m) => { const l = filas.filter((x) => x.motivo === m); return { motivo: m, skus: l.length, llegan: sum(l, 'llegan'), aOsr: sum(l, 'aOsr') }; }).filter((x) => x.skus);
  const dias2 = new Map();
  for (const x of filas) for (const d of x.porDia) {
    const r = dias2.get(d.fecha) || { fecha: d.fecha, llegan: 0, aOsr: 0, skus: 0, skusOsr: 0, totes: 0 };
    r.llegan += d.u; r.aOsr += d.osr; r.skus++; if (d.osr > 0) { r.skusOsr++; r.totes += x.aOsr ? x.totes * (d.osr / x.aOsr) : 0; }
    dias2.set(d.fecha, r);
  }
  const deptos = new Map();
  for (const x of filas) {
    const r = deptos.get(x.depto) || { depto: x.depto, osr: listaOsr.has(x.cod), skus: 0, llegan: 0, aOsr: 0, skusOsr: 0, totes: 0 };
    r.skus++; r.llegan += x.llegan; r.aOsr += x.aOsr; r.totes += x.totes; if (x.aOsr > 0) r.skusOsr++;
    deptos.set(x.depto, r);
  }
  const cap = await capacidadOsr({ target: params.target }).catch(() => ({ cargada: false }));
  const alOsr = filas.filter((x) => x.aOsr > 0);
  filas.sort((a, b) => b.aOsr - a.aOsr || b.llegan - a.llegan || cmp(a.sku, b.sku));
  const motivoSel = String(params.motivo || '');
  const detalle = motivoSel ? filas.filter((x) => x.motivo === motivoSel) : filas;
  return {
    carga, versiones: vers, rango: rng, desde, hasta, osr, base: base.fecha,
    conf: { clases: [...sel], aptitud: apt, soloDeptosOsr: soloOsr, dias, minUnid, nuevos, topeNuevo, capGlobal: caps.global },
    tot: { skus: filas.length, llegan: sum(filas, 'llegan'), skusOsr: alOsr.length, aOsr: sum(filas, 'aOsr'), resto: sum(filas, 'resto'), totes: Math.ceil(sum(filas, 'totes')),
      nuevos: filas.filter((x) => x.log === 'NUEVO').length },
    capacidad: cap.cargada ? { libre: cap.tot.libre, hastaTarget: cap.tot.hastaTarget, target: cap.target, ocup: cap.tot.ocup, positions: cap.tot.positions } : null,
    porMotivo, porDia: [...dias2.values()].sort((a, b) => cmp(a.fecha, b.fecha)).map((d) => ({ ...d, totes: Math.ceil(d.totes) })),
    porDepto: [...deptos.values()].sort((a, b) => b.aOsr - a.aOsr || b.llegan - a.llegan),
    detalle: detalle.slice(0, 1500).map(({ porDia, ...x }) => x), nDetalle: detalle.length,
  };
}
