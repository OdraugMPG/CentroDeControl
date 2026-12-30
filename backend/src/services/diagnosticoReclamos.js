// Auditoría · Causas de los reclamos: por qué el pedido del cliente no llegó completo.
// 1) Diagnóstico por SKU reclamado: se sigue la orden completa en Active (todos sus cartones) y se cuentan las unidades del SKU
//    en cada etapa: Pick → Ubicar en el putwall (panal) → Salida del putwall → Empaque (Pack From Tote / Empa_Tote_Mono) →
//    cartón reclamado → LOAD. La primera etapa donde bajan las unidades es donde se perdió; si todo cuadra, el pedido salió
//    completo del CD (o el SKU se fue en otro cartón de la misma orden).
// 2) Patrones: cada cartón reclamado se compara contra todos los cartones del mismo período (resumen actividad_carton):
//    prácticas (orden repartida en varios cartones, empaque entre dos personas, re-paletizado…) y personas, estaciones,
//    muros del putwall o turnos donde los reclamos se concentran más de lo esperado por su volumen.
import { q, pool } from '../db.js';
import { cat } from '../lib/catalogos.js';
import { fechaOperativa } from '../lib/turnos.js';
import { libro } from '../gestion/services/tareas.js';
import { reclamosCalculados } from './auditoria.js';
import { conEmpresas, mapaEmpresas } from './usuariosEmpresa.js';

const SISTEMA = /^(system|parimheuser|sys|integra|interfaz|batch)/i;
const SIS_SQL = `'^(system|parimheuser|sys|integra|interfaz|batch)'`;
const PACK = new Set(['Pack From Tote', 'Empa_Tote_Mono']);
const esEtiq = (x) => /^Pick_Etiqueta/.test(x.trx || '');
const CANCEL = new Set(['CancelOlpn', 'UNLOAD_OLPN']);
const esSalida = (x) => /^Transaccion_Salida_Panal/.test(x.trx || '');
const t = (v) => (v === null || v === undefined ? '' : String(v).trim());
const sum = (l) => l.reduce((s, x) => s + (x.c || 0), 0);
const uniq = (l) => [...new Set(l.filter(Boolean))];
const hm = (f) => (f ? `${f.slice(8, 10)}-${f.slice(5, 7)} ${f.slice(11, 16)}` : '');
const minEntre = (a, b) => (new Date(b.replace(' ', 'T')) - new Date(a.replace(' ', 'T'))) / 60000;

// situaciones del caso que hablan de producto faltante (por defecto se analizan solo estas)
export const FALTANTE = ['Caja vacía o intervenida', 'Entrega cruzada (etiqueta de otro cliente)', 'Producto equivocado', 'Falta un bulto o parte del producto',
  'Faltan unidades del SKU', 'Multicartón / multi SKU por revisar', 'Revisar sobrantes o si quedó en bodega', 'Faltante de SKU informado'];

// etapas en el orden del proceso (la primera que coincide manda)
export const ETAPAS = ['Pick', 'Putwall', 'Empaque', 'Despacho', 'Otro cartón de la orden', 'Completo en el CD', 'Sin registro en Active'];
const FALTA_CD = new Set(['Pick', 'Putwall', 'Empaque', 'Despacho']);

// ---------------------------------------------------------------------------------------------
// Resumen por cartón (base de comparación): se reconstruye completo; un solo servidor a la vez
// ---------------------------------------------------------------------------------------------
const BLOQUEO = 7741211;
let construyendo = null;
export function reconstruirResumen() {
  if (!construyendo) construyendo = construir().finally(() => { construyendo = null; });
  return construyendo;
}
async function construir() {
  const t0 = Date.now();
  const c = await cat();
  const primero = Math.min(...c.turnos.map((x) => Number(x.hora_inicio)));
  // turno de un instante (madrugada = turno Noche del día anterior) y turno con su fecha operativa («2026-11-22 Noche»)
  const hh = (col) => `(CASE WHEN extract(hour FROM ${col}) < ${primero} THEN extract(hour FROM ${col}) + 24 ELSE extract(hour FROM ${col}) END)`;
  const tid = (col) => (c.turnos.length
    ? `CASE ${c.turnos.map((x) => `WHEN ${hh(col)} >= ${Number(x.hora_inicio)} AND ${hh(col)} < ${Number(x.hora_inicio) + Number(x.duracion_h)} THEN '${String(x.id).replace(/'/g, "''")}'`).join(' ')} ELSE '—' END`
    : `'—'`);
  const tins = (col) => `CASE WHEN ${col} IS NULL THEN NULL ELSE to_char((${col} - interval '${primero} hours')::date, 'YYYY-MM-DD') || ' ' || (${tid(col)}) END`;
  const turno = tid('p.f1');
  const cn = await pool.connect();
  let bloqueado = false;
  try {
    const { rows: [l] } = await cn.query('SELECT pg_try_advisory_lock($1) AS ok', [BLOQUEO]);
    if (!l.ok) return { ocupado: true };
    bloqueado = true;
    await cn.query("SET work_mem = '256MB'");
    await cn.query('BEGIN');
    await cn.query(`CREATE TEMP TABLE _pk ON COMMIT DROP AS SELECT contenedor, min(orden) AS orden, min(fecha_act) AS f1, max(fecha_act) AS f2, sum(cantidad) AS u, count(DISTINCT sku)::int AS skus,
        array_agg(DISTINCT usuario) FILTER (WHERE usuario !~* ${SIS_SQL}) AS emp,
        array_agg(DISTINCT coalesce(ubic_obj, ubic_ant)) FILTER (WHERE coalesce(ubic_obj, ubic_ant) ~ '^EM') AS est,
        (array_agg(coalesce(ubic_obj, ubic_ant) ORDER BY fecha_act) FILTER (WHERE coalesce(ubic_obj, ubic_ant) ~ '^EM'))[1] AS est_ini,
        (array_agg(coalesce(ubic_obj, ubic_ant) ORDER BY fecha_act DESC) FILTER (WHERE coalesce(ubic_obj, ubic_ant) ~ '^EM'))[1] AS est_fin,
        bool_or(trx LIKE 'Pick_Etiqueta%') AS et, bool_or(trx = 'Empa_Tote_Mono') AS mono
      FROM actividad_alm WHERE trx IN ('Pack From Tote', 'Empa_Tote_Mono') OR (trx IN ('Pick_Etiqueta', 'Pick_Etiqueta_DaT') AND cantidad > 0) GROUP BY contenedor`);
    await cn.query(`CREATE TEMP TABLE _ds ON COMMIT DROP AS SELECT contenedor, count(DISTINCT pale) FILTER (WHERE tipo_trx = 'Palletize Olpn')::int AS pales,
        count(*) FILTER (WHERE tipo_trx = 'LOAD')::int AS loads, min(fecha_act) FILTER (WHERE tipo_trx = 'LOAD') AS fl, max(cantidad) FILTER (WHERE tipo_trx = 'LOAD') AS ul,
        bool_or(tipo_trx IN ('CancelOlpn', 'UNLOAD_OLPN')) AS canc
      FROM actividad_alm WHERE tipo_trx IN ('Palletize Olpn', 'LOAD', 'CancelOlpn', 'UNLOAD_OLPN') GROUP BY contenedor`);
    await cn.query(`CREATE TEMP TABLE _od ON COMMIT DROP AS SELECT orden, count(DISTINCT contenedor) FILTER (WHERE trx = 'Transaccion_Ubicar_Panal')::int AS celdas,
        array_agg(DISTINCT split_part(contenedor, '-', 1)) FILTER (WHERE trx = 'Transaccion_Ubicar_Panal') AS muros,
        array_agg(DISTINCT usuario) FILTER (WHERE trx = 'Transaccion_Ubicar_Panal' AND usuario !~* ${SIS_SQL}) AS opu,
        array_agg(DISTINCT usuario) FILTER (WHERE trx LIKE 'Transaccion_Salida_Panal%' AND usuario !~* ${SIS_SQL}) AS ops,
        array_agg(DISTINCT usuario) FILTER (WHERE tipo_trx = 'Pick' AND cantidad > 0 AND usuario !~* ${SIS_SQL}) AS pick,
        bool_or(trx ~ 'Multi') AS multi, bool_or(trx ~ 'Mono') AS mono, bool_or(trx ~ 'OSR') AS osr,
        min(fecha_act) FILTER (WHERE tipo_trx = 'Pick' AND cantidad > 0) AS fpick, min(fecha_act) FILTER (WHERE trx = 'Transaccion_Ubicar_Panal') AS fput
      FROM actividad_alm WHERE orden IS NOT NULL AND (tipo_trx = 'Pick' OR trx = 'Transaccion_Ubicar_Panal' OR trx LIKE 'Transaccion_Salida_Panal%') GROUP BY orden`);
    await cn.query('TRUNCATE actividad_carton');
    await cn.query(`INSERT INTO actividad_carton (contenedor, orden, flujo, osr, f_pack, turno, f_load, unidades, u_load, skus, empacadores, estaciones, min_pack,
        pales, loads, cancelado, cartones_orden, celdas_orden, muros, ops_putwall, ops_salida, pickers,
        f_pick, f_putwall, f_pack_fin, est_inicio, est_fin, t_pick, t_putwall, t_pack, t_pack_fin, t_load)
      SELECT p.contenedor, p.orden,
        CASE WHEN p.et THEN 'ETIQUETA' WHEN o.multi THEN 'MULTI' WHEN p.mono OR o.mono THEN 'MONO' ELSE 'OTRO' END,
        coalesce(o.osr, false), p.f1, ${turno}, d.fl, p.u, d.ul, p.skus, p.emp, p.est, round((extract(epoch FROM p.f2 - p.f1) / 60)::numeric, 1),
        coalesce(d.pales, 0), coalesce(d.loads, 0), coalesce(d.canc, false), coalesce(nc.n, 1), coalesce(o.celdas, 0), o.muros, o.opu, o.ops, o.pick,
        coalesce(o.fpick, p.f1), o.fput, p.f2, p.est_ini, p.est_fin,
        ${tins('coalesce(o.fpick, p.f1)')}, ${tins('o.fput')}, ${tins('p.f1')}, ${tins('p.f2')}, ${tins('d.fl')}
      FROM _pk p LEFT JOIN _ds d USING (contenedor) LEFT JOIN _od o ON o.orden = p.orden
      LEFT JOIN (SELECT orden, count(*)::int AS n FROM _pk WHERE orden IS NOT NULL GROUP BY 1) nc ON nc.orden = p.orden`);
    const { rows: [r] } = await cn.query('SELECT count(*)::int AS n, min(f_pack) AS desde, max(f_pack) AS hasta FROM actividad_carton');
    await cn.query('UPDATE actividad_carton_info SET construido = now(), cartones = $1, segundos = $2, desde = $3, hasta = $4 WHERE id = 1',
      [r.n, Math.round((Date.now() - t0) / 100) / 10, r.desde, r.hasta]);
    await cn.query('COMMIT');
    cache.clear();
    return { cartones: r.n, segundos: (Date.now() - t0) / 1000 };
  } catch (e) {
    await cn.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    if (bloqueado) await cn.query('SELECT pg_advisory_unlock($1)', [BLOQUEO]).catch(() => {});
    cn.release();
  }
}

