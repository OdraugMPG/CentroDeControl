// Por almacenar · Control de cierre (vista para jefatura y directorio): confirma que cada iLPN recibido y cada ASN se almacenó
// completo y a tiempo, y levanta alertas accionables.
//  - Lo recibido: recepciones (Receive) de la actividad de Active en el rango de fechas, una fila por iLPN.
//  - Su destino: almacenamiento final (ALM_USER, Almacenamiento_OSR, ALM_SYSTEM en Active, o el LPN en lo almacenado de SQL),
//    la foto de pendientes (sigue pendiente) o los iLPN hijos cuando se dividió o combinó (Split_iLPN, Combinar_iLPN).
//  - Plazo por tipo de recepción: Recepción y Traspaso 24 h, Importado 48 h, Devolución 72 h.
//  - Foto actual: lo pendiente se separa en flujo en plazo, atraso (fuera de plazo) y stock detenido (zonas MER, PER, RCI,
//    TRT, 0INA y origen EXTRACCIÓN), que no es flujo de recepción.
// El ASN de cada iLPN sale de la foto de pendientes y de lo almacenado (Active no lo trae en la recepción): el cierre del ASN es
// respecto de lo recibido, no de lo despachado por el proveedor.
import { q } from '../db.js';
import { libro } from '../gestion/services/tareas.js';
import { mapaEmpresas } from './usuariosEmpresa.js';
import { DIMS as DIMS_PEND } from './pendiente.js';

export const TIPOS = {
  recepcion: { nombre: 'Recepción', plazo: 24 }, traspaso: { nombre: 'Traspaso', plazo: 24 },
  importado: { nombre: 'Importado', plazo: 48 }, devolucion: { nombre: 'Devolución', plazo: 72 },
};
const TIPO_TRX = { Recepcion: 'recepcion', Recibo_Nacional_Col: 'recepcion', Recepcion_Traspaso: 'traspaso', Recepcion_Importado: 'importado', Devolucion: 'devolucion' };
const TIPO_ORIGEN = { PROVEEDOR: 'recepcion', ORIGEN_CD: 'traspaso', RETORNO: 'devolucion', DEVOLUCIONES: 'devolucion' };
export const ZONAS_DETENIDO = ['MER', 'PER', 'RCI', 'TRT', '0INA'];
// extracciones (origen EXTRACCIÓN) ya cerradas: en estas zonas quedan pendientes del acta de cobro; en TRI van a liquidación
export const ZONAS_ACTA = ['PER', 'PIA', 'EXT', 'INI', 'PJI', 'IAA', 'HOS', 'FIC', 'RCI', 'EM1'];
export const ZONA_LIQUIDACION = 'TRI';
const claseExtraccion = (x) => (x.origen !== 'EXTRACCIÓN' ? null : ZONAS_ACTA.includes(x.zona) ? 'acta' : x.zona === ZONA_LIQUIDACION ? 'liquidacion' : null);
const ORIGEN_DETENIDO = 'EXTRACCIÓN';
export const META = { verde: 0.95, amarillo: 0.85 };   // % de lo recibido almacenado dentro de plazo
const FINAL = new Set(['ALM_USER', 'Almacenamiento_OSR', 'ALM_SYSTEM']);
const HIJO = new Set(['Split_iLPN', 'Combinar_iLPN']);
const SALIDA = /^(Pick|Pack|Outbound Putaway|Palletize Olpn|LOAD|CLOSE_SHIPMENT|Consume Ilpn)$/;
const GRACIA_H = 2;   // sin evidencia y con movimiento en las últimas 2 h de datos: por confirmar, no alerta

// estado de cada iLPN recibido: [clave, nombre, gravedad de la alerta, explicación]
export const ESTADOS = [
  ['alm_ok', 'Almacenado en plazo', null, 'Almacenamiento final registrado dentro del plazo de su tipo de recepción.'],
  ['alm_tarde', 'Almacenado fuera de plazo', null, 'Se almacenó completo, pero después del plazo.'],
  ['salida', 'Despachado o consumido sin almacenar', null, 'Salió a un pedido o se consumió sin pasar por una ubicación de almacenamiento (flujo directo).'],
  ['pend_ok', 'Pendiente en plazo', null, 'Sigue en la foto de pendientes y aún está dentro de su plazo.'],
  ['confirmar', 'Por confirmar', null, 'Ya no está en la foto de pendientes y su almacenamiento aún no aparece en Active ni en SQL, pero sigue dentro de plazo: pudo dividirse o almacenarse después de los últimos datos de Active.'],
  ['pend_venc', 'Pendiente fuera de plazo', 'seria', 'Sigue en la foto de pendientes y ya pasó su plazo.'],
  ['sin_final', 'Sin almacenamiento final', 'seria', 'Ya no está en la foto de pendientes, pero en Active solo llegó al pick-drop (sin ALM_USER ni almacenamiento OSR) y tampoco está en lo almacenado: puede estar guardado sin registrar.'],
  ['diferencia', 'Almacenado con menos unidades', 'critica', 'El almacenamiento registrado tiene menos unidades que las recibidas (descontando divisiones y consumos).'],
  ['sin_rastro', 'Sin rastro', 'critica', 'No está almacenado ni pendiente y no tiene movimientos después de la recepción.'],
];
const EST = Object.fromEntries(ESTADOS.map(([k, n, g, a]) => [k, { n, g, a }]));
const PEOR = ['pendiente', 'sin_rastro', 'pickdrop', 'confirmar', 'almacenado', 'salida'];
export const ESTADOS_ASN = [
  ['diferencia', 'Con diferencia', 'Algún iLPN del ASN quedó sin rastro, con menos unidades o sin almacenamiento final.'],
  ['vencido', 'Abierto fuera de plazo', 'Algún iLPN del ASN sigue pendiente después de su plazo.'],
  ['abierto', 'Abierto en plazo', 'Quedan iLPN pendientes, aún dentro de plazo.'],
  ['cerrado', 'Cerrado', 'Todo lo recibido del ASN se almacenó (o salió directo).'],
];

const F = 'YYYY-MM-DD HH24:MI:SS';
const hDe = (s) => (s ? new Date(String(s).replace(' ', 'T')).getTime() : null);
const r1 = (x) => (x === null || x === undefined || Number.isNaN(x) ? null : Math.round(x * 10) / 10);
const fechaOk = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : null);
const hoy = () => new Date().toLocaleDateString('sv-SE');
const menosDias = (f, n) => { const d = new Date(`${f}T12:00:00`); d.setDate(d.getDate() - n); return d.toLocaleDateString('sv-SE'); };
const pctil = (a, p) => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1) + 0.5))]; };
const normU = (u) => (u ? String(u).replace(/-/g, '').toUpperCase() : null);
const prefijo = (u) => (u ? String(u).replace(/-/g, '').toUpperCase().slice(0, 3) : null);

