// Abastecimiento en evento (Abastecimiento OSR): un solo plan para subir stock al OSR que junta tres fuentes por SKU, en orden de prioridad:
//   1 URGENTE: picking futuro del Simulador de olas (fecha de salida desde hoy + N días) que se pickea en OSR y no tiene stock suficiente allí.
//   2 EVENTO: lo que falta subir según la proyección del evento (Reabasto por proyección: antes + durante el evento).
//   3 PARTICIPACIÓN: SKU aptos de más venta en otros CD que llevan los deptos al target de participación (Subir participación).
// Cada SKU aparece una vez: la cantidad es la mayor que pida cualquiera de sus fuentes (todas cubren la misma demanda futura en OSR),
// con tope en el stock fuera de OSR (sin los CD buffer), tomado de las ubicaciones con más unidades. El espacio del OSR se descuenta en
// ese orden: lo urgente puede usar todas las posiciones libres; evento y participación, solo hasta la ocupación máxima.
import { q as qp } from '../../db.js';
import { consumoVsStock } from '../../services/olasConsumo.js';
import { baseSku, reabastoYTraslado } from './abastecimientoOsr.js';
import { calcularSubirParticipacion } from './subirParticipacionOsr.js';
import { capacidadTotes, empaque } from './potencialOsr.js';
import { capacidadOsr } from './totesOsr.js';
import { leerParametros } from './parametros.js';
import { up, cmp, fmtFecha } from '../engine/util.js';
import { libro } from './tareas.js';

const LIMITE = 600;
export const PRIORIDADES = { 1: 'Urgente: venta futura sin stock en OSR (pickeada en OSR o con marca Y fuera)', 2: 'Evento: proyección del evento', 3: 'Participación: más venta fuera de OSR' };
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const masDias = (n) => { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() + n); return iso(d); };
const si = (v, d = true) => (v === undefined || v === null || v === '' ? d : v === true || v === 'true' || v === '1');
const num = (v, d) => (v === undefined || v === null || v === '' || !(Number(v) >= 0) ? d : Number(v));