/** Estado del resumen: cuándo se armó y si quedó atrás de la última carga de Active */
export async function estadoResumen() {
  const { rows: [i] } = await q(`SELECT construido, cartones, segundos, desde::text, hasta::text,
      (SELECT max(cargado_en) FROM actividad_archivo) AS ultima_carga FROM actividad_carton_info WHERE id = 1`);
  const desactualizado = !i?.construido || (i.ultima_carga && new Date(i.ultima_carga) > new Date(i.construido));
  return { ...(i || {}), desactualizado: !!desactualizado, construyendo: !!construyendo };
}

/** Turno de un instante 'YYYY-MM-DD HH:MM:SS' con su fecha operativa (la madrugada es el turno Noche del día anterior) */
function turnoDe(f, c) {
  if (!f) return null;
  const d = new Date(f.replace(' ', 'T'));
  const fop = fechaOperativa(d.getTime(), c);
  const h = d.getHours() + (fop !== f.slice(0, 10) ? 24 : 0);
  const x = c.turnos.find((y) => h >= y.hora_inicio && h < y.hora_inicio + y.duracion_h);
  return `${fop.slice(8, 10)}-${fop.slice(5, 7)} ${x?.id || '—'}`;
}

/**
 * Cómo se armaron los cartones de la orden: quién y cuándo asignó, abrió, empacó (por estación), cerró y cargó cada cartón.
 * Un cartón sin empaque registrado que aparece saliendo de una estación se creó al dividir otro cartón ahí. Un cartón que
 * sale de la estación antes de que termine el pick de la orden se cerró incompleto (la orden se parte).
 */