async function calcular(desde, hasta) {
  const { rows: [carga] } = await q(`SELECT id, archivo, cargado_en, corte FROM cargas WHERE tipo = 'pendiente' ORDER BY id DESC LIMIT 1`);
  const { rows: [cob] } = await q(`SELECT to_char(min(fecha_act), 'YYYY-MM-DD') AS desde, to_char(max(fecha_act), '${F}') AS hasta,
    (SELECT to_char(max(f_mod), '${F}') FROM recepcion_almacenado) AS alm_hasta FROM actividad_alm`);
  // 1) lo recibido en el rango: una fila por iLPN
  const { rows: R } = await q(`SELECT contenedor AS ilpn, (array_agg(trx ORDER BY fecha_act))[1] AS trx, sum(cantidad)::float8 AS u,
      to_char(min(fecha_act), '${F}') AS t, (array_agg(usuario ORDER BY fecha_act))[1] AS usuario, (array_agg(ubic_obj ORDER BY fecha_act))[1] AS ubic_rec, max(sku) AS sku, count(DISTINCT sku)::int AS skus
    FROM actividad_alm WHERE tipo_trx = 'Receive' AND contenedor IS NOT NULL AND fecha_act >= $1::date AND fecha_act < $2::date + 1 GROUP BY 1`, [desde, hasta]);
  // 2) sus movimientos posteriores y los de sus iLPN hijos (hasta 4 generaciones)
  const sel = `a.contenedor, a.cont_nuevo, a.tipo_trx, a.trx, a.cantidad::float8 AS c, to_char(a.fecha_act, '${F}') AS f, a.usuario, a.ubic_obj`;
  const mov = new Map();
  const agregar = (m) => (mov.get(m.contenedor) || mov.set(m.contenedor, []).get(m.contenedor)).push(m);
  if (R.length) {
    const { rows } = await q(`SELECT ${sel} FROM actividad_alm a JOIN unnest($1::text[], $2::timestamp[]) r(id, t) ON a.contenedor = r.id AND a.fecha_act >= r.t - interval '1 hour'
      WHERE a.tipo_trx IS DISTINCT FROM 'Receive' ORDER BY a.fecha_act`, [R.map((x) => x.ilpn), R.map((x) => x.t)]);
    rows.forEach(agregar);
  }
  const hijosDe = (ms, id) => [...new Set(ms.filter((m) => HIJO.has(m.trx) && m.cont_nuevo && m.cont_nuevo !== id).map((m) => m.cont_nuevo))];
  for (const x of R) if (!mov.has(x.ilpn)) mov.set(x.ilpn, []);
  let gen = [...new Set([...mov].flatMap(([id, ms]) => hijosDe(ms, id)))].filter((h) => !mov.has(h));
  for (let g = 0; g < 4 && gen.length; g++) {
    const { rows } = await q(`SELECT ${sel} FROM actividad_alm a JOIN unnest($1::text[]) r(id) ON a.contenedor = r.id WHERE a.fecha_act >= $2::date - 1 ORDER BY a.fecha_act`, [gen, desde]);
    gen.forEach((h) => mov.set(h, []));
    rows.forEach(agregar);
    gen = [...new Set(gen.flatMap((h) => hijosDe(mov.get(h), h)))].filter((h) => !mov.has(h));
  }
  const ids = [...mov.keys()];
  // 3) foto de pendientes, lo almacenado de SQL (evidencia y ASN) y la recepción de los iLPN pendientes que no son del rango
  const [{ rows: P }, { rows: AL }] = await Promise.all([
    carga ? q(`SELECT ilpn, sum(qty)::int AS u, max(zona) AS zona, max(ubicacion) AS ubicacion, max(origen) AS origen, max(asn) AS asn, max(responsable) AS responsable,
        coalesce(sum(costo_lpn), 0)::float8 AS costo, to_char(min(coalesce(fecha_creac, fecha_mod)), '${F}') AS creado, max(sku) AS sku, max(descripcion) AS descripcion,
        max(desc_depto) AS depto, max(desc_depto) AS desc_depto, max(cd) AS cd, max(anio) AS anio, max(mes) AS mes, max(dia) AS dia,
        max(empresa_usuario) AS empresa_usuario, max(level) AS level, max(temporada) AS temporada, max(cd_desde) AS cd_desde FROM alm_pendiente WHERE carga_id = $1 AND ilpn IS NOT NULL GROUP BY 1`, [carga.id]) : { rows: [] },
    ids.length ? q(`SELECT a.lpn, max(a.asn) AS asn, to_char(min(a.f_mod), '${F}') AS f, sum(a.qty)::int AS u, max(a.ubicacion) AS ubic, max(a.usuario) AS usuario
        FROM recepcion_almacenado a JOIN unnest($1::text[]) r(id) ON a.lpn = r.id GROUP BY 1`, [ids]) : { rows: [] },
  ]);
  const pend = new Map(P.map((x) => [x.ilpn, x]));
  const alm = new Map(AL.map((x) => [x.lpn, x]));
  const recDe = new Map(R.map((x) => [x.ilpn, x]));
  const sinRec = P.filter((x) => !recDe.has(x.ilpn)).map((x) => x.ilpn);
  const { rows: RP } = sinRec.length ? await q(`SELECT a.contenedor AS ilpn, (array_agg(a.trx ORDER BY a.fecha_act DESC))[1] AS trx, to_char(max(a.fecha_act), '${F}') AS t
    FROM actividad_alm a JOIN unnest($1::text[]) r(id) ON a.contenedor = r.id WHERE a.tipo_trx = 'Receive' GROUP BY 1`, [sinRec]) : { rows: [] };
  const recPend = new Map(RP.map((x) => [x.ilpn, x]));

  const corte = carga ? new Date(carga.corte).getTime() : Date.now();
  const actMax = hDe(cob.hasta) || 0, almMax = hDe(cob.alm_hasta) || 0;
  const evid = Math.min(Math.max(actMax, almMax), corte);   // hasta dónde llegan los datos de almacenamiento
  // responsable por zona (el más frecuente en la foto), para las alertas de iLPN que ya no están en la foto
  // y por ubicación (el responsable se asigna por ubicación): para lo ya almacenado se usa la ubicación intermedia donde esperó
  const masFrecuente = (clave) => { const c = new Map(); for (const x of P) { const k = clave(x); if (k && x.responsable) { const m = c.get(k) || c.set(k, {}).get(k); m[x.responsable] = (m[x.responsable] || 0) + 1; } }
    return Object.fromEntries([...c].map(([k, m]) => [k, Object.entries(m).sort((a, b) => b[1] - a[1])[0][0]])); };
  const respZona = masFrecuente((x) => x.zona);
  const respUbic = masFrecuente((x) => normU(x.ubicacion));
  const respDe = (u) => (u ? respUbic[normU(u)] || respZona[prefijo(u)] || null : null);

  // estado de un iLPN: pendiente, almacenado (con su hora), salida directa, solo pick-drop o sin rastro; si se dividió, el peor de sus hijos
  const estadoDe = (id, prof, visto) => {
    if (visto.has(id)) return null;
    visto.add(id);
    const ms = mov.get(id) || [];
    const ult = ms[ms.length - 1] || null;
    const fins = ms.filter((m) => FINAL.has(m.trx));
    const a = alm.get(id);
    // Active reutiliza códigos de iLPN: si en la foto se creó más de 1 h después de su almacenamiento final, es otro uso del código
    const pp = pend.get(id);
    const finUlt = [fins[fins.length - 1]?.f, a?.f].filter(Boolean).sort().pop();
    const otroUso = pp && finUlt && pp.creado && hDe(pp.creado) - hDe(finUlt) > 3600e3;
    if (pp && !otroUso) return { e: 'pendiente', id, ult, p: pp };
    if (fins.length || a) {
      const fin = fins[fins.length - 1];
      const t = [fin?.f, a?.f].filter(Boolean).sort().pop();
      return { e: 'almacenado', id, t, ubic: fin?.ubic_obj || a?.ubic || null, usuario: fin?.usuario || a?.usuario || null, ult };
    }
    const hs = hijosDe(ms, id);
    if (hs.length && prof < 5) {
      const es = hs.map((h) => estadoDe(h, prof + 1, visto)).filter(Boolean);
      if (es.length) {
        const w = es.slice().sort((x, y) => PEOR.indexOf(x.e) - PEOR.indexOf(y.e))[0];
        return { ...w, t: w.e === 'almacenado' ? es.map((x) => x.t).filter(Boolean).sort().pop() : w.t, hijos: hs.length };
      }
    }
    const sal = ms.find((m) => SALIDA.test(m.tipo_trx || ''));
    const ultF = hDe(ult?.f) || 0;
    if (sal) return { e: 'salida', id, t: sal.f, ult };
    const pd = [...ms].reverse().find((m) => m.trx === 'ALM_PICKDROP');
    if (ultF >= evid - GRACIA_H * 3600e3) return { e: 'confirmar', id, ult, ubic: pd?.ubic_obj || null };
    if (pd) return { e: 'pickdrop', id, ult, ubic: pd.ubic_obj };
    return { e: 'sin_rastro', id, ult };
  };

  // 4) una fila por iLPN recibido
  const filas = R.map((r) => {
    const tipo = TIPO_TRX[r.trx] || 'recepcion', plazo = TIPOS[tipo].plazo;
    const tRec = hDe(r.t);
    const s = estadoDe(r.ilpn, 0, new Set());
    const ms = mov.get(r.ilpn) || [];
    let e, horas = null, uAlm = null, falta = null;
    if (s.e === 'pendiente') { horas = Math.max(0, (corte - tRec) / 3600e3); e = horas > plazo ? 'pend_venc' : 'pend_ok'; }
    else if (s.e === 'almacenado') {
      horas = Math.max(0, (hDe(s.t) - tRec) / 3600e3);
      e = horas > plazo ? 'alm_tarde' : 'alm_ok';
      // cantidad: solo cuando el propio iLPN se almacenó (el mayor total por tipo de almacenamiento) más lo dividido y consumido
      if (s.id === r.ilpn) {
        const porTrx = {};
        for (const m of ms) if (FINAL.has(m.trx) && m.c !== null) porTrx[m.trx] = (porTrx[m.trx] || 0) + m.c;
        const a = alm.get(r.ilpn);
        const vals = [...Object.values(porTrx), ...(a ? [a.u] : [])];
        if (vals.length) {
          uAlm = Math.max(...vals);
          const fuera = ms.filter((m) => HIJO.has(m.trx) || m.tipo_trx === 'Consume Ilpn').reduce((t, m) => t + (m.c || 0), 0);
          if (uAlm + fuera < r.u - 0.5) { e = 'diferencia'; falta = r.u - uAlm - fuera; }
        }
      }
    } else if (s.e === 'salida') { e = 'salida'; horas = Math.max(0, (hDe(s.t) - tRec) / 3600e3); }
    else {
      e = s.e === 'pickdrop' ? 'sin_final' : s.e;
      horas = Math.max(0, (evid - tRec) / 3600e3);
      // dentro de plazo no es alerta: pudo dividirse o almacenarse después de los últimos datos de Active
      if (e !== 'confirmar' && horas <= plazo) e = 'confirmar';
    }
    const p = s.p || pend.get(r.ilpn) || null;
    const ultimo = s.ult || ms[ms.length - 1] || null;
    const zona = p?.zona || prefijo(s.ubic || ultimo?.ubic_obj);
    const pdk = [...(s.id !== r.ilpn ? mov.get(s.id) || [] : []), ...ms].filter((m) => m.trx === 'ALM_PICKDROP').map((m) => m.ubic_obj).find(Boolean);
    const asn = p?.asn || alm.get(r.ilpn)?.asn || (s.id !== r.ilpn ? (pend.get(s.id)?.asn || alm.get(s.id)?.asn) : null) || null;
    return {
      ilpn: r.ilpn, tipo, plazo, u: r.u, sku: r.sku, skus: r.skus, t_rec: r.t, dia: r.t.slice(0, 10), usuario_rec: r.usuario,
      e, horas: r1(horas), t_cierre: s.e === 'almacenado' || s.e === 'salida' ? s.t : null, asn,
      zona, ubic: p?.ubicacion || s.ubic || ultimo?.ubic_obj || null, ult_trx: ultimo?.trx || null, ult_f: ultimo?.f || null, ult_usuario: s.usuario || ultimo?.usuario || null,
      responsable: p?.responsable || respDe(pdk) || respDe(r.ubic_rec) || (zona && respZona[zona]) || null, costo: p?.costo || null, u_alm: uAlm, falta: falta === null ? null : r1(falta),
      hijos: s.hijos || 0, via: s.id !== r.ilpn ? s.id : null,
      // para los filtros: la zona donde esperó (pendiente o pick-drop) y año, mes y día de la recepción
      zona_f: p?.zona || prefijo(pdk) || prefijo(r.ubic_rec) || zona || null,
      anio: r.t.slice(0, 4), mes: String(Number(r.t.slice(5, 7))), dia: String(Number(r.t.slice(8, 10))),
    };
  });

  // 5) foto actual de lo pendiente: flujo en plazo, atraso y detenido
  const foto = P.map((x) => {
    const rp0 = recDe.get(x.ilpn) || recPend.get(x.ilpn);
    // la recepción de un uso anterior del código no cuenta: la antigüedad se mide desde FECHA_CREAC
    const rp = rp0 && (!x.creado || hDe(rp0.t) >= hDe(x.creado) - 24 * 3600e3) ? rp0 : null;
    const tipo = (rp && TIPO_TRX[rp.trx]) || TIPO_ORIGEN[x.origen] || 'recepcion';
    const desdeT = hDe(rp?.t) || hDe(x.creado);
    const horas = desdeT ? Math.max(0, (corte - desdeT) / 3600e3) : null;
    const detenido = ZONAS_DETENIDO.includes(x.zona) || x.origen === ORIGEN_DETENIDO;
    const clase = claseExtraccion(x) || (detenido ? 'detenido' : horas !== null && horas > TIPOS[tipo].plazo ? 'atraso' : 'flujo');
    return { ...x, tipo, plazo: TIPOS[tipo].plazo, desde: rp?.t || x.creado, horas: r1(horas), clase };
  });

  return { carga, cob, desde, hasta, corte, evid, filas, foto, mov, calculado: Date.now() };
}