async function calcular(params = {}) {
  const p = await leerParametros();
  const osr = up(p.cdOsr) || 'OSR';
  const dias = Math.floor(num(params.dias, 2));
  const desde = masDias(dias);
  let ocupMax = Number(params.ocupMax);
  if (!(ocupMax > 0)) ocupMax = 0.85;
  if (ocupMax > 1) ocupMax /= 100;
  const tipo = tipoDe(params.tipo);
  const usar = { urgente: si(params.urgente), y: si(params.y), evento: si(params.evento), participacion: si(params.participacion) };
  const modoTote = ['AUTO', 'HALF', 'QUARTER', 'ENTERO'].includes(params.tote) ? params.tote : 'AUTO';
  // mínimo a extraer por SKU: si lo que se sube de un SKU es menor, no se extrae (subir menos no es rentable). Se aplica a todas las
  // prioridades; minUrgente = false lo deja fuera para lo urgente
  const minSku = Math.floor(num(params.minSku, 0));
  const minUrgente = si(params.minUrgente, true);
  const buffer = new Set(String(p.cdsBuffer || '').split('|').map(up).filter(Boolean));

  const base = await baseSku();
  const bMap = new Map(base.skus.map((x) => [x.sku, x]));
  const avisos = [];
  const fuentes = { urgente: null, evento: null, participacion: null };
  const req = new Map(); // sku -> { u: urgente, e: evento, p: participación, ... }
  const de = (sku) => req.get(sku) || req.set(sku, { sku, u: 0, e: 0, p: 0, gana: 0, motivoU: '' }).get(sku);

  // 1 URGENTE: Simulador de olas (última extracción), fecha de salida desde hoy + dias
  if (usar.urgente) {
    const { rows: [ola] } = await qp(`SELECT id, archivo, corte FROM cargas WHERE tipo = 'olas' ORDER BY id DESC LIMIT 1`);
    if (!ola) avisos.push('No hay extracción de olas cargada: no se calcula lo urgente.');
    else {
      // incluirY: también los SKU con marca Y de la venta futura que se pickean fuera del OSR (sin stock, o sin el suficiente, en OSR)
      const c = await consumoVsStock({ sql: 'carga_id = $1 AND fecha_salida >= $2::date AND upper(tipo_picking) = $3', params: [ola.id, desde, tipo] }, { todos: true, incluirY: usar.y });
      if (c.hayBase === false) avisos.push(c.mensaje);
      else {
        let ny = 0, uy = 0;
        for (const x of c.reabasto.lista) {
          const r = de(x.sku); r.u = Math.max(r.u, x.necesita);
          r.motivoU = x.motivo === 'Y PICKEADO FUERA DE OSR' ? (x.stockOsr > 0 ? 'Y CON POCO STOCK EN OSR' : 'Y SIN STOCK EN OSR') : x.motivo;
          if (x.motivo === 'Y PICKEADO FUERA DE OSR') { ny++; uy += x.necesita; }
        }
        fuentes.urgente = { archivo: ola.archivo, corte: ola.corte, desde, demanda: c.tot.demanda, skus: c.reabasto.skus, unidades: c.reabasto.unidades, ySkus: ny, yUnidades: uy };
        const dCorte = new Date(ola.corte);
        if (Date.now() - dCorte.getTime() > 2 * 864e5) avisos.push(`La extracción de olas es del ${fmtFecha(iso(dCorte))}: súbela de nuevo para que lo urgente esté al día.`);
      }
    }
  }
  // 2 EVENTO: Reabasto por proyección (antes + durante el evento)
  if (usar.evento) {
    const { r } = await reabastoYTraslado(params.reabasto || {}).catch((e) => ({ r: { error: e.message } }));
    if (!r || r.sinProyeccion) avisos.push('No hay proyección del evento cargada: no se calcula la parte de evento (Reabasto por proyección).');
    else if (r.error) avisos.push(`Reabasto por proyección: ${r.error}`);
    else {
      let n = 0, u = 0;
      for (const x of r.detalle) { const t = (x.antes || 0) + (x.durante || 0); if (t > 0) { const q = de(x.sku); q.e = Math.max(q.e, t); n++; u += t; } }
      fuentes.evento = { evento: r.evento || r.proy?.evento || '', skus: n, unidades: u };
    }
  }
  // 3 PARTICIPACIÓN: Subir participación (sin su propio límite de espacio)
  if (usar.participacion) {
    const s = await calcularSubirParticipacion({ tipo, target: num(params.target, 0.85) > 1 ? num(params.target) / 100 : num(params.target, 0.85), cob: num(params.cob, 7), sinTope: true }).catch((e) => ({ error: e.message }));
    if (s.sinDatos) avisos.push('No hay picking por CD cargado: no se calcula la parte de participación.');
    else if (s.error) avisos.push(`Subir participación: ${s.error}`);
    else if (!s.aplica) avisos.push(`El CD objetivo de Participación (${s.cdObj}) no es el OSR.`);
    else {
      let n = 0, u = 0;
      for (const f of s.filas) if (f.subir > 0) { const q = de(f.sku); q.p = Math.max(q.p, f.subir); q.gana = f.otros; n++; u += f.subir; }
      fuentes.participacion = { target: s.target, skus: n, unidades: u, pctHoy: s.tot.pctHoy, uTot: null, dias: s.dias };
      fuentes.participacion._sim = { pctHoy: s.tot.pctHoy };
    }
  }

  // plan por SKU: prioridad = la primera fuente que lo pide; cantidad = la mayor; tope = stock fuera de OSR (sin buffer)
  const [caps, cap] = await Promise.all([capacidadTotes(base.carga, osr, base.skus), capacidadOsr({ target: ocupMax }).catch(() => ({ cargada: false }))]);
  const espacio = cap.cargada ? { cargada: true, positions: cap.tot.positions, occupied: cap.tot.occupied, ocup: cap.tot.ocup, libre: cap.tot.libre, hastaMeta: Math.max(0, cap.tot.hastaTarget), ocupMax, archivo: cap.archivo }
    : { cargada: false, ocupMax };
  const filas = [];
  for (const r of req.values()) {
    const b = bMap.get(r.sku);
    const prioridad = r.u > 0 ? 1 : r.e > 0 ? 2 : 3;
    const necesita = Math.ceil(Math.max(r.u, r.e, r.p));
    const origen = (b?.origen || []).filter((o) => !buffer.has(up(o.cd)) && o.qty > 0);
    const fuera = origen.reduce((s, o) => s + o.qty, 0);
    const subir = Math.min(necesita, fuera);
    const capT = Math.max(1, caps.porDepto.get(b?.depto) || caps.global);
    const e = subir > 0 ? empaque(subir, capT, modoTote) : { totes: 0, almac: '' };
    filas.push({ sku: r.sku, desc: b?.desc || '', depto: b?.depto || '(sin Base)', matriz: b?.matriz || '', log: b?.log || '', prioridad,
      uUrg: Math.ceil(r.u), uEvt: Math.ceil(r.e), uPart: Math.ceil(r.p), motivoU: r.motivoU, gana: r.gana, necesita, stockOsr: b?.osr || 0, fuera, subir,
      falta: necesita - subir, cap: capT, almac: e.almac, totes: e.totes, origen, ventaDia: b ? b.vta / 60 : 0 });
  }
  // orden: prioridad; dentro, urgente por cantidad, evento y participación por venta
  filas.sort((a, b) => a.prioridad - b.prioridad || (a.prioridad === 1 ? b.uUrg - a.uUrg : b.ventaDia - a.ventaDia) || cmp(a.sku, b.sku));
  // espacio: urgente hasta todas las libres; evento y participación hasta la ocupación máxima
  let usados = 0;
  const topeMeta = espacio.cargada ? espacio.hastaMeta : Infinity, topeLibre = espacio.cargada ? espacio.libre : Infinity;
  filas.forEach((f, i) => {
    f.orden = i + 1;
    if (!(f.subir > 0)) { f.estado = f.fuera > 0 ? 'SIN NECESIDAD' : 'SIN STOCK FUERA'; f.subir = 0; f.totes = 0; return; }
    if (minSku > 0 && f.subir < minSku && (f.prioridad !== 1 || minUrgente)) { f.estado = 'BAJO EL MÍNIMO'; f.subirNec = f.subir; f.subir = 0; f.totes = 0; return; }
    const tope = f.prioridad === 1 ? topeLibre : topeMeta;
    if (usados + f.totes > tope + 1e-9) { f.estado = 'SIN ESPACIO'; f.totesNec = f.totes; f.subirNec = f.subir; f.subir = 0; f.totes = 0; return; }
    usados += f.totes;
    f.estado = f.falta > 0 ? 'SUBIR (FALTA STOCK)' : f.prioridad === 1 && usados > topeMeta ? 'SUBIR (SOBRE LA META)' : 'SUBIR';
    let resta = f.subir;
    f.toma = [];
    for (const o of [...f.origen].sort((a, b) => b.qty - a.qty || cmp(a.ubic, b.ubic))) {
      if (resta <= 0) break;
      const t = Math.min(o.qty, resta);
      f.toma.push({ cd: up(o.cd), ubic: o.ubic, stock: o.qty, qty: t });
      resta -= t;
    }
    f.acumTotes = usados;
  });
  const sube = filas.filter((f) => f.subir > 0);
  const sum = (l, k) => l.reduce((s, x) => s + (x[k] || 0), 0);
  const porPri = [1, 2, 3].map((k) => {
    const l = filas.filter((f) => f.prioridad === k), s = l.filter((f) => f.subir > 0);
    return { prioridad: k, nom: PRIORIDADES[k], skus: l.length, skusSube: s.length, necesita: sum(l, 'necesita'), subir: sum(s, 'subir'), totes: sum(s, 'totes'),
      sinEspacio: l.filter((f) => f.estado === 'SIN ESPACIO').length, bajoMin: l.filter((f) => f.estado === 'BAJO EL MÍNIMO').length, faltaStock: sum(l, 'falta') };
  });
  const depM = new Map();
  for (const f of filas) {
    const d = depM.get(f.depto) || { depto: f.depto, skus: 0, skusSube: 0, urg: 0, evt: 0, part: 0, subir: 0, totes: 0 };
    d.skus++; if (f.subir > 0) { d.skusSube++; d.subir += f.subir; d.totes += f.totes; d[f.prioridad === 1 ? 'urg' : f.prioridad === 2 ? 'evt' : 'part'] += f.subir; }
    depM.set(f.depto, d);
  }
  const cdM = new Map();
  for (const f of sube) for (const o of f.toma) { const c = cdM.get(o.cd) || { cd: o.cd, skus: new Set(), unidades: 0, ubic: 0 }; c.skus.add(f.sku); c.unidades += o.qty; c.ubic++; cdM.set(o.cd, c); }
  const picking = sube.flatMap((f) => f.toma.map((o) => ({ cd: o.cd, ubic: o.ubic, sku: f.sku, desc: f.desc, depto: f.depto, prioridad: f.prioridad, orden: f.orden, unidades: o.qty, stock: o.stock, saldo: o.stock - o.qty })))
    .sort((a, b) => a.prioridad - b.prioridad || cmp(a.cd, b.cd) || cmp(a.ubic, b.ubic)).map((l, i) => ({ nro: i + 1, ...l }));
  const tot = { skus: filas.length, skusSube: sube.length, subir: sum(sube, 'subir'), totes: Math.ceil(sum(sube, 'totes')), ubicaciones: picking.length,
    sinEspacio: filas.filter((f) => f.estado === 'SIN ESPACIO').length, faltaStock: sum(filas, 'falta'), usados,
    bajoMin: filas.filter((f) => f.estado === 'BAJO EL MÍNIMO').length, uBajoMin: sum(filas.filter((f) => f.estado === 'BAJO EL MÍNIMO'), 'subirNec') };
  return {
    osr, desde, dias, base: { archivo: base.carga.archivo, fecha: base.carga.fecha }, conf: { tipo, ocupMax, tote: modoTote, usar, minSku, minUrgente, target: num(params.target, 0.85), cob: num(params.cob, 7), buffer: [...buffer] },
    fuentes, avisos, espacio, tot, porPri, porDepto: [...depM.values()].sort((a, b) => b.subir - a.subir), porCd: [...cdM.values()].map((c) => ({ ...c, skus: c.skus.size })).sort((a, b) => b.unidades - a.unidades),
    filas, picking,
  };
}