function armadoCartones(M, reclamados, cdDe = () => null) {
  // Intentos: cada cancelación de un cartón de la orden abre un intento nuevo (la orden se vuelve a pickear). El pick, el
  // último pick y el CD de cada cartón se miden dentro de su propio intento.
  const cancels = M.filter((x) => CANCEL.has(x.tipo_trx)).map((x) => x.f).sort();
  const intento = (f, estricto = false) => cancels.filter((c) => (estricto ? c < f : c <= f)).length;
  const finPickI = new Map();
  // CD de origen del picking: por intento y SKU, las unidades pickeadas en cada CD (según la ubicación del pick)
  const skuCd = new Map();
  for (const x of M) {
    if (x.tipo_trx !== 'Pick' || !(x.c > 0)) continue;
    const i = intento(x.f);
    if (!finPickI.get(i) || x.f > finPickI.get(i)) finPickI.set(i, x.f);
    if (!x.sku) continue;
    const cd = cdDe(x.ubic_ant) || 'Sin ubicación', k = `${i}|${x.sku}`;
    const s = skuCd.get(k) || skuCd.set(k, new Map()).get(k);
    s.set(cd, (s.get(cd) || 0) + x.c);
  }
  const finPick = M.filter((x) => x.tipo_trx === 'Pick' && x.c > 0).map((x) => x.f).sort().pop() || null;
  const m = new Map();
  for (const x of M) {
    const c = x.contenedor;
    if (!c || /^\d+$/.test(c)) continue;                                   // totes (solo dígitos)
    const esPk = PACK.has(x.trx) || (esEtiq(x) && x.c > 0);
    const asig = x.tipo_trx === 'Pick' && !(x.c > 0) && SISTEMA.test(x.usuario || '');
    const otro = ['LOAD', 'Palletize Olpn', 'CancelOlpn', 'UNLOAD_OLPN'].includes(x.tipo_trx) || x.trx === 'Transaccion_OBPutaway_AU16';
    if (!esPk && !asig && !otro) continue;
    const o = m.get(c) || m.set(c, { carton: c, asignado: null, tramos: [], u: 0, skus: new Set(), porSku: new Map(), salida: null, load: null, cancelado: false, f0: null, cancel: null }).get(c);
    if (!CANCEL.has(x.tipo_trx) && (!o.f0 || x.f < o.f0)) o.f0 = x.f;
    if (asig && !o.asignado) o.asignado = { f: x.f, usuario: x.usuario };
    if (esPk) {
      o.u += x.c || 0; if (x.sku) { o.skus.add(x.sku); o.porSku.set(x.sku, (o.porSku.get(x.sku) || 0) + (x.c || 0)); }
      const e = x.ubic_obj || x.ubic_ant;
      const est = e && /^EM/.test(e) ? e : esEtiq(x) ? 'pick a etiqueta' : '—';
      const ult = o.tramos[o.tramos.length - 1];
      if (ult && ult.usuario === x.usuario && ult.est === est) { ult.u += x.c || 0; ult.f2 = x.f; } else o.tramos.push({ carton: c, usuario: x.usuario, est, f: x.f, f2: x.f, u: x.c || 0 });
    }
    if (x.trx === 'Transaccion_OBPutaway_AU16' && !o.salida) o.salida = { f: x.f, desde: x.ubic_ant, hacia: x.ubic_obj, u: x.c };
    if (x.tipo_trx === 'LOAD' && !o.load) o.load = { f: x.f, usuario: x.usuario, u: x.c };
    if (CANCEL.has(x.tipo_trx)) { o.cancelado = true; if (!o.cancel) o.cancel = x; }
  }
  const l = [...m.values()].filter((o) => o.tramos.length || o.salida || o.load || o.cancelado);
  for (const o of l) o.intento = o.f0 ? intento(o.f0) : intento(o.cancel.f, true);
  // CD de cada cartón empacado: las unidades de cada SKU se reparten según dónde se pickeó ese SKU en su intento; el
  // redondeo (mayor resto) cuadra con las unidades empacadas en el cartón
  for (const o of l) {
    const r = new Map();
    for (const [sku, u] of o.porSku) {
      const s = skuCd.get(`${o.intento}|${sku}`);
      const tot = s ? [...s.values()].reduce((a, b) => a + b, 0) : 0;
      if (!tot) { r.set('Sin pick', (r.get('Sin pick') || 0) + u); continue; }
      for (const [cd, n] of s) r.set(cd, (r.get(cd) || 0) + (u * n) / tot);
    }
    const fr = [...r].map(([cd, u]) => [cd, Math.floor(u + 1e-9), u - Math.floor(u + 1e-9)]);
    let resto = Math.round([...r.values()].reduce((a, b) => a + b, 0)) - fr.reduce((a, x) => a + x[1], 0);
    for (const x of [...fr].sort((a, b) => b[2] - a[2])) { if (resto <= 0) break; x[1]++; resto--; }
    o.cdU = fr.filter((x) => x[1] > 0).map(([cd, u]) => [cd, u]).sort((a, b) => b[1] - a[1]);
  }
  const textoCd = (cdU) => (cdU.length === 1 ? cdU[0][0] : cdU.map(([cd, u]) => `${cd} ${u} u.`).join(' · '));
  for (const o of l) {
    const notas = [];
    const finPickO = finPickI.get(o.intento) || null;
    o.cd = o.cdU.length ? textoCd(o.cdU) : ''; o.cdDe = '';
    if (!o.tramos.length && o.salida) {
      const prev = l.flatMap((y) => y.tramos).filter((t2) => t2.est === o.salida.desde && t2.f <= o.salida.f).sort((a, b) => a.f2.localeCompare(b.f2)).pop();
      notas.push(`Sin empaque registrado: aparece saliendo de ${o.salida.desde || 'la estación'} a las ${hm(o.salida.f)}; se habría creado al dividir otro cartón ahí${prev ? ` (último en empacar en esa estación: ${prev.usuario})` : ''}`);
      // sin SKU propio (Active lo registra como MIXED): toma el CD del cartón que se dividió
      const padre = prev && m.get(prev.carton);
      if (!o.cd && padre?.cdU.length) { o.cd = padre.cdU.map(([cd]) => cd).join(' · '); o.cdDe = padre.carton; }
    }
    if (finPickO && o.salida && o.salida.f < finPickO) notas.push(`Se cerró antes de que terminara el pick de la orden (último pick ${hm(finPickO)})`);
    if (o.load && o.u > 0 && (o.load.u || 0) < o.u) notas.push(`Se cargó con ${o.load.u} u. de ${o.u} empacadas: el resto pasó a otro cartón`);
    const ests = new Set(o.tramos.map((t2) => t2.est));
    if (ests.size > 1) notas.push(`Empacado en ${ests.size} estaciones por ${new Set(o.tramos.map((t2) => t2.usuario)).size} persona(s)`);
    if (o.cancelado) {
      const k = o.cancel, otroDespues = l.some((y) => y !== o && y.intento > o.intento);
      notas.push(`Cancelado${k.tipo_trx === 'UNLOAD_OLPN' ? ' (descargado)' : ''} el ${hm(k.f)} por ${k.usuario || '—'}${k.ubic_ant ? ` en ${k.ubic_ant}` : ''} (${k.c || 0} u.)${otroDespues ? ': la orden se volvió a pickear y se armó en otro cartón' : ''}`);
    }
    Object.assign(o, { reclamado: reclamados.includes(o.carton), inicio: o.asignado?.f || o.tramos[0]?.f || o.salida?.f || o.load?.f || o.cancel?.f || '', skus: [...o.skus].join(', '), notas,
      cancelacion: o.cancel ? hm(o.cancel.f) : '' });
  }
  l.sort((a, b) => (a.tramos[0]?.f || a.salida?.f || a.inicio).localeCompare(b.tramos[0]?.f || b.salida?.f || b.inicio));
  return { finPick, cartones: l.map(({ porSku, cdU, f0, cancel, ...o }) => ({ ...o,
    asignado: o.asignado ? `${hm(o.asignado.f)} · ${o.asignado.usuario}` : '',
    tramos: o.tramos.map((t2) => `${t2.usuario} · ${t2.est} · ${hm(t2.f)}${t2.f2.slice(11, 16) !== t2.f.slice(11, 16) ? `–${t2.f2.slice(11, 16)}` : ''} · ${t2.u} u.`),
    salida: o.salida ? `${hm(o.salida.f)} desde ${o.salida.desde || '—'} hacia ${o.salida.hacia || '—'}` : '',
    load: o.load ? `${hm(o.load.f)} · ${o.load.usuario} · ${o.load.u} u.` : '' })) };
}