// caché por rango: se recalcula si cambió la foto de pendientes, la actividad o lo almacenado, o a los 10 minutos
const cache = new Map();
async function obtener(p = {}) {
  const hasta = fechaOk(p.hasta) || hoy();
  let desde = fechaOk(p.desde) || menosDias(hasta, 13);
  if (desde > hasta) desde = hasta;
  if (desde < menosDias(hasta, 45)) desde = menosDias(hasta, 45);
  const { rows: [v] } = await q(`SELECT (SELECT max(id) FROM cargas WHERE tipo = 'pendiente') AS c, (SELECT max(fecha_act)::text FROM actividad_alm) AS a,
    (SELECT max(f_mod)::text FROM recepcion_almacenado) AS m`);
  const k = `${desde}|${hasta}|${v.c}|${v.a}|${v.m}`;
  const h = cache.get(k);
  if (h && Date.now() - h.t < 10 * 60e3) return h.p;
  const prom = calcular(desde, hasta);
  cache.set(k, { t: Date.now(), p: prom });
  prom.catch(() => cache.delete(k));
  while (cache.size > 4) cache.delete(cache.keys().next().value);
  return prom;
}

// Filtros iguales a Análisis detallado (lista de valores por dimensión; vacío = todos). Sobre la foto de pendientes aplican todos;
// sobre lo recibido solo los que se conocen de cada iLPN: zona donde esperó, responsable (de esa ubicación) y año, mes y día de la recepción.
const VACIO = '(vacío)';
const EN_RECIBIDO = { zona: 'zona_f', responsable: 'responsable', anio: 'anio', mes: 'mes', dia: 'dia' };
const val = (x, k) => (x[k] === null || x[k] === undefined || x[k] === '' ? VACIO : String(x[k]));
function limpiarFiltros(f0) {
  const f = {};
  for (const [k] of DIMS_PEND) { const v = f0?.[k]; if (Array.isArray(v) && v.length) f[k] = new Set(v.map(String)); }
  return f;
}
const pasaFoto = (x, f, sin = null) => Object.entries(f).every(([k, s]) => k === sin || s.has(val(x, k)));
const pasaRec = (x, f) => Object.entries(f).every(([k, s]) => !EN_RECIBIDO[k] || s.has(val(x, EN_RECIBIDO[k])));
export function aplicarFiltros(B, f0) {
  const f = limpiarFiltros(f0);
  return { f, filas: B.filas.filter((x) => pasaRec(x, f)), foto: B.foto.filter((x) => pasaFoto(x, f)) };
}
function opcionesFiltros(B, f) {
  return Object.fromEntries(DIMS_PEND.map(([k]) => {
    const m = new Map();
    for (const x of B.foto) { const v = val(x, k); m.set(v, (m.get(v) || 0) + (pasaFoto(x, f, k) ? x.u : 0)); }
    if (EN_RECIBIDO[k]) for (const x of B.filas) { const v = val(x, EN_RECIBIDO[k]); if (!m.has(v)) m.set(v, 0); }
    return [k, [...m].map(([v, unidades]) => ({ v, unidades }))];
  }));
}