export async function planEvento(params = {}) {
  const r = await calcular(params);
  const pri = Number(params.prioridad) || 0, est = String(params.estado || ''), dep = String(params.depto || '');
  // por defecto solo los SKU que se suben (lo de la lista de traslado); con un estado elegido o soloSube = false, todos
  const soloSube = !est && si(params.soloSube, true);
  const sel = r.filas.filter((f) => (!pri || f.prioridad === pri) && (!est || f.estado === est) && (!dep || f.depto === dep) && (!soloSube || f.subir > 0));
  return { ...r, soloSube, nFilas: sel.length, filas: sel.slice(0, LIMITE).map(({ origen, toma, ...f }) => ({ ...f, nUb: (toma || []).length })), nPicking: r.picking.length, picking: r.picking.slice(0, LIMITE) };
}

export async function archivoPlanEvento(params = {}) {
  const r = await calcular(params);
  // mismos filtros de la tabla de la pantalla (prioridad, estado y depto) en las hojas «SKU» y «Lista de traslado»
  const fPri = Number(params.prioridad) || 0, fEst = String(params.estado || ''), fDep = String(params.depto || '');
  const F = fPri || fEst || fDep ? r.filas.filter((f) => (!fPri || f.prioridad === fPri) && (!fEst || f.estado === fEst) && (!fDep || f.depto === fDep)) : r.filas;
  const enF = new Set(F.map((f) => f.sku));
  const P = F === r.filas ? r.picking : r.picking.filter((l) => enF.has(l.sku));
  const R = (v, n = 2) => Math.round(v * 10 ** n) / 10 ** n;
  const e = r.espacio;
  const resumen = [
    [`ABASTECIMIENTO DEL ${r.osr} EN EVENTO · Base ${r.base.archivo} (${fmtFecha(String(r.base.fecha).slice(0, 10))}) · picking futuro desde ${fmtFecha(r.desde)} (hoy + ${r.dias} días)`],
    ['Orden: 1 urgente (picking futuro sin stock en OSR) · 2 evento (proyección) · 3 participación (más venta fuera de OSR). Cada SKU una vez, con la mayor cantidad pedida.'],
    ...r.avisos.map((a) => [`Aviso: ${a}`]), [],
    ['Prioridad', 'SKU', 'SKU que suben', 'Unidades pedidas', 'Unidades a subir', 'Totes', 'SKU sin espacio', 'Unid. que faltan (sin stock fuera)'],
    ...r.porPri.map((x) => [x.nom, x.skus, x.skusSube, x.necesita, x.subir, R(x.totes), x.sinEspacio, x.faltaStock]),
    ['TOTAL', r.tot.skus, r.tot.skusSube, '', r.tot.subir, r.tot.totes, r.tot.sinEspacio, r.tot.faltaStock], [],
    ...(e.cargada ? [[`Posiciones libres en ${r.osr}`, e.libre], [`Hasta la ocupación máxima (${R(e.ocupMax * 100, 0)}%)`, e.hastaMeta], ['Ocupación hoy', R(e.ocup, 4)], ['Totes que usa el plan', R(r.tot.usados)]] : [['Capacidad del OSR', 'sin cargar: no se limita por espacio']]),
  ];
  const sk = [['Orden', 'Prioridad', 'SKU', 'Descripción', 'Depto', 'Clase', 'Log. OSR', 'Urgente (u.)', 'Motivo urgente', 'Evento (u.)', 'Participación (u.)', 'Necesita', `Stock ${r.osr}`, 'Stock fuera', 'A subir', 'Falta stock', 'Almacenamiento', 'Totes', 'Estado'],
    ...F.map((f) => [f.orden, f.prioridad, f.sku, f.desc, f.depto, f.matriz, f.log, f.uUrg, f.motivoU, f.uEvt, f.uPart, f.necesita, f.stockOsr, f.fuera, f.subir, f.falta, f.almac, R(f.totes), f.estado])];
  const pick = [['Nro', 'Prioridad', 'CD origen', 'Ubicación', 'SKU', 'Descripción', 'Depto', 'Unid. a mover', 'Stock ubicación', 'Saldo'],
    ...P.map((l) => [l.nro, l.prioridad, l.cd, l.ubic, l.sku, l.desc, l.depto, l.unidades, l.stock, l.saldo])];
  const dep = [['Depto', 'SKU', 'SKU que suben', 'Urgente (u.)', 'Evento (u.)', 'Participación (u.)', 'Total a subir', 'Totes'], ...r.porDepto.map((d) => [d.depto, d.skus, d.skusSube, d.urg, d.evt, d.part, d.subir, R(d.totes)])];
  return { buffer: libro([['Resumen', resumen, [40, 12, 12, 14, 14, 10, 12, 16]], ['SKU', sk, [7, 9, 12, 34, 24]], ['Lista de traslado', pick, [6, 9, 12, 18, 12, 34, 24]], ['Por depto', dep, [30]]]),
    nombre: `abastecimiento_evento_${r.osr}_${masDias(0)}.xlsx` };
}