// ---------------------------------------------------------------------------------------------
// Diagnóstico de cada SKU reclamado
// ---------------------------------------------------------------------------------------------
function diagnosticar(l, M0, cartonesCd, tu, cdDe) {
  // Orden re-procesada: si antes del cartón reclamado se canceló otro cartón de la orden, lo anterior a esa cancelación es
  // un intento previo (se volvió a pickear). El recorrido del SKU se mide solo en el intento del cartón reclamado.
  const iniMio = M0.filter((x) => l.cartones.includes(x.contenedor)).map((x) => x.f).sort()[0] || null;
  const cancelPrev = M0.filter((x) => CANCEL.has(x.tipo_trx) && !l.cartones.includes(x.contenedor) && iniMio && x.f < iniMio).sort((a, b) => a.f.localeCompare(b.f)).pop();
  const corte = cancelPrev?.f || null;
  const M = corte ? M0.filter((x) => x.f >= corte || l.cartones.includes(x.contenedor)) : M0;
  const previo = corte ? M0.filter((x) => x.f < corte && x.sku === l.sku) : [];
  const S = M.filter((x) => x.sku === l.sku);
  const picks = S.filter((x) => x.tipo_trx === 'Pick' && x.c > 0 && !esEtiq(x)), etq = S.filter((x) => esEtiq(x) && x.c > 0);
  const pick0 = S.filter((x) => x.tipo_trx === 'Pick' && x.c === 0 && !SISTEMA.test(x.usuario || ''));
  const ubic = S.filter((x) => x.trx === 'Transaccion_Ubicar_Panal'), sal = S.filter(esSalida), packs = S.filter((x) => PACK.has(x.trx));
  const enCarton = (x) => l.cartones.includes(x.contenedor);
  const P = sum(picks) + sum(etq), U = sum(ubic), Sa = sum(sal), K = sum(packs) + sum(etq);
  const Kc = sum(packs.filter(enCarton)) + sum(etq.filter(enCarton));
  const multi = S.some((x) => /Multi/.test(x.trx || '')), mono = S.some((x) => /Mono/.test(x.trx || ''));
  const flujo = etq.length ? 'Pick a etiqueta' : multi ? 'Multi (putwall)' : mono ? 'Mono' : picks.length ? 'Otro' : 'Sin pick registrado';

  // cartones de la orden: unidades empacadas, carga, paletizado, cancelación
  const porCarton = new Map();
  for (const x of M) {
    if (!x.contenedor) continue;
    const esCaja = PACK.has(x.trx) || (esEtiq(x) && x.c > 0);
    if (!esCaja && !['LOAD', 'Palletize Olpn', 'CancelOlpn', 'UNLOAD_OLPN'].includes(x.tipo_trx)) continue;
    const o = porCarton.get(x.contenedor) || porCarton.set(x.contenedor, { carton: x.contenedor, u: 0, uSku: 0, emp: new Set(), est: new Set(), f1: null, f2: null, loads: [], pales: new Set(), cancel: false }).get(x.contenedor);
    if (esCaja) {
      o.u += x.c || 0; if (x.sku === l.sku) o.uSku += x.c || 0;
      if (x.usuario && !SISTEMA.test(x.usuario)) o.emp.add(x.usuario);
      const e = x.ubic_obj || x.ubic_ant; if (e && /^EM/.test(e)) o.est.add(e);
      if (!o.f1 || x.f < o.f1) o.f1 = x.f; if (!o.f2 || x.f > o.f2) o.f2 = x.f;
    }
    if (x.tipo_trx === 'LOAD') o.loads.push(x);
    if (x.tipo_trx === 'Palletize Olpn' && x.pale) o.pales.add(x.pale);
    if (x.tipo_trx === 'CancelOlpn' || x.tipo_trx === 'UNLOAD_OLPN') o.cancel = true;
  }
  const cajas = [...porCarton.values()].filter((o) => o.u > 0 || l.cartones.includes(o.carton));
  const mias = cajas.filter((o) => l.cartones.includes(o.carton)), otras = cajas.filter((o) => !l.cartones.includes(o.carton) && o.u > 0);
  const load1 = (o) => o.loads.map((x) => x.f).sort()[0] || null;
  const uLoad = (o) => Math.max(0, ...o.loads.map((x) => x.c || 0));

  // personas y lugares que tocaron el SKU
  const usr = (l2) => uniq(l2.map((x) => x.usuario).filter((u) => !SISTEMA.test(u || '')));
  const per = {
    pickers: usr([...picks, ...etq]).join(', '), ubicaPutwall: usr(ubic).join(', '), salidaPutwall: usr(sal).join(', '), empacadores: usr(packs).join(', ') || (etq.length ? usr(etq).join(', ') : ''),
    celdas: uniq(ubic.map((x) => x.contenedor)).join(', '), estaciones: uniq(packs.map((x) => x.ubic_obj || x.ubic_ant).filter((e) => /^EM/.test(e || ''))).join(', '),
    ubicPick: uniq([...picks, ...etq].map((x) => x.ubic_ant)).slice(0, 4).join(', '),
  };
  // totes y celdas del putwall: con qué tote entró (el del pick), a qué celda y a qué hora se ubicó y con qué tote salió
  const porCont = (l2) => {
    const m = new Map();
    for (const x of l2) {
      const o = m.get(x.contenedor) || m.set(x.contenedor, { c: x.contenedor, u: 0, f1: x.f, f2: x.f, us: new Set() }).get(x.contenedor);
      o.u += x.c || 0; if (x.f < o.f1) o.f1 = x.f; if (x.f > o.f2) o.f2 = x.f;
      if (x.usuario && !SISTEMA.test(x.usuario)) o.us.add(x.usuario);
    }
    return [...m.values()].sort((a, b) => a.f1.localeCompare(b.f1));
  };
  const hora = (o) => `${hm(o.f1)}${o.f2.slice(11, 16) !== o.f1.slice(11, 16) ? `–${o.f2.slice(11, 16)}` : ''}`;
  const txtCont = (l2, pref) => porCont(l2).map((o) => `${pref}${o.c} · ${o.u} u. · ${hora(o)}${o.us.size ? ` · ${[...o.us].join(', ')}` : ''}`).join(' | ');
  const putw = {
    toteEntrada: txtCont(picks.filter((x) => multi), 'tote '),
    ubicacionPutwall: txtCont(ubic, 'celda '),
    toteSalida: txtCont(sal, 'tote '),
    fUbic: hm(ubic.map((x) => x.f).sort()[0] || null),
  };
  const fPick = [...picks, ...etq].map((x) => x.f).sort()[0] || null, fPack = [...packs, ...etq].map((x) => x.f).sort()[0] || null;

  // evidencia: unidades por etapa
  const ev = [];
  if (P || pick0.length) ev.push(`Pick ${P} u.${pick0.length ? ` (+${pick0.length} en cero)` : ''}`);
  if (multi || U) ev.push(`Putwall ${U}`, `Salida ${Sa}`);
  if (!etq.length) ev.push(`Empaque ${K}`);
  ev.push(`En el cartón reclamado ${Kc}`);
  if (otras.some((o) => o.uSku > 0)) ev.push(`En otro cartón ${otras.reduce((s, o) => s + o.uSku, 0)}`);
  const carga = mias.map((o) => (o.loads.length ? `${o.carton}: LOAD ${hm(load1(o))} (${uLoad(o)} u. de ${o.u} empacadas)` : `${o.carton}: sin LOAD`)).join(' · ');

  let etapa, causa, faltan = 0;
  const yaCd = cartonesCd(l.cartones);
  if (!M.length) {
    etapa = 'Sin registro en Active';
    causa = yaCd ? 'El cartón no tiene movimientos en los archivos cargados (anterior al período)' : 'Cartón de otro origen (no es de este CD o es retorno)';
  } else if (mias.some((o) => o.cancel)) {
    etapa = 'Despacho'; causa = 'Cartón cancelado o descargado (CancelOlpn / UNLOAD)';
  } else if (!P && !K) {
    const variante = uniq(M.map((x) => x.sku).filter((s) => s && s !== l.sku && s !== 'MIXED' && s.slice(0, 6) === l.sku.slice(0, 6)));
    if (pick0.length) { etapa = 'Pick'; causa = 'Pick en cero: no se encontró en la ubicación (faltante de inventario)'; }
    else if (variante.length) { etapa = 'Pick'; causa = `La orden tiene otra variante del producto (${variante.join(', ')}), no el SKU reclamado`; }
    else { etapa = 'Sin registro en Active'; causa = 'El SKU no aparece en la orden del cartón en los archivos cargados'; }
  } else if (pick0.length && P === 0) {
    etapa = 'Pick'; causa = 'Pick en cero: no se encontró en la ubicación (faltante de inventario)';
  // Una diferencia en el putwall solo es faltante si sigue después: si el empaque recuperó lo pickeado, lo que falta es el
  // registro de «Ubicar en panal» o «Salida» en Active (se anota como factor), no el producto.
  } else if (multi && U < P && K < P) {
    etapa = 'Putwall'; faltan = P - Math.max(U, K); causa = 'Faltó al ubicar en el putwall: se pickeó más de lo que llegó al panal';
  } else if (multi && Sa < U && K < U) {
    etapa = 'Putwall'; faltan = U - Math.max(Sa, K); causa = 'Faltó al sacar del putwall: quedó en la celda o se sacó incompleto';
  } else if (!etq.length && K < (multi ? Math.min(Sa, P) || P : P) && (packs.length || mias.some((o) => o.u > 0))) {
    etapa = 'Empaque'; faltan = (multi ? Math.min(Sa, P) || P : P) - K; causa = multi ? 'Faltó entre la salida del putwall y el empaque' : 'Faltó entre el pick y el empaque';
  } else if (K > 0 && Kc === 0 && otras.some((o) => o.uSku > 0)) {
    etapa = 'Otro cartón de la orden'; causa = 'El SKU se empacó en otro cartón de la misma orden';
  } else if (Kc > 0 && Kc < K) {
    etapa = 'Otro cartón de la orden'; faltan = K - Kc; causa = 'Orden dividida: parte del SKU va en otro cartón';
  } else if (mias.length && mias.every((o) => !o.loads.length)) {
    etapa = 'Despacho'; causa = 'El cartón no tiene carga (LOAD) registrada';
  } else if (mias.some((o) => o.loads.length && o.u > 0 && uLoad(o) < o.u)) {
    etapa = 'Despacho'; faltan = Math.max(...mias.map((o) => o.u - uLoad(o))); causa = 'Se cargó con menos unidades que las empacadas';
  } else {
    etapa = 'Completo en el CD';
    const f0 = mias.map(load1).filter(Boolean).sort()[0], fo = otras.map(load1).filter(Boolean);
    causa = otras.length && f0 && fo.some((f) => Math.abs(minEntre(f0, f)) > 60)
      ? `Salió completo, pero la orden se despachó en ${cajas.length} cartones en distinto momento`
      : !etq.length && K === 0 ? 'Pick y carga cuadran (el empaque no quedó registrado en los archivos)'
        : 'Pick, putwall, empaque y carga cuadran: la pérdida sería posterior al CD o no quedó registrada';
  }
  // factores del cartón reclamado
  const arm = armadoCartones(M0, l.cartones, cdDe);
  const nCart = Math.max(cajas.filter((o) => !o.cancel).length, arm.cartones.filter((o) => !o.cancelado).length);
  const fac = [];
  let reproceso = '';
  if (corte) {
    const pp = previo.filter((x) => x.tipo_trx === 'Pick' && x.c > 0), pu = previo.filter((x) => x.trx === 'Transaccion_Ubicar_Panal'), ps = previo.filter(esSalida);
    reproceso = `Orden re-procesada: el ${hm(corte)} ${cancelPrev.usuario || ''} canceló el cartón ${cancelPrev.contenedor}${cancelPrev.ubic_ant ? ` en ${cancelPrev.ubic_ant}` : ''} (${cancelPrev.c || 0} u.) y la orden se volvió a pickear. `
      + `En el intento anterior este SKU tuvo pick ${sum(pp)} u.${pp.length ? ` (${hm(pp[0].f)}, ${uniq(pp.map((x) => x.ubic_ant)).join(', ')})` : ''}, putwall ${sum(pu)} y salida ${sum(ps)}; no se cuenta en el recorrido.`;
    fac.push('Orden re-procesada (cartón cancelado y nuevo pick)');
  }
  if (nCart > 1) fac.push(`Orden en ${nCart} cartones`);
  if (arm.cartones.some((o) => o.notas.some((n) => /antes de que terminara/.test(n)))) fac.push('Cartón cerrado antes de terminar el pick de la orden');
  if (arm.cartones.some((o) => o.notas.some((n) => /Sin empaque registrado/.test(n)))) fac.push('Cartón creado al dividir otro en la estación');
  if (uniq(ubic.map((x) => x.contenedor)).length > 1) fac.push('SKU en varias celdas del putwall');
  if (mias.some((o) => o.emp.size > 1)) fac.push('Cartón empacado por 2+ personas');
  if (mias.some((o) => o.est.size > 1)) fac.push('Cartón empacado en 2+ estaciones');
  if (mias.some((o) => o.f1 && o.f2 && minEntre(o.f1, o.f2) > 30)) fac.push('Empaque de más de 30 min');
  if (mias.some((o) => o.pales.size > 1)) fac.push('Re-paletizado');
  if (mias.some((o) => o.loads.length > 1)) fac.push('2+ LOAD');
  if (pick0.length) fac.push('Pick en cero');
  if (multi && etapa !== 'Putwall' && P > 0 && (U < P || Sa < U)) fac.push('Putwall con registro incompleto en Active (el producto siguió completo)');
  // turno de cada etapa del SKU y si pasó de un turno a otro
  const fUb = ubic.map((x) => x.f).sort()[0] || null;
  const pk = mias.filter((o) => o.f1), fEmp = pk.map((o) => o.f1).sort()[0] || fPack, fEmpFin = pk.map((o) => o.f2).sort().pop() || null;
  const fCarga = mias.map(load1).filter(Boolean).sort()[0] || null;
  const etT = [['Pick', fPick], ['Putwall', fUb], ['Empaque', fEmp], ['Fin del empaque', fEmpFin], ['Carga', fCarga]].map(([k, f]) => [k, tu(f)]).filter(([, v]) => v);
  const turnos = etT.filter(([k, v], i) => !(k === 'Fin del empaque' && etT[i - 1]?.[1] === v)).map(([k, v]) => `${k} ${v}`).join(' → ');
  const cambios = etT.slice(1).filter(([, v], i) => v !== etT[i][1]).map(([k], i2) => k).map((k) => {
    const i = etT.findIndex((x) => x[0] === k); return `${etT[i - 1][0]} → ${k}`;
  });
  if (cambios.length) fac.push(`Cambio de turno: ${cambios.join(', ')}`);
  if (mias.some((o) => o.est.has('EMO08'))) fac.push('Pasó por EMO08');
  // turno de la etapa donde se produjo el faltante (para el resumen gerencial)
  const etapaT = { Pick: 'Pick', Putwall: 'Putwall', Empaque: 'Empaque', Despacho: 'Carga' }[etapa];
  // si esa etapa no quedó registrada (no se alcanzó a ubicar en el putwall, cartón sin LOAD), el turno de la etapa anterior
  const iT = etT.findIndex(([k]) => k === etapaT);
  const ORD = ['Pick', 'Putwall', 'Empaque', 'Fin del empaque', 'Carga'];
  const tF = iT >= 0 ? etT[iT][1] : etT.filter(([k]) => ORD.indexOf(k) < ORD.indexOf(etapaT)).pop()?.[1];
  const turnoFalla = etapaT && tF ? tF.replace(/^\d{2}-\d{2}\s+/, '') : null;   // «22-11 Noche» → «Noche»
  return {
    etapa, causa, faltan, flujo, evidencia: ev.join(' → '), carga, factores: fac.join(' · '), ...per, ...putw, turnos, cambioTurno: cambios.join(', '), turnoFalla,
    fPick: hm(fPick), fPack: hm(fPack), ordenes: uniq(M0.map((x) => x.orden)).join(', '), nCartones: nCart, reproceso, armado: arm.cartones, finPickOrden: hm(arm.finPick),
    otrosCartones: otras.map((o) => `${o.carton} (${o.u} u.${o.uSku ? `, ${o.uSku} del SKU` : ''}${o.loads.length ? `, LOAD ${hm(load1(o))}` : ', sin LOAD'})`).join(' · '),
  };
}