// Total por almacenar: lo de la foto actual en estas zonas (0INA se puede incluir o no en la vista)
export const ZONAS_POR_ALMACENAR = ['DZI', 'ALM', 'DZD', '0INA'];

const nuevo = () => ({ ilpn: 0, u: 0 });
const sumar = (o, x) => { o.ilpn++; o.u += x.u || 0; return o; };

/** Resumen para la vista: KPI, tendencia diaria, por tipo, foto actual, alertas y cierre por ASN */
export async function controlAlmacenamiento(p = {}, { todas = false } = {}) {
  const B = await obtener(p);
  const { f, filas, foto } = aplicarFiltros(B, p.f);
  // KPI de lo recibido: cumplimiento en unidades sobre lo que ya debía estar almacenado
  const porE = Object.fromEntries(ESTADOS.map(([k]) => [k, nuevo()]));
  for (const x of filas) sumar(porE[x.e], x);
  const exigible = ['alm_ok', 'alm_tarde', 'pend_venc', 'sin_final', 'diferencia', 'sin_rastro'];
  const base = exigible.reduce((t, k) => t + porE[k].u, 0), baseI = exigible.reduce((t, k) => t + porE[k].ilpn, 0);
  const tiempos = filas.filter((x) => x.e === 'alm_ok' || x.e === 'alm_tarde').map((x) => x.horas);
  const recibido = filas.reduce((o, x) => sumar(o, x), nuevo());
  // por día de recepción
  const dias = new Map();
  for (const x of filas) {
    const d = dias.get(x.dia) || dias.set(x.dia, { dia: x.dia, ...Object.fromEntries(ESTADOS.map(([k]) => [k, 0])), u: 0, ilpn: 0 }).get(x.dia);
    d[x.e] += x.u; d.u += x.u; d.ilpn++;
  }
  const porDia = [...dias.values()].sort((a, b) => a.dia.localeCompare(b.dia)).map((d) => {
    const b = exigible.reduce((t, k) => t + d[k], 0);
    return { ...d, cumpl: b ? d.alm_ok / b : null };
  });
  // por tipo de recepción
  const porTipo = Object.entries(TIPOS).map(([k, t]) => {
    const l = filas.filter((x) => x.tipo === k);
    const e = Object.fromEntries(ESTADOS.map(([s]) => [s, l.filter((x) => x.e === s).reduce((o, x) => sumar(o, x), nuevo())]));
    const b = exigible.reduce((s, s2) => s + e[s2].u, 0);
    const tt = l.filter((x) => x.e === 'alm_ok' || x.e === 'alm_tarde').map((x) => x.horas);
    return { tipo: k, nombre: t.nombre, plazo: t.plazo, ilpn: l.length, u: l.reduce((s, x) => s + x.u, 0), cumpl: b ? e.alm_ok.u / b : null,
      p50: r1(pctil(tt, 0.5)), p90: r1(pctil(tt, 0.9)), pend_venc: e.pend_venc.ilpn, dif: e.diferencia.ilpn + e.sin_rastro.ilpn + e.sin_final.ilpn };
  }).filter((x) => x.ilpn);

  // foto actual
  const clases = { flujo: { ilpn: 0, u: 0, costo: 0 }, atraso: { ilpn: 0, u: 0, costo: 0 }, detenido: { ilpn: 0, u: 0, costo: 0 }, acta: { ilpn: 0, u: 0, costo: 0 }, liquidacion: { ilpn: 0, u: 0, costo: 0 } };
  for (const x of foto) { const c = clases[x.clase]; c.ilpn++; c.u += x.u; c.costo += x.costo; }
  const agrupar = (l, clave, extra = () => ({})) => {
    const m = new Map();
    for (const x of l) {
      const k = clave(x) || 'Sin dato';
      const o = m.get(k) || m.set(k, { k, ilpn: 0, u: 0, costo: 0, horas_max: 0, zonas: {}, mas30: 0, ...extra(x) }).get(k);
      o.ilpn++; o.u += x.u; o.costo += x.costo || 0; o.horas_max = Math.max(o.horas_max, x.horas || 0);
      if (x.zona) o.zonas[x.zona] = (o.zonas[x.zona] || 0) + x.u;
      if ((x.horas || 0) >= 720) o.mas30 += x.u;
    }
    return [...m.values()].map((o) => ({ ...o, costo: Math.round(o.costo), horas_max: r1(o.horas_max),
      zonas: Object.entries(o.zonas).sort((a, b) => b[1] - a[1]).map(([z]) => z).slice(0, 4).join(', ') })).sort((a, b) => b.u - a.u);
  };
  const atraso = foto.filter((x) => x.clase === 'atraso');
  const detenido = foto.filter((x) => x.clase === 'detenido');
  const cerrado = foto.filter((x) => x.clase === 'acta' || x.clase === 'liquidacion');
  const porAlmacenar = Object.fromEntries(ZONAS_POR_ALMACENAR.map((z) => [z, { ilpn: 0, u: 0, costo: 0, atraso: 0 }]));
  for (const x of foto) { const o = porAlmacenar[x.zona]; if (!o) continue; o.ilpn++; o.u += x.u || 0; o.costo += x.costo || 0; if (x.clase === 'atraso') o.atraso += x.u || 0; }

  // alertas: lo pendiente fuera de plazo (foto actual) y los iLPN recibidos sin cierre correcto
  const alertas = [
    ...atraso.map((x) => ({ k: `p|${x.ilpn}`, e: 'pend_venc', grav: 'seria', ilpn: x.ilpn, asn: x.asn, tipo: x.tipo, u: x.u, desde: x.desde, horas: x.horas, plazo: x.plazo,
      zona: x.zona, ubic: x.ubicacion, responsable: x.responsable, costo: Math.round(x.costo || 0), sku: x.sku, detalle: `${r1(x.horas / x.plazo)} veces su plazo de ${x.plazo} h` })),
    ...filas.filter((x) => EST[x.e].g && x.e !== 'pend_venc').map((x) => ({ k: `r|${x.ilpn}`, e: x.e, grav: EST[x.e].g, ilpn: x.ilpn, asn: x.asn, tipo: x.tipo, u: x.u, desde: x.t_rec,
      horas: x.horas, plazo: x.plazo, zona: x.zona, ubic: x.ubic, responsable: x.responsable, costo: null, sku: x.sku,
      detalle: x.e === 'diferencia' ? `Almacenadas ${x.u_alm} de ${x.u} u.; faltan ${x.falta}` : x.e === 'sin_final' ? `Último paso: pick-drop en ${x.ubic || '—'} (${x.ult_f?.slice(5, 16) || '—'})`
        : `Último movimiento: ${x.ult_trx || 'solo la recepción'}${x.via ? ` (iLPN hijo ${x.via})` : ''}` })),
  ].sort((a, b) => (a.grav === b.grav ? 0 : a.grav === 'critica' ? -1 : 1) || b.horas - a.horas);

  // cierre por ASN (lo recibido en el rango que tiene ASN)
  const asns = new Map();
  for (const x of filas) {
    if (!x.asn) continue;
    const o = asns.get(x.asn) || asns.set(x.asn, { asn: x.asn, tipos: {}, ilpn: 0, u: 0, u_alm: 0, u_pend: 0, u_dif: 0, venc: 0, dif: 0, primera: x.t_rec, ultimo: null }).get(x.asn);
    o.ilpn++; o.u += x.u; o.tipos[x.tipo] = (o.tipos[x.tipo] || 0) + 1;
    if (['alm_ok', 'alm_tarde', 'salida'].includes(x.e)) o.u_alm += x.u;
    else if (['pend_ok', 'pend_venc', 'confirmar'].includes(x.e)) o.u_pend += x.u;
    if (x.e === 'diferencia') { o.u_alm += x.u - (x.falta || 0); o.u_dif += x.falta || 0; o.dif++; }
    if (x.e === 'sin_rastro' || x.e === 'sin_final') { o.u_dif += x.u; o.dif++; }
    if (x.e === 'pend_venc') o.venc++;
    if (x.t_rec < o.primera) o.primera = x.t_rec;
    if (x.t_cierre && (!o.ultimo || x.t_cierre > o.ultimo)) o.ultimo = x.t_cierre;
  }
  const porAsn = [...asns.values()].map((o) => {
    const estado = o.dif ? 'diferencia' : o.venc ? 'vencido' : o.u_pend > 0 ? 'abierto' : 'cerrado';
    const tipo = Object.entries(o.tipos).sort((a, b) => b[1] - a[1])[0][0];
    const fin = estado === 'cerrado' ? hDe(o.ultimo) : B.corte;
    return { asn: o.asn, tipo, ilpn: o.ilpn, u: o.u, u_alm: o.u_alm, u_pend: o.u_pend, u_dif: r1(o.u_dif), pct: o.u ? o.u_alm / o.u : null,
      primera: o.primera, ultimo: o.ultimo, horas: fin ? r1(Math.max(0, (fin - hDe(o.primera)) / 3600e3)) : null, estado };
  });
  const asnEst = Object.fromEntries(ESTADOS_ASN.map(([k]) => [k, porAsn.filter((x) => x.estado === k).length]));
  const sinAsn = filas.filter((x) => !x.asn).reduce((o, x) => sumar(o, x), nuevo());

  const cumpl = base ? porE.alm_ok.u / base : null;
  const nivel = cumpl === null ? null : cumpl >= META.verde && !porE.sin_rastro.ilpn && !porE.diferencia.ilpn ? 'ok' : cumpl >= META.amarillo ? 'mid' : 'bad';
  return {
    cargado: !!B.carga, carga: B.carga, dims: DIMS_PEND, vacio: VACIO, enRecibido: Object.keys(EN_RECIBIDO), opciones: opcionesFiltros(B, f),
    filtros: Object.fromEntries(Object.entries(f).map(([k, s]) => [k, [...s]])), cobertura: B.cob, rango: { desde: B.desde, hasta: B.hasta }, calculado: B.calculado,
    tipos: TIPOS, estados: ESTADOS.map(([k, n, g, a]) => ({ k, n, g, a })), estadosAsn: ESTADOS_ASN.map(([k, n, a]) => ({ k, n, a })), meta: META, zonasDetenido: ZONAS_DETENIDO, zonasPorAlmacenar: ZONAS_POR_ALMACENAR, porAlmacenar, zonasActa: ZONAS_ACTA, zonaLiquidacion: ZONA_LIQUIDACION,
    kpi: { recibido, cumpl, nivel, base: { u: base, ilpn: baseI }, porE, p50: r1(pctil(tiempos, 0.5)), p90: r1(pctil(tiempos, 0.9)),
      conDif: ['diferencia', 'sin_rastro', 'sin_final'].reduce((o, k) => ({ ilpn: o.ilpn + porE[k].ilpn, u: o.u + porE[k].u }), nuevo()),
      asnVencidos: asnEst.vencido + asnEst.diferencia, asns: porAsn.length, sinAsn },
    porDia, porTipo,
    foto: { clases, atrasoPorResp: agrupar(atraso, (x) => x.responsable), atrasoPorZona: agrupar(atraso, (x) => x.zona), detenidoPorZona: agrupar(detenido, (x) => x.zona),
      cerradoPorZona: agrupar(cerrado, (x) => x.zona, (x) => ({ situacion: x.clase === 'liquidacion' ? 'Liquidación' : 'Acta de cobro' })) },
    alertas: todas ? alertas : alertas.slice(0, 3000), totalAlertas: alertas.length,
    alertasPorTipo: ESTADOS.filter(([, , g]) => g).map(([k, n, g]) => ({ k, n, g, ilpn: alertas.filter((a) => a.e === k).length, u: alertas.filter((a) => a.e === k).reduce((s, a) => s + a.u, 0) })),
    porAsn: porAsn.sort((a, b) => ESTADOS_ASN.findIndex(([k]) => k === a.estado) - ESTADOS_ASN.findIndex(([k]) => k === b.estado) || (b.horas || 0) - (a.horas || 0)),
    asnEst,
  };
}