// ---------------------------------------------------------------------------------------------
// Venta del evento: lo pendiente del Simulador de olas desde una fecha y hora (FECHA_MOD de la línea, hora de Chile) hasta el corte
// de la última extracción, por CD, por hora y por depto; y la participación de cada CD en el picking (Picking por CD, por día:
// el archivo no trae hora) desde ese día, con lo que falta para el target (misma simulación de Participación por CD).
// ---------------------------------------------------------------------------------------------
const TZ = 'America/Santiago';
// un solo flujo de picking: TAREA o ETIQUETA (por defecto TAREA)
const tipoDe = (v) => (String(v || '').toUpperCase() === 'ETIQUETA' ? 'ETIQUETA' : 'TAREA');
export async function ventaEvento(params = {}) {
  const desdeTxt = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(String(params.ventaDesde || '')) ? params.ventaDesde : '2026-11-27T17:00';
  const desdeDia = desdeTxt.slice(0, 10);
  const tipo = tipoDe(params.tipo);
  const { rows: [ola] } = await qp(`SELECT id, archivo, corte FROM cargas WHERE tipo = 'olas' ORDER BY id DESC LIMIT 1`);
  let pend = null;
  if (ola) {
    const W = `carga_id = $1 AND fecha_mod >= ($2::timestamp AT TIME ZONE '${TZ}') AND upper(tipo_picking) = $3`;
    const a = [ola.id, desdeTxt.replace('T', ' '), tipo];
    const [tot, cd, hora, dep] = await Promise.all([
      qp(`SELECT coalesce(sum(qty), 0)::float AS u, count(*)::int AS lineas, count(DISTINCT od)::int AS ods, count(DISTINCT sku)::int AS skus,
          min(fecha_mod) AS desde, max(fecha_mod) AS hasta FROM olas_lineas WHERE ${W}`, a),
      qp(`SELECT coalesce(nullif(trim(upper(cd)), ''), 'SIN CD') AS cd, sum(qty)::float AS u, count(*)::int AS lineas, count(DISTINCT od)::int AS ods, count(DISTINCT sku)::int AS skus
        FROM olas_lineas WHERE ${W} GROUP BY 1 ORDER BY 2 DESC`, a),
      qp(`SELECT to_char(date_trunc('hour', fecha_mod AT TIME ZONE '${TZ}'), 'YYYY-MM-DD HH24') AS h, coalesce(nullif(trim(upper(cd)), ''), 'SIN CD') AS cd, sum(qty)::float AS u
        FROM olas_lineas WHERE ${W} GROUP BY 1, 2 ORDER BY 1`, a),
      qp(`SELECT coalesce(nullif(trim(dpto), ''), '(sin depto)') AS depto, coalesce(nullif(trim(upper(cd)), ''), 'SIN CD') AS cd, sum(qty)::float AS u
        FROM olas_lineas WHERE ${W} GROUP BY 1, 2`, a),
    ]);
    const horas = [...new Set(hora.rows.map((r) => r.h))].sort();
    const hm = new Map(horas.map((h) => [h, {}]));
    for (const r of hora.rows) hm.get(r.h)[r.cd] = r.u;
    const dm = new Map();
    for (const r of dep.rows) { const x = dm.get(r.depto) || { depto: r.depto, u: 0, porCd: {} }; x.u += r.u; x.porCd[r.cd] = (x.porCd[r.cd] || 0) + r.u; dm.set(r.depto, x); }
    const T = tot.rows[0];
    // volumen completo del simulador (todo lo pendiente) por fecha de salida y CD: la venta futura
    const { rows: fs } = await qp(`SELECT fecha_salida::text AS f, coalesce(nullif(trim(upper(cd)), ''), 'SIN CD') AS cd, sum(qty)::float AS u, count(DISTINCT od)::int AS ods, count(*)::int AS lineas
      FROM olas_lineas WHERE carga_id = $1 AND upper(tipo_picking) = $2 GROUP BY 1, 2 ORDER BY 1`, [ola.id, tipo]);
    const fut = masDias(Math.max(0, Math.floor(Number(params.dias ?? 2) || 0))), hoy0 = masDias(0);
    const fM = new Map();
    for (const r of fs) { const k = r.f || '(sin fecha)'; const x = fM.get(k) || { fecha: r.f, u: 0, ods: 0, lineas: 0, porCd: {} }; x.u += r.u; x.ods += r.ods; x.lineas += r.lineas; x.porCd[r.cd] = (x.porCd[r.cd] || 0) + r.u; fM.set(k, x); }
    const porSalida = [...fM.values()].map((x) => ({ ...x, tramo: !x.fecha ? 'sin' : x.fecha < hoy0 ? 'atrasado' : x.fecha < fut ? 'proximo' : 'futuro' }));
    const sumT = (t) => porSalida.filter((x) => x.tramo === t).reduce((a, x) => ({ u: a.u + x.u, lineas: a.lineas + x.lineas }), { u: 0, lineas: 0 });
    const cdF = {};
    for (const x of porSalida) if (x.tramo === 'futuro') for (const [c, u] of Object.entries(x.porCd)) cdF[c] = (cdF[c] || 0) + u;
    const volumen = { hoy: hoy0, desdeFuturo: fut, porSalida, atrasado: sumT('atrasado'), proximo: sumT('proximo'), futuro: sumT('futuro'), total: sumT('atrasado').u + sumT('proximo').u + sumT('futuro').u + sumT('sin').u, futuroPorCd: cdF };
    pend = { archivo: ola.archivo, corte: ola.corte, tot: T, volumen, porCd: cd.rows.map((x) => ({ ...x, pct: T.u ? x.u / T.u : 0 })),
      porHora: horas.map((h) => ({ h, porCd: hm.get(h) })), porDepto: [...dm.values()].sort((x, y) => y.u - x.u).slice(0, 40) };
  }
  // participación en el picking (Picking por CD) desde el día de inicio
  let part = null;
  const target = Number(params.target) > 0 ? (Number(params.target) > 1 ? Number(params.target) / 100 : Number(params.target)) : 0.85;
  try {
    const { calcularParticipacion } = await import('./participacionCd.js');
    // "hoy" sale del archivo, no del reloj del PC: el último día con picking real (sin VE, que trae salidas programadas, y sin días
    // con volumen menor al 20 % del día más alto, que son líneas sueltas con salida futura). Se puede elegir con params.hasta.
    const { rows: dd } = await (await import('../db.js')).q(`SELECT fecha::text AS fecha, sum(unidades)::float AS u FROM venta_cd WHERE fecha >= $1 AND upper(cd) <> 'VE' AND tipo = $2 GROUP BY 1 ORDER BY 1`, [desdeDia, tipo]);
    const maxU = Math.max(0, ...dd.map((x) => x.u));
    const diasArchivo = dd.filter((x) => x.u >= 0.2 * maxU).map((x) => x.fecha);
    const hoy = /^\d{4}-\d{2}-\d{2}$/.test(String(params.hasta || '')) ? params.hasta : diasArchivo[diasArchivo.length - 1] || desdeDia;
    const d = await calcularParticipacion({ desde: desdeDia, hasta: hoy, tipo, temporada: 'AUTO', logOsr: 'Y', soloOsr: true, modo: 'total', target });
    if (!d.sinDatos) {
      const { rows: dias } = await (await import('../db.js')).q(`SELECT fecha::text AS fecha, cd, sum(unidades)::float AS u FROM venta_cd WHERE fecha >= $1 AND fecha <= $3::date AND ($2::text = 'TODOS' OR tipo = $2) GROUP BY 1, 2 ORDER BY 1`, [desdeDia, d.tipo, hoy]);
      const fm = new Map();
      for (const r of dias) { const x = fm.get(r.fecha) || { fecha: r.fecha, u: 0, porCd: {} }; x.u += r.u; x.porCd[r.cd] = r.u; fm.set(r.fecha, x); }
      // total del archivo, sin filtros (todos los tipos, SKU y deptos), por fecha de salida, CD y tipo
      const { rows: tt } = await (await import('../db.js')).q(`SELECT fecha::text AS fecha, cd, tipo, sum(unidades)::float AS u FROM venta_cd WHERE fecha >= $1 AND fecha <= $2::date AND tipo = $3 GROUP BY 1, 2, 3 ORDER BY 1`, [desdeDia, hoy, tipo]);
      const tm = new Map(), cdsT = new Set(), tiposT = new Set();
      for (const r of tt) {
        const x = tm.get(r.fecha) || { fecha: r.fecha, u: 0, porCd: {}, porTipo: {} };
        x.u += r.u; x.porCd[r.cd] = (x.porCd[r.cd] || 0) + r.u; x.porTipo[r.tipo] = (x.porTipo[r.tipo] || 0) + r.u; tm.set(r.fecha, x); cdsT.add(r.cd); tiposT.add(r.tipo);
      }
      const totalArchivo = { porDia: [...tm.values()], cds: [...cdsT], tipos: [...tiposT].sort() };
      part = { diasArchivo, totalArchivo, cdObj: d.cdObj, target: d.target, tipo: d.tipo, desde: desdeDia, hasta: hoy, info: d.info, porCd: d.porCd, sim: { u: d.sim.u, obj: d.sim.obj, pct: d.sim.pct, brecha: d.sim.brecha, nSel: d.sim.nSel,
        cub: d.sim.cub, pctRes: d.sim.pctRes, alcanza: d.sim.alcanza, pctMax: d.sim.pctMax, potY: d.sim.potY }, porDia: [...fm.values()] };
    }
  } catch (e) { part = { error: e.message }; }
  return { desde: desdeTxt, tipo, pend, part };
}