// ---------------------------------------------------------------------------------------------
// Patrones: cartones reclamados contra todos los cartones del período
// ---------------------------------------------------------------------------------------------
export const FACTORES = [
  ['varios', 'Orden repartida en 2 o más cartones', 'cartones_orden > 1'],
  ['celdas', 'Orden en 2 o más celdas del putwall', 'celdas_orden > 1'],
  ['putw2', 'Ubicada en el putwall por 2 o más personas', 'cardinality(ops_putwall) > 1'],
  ['emp2', 'Cartón empacado por 2 o más personas', 'cardinality(empacadores) > 1'],
  ['est2', 'Cartón empacado en 2 o más estaciones', 'cardinality(estaciones) > 1'],
  ['lento', 'Empaque del cartón de más de 30 minutos', 'min_pack > 30'],
  ['skus3', 'Cartón con 3 o más SKU', 'skus >= 3'],
  ['tPickPack', 'Pick y empaque en distinto turno', 't_pick <> t_pack'],
  ['tPutPack', 'Putwall y empaque en distinto turno', 't_putwall <> t_pack'],
  ['tPack', 'El empaque del cartón pasó de un turno a otro', 't_pack <> t_pack_fin'],
  ['tPackLoad', 'Empaque y carga en distinto turno', 't_pack_fin <> t_load'],
  ['em08', 'Empacado en la estación EMO08', "'EMO08' = ANY(estaciones)"],
  ['em08fin', 'Iniciado en otra estación y terminado en EMO08', "est_fin = 'EMO08' AND est_inicio <> 'EMO08'"],
  ['repal', 'Paletizado más de una vez', 'pales > 1'],
  ['load2', 'Dos o más LOAD', 'loads > 1'],
  ['sinload', 'Sin LOAD registrado', 'loads = 0'],
  ['difload', 'LOAD con distinta cantidad que la empacada', 'u_load IS NOT NULL AND u_load <> unidades'],
  ['canc', 'Cancelado o descargado', 'cancelado'],
  ['multi', 'Pick multi (pasa por el putwall)', "flujo = 'MULTI'"],
  ['mono', 'Pick mono', "flujo = 'MONO'"],
  ['etiq', 'Pick a etiqueta (sin putwall)', "flujo = 'ETIQUETA'"],
  ['osr', 'Pickeado en el OSR', 'osr'],
];
export const DIMS = {
  empacador: ['Empacador', 'unnest(empacadores)'],
  estacion: ['Estación de empaque', 'unnest(estaciones)'],
  putwall: ['Ubica en el putwall', 'unnest(ops_putwall)'],
  salida: ['Saca del putwall', 'unnest(ops_salida)'],
  picker: ['Picker', 'unnest(pickers)'],
  muro: ['Muro del putwall', 'unnest(muros)'],
  turno: ['Turno de empaque', 'turno'],
  hora: ['Hora de empaque', "to_char(f_pack, 'HH24') || ':00'"],
  flujo: ['Tipo de pick', 'flujo'],
  tpick: ['Turno del pick', "split_part(t_pick, ' ', 2)"],
  tload: ['Turno de carga', "split_part(t_load, ' ', 2)"],
  // «=» mismo turno (y día operativo) · «→» pasó a otro turno
  recorrido: ['Recorrido de turnos', "split_part(t_pick, ' ', 2) || CASE WHEN t_pick = t_pack THEN ' = ' ELSE ' → ' END || split_part(t_pack, ' ', 2) || CASE WHEN t_pack_fin = t_load THEN ' = ' ELSE ' → ' END || split_part(t_load, ' ', 2)"],
  traspaso: ['Traspaso entre estaciones', "CASE WHEN est_inicio <> est_fin THEN est_inicio || ' → ' || est_fin END"],
};