/** Detalle de un ASN o de un iLPN: sus iLPN recibidos con estado y el recorrido en Active (propio y de sus hijos) */
export async function detalleControl(p = {}) {
  const B = await obtener(p);
  const t = String(p.q || '').trim().toUpperCase();
  if (!t) return { filas: [] };
  const filas = B.filas.filter((x) => String(x.asn || '').toUpperCase() === t || x.ilpn.toUpperCase() === t || String(x.via || '').toUpperCase() === t);
  const recorrido = (id, prof = 0, visto = new Set()) => {
    if (visto.has(id) || prof > 4) return [];
    visto.add(id);
    const ms = (B.mov.get(id) || []).map((m) => ({ ilpn: id, f: m.f, trx: m.trx, tipo: m.tipo_trx, c: m.c, ubic: m.ubic_obj, usuario: m.usuario, hijo: m.cont_nuevo && m.cont_nuevo !== id ? m.cont_nuevo : null }));
    return [...ms, ...ms.filter((m) => m.hijo && HIJO.has(m.trx)).flatMap((m) => recorrido(m.hijo, prof + 1, visto))];
  };
  const pendiente = B.foto.filter((x) => String(x.asn || '').toUpperCase() === t || x.ilpn.toUpperCase() === t);
  return {
    q: t, rango: { desde: B.desde, hasta: B.hasta },
    filas: filas.map((x) => ({ ...x, nombre: EST[x.e].n, grav: EST[x.e].g, movs: filas.length <= 40 ? recorrido(x.ilpn).sort((a, b) => a.f.localeCompare(b.f)) : null })),
    pendiente: pendiente.filter((x) => !filas.some((f) => f.ilpn === x.ilpn)).map(({ otros, ...x }) => x),
  };
}