async function patrones(cartones, est) {
  if (!cartones.length) return null;
  const { rows: [r] } = await q('SELECT min(f_pack)::date AS d, max(f_pack)::date AS h, count(*)::int AS n FROM actividad_carton WHERE contenedor = ANY($1)', [cartones]);
  if (!r.n) return null;
  const desde = r.d, hasta = new Date(new Date(r.h).getTime() + 86400000);
  const per = 'f_pack >= $1 AND f_pack < $2';
  const cols = FACTORES.map(([k, , s]) => `count(*) FILTER (WHERE ${s})::int AS "${k}"`).join(', ');
  // los reclamos se concentran en algunos días: lo esperado se calcula día a día con la tasa de reclamos de ese día, así
  // una persona o práctica solo destaca si tiene más reclamos que el resto en los mismos días que trabajó
  const [{ rows: DB }, { rows: DC }] = await Promise.all([
    q(`SELECT f_pack::date::text AS d, count(*)::int AS n, ${cols} FROM actividad_carton WHERE ${per} GROUP BY 1`, [desde, hasta]),
    q(`SELECT f_pack::date::text AS d, count(*)::int AS n, ${cols} FROM actividad_carton WHERE ${per} AND contenedor = ANY($3) GROUP BY 1`, [desde, hasta, cartones]),
  ]);
  const recDia = new Map(DC.map((x) => [x.d, x]));
  const tasaDia = new Map(DB.map((x) => [x.d, x.n ? (recDia.get(x.d)?.n || 0) / x.n : 0]));
  const N = DB.reduce((s, x) => s + x.n, 0), R = DC.reduce((s, x) => s + x.n, 0);
  const factores = FACTORES.map(([k, nombre]) => {
    const base = DB.reduce((s, x) => s + x[k], 0), rec = DC.reduce((s, x) => s + x[k], 0);
    const esp = DB.reduce((s, x) => s + x[k] * (tasaDia.get(x.d) || 0), 0);
    return { k, nombre, reclamados: rec, pctReclamados: R ? rec / R : 0, base, pctBase: N ? base / N : 0, esperados: esp, pctEsperado: R ? esp / R : 0, veces: esp > 0 ? rec / esp : null };
  }).sort((x, y) => (y.veces ?? 0) - (x.veces ?? 0));
  const dims = {};
  for (const [k, [nombre, expr]] of Object.entries(DIMS)) {
    const [{ rows: B }, { rows: C }] = await Promise.all([
      q(`SELECT k, d, count(*)::int AS n FROM (SELECT ${expr} AS k, f_pack::date::text AS d FROM actividad_carton WHERE ${per}) x WHERE k IS NOT NULL GROUP BY 1, 2`, [desde, hasta]),
      q(`SELECT k, count(*)::int AS n FROM (SELECT ${expr} AS k FROM actividad_carton WHERE ${per} AND contenedor = ANY($3)) x WHERE k IS NOT NULL GROUP BY 1`, [desde, hasta, cartones]),
    ]);
    const rec = new Map(C.map((x) => [x.k, x.n]));
    const m = new Map();
    for (const x of B) { const o = m.get(x.k) || m.set(x.k, { n: 0, esp: 0, dias: 0 }).get(x.k); o.n += x.n; o.esp += x.n * (tasaDia.get(x.d) || 0); o.dias++; }
    const filas = [...m].map(([kk, o]) => {
      const rr = rec.get(kk) || 0;
      const z = o.esp > 0 ? (rr - o.esp) / Math.sqrt(o.esp) : 0, v = o.esp > 0 ? rr / o.esp : null;
      // destaca: 4 o más reclamos, 3 o más veces lo esperado y una diferencia que no se explica por azar
      return { k: kk, cartones: o.n, dias: o.dias, reclamos: rr, porMil: o.n ? (rr / o.n) * 1000 : 0, esperados: o.esp, exceso: rr - o.esp, veces: v, z, destaca: rr >= 4 && v >= 3 && z >= 3 };
    }).filter((x) => x.reclamos > 0 || x.cartones >= 50);
    filas.sort((x, y) => y.exceso - x.exceso);
    dims[k] = { nombre, filas: filas.slice(0, 60), destacan: filas.filter((x) => x.destaca).length };
  }
  const iso = (d) => (d instanceof Date ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : String(d).slice(0, 10));
  // la estación se cuenta en todo el período cargado (los días sin reclamos no suman esperados)
  const { rows: [rg] } = await q('SELECT min(f_pack)::date AS d, max(f_pack)::date AS h FROM actividad_carton');
  const estacion = await analisisEstacion(est, rg.d, new Date(new Date(rg.h).getTime() + 86400000), cartones, tasaDia);
  if (estacion) Object.assign(estacion, { desde: iso(rg.d), hasta: iso(rg.h) });
  return { desde: iso(desde), hasta: iso(r.h), base: N, reclamados: R, porMil: N ? (R / N) * 1000 : 0, diasConReclamo: DC.length, factores, dims, estacion };
}

/** Una estación de empaque (por defecto EMO08): cuántos cartones se generan ahí, cuántos llegan iniciados desde otra
 *  estación o salen hacia otra, en qué turno, quién empaca y cuántos fueron reclamados contra lo esperado por día. */
async function analisisEstacion(est, desde, hasta, cartones, tasaDia) {
  const E = t(est).toUpperCase() || 'EMO08';
  const per = 'f_pack >= $1 AND f_pack < $2 AND $3 = ANY(estaciones)';
  const tipos = `count(*)::int AS total,
    count(*) FILTER (WHERE est_inicio = $3)::int AS generados,
    count(*) FILTER (WHERE cardinality(estaciones) = 1)::int AS solo,
    count(*) FILTER (WHERE est_fin = $3 AND est_inicio <> $3)::int AS terminados,
    count(*) FILTER (WHERE est_inicio = $3 AND est_fin <> $3)::int AS derivados,
    count(*) FILTER (WHERE t_pack <> t_pack_fin)::int AS "cruzaTurno"`;
  const [{ rows: D }, { rows: DR }, { rows: T }, { rows: TR }, { rows: U }, { rows: O }, { rows: S }] = await Promise.all([
    q(`SELECT f_pack::date::text AS d, ${tipos} FROM actividad_carton WHERE ${per} GROUP BY 1 ORDER BY 1`, [desde, hasta, E]),
    q(`SELECT f_pack::date::text AS d, ${tipos} FROM actividad_carton WHERE ${per} AND contenedor = ANY($4) GROUP BY 1`, [desde, hasta, E, cartones]),
    q(`SELECT turno AS k, ${tipos} FROM actividad_carton WHERE ${per} GROUP BY 1`, [desde, hasta, E]),
    q(`SELECT turno AS k, count(*)::int AS n FROM actividad_carton WHERE ${per} AND contenedor = ANY($4) GROUP BY 1`, [desde, hasta, E, cartones]),
    q(`SELECT u AS k, count(*)::int AS n FROM (SELECT unnest(empacadores) AS u FROM actividad_carton WHERE ${per}) x GROUP BY 1 ORDER BY 2 DESC LIMIT 12`, [desde, hasta, E]),
    q(`SELECT est_inicio AS k, count(*)::int AS n FROM actividad_carton WHERE ${per} AND est_fin = $3 AND est_inicio <> $3 GROUP BY 1 ORDER BY 2 DESC LIMIT 12`, [desde, hasta, E]),
    q(`SELECT est_fin AS k, count(*)::int AS n FROM actividad_carton WHERE ${per} AND est_inicio = $3 AND est_fin <> $3 GROUP BY 1 ORDER BY 2 DESC LIMIT 12`, [desde, hasta, E]),
  ]);
  const K = ['total', 'generados', 'solo', 'terminados', 'derivados', 'cruzaTurno'];
  const suma = (l) => Object.fromEntries(K.map((k) => [k, l.reduce((s, x) => s + x[k], 0)]));
  const tot = suma(D), rec = suma(DR);
  const esperados = D.reduce((s, x) => s + x.total * (tasaDia.get(x.d) || 0), 0);
  const recT = new Map(TR.map((x) => [x.k, x.n]));
  return {
    estacion: E, tot, reclamados: rec, esperados, veces: esperados > 0 ? rec.total / esperados : null,
    porDia: D.map((x) => ({ fecha: x.d, total: x.total, generados: x.generados, terminados: x.terminados, derivados: x.derivados })),
    porTurno: T.map((x) => ({ k: x.k, ...Object.fromEntries(K.map((k) => [k, x[k]])), reclamados: recT.get(x.k) || 0 })).sort((a, b) => b.total - a.total),
    empacadores: U, desdeOtra: O, haciaOtra: S,
  };
}