/** Excel: alertas, cierre por ASN, iLPN recibidos, atraso por responsable y stock detenido */
export async function archivoControl(p = {}) {
  const d = await controlAlmacenamiento(p, { todas: true });
  // filtros de las tarjetas de la pantalla: Alertas (tipo, responsable, zona) y Cierre por ASN (estado); listas separadas por «|»
  const lista = (v) => new Set(String(v || '').split('|').filter(Boolean));
  const aT = lista(p.alTipo), aR = lista(p.alResp), aZ = lista(p.alZona), aE = lista(p.asnEst);
  const alertas = d.alertas.filter((a) => (!aT.size || aT.has(a.e)) && (!aR.size || aR.has(a.responsable || 'Sin dato')) && (!aZ.size || aZ.has(a.zona || 'Sin dato')));
  const porAsn = d.porAsn.filter((x) => !aE.size || aE.has(x.estado));
  const B = await obtener(p);
  const NT = (k) => TIPOS[k]?.nombre || k;
  const al = [['Gravedad', 'Alerta', 'iLPN', 'ASN', 'Tipo de recepción', 'SKU', 'Unidades', 'Desde', 'Horas', 'Plazo (h)', 'Zona', 'Ubicación', 'Responsable', 'Costo', 'Detalle'],
    ...alertas.map((a) => [a.grav === 'critica' ? 'Crítica' : 'Seria', EST[a.e].n, a.ilpn, a.asn || '', NT(a.tipo), a.sku || '', a.u, a.desde, a.horas, a.plazo, a.zona || '', a.ubic || '', a.responsable || '', a.costo || '', a.detalle])];
  const asn = [['ASN', 'Estado', 'Tipo de recepción', 'iLPN', 'Recibido', 'Almacenado', 'Pendiente', 'Diferencia', '% almacenado', 'Primera recepción', 'Último almacenamiento', 'Horas'],
    ...porAsn.map((x) => [x.asn, ESTADOS_ASN.find(([k]) => k === x.estado)[1], NT(x.tipo), x.ilpn, x.u, x.u_alm, x.u_pend, x.u_dif, x.pct === null ? '' : Math.round(x.pct * 1000) / 10, x.primera, x.ultimo || '', x.horas])];
  const ilpn = [['iLPN', 'Estado', 'Tipo de recepción', 'Plazo (h)', 'ASN', 'SKU', 'Unidades', 'Recibido', 'Usuario recepción', 'Cierre', 'Horas', 'Zona', 'Ubicación', 'Último movimiento', 'Fecha último movimiento', 'Usuario', 'Responsable', 'Almacenadas', 'Faltan', 'iLPN hijos', 'Estado según el hijo'],
    ...aplicarFiltros(B, p.f).filas.map((x) => [x.ilpn, EST[x.e].n, NT(x.tipo), x.plazo, x.asn || '', x.sku || '', x.u, x.t_rec, x.usuario_rec || '', x.t_cierre || '', x.horas, x.zona || '', x.ubic || '', x.ult_trx || '', x.ult_f || '', x.ult_usuario || '', x.responsable || '', x.u_alm ?? '', x.falta ?? '', x.hijos || '', x.via || ''])];
  const grupo = (l, t) => [[t, 'iLPN', 'Unidades', 'Costo', 'Más antiguo (h)', 'Más de 30 días (u.)', 'Zonas'], ...l.map((x) => [x.k, x.ilpn, x.u, x.costo, x.horas_max, x.mas30, x.zonas])];
  return {
    buffer: libro([['Alertas', al, [9, 30, 14, 14, 13, 12, 9, 18, 8, 8, 8, 14, 22, 12, 50]], ['Cierre por ASN', asn, [16, 22, 13, 7, 10, 10, 10, 10, 10, 18, 18, 8]],
      ['iLPN recibidos', ilpn, [14, 30, 13, 8, 14, 12, 9, 18, 14, 18, 8, 7, 14, 22, 18, 14, 22, 10, 8, 8, 14]],
      ['Atraso por responsable', grupo(d.foto.atrasoPorResp, 'Responsable'), [26, 8, 10, 14, 12, 12, 30]], ['Stock detenido', grupo(d.foto.detenidoPorZona, 'Zona'), [12, 8, 10, 14, 12, 12, 30]],
      ['Actas y liquidación', [['Zona', 'Situación', 'iLPN', 'Unidades', 'Costo', 'Más antiguo (h)', 'Más de 30 días (u.)'], ...d.foto.cerradoPorZona.map((x) => [x.k, x.situacion, x.ilpn, x.u, x.costo, x.horas_max, x.mas30])], [12, 16, 8, 10, 14, 12, 12]]]),
    nombre: `Control_por_almacenar_${d.rango.desde}_${d.rango.hasta}.xlsx`,
  };
}

// ---------- Historia de un ASN, iLPN o pallet (PINT), sin límite de período ----------
// Junta la actividad de Active (SEG_ALM_ACTIVE) del iLPN, de sus iLPN hijos (Split, Combinar), de su iLPN de origen y de su
// pallet, con la foto de pendientes (cómo se creó, dónde está), lo almacenado de SQL y la base de merma.
const SISTEMA = /^(system|parimheuser|sys|integra|interfaz|batch)/i;
function tipoExtraccion(p) {
  const s = String(p || '').replace(/::\d+$/, '');
  if (!s) return null;
  if (/unplanAndTransfer/i.test(s)) return 'desplanificar y transferir';
  if (/inventoryTransfer/i.test(s)) return 'transferencia de inventario';
  if (/UndoInventory/i.test(s)) return 'deshacer inventario';
  if (/CycleCount|InvAdj/i.test(s)) return 'ajuste por conteo cíclico';
  if (/LpnCreation/i.test(s)) return 'creación de LPN';
  return s;
}
// etapa y texto de un movimiento de Active
function describir(m) {
  const t = m.trx || '', tt = m.tipo_trx || '', u = m.ubic_obj || m.ubic_ant;
  const c = m.c !== null && m.c !== undefined ? `${Math.round(m.c * 100) / 100} u.` : '';
  if (tt === 'Receive') return ['Recepción', `Recibido (${t.replace(/_/g, ' ')}) ${c}${m.ubic_obj ? ` en ${m.ubic_obj}` : ''}`];
  if (t === 'Paletizar_iLPN') return ['Paletizado', `Paletizado en el pallet ${m.pale || '—'}`];
  if (t === 'ALM_PICKDROP') return ['Pick-drop', `Llevado al pick-drop ${u || '—'} (zona intermedia, falta el almacenamiento final)`];
  if (t === 'Almacenamiento_OSR') return ['Almacenado', `Almacenado en el OSR ${c}${m.ubic_obj ? ` (${m.ubic_obj})` : ''}`];
  if (FINAL.has(t)) return ['Almacenado', `Almacenado en ${u || '—'} ${c}`];
  if (t === 'Split_iLPN') return ['División', `${c} pasan al iLPN ${m.cont_nuevo || '—'}`];
  if (t === 'Combinar_iLPN') return ['División', `${c} se combinan en el iLPN ${m.cont_nuevo || '—'}`];
  if (tt === 'Consume Ilpn') return ['Salida', `iLPN consumido ${c}`];
  if (tt === 'Pick') return ['Salida', `Pickeado ${c}${m.orden ? ` para el pedido ${m.orden}` : ''}${m.ubic_ant ? ` desde ${m.ubic_ant}` : ''}`];
  if (SALIDA.test(tt)) return ['Salida', `${t || tt} ${c}`];
  if (tt === 'Cycle Count') return ['Conteo', `Conteo cíclico en ${u || '—'} ${c}`];
  if (/Modify/i.test(tt)) return ['Ajuste', `iLPN modificado ${c}`];
  return ['Otro', `${t || tt || 'Movimiento'} ${c}${u ? ` en ${u}` : ''}`];
}

export async function historiaControl(texto) {
  const t = String(texto || '').trim().toUpperCase();
  if (!t) return { vacio: true };
  const { rows: [carga] } = await q(`SELECT id, corte FROM cargas WHERE tipo = 'pendiente' ORDER BY id DESC LIMIT 1`);
  const corte = carga ? new Date(carga.corte).getTime() : Date.now();
  const { rows: [{ h: actHasta }] } = await q(`SELECT to_char(max(fecha_act), '${F}') AS h FROM actividad_alm`);
  // 1) qué se buscó: ASN (en la foto o en lo almacenado), pallet PINT o iLPN
  let tipo = 'ilpn', asn = null;
  const base = new Set();
  const [{ rows: A1 }, { rows: A2 }] = await Promise.all([
    carga ? q(`SELECT DISTINCT ilpn FROM alm_pendiente WHERE carga_id = $1 AND upper(asn) = $2 AND ilpn IS NOT NULL`, [carga.id, t]) : { rows: [] },
    q(`SELECT DISTINCT lpn FROM recepcion_almacenado WHERE upper(asn) = $1 AND lpn IS NOT NULL`, [t]),
  ]);
  if (A1.length || A2.length) { tipo = 'asn'; asn = t; A1.forEach((x) => base.add(x.ilpn)); A2.forEach((x) => base.add(x.lpn)); }
  else if (/^PINT/.test(t)) {
    tipo = 'pallet';
    const { rows } = await q(`SELECT DISTINCT contenedor FROM actividad_alm WHERE pale = $1 AND trx = 'Paletizar_iLPN'`, [t]);
    rows.forEach((x) => base.add(x.contenedor));
  } else base.add(t);
  if (base.size > 400) return { buscar: t, tipo, demasiados: base.size };

  // 2) la familia: iLPN de origen (hacia atrás, solo desde lo buscado) e iLPN hijos (hacia adelante)
  const sel = `contenedor, cont_nuevo, pale, tipo_trx, trx, cantidad::float8 AS c, to_char(fecha_act, '${F}') AS f, usuario, ubic_ant, ubic_obj, orden, sku`;
  const mov = new Map(), padreDe = new Map();
  const traer = async (ids) => {
    const { rows } = await q(`SELECT ${sel} FROM actividad_alm a JOIN unnest($1::text[]) r(id) ON a.contenedor = r.id ORDER BY fecha_act LIMIT 20000`, [ids]);
    ids.forEach((i) => mov.has(i) || mov.set(i, []));
    rows.forEach((m) => mov.get(m.contenedor).push(m));
  };
  const { rows: padres } = await q(`SELECT DISTINCT contenedor, cont_nuevo FROM actividad_alm WHERE cont_nuevo = ANY($1) AND trx = ANY($2)`, [[...base], [...HIJO]]);
  padres.forEach((x) => { padreDe.set(x.cont_nuevo, x.contenedor); });
  let gen = [...new Set([...base, ...padres.map((x) => x.contenedor)])];
  for (let g = 0; g < 5 && gen.length && mov.size < 600; g++) {
    await traer(gen);
    const nuevos = [];
    for (const id of gen) for (const m of mov.get(id)) if (HIJO.has(m.trx) && m.cont_nuevo && m.cont_nuevo !== id && !mov.has(m.cont_nuevo)) { nuevos.push(m.cont_nuevo); padreDe.set(m.cont_nuevo, id); }
    gen = [...new Set(nuevos)];
  }
  const ilpns = [...mov.keys()];
  // pallets PINT donde se paletizaron (sus movimientos cuentan desde el paletizado)
  const pallet = new Map();
  for (const [id, ms] of mov) for (const m of ms) if (m.trx === 'Paletizar_iLPN' && m.pale) pallet.set(id, { pint: m.pale, f: m.f });
  const pints = [...new Set([...pallet.values()].map((x) => x.pint))];
  const [{ rows: MP }, { rows: P }, { rows: AL }, { rows: ME }, emp] = await Promise.all([
    pints.length ? q(`SELECT ${sel} FROM actividad_alm WHERE contenedor = ANY($1) ORDER BY fecha_act LIMIT 5000`, [pints]) : { rows: [] },
    carga ? q(`SELECT ilpn, sku, descripcion, qty, zona, ubicacion, origen, asn, responsable, process, otros->>'DESDE' AS desde, otros->>'CREATED_BY' AS creado_por,
        to_char(COALESCE(fecha_creac, fecha_mod), '${F}') AS creado, to_char(fecha_mod, '${F}') AS modif, otros->>'UPDATED_BY' AS actualizado_por,
        costo_lpn::float8 AS costo FROM alm_pendiente WHERE carga_id = $1 AND ilpn = ANY($2)`, [carga.id, ilpns]) : { rows: [] },
    q(`SELECT lpn, asn, sku, qty, ubicacion, operacion, usuario, to_char(f_mod, '${F}') AS f FROM recepcion_almacenado WHERE lpn = ANY($1) ORDER BY f_mod`, [ilpns]),
    q(`SELECT lpn, sku, motivo, zona, area, cantidad::float8 AS cantidad, generador, empresa, num_acta, to_char(fecha, '${F}') AS f FROM merma WHERE lpn = ANY($1) ORDER BY fecha`, [ilpns]).catch(() => ({ rows: [] })),
    mapaEmpresas(),
  ]);
  const empresa = (u) => (!u ? null : SISTEMA.test(u) ? 'Sistema' : emp.get(u.toLowerCase()) || null);
  const pend = new Map(); for (const x of P) (pend.get(x.ilpn) || pend.set(x.ilpn, []).get(x.ilpn)).push(x);
  const almDe = new Map(); for (const x of AL) (almDe.get(x.lpn) || almDe.set(x.lpn, []).get(x.lpn)).push(x);
  // Active reutiliza los códigos de iLPN: la historia parte de la recepción que corresponde (la última antes del ancla:
  // el almacenamiento de ese ASN, la creación en la foto de pendientes o el último movimiento); los usos anteriores solo se cuentan
  const usosPrevios = new Map(), uHijo = new Map();
  const inicioDe = new Map();
  const anclaAlm = (id) => (almDe.get(id) || []).filter((x) => !asn || String(x.asn || '').toUpperCase() === asn).map((x) => x.f).pop();
  const ancla = (id) => {
    const a = anclaAlm(id);
    const p = (pend.get(id) || [])[0];
    const ms = mov.get(id) || [];
    return a || (p ? new Date(corte).toLocaleString('sv-SE').slice(0, 19) : ms.length ? ms[ms.length - 1].f : null);
  };
  for (const id of ilpns) {
    const ms = mov.get(id) || [], A = ancla(id);
    const recs = ms.filter((m) => m.tipo_trx === 'Receive' && (!A || m.f <= A));
    // inicio de esta vida: la primera recepción del último bloque de recepciones (varias filas por SKU), o la división desde el padre
    let ini = null;
    if (recs.length) { const ult = hDe(recs[recs.length - 1].f); ini = recs.filter((m) => ult - hDe(m.f) < 6 * 3600e3)[0].f; }
    // pendiente en la foto sin una recepción de este uso (la recepción es de un uso anterior o aún no llega a Active): parte en FECHA_CREAC
    const pc0 = (pend.get(id) || [])[0];
    if (pc0?.creado && (!anclaAlm(id) || anclaAlm(id) < pc0.creado) && (!ini || hDe(ini) < hDe(pc0.creado) - 24 * 3600e3)) ini = pc0.creado;
    const padre = padreDe.get(id);
    if (!ini && padre) { const sp = (mov.get(padre) || []).filter((m) => HIJO.has(m.trx) && m.cont_nuevo === id); if (sp.length) ini = sp[0].f; }
    if (ini) { inicioDe.set(id, ini); usosPrevios.set(id, ms.filter((m) => m.tipo_trx === 'Receive' && hDe(m.f) < hDe(ini) - 6 * 3600e3).length); mov.set(id, ms.filter((m) => m.f >= ini)); if (pallet.get(id)?.f < ini) pallet.delete(id);
      // lo almacenado de SQL de un uso anterior del código tampoco cuenta
      if (almDe.has(id)) almDe.set(id, almDe.get(id).filter((x) => x.f >= ini)); }
  }
  for (const [id, ms] of mov) for (const m of ms) if (HIJO.has(m.trx) && m.cont_nuevo && m.cont_nuevo !== id) uHijo.set(m.cont_nuevo, (uHijo.get(m.cont_nuevo) || 0) + (m.c || 0));

  // 3) línea de tiempo y resumen de cada iLPN
  const eventos = [];
  const ev = (ilpn, f, etapa, txt, usuario = null, fuente = 'Active', extra = {}) => f && eventos.push({ ilpn, f, etapa, txt, usuario, empresa: empresa(usuario), fuente, ...extra });
  const resumen = ilpns.map((id) => {
    const ms = mov.get(id) || [];
    for (const m of ms) { const [e, txt] = describir(m); ev(id, m.f, e, txt, m.usuario, 'Active', { ubic: m.ubic_obj || m.ubic_ant || null }); }
    const pa = pallet.get(id);
    if (pa) for (const m of MP) if (m.f >= pa.f) { const [e, txt] = describir(m); ev(id, m.f, e, `Pallet ${pa.pint}: ${txt}`, m.usuario, 'Active (pallet)', { ubic: m.ubic_obj || m.ubic_ant || null }); }
    const ps = pend.get(id) || [], p = ps[0];
    if (p && !ms.some((m) => m.tipo_trx === 'Receive')) {
      const ext = p.origen === ORIGEN_DETENIDO;
      ev(id, p.creado, ext ? 'Extracción' : 'Creación', ext ? `iLPN creado por ${tipoExtraccion(p.process) || 'extracción'}${p.desde ? ` desde ${p.desde}` : ''}`
        : `iLPN creado (origen ${p.origen || '—'}${p.asn ? `, ASN ${p.asn}` : ''})`, p.creado_por, 'Foto de pendientes', { ubic: p.desde || null });
    }
    const finAct = ms.some((m) => FINAL.has(m.trx)) || (pa && MP.some((m) => m.f >= pa.f && FINAL.has(m.trx)));
    for (const a of almDe.get(id) || []) if (!finAct) ev(id, a.f, 'Almacenado', `Almacenado en ${a.ubicacion || '—'}${a.operacion ? ` (${a.operacion})` : ''} ${a.qty} u.`, a.usuario, 'Almacenado SQL', { ubic: a.ubicacion });
    for (const x of ME.filter((x) => String(x.lpn).toUpperCase() === id && (!inicioDe.get(id) || x.f >= inicioDe.get(id)))) ev(id, x.f, 'Merma', `Registro de merma: ${x.motivo || '—'} · ${x.cantidad ?? '—'} u.${x.num_acta ? ` · acta ${x.num_acta}` : ''}${x.zona ? ` · ${x.zona}` : ''}`, x.generador, 'Base de merma');
    // estado actual
    const recPropia = ms.find((m) => m.tipo_trx === 'Receive');
    // un iLPN hijo hereda la recepción de su padre (para medir el plazo)
    const rec = recPropia || (padreDe.get(id) ? (mov.get(padreDe.get(id)) || []).find((m) => m.tipo_trx === 'Receive') : null);
    const trxRec = rec?.trx, tipoR = TIPO_TRX[trxRec] || (p && TIPO_ORIGEN[p.origen]) || 'recepcion', plazo = TIPOS[tipoR].plazo;
    const desdeT = hDe(rec?.f) || hDe(p?.creado);
    const fins = [...ms.filter((m) => FINAL.has(m.trx)), ...(pa ? MP.filter((m) => m.f >= pa.f && FINAL.has(m.trx)) : [])].sort((a, b) => a.f.localeCompare(b.f));
    const fa = (almDe.get(id) || [])[0];
    const finF = fins.length ? fins[fins.length - 1].f : fa?.f || null;
    const hijos = [...new Set(ms.filter((m) => HIJO.has(m.trx) && m.cont_nuevo && m.cont_nuevo !== id).map((m) => m.cont_nuevo))];
    let estado, clase;
    if (p) {
      const h = desdeT ? (corte - desdeT) / 3600e3 : null;
      const det = ZONAS_DETENIDO.includes(p.zona) || p.origen === ORIGEN_DETENIDO;
      const ce = claseExtraccion(p);
      estado = ce === 'acta' ? `Cerrado · pendiente de acta de cobro (${p.zona})` : ce === 'liquidacion' ? `Cerrado · liquidación (${p.zona})`
        : `Pendiente en ${p.zona || '—'} ${p.ubicacion || ''}`.trim() + (det ? ' · stock detenido' : h !== null && h > plazo ? ' · fuera de plazo' : ' · en plazo');
      clase = ce ? '' : det || (h !== null && h > plazo) ? 'mid' : '';
      // último cambio que registra la foto (FECHA_MOD, UPDATED_BY, PROCESS): explica movimientos aún no cargados de Active
      if (p.modif && p.creado && hDe(p.modif) - hDe(p.creado) > 60e3 && !ms.some((m) => m.f >= p.modif))
        ev(id, p.modif, 'Movimiento', `Último cambio en la foto${tipoExtraccion(p.process) ? ` (${tipoExtraccion(p.process)})` : ''}: queda en ${p.zona || '—'} ${p.ubicacion || ''}`.trim(), p.actualizado_por, 'Foto de pendientes', { ubic: p.ubicacion });
      ev(id, new Date(corte).toLocaleString('sv-SE').slice(0, 19), 'Pendiente', `Sigue en la foto de pendientes: ${p.zona || '—'} ${p.ubicacion || ''} · ${p.qty} u.`.trim(), p.responsable ? `Responsable: ${p.responsable}` : null, 'Foto de pendientes', { ahora: true });
    } else if (finF) { const h = desdeT ? (hDe(finF) - desdeT) / 3600e3 : null; estado = `Almacenado${h !== null ? (h > plazo ? ' fuera de plazo' : ' en plazo') : ''}`; clase = h !== null && h > plazo ? 'mid' : 'ok'; }
    else if (hijos.length) { estado = `Dividido en ${hijos.length} iLPN`; clase = ''; }
    else if (ms.some((m) => SALIDA.test(m.tipo_trx || ''))) { estado = 'Despachado o consumido sin almacenar'; clase = ''; }
    else if (ms.some((m) => m.trx === 'ALM_PICKDROP')) { estado = 'Sin almacenamiento final (solo pick-drop)'; clase = 'bad'; }
    else if (ms.length) { estado = 'Sin almacenamiento registrado'; clase = 'bad'; }
    else { estado = 'Sin movimientos en Active'; clase = 'bad'; }
    const horas = desdeT && finF ? r1((hDe(finF) - desdeT) / 3600e3) : desdeT && p ? r1((corte - desdeT) / 3600e3) : null;
    return {
      ilpn: id, buscado: base.has(id), padre: padreDe.get(id) || null, hijos, pallet: pa?.pint || null,
      sku: rec?.sku || p?.sku || ms.find((m) => m.sku)?.sku || null, descripcion: p?.descripcion || null,
      u: recPropia ? ms.filter((m) => m.tipo_trx === 'Receive').reduce((s, m) => s + (m.c || 0), 0) : p?.qty ?? (uHijo.get(id) || null),
      usosPrevios: usosPrevios.get(id) || 0,
      creado: p?.creado || null, sinRecepcion: !!p && !rec, recibido: rec?.f || null, tipo: rec ? tipoR : null, plazo: rec ? plazo : null, origen: p?.origen || null, asn: p?.asn || fa?.asn || null,
      almacenado: finF, horas, estado, clase, movs: ms.length, responsable: p?.responsable || null,
    };
  });
  eventos.sort((a, b) => a.f.localeCompare(b.f) || (a.ahora ? 1 : 0) - (b.ahora ? 1 : 0));
  const delAsn = resumen.filter((x) => base.has(x.ilpn));
  return {
    buscar: t, tipo, asn, corte: carga?.corte || null, tipos: TIPOS, activeHasta: actHasta,
    totales: tipo === 'asn' ? { ilpn: delAsn.length, u: delAsn.reduce((s, x) => s + (x.u || 0), 0),
      almacenados: delAsn.filter((x) => /^Almacenado/.test(x.estado)).length, pendientes: delAsn.filter((x) => /^Pendiente/.test(x.estado)).length,
      otros: delAsn.filter((x) => !/^(Almacenado|Pendiente)/.test(x.estado)).length } : null,
    ilpns: resumen, eventos: eventos.slice(0, 5000),
  };
}