// ---------------------------------------------------------------------------------------------
// Consulta
// ---------------------------------------------------------------------------------------------
const cache = new Map();
async function calcular(p = {}) {
  const r = await reclamosCalculados(p);
  if (r.sinDatos) return { sinDatos: true };
  const { rows: [hay] } = await q('SELECT count(*)::int AS n FROM actividad_archivo');
  if (!hay.n) return { sinActividad: true };
  const todas = p.todas === '1' || p.todas === 'true' || !!t(p.situacion);
  const falt = new Set(FALTANTE);
  const lineas = r.detalle.filter((x) => x.clase === 'SKU' && x.cartones && (todas || falt.has(x.situacion)))
    .map((x) => ({ ...x, cartones: x.cartones.split(',').map((c) => c.trim().toUpperCase()).filter(Boolean) }));
  const cart = uniq(lineas.flatMap((l) => l.cartones));
  const cfg = await cat();
  const tu = (f) => turnoDe(f, cfg);
  // órdenes de los cartones reclamados y todos los movimientos de esas órdenes
  const { rows: co } = cart.length ? await q(`SELECT contenedor, array_agg(DISTINCT orden) FILTER (WHERE orden IS NOT NULL) AS ords FROM actividad_alm WHERE contenedor = ANY($1) GROUP BY 1`, [cart]) : { rows: [] };
  const ordDe = new Map(co.map((x) => [x.contenedor, x.ords || []]));
  const ordenes = uniq(co.flatMap((x) => x.ords || []));
  const { rows } = cart.length ? await q(`SELECT orden, contenedor, usuario, sku, tipo_trx, trx, ubic_ant, ubic_obj, pale, cantidad::float8 AS c,
      to_char(fecha_act, 'YYYY-MM-DD HH24:MI:SS') AS f FROM actividad_alm WHERE orden = ANY($1) OR contenedor = ANY($2)`, [ordenes, cart]) : { rows: [] };
  const porOrden = new Map(), porCont = new Map();
  for (const x of rows) {
    if (x.orden) (porOrden.get(x.orden) || porOrden.set(x.orden, []).get(x.orden)).push(x);
    if (x.contenedor) (porCont.get(x.contenedor) || porCont.set(x.contenedor, []).get(x.contenedor)).push(x);
  }
  // prefijos de cartón que este CD usa: un cartón con otro prefijo es de otro origen
  const { rows: pre } = await q(`SELECT DISTINCT left(contenedor, 3) AS p FROM actividad_carton`);
  const prefijos = new Set(pre.map((x) => x.p));
  const cartonesCd = (cs) => cs.some((c) => prefijos.has(c.slice(0, 3)));
  // CD de una ubicación de pick: OSR y RCI por su prefijo; el resto por el pasillo en el maestro de ubicaciones (mismos
  // nombres que el picking por CD: CD1, CD2, SHELVING 3)
  const { rows: pm } = await q(`SELECT left(ubicacion, 3) AS p, min(upper(trim(cd))) AS cd FROM gestion.ubic_maestro WHERE cd IS NOT NULL GROUP BY 1`);
  const cdPasillo = new Map(pm.map((x) => [x.p, x.cd]));
  const cdDe = (u) => { if (!u) return null; const p = u.slice(0, 3).toUpperCase(); return p === 'OSR' || p === 'RCI' ? p : cdPasillo.get(p) || p; };

  const filas = lineas.map((l) => {
    const set = new Set();
    for (const c of l.cartones) { for (const o of ordDe.get(c) || []) for (const x of porOrden.get(o) || []) set.add(x); for (const x of porCont.get(c) || []) set.add(x); }
    const M = [...set].sort((a, b) => (a.f || '').localeCompare(b.f || ''));
    return {
      codigo: l.codigo, fecha_reclamo: l.fecha_reclamo, estado: l.estado, abierto: l.abierto, sku: l.sku, desc: l.desc, depto: l.depto, situacion: l.situacion,
      cartones: l.cartones.join(', '), descripcion: l.descripcion, ...diagnosticar(l, M, cartonesCd, tu, cdDe),
    };
  });

  // resumen por etapa y causa
  const grp = (k) => { const m = new Map(); for (const x of filas) { const o = m.get(x[k]) || m.set(x[k], { k: x[k], n: 0, faltan: 0 }).get(x[k]); o.n++; o.faltan += x.faltan || 0; } return [...m.values()]; };
  const porEtapa = ETAPAS.map((e) => grp('etapa').find((x) => x.k === e) || { k: e, n: 0, faltan: 0 });
  const porCausa = grp('causa').map((x) => ({ ...x, etapa: filas.find((f) => f.causa === x.k)?.etapa })).sort((a, b) => b.n - a.n);
  // personas que intervinieron en los faltantes del CD, por rol
  const roles = [['pickers', 'Picker'], ['ubicaPutwall', 'Ubica en el putwall'], ['salidaPutwall', 'Saca del putwall'], ['empacadores', 'Empacador']];
  const enFalta = filas.filter((x) => FALTA_CD.has(x.etapa));
  const personas = roles.map(([k, nombre]) => {
    const m = new Map();
    for (const x of enFalta) for (const u of t(x[k]).split(', ').filter(Boolean)) m.set(u, (m.get(u) || 0) + 1);
    return { k, nombre, lista: [...m].map(([u, n]) => ({ u, n })).sort((a, b) => b.n - a.n).slice(0, 10) };
  });
  // resumen gerencial de los faltantes dentro del CD: el usuario de la etapa donde faltó (pick → picker, putwall → quien
  // ubicó o sacó según la causa, empaque → empacador; en despacho no hay un responsable único), su empresa y el turno de esa etapa.
  // Si en el putwall nadie alcanzó a ubicar, el último que tuvo el producto es el picker.
  const empresas = await mapaEmpresas();
  const respDe = (x) => {
    const v = x.etapa === 'Pick' ? x.pickers : x.etapa === 'Putwall' ? (/ubicar/i.test(x.causa) ? x.ubicaPutwall || x.pickers : x.salidaPutwall) : x.etapa === 'Empaque' ? x.empacadores : '';
    return t(v).split(', ').filter(Boolean);
  };
  const cuenta = (m, k) => m.set(k, (m.get(k) || 0) + 1);
  const mU = new Map(), mE = new Map(), mT = new Map();
  for (const x of enFalta) {
    const us = respDe(x);
    for (const u of us) cuenta(mU, u);
    for (const e of uniq(us.map((u) => empresas.get(u.toLowerCase()) || 'Sin empresa'))) cuenta(mE, e);
    if (!us.length) cuenta(mE, x.etapa === 'Despacho' ? 'Despacho (sin responsable único)' : 'Sin usuario');
    cuenta(mT, x.turnoFalla || 'Sin turno');
  }
  const lista = (m) => [...m].map(([k, n]) => ({ k, n })).sort((a, b) => b.n - a.n);
  const gerencial = { base: enFalta.length, porUsuario: lista(mU).slice(0, 40).map((x) => ({ ...x, empresa: empresas.get(x.k.toLowerCase()) || 'Sin empresa' })), porEmpresa: lista(mE), porTurno: lista(mT) };
  // patrones contra todos los cartones (solo cartones de este CD con registro)
  const conReg = uniq(filas.filter((x) => x.etapa !== 'Sin registro en Active').flatMap((x) => x.cartones.split(', ')));
  const resumen = await estadoResumen();
  if (resumen.desactualizado && !resumen.construyendo) reconstruirResumen().catch((e) => console.error('resumen de cartones Active:', e.message));
  const pat = resumen.construido ? await patrones(conReg, p.estacion) : null;
  const tot = {
    lineas: filas.length, reclamos: uniq(filas.map((x) => x.codigo)).length,
    conRegistro: filas.filter((x) => x.etapa !== 'Sin registro en Active').length, faltaCd: enFalta.length, unidadesFaltaCd: enFalta.reduce((s, x) => s + (x.faltan || 0), 0),
    otroCarton: filas.filter((x) => x.etapa === 'Otro cartón de la orden').length, completos: filas.filter((x) => x.etapa === 'Completo en el CD').length,
    variosMomentos: filas.filter((x) => x.etapa === 'Completo en el CD' && /distinto momento/.test(x.causa)).length,
    sinRegistro: filas.filter((x) => x.etapa === 'Sin registro en Active').length,
  };
  return { todas, situaciones: todas ? null : FALTANTE, tot, porEtapa, porCausa, personas, gerencial, patrones: pat, resumen: { ...resumen, construyendo: !!construyendo }, filas };
}

export async function diagnosticoReclamos(p = {}) {
  const k = JSON.stringify(p);
  const c = cache.get(k);
  if (c && Date.now() - c.t < 600000 && !construyendo) return c.r;
  const r = await calcular(p);
  if (r.filas) {
    const LIM = 600;
    const orden = (x) => ETAPAS.indexOf(x.etapa);
    r.filas.sort((a, b) => orden(a) - orden(b) || String(b.fecha_reclamo).localeCompare(String(a.fecha_reclamo)));
    r.n = r.filas.length; r.limite = LIM; r.filas = r.filas.slice(0, LIM).map((x) => ({ ...x, descripcion: x.descripcion ? String(x.descripcion).slice(0, 1500) : '' }));
  }
  if (cache.size > 20) cache.clear();
  if (!r.resumen?.construyendo) cache.set(k, { t: Date.now(), r });
  return r;
}

export async function archivoDiagnostico({ etapa = '', ...p } = {}) {
  const r = await conEmpresas(await calcular(p));
  if (r.sinDatos || r.sinActividad) throw Object.assign(new Error('Faltan reclamos o actividad de Active cargados.'), { status: 404 });
  // mismo filtro «Etapa» de la pantalla (filtra el diagnóstico por SKU y el resumen por causa)
  if (etapa) { r.filas = r.filas.filter((x) => x.etapa === etapa); r.porCausa = r.porCausa.filter((x) => x.etapa === etapa); }
  const pc = (v) => (v === null || v === undefined ? '' : Math.round(v * 1000) / 10);
  const r1 = (v) => (v === null || v === undefined ? '' : Math.round(v * 100) / 100);
  const hojas = [
    ['Diagnóstico por SKU', [['Código', 'Estado', 'Fecha reclamo', 'SKU', 'Descripción', 'Depto', 'Situación del caso', 'Cartón reclamado', 'Orden', 'Tipo de pick', 'Etapa', 'Causa probable', 'Unidades faltantes',
      'Unidades por etapa', 'Carga del cartón', 'Cartones de la orden', 'Otros cartones de la orden', 'Factores', 'Picker', 'Ubicación de pick', 'Ubica en el putwall', 'Celda del putwall', 'Saca del putwall',
      'Empacador', 'Estación de empaque', 'Pick', 'Empaque', 'Tote que entra al putwall', 'Ubicación en el putwall (celda · u. · hora · quién)', 'Tote que sale del putwall', 'Cómo se armaron los cartones', 'Turno de cada etapa', 'Cambio de turno', 'Descripción del caso'],
      ...r.filas.map((x) => [x.codigo, x.estado, x.fecha_reclamo, x.sku, x.desc, x.depto, x.situacion, x.cartones, x.ordenes, x.flujo, x.etapa, x.causa, x.faltan || '', x.evidencia, x.carga, x.nCartones,
        x.otrosCartones, x.factores, x.pickers, x.ubicPick, x.ubicaPutwall, x.celdas, x.salidaPutwall, x.empacadores, x.estaciones, x.fPick, x.fPack, x.toteEntrada, x.ubicacionPutwall, x.toteSalida, (x.armado || []).map((o) => `${o.carton}${o.reclamado ? ' (reclamado)' : ''}${o.cd ? ` [CD pick: ${o.cd}${o.cdDe ? ` (de ${o.cdDe})` : ''}]` : ''}: ${[o.asignado && `asignado ${o.asignado}`, ...o.tramos.map((t2) => `empaque ${t2}`), o.salida && `sale ${o.salida}`, o.load && `LOAD ${o.load}`, ...o.notas].filter(Boolean).join('; ')}`).join(' || '), x.turnos, x.cambioTurno, x.descripcion])],
      [22, 9, 12, 12, 30, 20, 28, 16, 12, 14, 18, 50, 9, 50, 40, 9, 50, 40, 16, 22, 16, 16, 16, 16, 14, 12, 12, 40, 50, 40, 90, 60, 30, 80]],
    ['Por causa', [['Etapa', 'Causa probable', 'SKU reclamados', 'Unidades faltantes'], ...r.porCausa.map((x) => [x.etapa, x.k, x.n, x.faltan])], [20, 70, 12, 12]],
  ];
  if (r.patrones) {
    const P = r.patrones;
    hojas.push(['Factores', [[`Cartones reclamados vs todos los cartones empacados del ${P.desde} al ${P.hasta}. Esperado: con la tasa de reclamos de cada día.`],
      ['Factor', 'Cartones reclamados', '% de los reclamados', '% esperado (mismos días)', 'Todos los cartones', '% del total', 'Veces lo esperado'],
      ...P.factores.map((x) => [x.nombre, x.reclamados, pc(x.pctReclamados), pc(x.pctEsperado), x.base, pc(x.pctBase), r1(x.veces)])], [44, 12, 12, 14, 14, 10, 12]]);
    const E = P.estacion;
    if (E) hojas.push([`Estación ${E.estacion}`.slice(0, 31), [[`Estación ${E.estacion}: cartones empacados del ${P.desde} al ${P.hasta}`],
      ['Cartones que pasan por la estación', E.tot.total], ['Generados ahí (empaque iniciado en la estación)', E.tot.generados], ['Empacados solo ahí', E.tot.solo],
      ['Iniciados en otra estación y terminados ahí', E.tot.terminados], ['Iniciados ahí y terminados en otra', E.tot.derivados], ['Empaque que pasó de un turno a otro', E.tot.cruzaTurno],
      ['Cartones reclamados', E.reclamados.total], ['Reclamados esperados (mismos días)', r1(E.esperados)], ['Veces lo esperado', r1(E.veces)], [],
      ['Turno de empaque', 'Cartones', 'Generados ahí', 'Terminados ahí desde otra', 'Derivados a otra', 'Cruzan de turno', 'Reclamados'],
      ...E.porTurno.map((x) => [x.k, x.total, x.generados, x.terminados, x.derivados, x.cruzaTurno, x.reclamados]), [],
      ['Día', 'Cartones', 'Generados ahí', 'Terminados ahí desde otra', 'Derivados a otra'], ...E.porDia.map((x) => [x.fecha, x.total, x.generados, x.terminados, x.derivados]), [],
      ['Empacador', 'Cartones'], ...E.empacadores.map((x) => [x.k, x.n]), [], ['Estación de origen (terminados ahí)', 'Cartones'], ...E.desdeOtra.map((x) => [x.k, x.n]),
      [], ['Estación de destino (derivados)', 'Cartones'], ...E.haciaOtra.map((x) => [x.k, x.n])], [44, 12, 14, 16, 14, 14, 12]]);
    for (const d of Object.values(P.dims)) {
      hojas.push([d.nombre.slice(0, 31), [[d.nombre, 'Cartones', 'Días trabajados', 'Cartones reclamados', 'Reclamos por 1.000 cartones', 'Esperados (mismos días)', 'Exceso', 'Veces lo esperado', 'Destaca', ...(d.filas[0]?.empresa ? ['Empresa'] : [])],
        ...d.filas.map((x) => [x.k, x.cartones, x.dias, x.reclamos, r1(x.porMil), r1(x.esperados), r1(x.exceso), r1(x.veces), x.destaca ? 'Sí' : '', ...(x.empresa ? [x.empresa] : [])])], [24, 10, 10, 12, 14, 14, 10, 10, 8, 18]]);
    }
  }
  return { buffer: libro(hojas), nombre: `Causas_reclamos_${new Date().toISOString().slice(0, 10)}.xlsx` };
}
