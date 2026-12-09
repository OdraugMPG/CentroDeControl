// Recorrido de picking: cómo se mueve cada picker dentro de CD1, CD2 y SHELVING 3, con los Pick del Seguimiento de la
// actividad del almacén (Active) cruzados con el maestro de ubicaciones (CD, zona, pasillo, bahía y nivel).
// - Solo picks manuales: el OSR es automático (la mercadería llega al operario) y queda fuera.
// - Vuelta: picks seguidos de un mismo usuario; se corta cuando pasan más de «corte» minutos sin pick (Active no trae la
//   tarea ni la ola).
// - Distancia en metros, con las medidas de cada CD (MEDIDAS, ajustables): a lo largo del pasillo, metros por bahía (en CD2
//   además la columna de 6 niveles dentro de la bahía: LVL 1-6 la primera columna, 7-12 la segunda…); para pasar a otro
//   pasillo de la misma zona se sale por la cabecera más corta y cada pasillo cruzado vale ancho de pasillo + 2 × fondo del
//   rack; cada cambio de zona o piso suma una distancia fija.
// - Recorrido ordenado: los mismos picks de la vuelta ordenados por ubicación (zona por zona, pasillo por pasillo, cada
//   pasillo en el sentido que da menos distancia), para estimar cuánto se ahorraría con un orden de picking por ubicación.
import { q } from '../db.js';
import { cat } from '../../lib/catalogos.js';
import { addDias } from '../../lib/turnos.js';

export const CDS_RECORRIDO = ['CD1', 'CD2', 'SHELVING 3'];
const bad = (m) => Object.assign(new Error(m), { status: 400 });
const num = (v, d) => (Number.isFinite(Number(v)) && v !== '' && v !== null && v !== undefined ? Number(v) : d);
const r1 = (x) => Math.round(x * 10) / 10;

// medidas físicas por CD (metros). CD2: pasillo de 2 m y rack de 0,8 m de fondo (dato de la operación); bahías con columnas
// de 6 niveles a lo largo del pasillo. El resto son valores de referencia hasta tener las medidas de cada CD.
export const MEDIDAS = {
  CD1: { mB: 2.5, ancho: 1, fondo: 0.8, zonaM: 50, columnas: false },
  CD2: { mB: 2.5, ancho: 2, fondo: 0.8, zonaM: 50, columnas: true },
  'SHELVING 3': { mB: 2.5, ancho: 1, fondo: 0.8, zonaM: 50, columnas: false },
};
const NIV_COL = 6;   // niveles por columna en los racks de CD2

// geometría de las zonas de cada CD (largo de los pasillos en bahías), cacheada por CD
let geoCache = null;
export async function geometria() {
  if (geoCache && Date.now() - geoCache.t < 10 * 60000) return geoCache.g;
  // piso físico de la zona: la operación que dice NIVEL (en CD2 una zona tiene pasillos de SEGURIDAD en el mismo nivel)
  const { rows } = await q(`SELECT cd, zona, coalesce(max(operacion) FILTER (WHERE operacion ILIKE '%NIVEL%'), max(operacion), '') AS piso, min(pasillo::int) AS pmin, max(pasillo::int) AS pmax,
      min(bahia::int) AS bmin, max(bahia::int) AS bmax
    FROM ubic_maestro WHERE cd = ANY($1) AND pasillo ~ '^[0-9]+$' AND bahia ~ '^[0-9]+$' GROUP BY cd, zona ORDER BY cd, zona`, [CDS_RECORRIDO]);
  const g = {};
  for (const r of rows) (g[r.cd] = g[r.cd] || {})[r.zona] = { zona: r.zona, piso: r.piso, pmin: r.pmin, pmax: r.pmax, L: r.bmax + 1 };
  geoCache = { t: Date.now(), g };
  return g;
}

// columnas de 6 niveles de cada bahía (zona|pasillo|bahía → columnas), para los CD con racks de columnas
const colCache = new Map();
async function columnas(cd) {
  const c = colCache.get(cd);
  if (c && Date.now() - c.t < 10 * 60000) return c.m;
  const { rows } = await q(`SELECT zona, pasillo::int AS p, bahia::int AS b, max(lvl::int) AS lvl FROM ubic_maestro
    WHERE cd = $1 AND pasillo ~ '^[0-9]+$' AND bahia ~ '^[0-9]+$' AND lvl ~ '^[0-9]+$' GROUP BY 1, 2, 3`, [cd]);
  const m = new Map(rows.map((r) => [`${r.zona}|${r.p}|${r.b}`, Math.max(1, Math.ceil(r.lvl / NIV_COL))]));
  colCache.set(cd, { t: Date.now(), m });
  return m;
}

/** Posición (metros) a lo largo del pasillo: centro de la bahía y, con columnas, el centro de la columna del nivel. */
export async function posicionador(cd, med) {
  const cols = med.columnas ? await columnas(cd) : null;
  return (z, p, b, lvl) => {
    let x = b * med.mB;
    if (cols) {
      const n = cols.get(`${z}|${p}|${b}`) || 1, col = Math.min(n, Math.max(1, Math.ceil((Number(lvl) || 1) / NIV_COL)));
      x += ((col - 0.5) / n - 0.5) * med.mB;
    }
    return x;
  };
}

/**
 * Distancia (metros) entre dos picks de la misma zona; null si cambian de zona. x: metros a lo largo del pasillo; L: largo
 * del pasillo (metros); sep: metros de un pasillo al siguiente. Devuelve además la cabecera usada.
 */
export function tramo(a, b, L, sep) {
  if (a.z !== b.z) return null;
  if (a.p === b.p) return { d: Math.abs(a.x - b.x), cab: null };
  const fr = a.x + b.x, fo = 2 * L - a.x - b.x;
  return { d: Math.min(fr, fo) + Math.abs(a.p - b.p) * sep, cab: fr <= fo ? 0 : L };
}

export function medir(seq, geo, sep, pen = 0) {
  let d = 0, cz = 0, cp = 0;
  for (let i = 1; i < seq.length; i++) {
    const a = seq[i - 1], b = seq[i];
    const t = tramo(a, b, geo[a.z]?.L || 1, sep);
    if (!t) { cz++; d += pen; continue; }   // cambio de zona o piso: «pen» metros
    d += t.d;
    if (a.p !== b.p) cp++;
  }
  return { d, cz, cp };
}

/**
 * Orden por ubicación de los picks de una vuelta (índices): piso por piso, zona por zona, pasillo por pasillo (ascendente o descendente,
 * el que dé menos distancia) y, en cada pasillo, el sentido (hacia el fondo o hacia el frente) que minimiza la distancia
 * total, elegido con programación dinámica. Así el picker atraviesa el pasillo cuando conviene (serpentina) o entra y sale
 * por la misma cabecera cuando los picks están cerca de ella.
 */
export function ordenar(seq, geo, sep) {
  // piso por piso (se termina un piso completo antes de pasar al siguiente), en el orden en que el picker entró a cada piso;
  // dentro del piso, zona por zona en el orden en que entró a cada una
  // los pasillos de seguridad son un área aparte del piso (acceso restringido): se recorren en un solo bloque
  const area = (x) => `${geo[x.z]?.piso || x.z}${x.seg ? ' · SEGURIDAD' : ''}`;
  const pisos = [...new Set(seq.map(area))];
  const bloques = pisos.flatMap((ps) => [...new Set(seq.filter((x) => area(x) === ps).map((x) => x.z))].map((z) => [ps, z]));
  const idx = seq.map((x, i) => ({ ...x, i }));
  let out = [];
  for (const [ps, z] of bloques) {
    const enZ = idx.filter((x) => x.z === z && area(x) === ps), L = geo[z]?.L || 1;
    const dist = (a, b) => tramo(a, b, L, sep)?.d || 0;
    const porP = new Map();
    for (const x of enZ) (porP.get(x.p) || porP.set(x.p, []).get(x.p)).push(x);
    // cada pasillo en sus dos sentidos: 0 = hacia el fondo, 1 = hacia el frente
    const sentidos = (p) => { const l = [...porP.get(p)].sort((a, b) => a.x - b.x || a.n - b.n); return [l, [...l].reverse()]; };
    let mejor = null;
    for (const asc of [true, false]) {
      const ps = [...porP.keys()].sort((a, b) => (asc ? a - b : b - a)).map(sentidos);
      // costo[d] = distancia mínima terminando el pasillo k recorrido en el sentido d; atras = de qué sentido se vino
      let costo = [0, 0];
      const atras = [];
      for (let k = 1; k < ps.length; k++) {
        const nuevo = [Infinity, Infinity], de = [0, 0];
        for (const d of [0, 1]) for (const e of [0, 1]) {
          const prev = ps[k - 1][e], cur = ps[k][d];
          const c = costo[e] + dist(prev[prev.length - 1], cur[0]);
          if (c < nuevo[d]) { nuevo[d] = c; de[d] = e; }
        }
        costo = nuevo; atras.push(de);
      }
      // dentro de cada pasillo la distancia es la misma en los dos sentidos: solo cuentan los tramos entre pasillos
      let d = costo[0] <= costo[1] ? 0 : 1;
      const m = Math.min(...costo), dirs = [d];
      for (let k = atras.length - 1; k >= 0; k--) { d = atras[k][d]; dirs.unshift(d); }
      const l = ps.flatMap((s, k) => s[dirs[k]]);
      if (!mejor || m < mejor.m) mejor = { m, l };
    }
    out = out.concat(mejor.l);
  }
  return out.map((x) => x.i);
}

/** Rango de horas (texto local, como lo guarda Active) de un día operativo y turno. */
export async function rango(fecha, turno) {
  const c = await cat();
  const ts = c.turnos;
  const h0 = Math.min(...ts.map((t) => t.hora_inicio));
  const hh = (f, h) => `${h >= 24 ? addDias(f, 1) : f} ${String(h % 24).padStart(2, '0')}:00:00`;
  if (!turno) return [hh(fecha, h0), hh(fecha, h0 + 24)];
  const t = ts.find((x) => x.id === turno);
  if (!t) throw bad(`Turno desconocido: ${turno}`);
  const ini = t.hora_inicio < h0 ? t.hora_inicio + 24 : t.hora_inicio;
  return [hh(fecha, ini), hh(fecha, ini + t.duracion_h)];
}

/** Picks manuales de un CD entre dos horas, con su posición en el maestro de ubicaciones. */
const picksCache = new Map();
async function leerPicks(cd, desde, hasta) {
  const { rows } = await q(`SELECT a.usuario, to_char(a.fecha_act, 'YYYY-MM-DD HH24:MI:SS') AS f, a.trx, a.ubic_ant AS u, a.sku, a.cantidad AS c,
      a.contenedor AS cont, m.zona AS z, m.pasillo::int AS p, m.bahia::int AS b, m.lvl AS n, m.operacion AS op
    FROM public.actividad_alm a
    JOIN ubic_maestro m ON m.ubicacion = replace(a.ubic_ant, '-', '') AND m.cd = $1
    WHERE a.tipo_trx = 'Pick' AND a.trx NOT ILIKE '%OSR%' AND a.fecha_act >= $2::timestamp AND a.fecha_act < $3::timestamp
      AND a.usuario IS NOT NULL AND m.pasillo ~ '^[0-9]+$' AND m.bahia ~ '^[0-9]+$'
    ORDER BY a.usuario, a.fecha_act, a.huella`, [cd, desde, hasta]);
  return rows;
}

/** Días con picks cargados y turnos, para los filtros. */
export async function opcionesRecorrido() {
  const c = await cat();
  const { rows: [r] } = await q(`SELECT to_char(min(fecha_act), 'YYYY-MM-DD') AS desde, to_char(max(fecha_act), 'YYYY-MM-DD') AS hasta
    FROM public.actividad_alm WHERE tipo_trx = 'Pick'`);
  const geo = await geometria();
  // el último día operativo completo: si el último registro es de madrugada, pertenece al día anterior
  return { cds: CDS_RECORRIDO.filter((cd) => geo[cd]), desde: r.desde, hasta: r.hasta, turnos: c.turnos.map((t) => t.id), medidas: MEDIDAS };
}

/**
 * Parámetros comunes, validados: CD, fecha, turno, corte de vuelta y medidas del CD (metros por bahía, ancho de pasillo, fondo
 * del rack, metros por cambio de zona o piso). sep = metros de un pasillo al siguiente; zona = metros por cambio de zona.
 */
export function parametros(o = {}) {
  const cd = String(o.cd || '').toUpperCase();
  if (!CDS_RECORRIDO.includes(cd)) throw bad(`El recorrido de picking está disponible para ${CDS_RECORRIDO.join(', ')}.`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(o.fecha || '')) throw bad('Elige una fecha.');
  const D = MEDIDAS[cd], m = (k, max) => Math.min(max, Math.max(0, num(o[k], D[k])));
  const med = { mB: Math.max(0.1, m('mB', 50)), ancho: m('ancho', 20), fondo: m('fondo', 10), zonaM: m('zonaM', 1000), columnas: D.columnas };
  return { cd, fecha: o.fecha, turno: o.turno || '', corte: Math.min(120, Math.max(1, num(o.corte, 10))), med, sep: med.ancho + 2 * med.fondo, zona: med.zonaM };
}

/** Picks del CD en el día y turno, por usuario y partidos en vueltas (cada pick con su hora en segundos). */
export async function picksPorUsuario({ cd, fecha, turno, corte, med }) {
  const [desde, hasta] = await rango(fecha, turno);
  // largo de cada pasillo en metros (cabeceras en la bahía 0 y después de la última)
  const geo = Object.fromEntries(Object.entries((await geometria())[cd] || {}).map(([z, g]) => [z, { ...g, L: g.L * med.mB }]));
  const xDe = await posicionador(cd, med);
  // los picks de un CD y turno se guardan 5 minutos: al cambiar de operario o de parámetros no se vuelve a leer Active
  const kc = `${cd}|${desde}|${hasta}`;
  let ent = picksCache.get(kc);
  if (!ent || Date.now() - ent.t > 5 * 60000) {
    ent = { t: Date.now(), rows: await leerPicks(cd, desde, hasta) };
    picksCache.set(kc, ent);
    if (picksCache.size > 8) picksCache.delete(picksCache.keys().next().value);
  }
  const seg = (f) => Date.parse(f.replace(' ', 'T') + 'Z') / 1000;
  const porUsuario = new Map();
  for (const r0 of ent.rows) {
    // seg: pasillo de seguridad (acceso restringido), un área aparte dentro del piso
    const r = { ...r0, t: seg(r0.f), c: Number(r0.c) || 0, x: xDe(r0.z, r0.p, r0.b, r0.n), seg: /SEG/i.test(r0.op || '') };
    (porUsuario.get(r.usuario) || porUsuario.set(r.usuario, []).get(r.usuario)).push(r);
  }
  const vueltasDe = new Map();
  for (const [u, picks] of porUsuario) {
    const vueltas = [];
    let cur = null;
    for (const x of picks) {
      if (!cur || x.t - cur[cur.length - 1].t > corte * 60) { cur = []; vueltas.push(cur); }
      cur.push(x);
    }
    vueltasDe.set(u, vueltas);
  }
  return { desde, hasta, geo, porUsuario, vueltasDe, xDe };
}

/**
 * Recorrido de picking de un CD en un día operativo (y turno). Distancias en metros.
 * Sin usuario: el ranking de pickers del CD. Con usuario: además el detalle pick a pick y las vueltas.
 */
export async function recorridoPicking(o = {}) {
  const P = parametros(o);
  const { cd, corte, sep, zona, med } = P;
  const { desde, hasta, geo, porUsuario, vueltasDe } = await picksPorUsuario(P);

  const analizar = (picks, usuario) => {
    const vueltas = vueltasDe.get(usuario).map((l) => ({ picks: l }));
    let dR = 0, dO = 0, cz = 0, cp = 0, activo = 0;
    for (const v of vueltas) {
      const real = medir(v.picks, geo, sep, zona);
      v.orden = ordenar(v.picks, geo, sep);
      const ord = medir(v.orden.map((i) => v.picks[i]), geo, sep, zona);
      Object.assign(v, { dReal: real.d, dOrden: ord.d, cz: real.cz, cp: real.cp, cpOrden: ord.cp, seg: v.picks[v.picks.length - 1].t - v.picks[0].t });
      dR += real.d; dO += ord.d; cz += real.cz; cp += real.cp; activo += v.seg;
    }
    return { vueltas, dR, dO, cz, cp, activo };
  };

  const ranking = [];
  let det = null;
  for (const [usuario, picks] of porUsuario) {
    const a = analizar(picks, usuario);
    const n = picks.length;
    ranking.push({ usuario, picks: n, unidades: picks.reduce((t, x) => t + x.c, 0), vueltas: a.vueltas.length,
      desde: picks[0].f.slice(11, 16), hasta: picks[n - 1].f.slice(11, 16), minActivos: Math.round(a.activo / 60),
      picksHora: a.activo > 0 ? r1((n / a.activo) * 3600) : null, segPick: n > a.vueltas.length ? Math.round(a.activo / (n - a.vueltas.length)) : null,
      zonas: [...new Set(picks.map((x) => x.z))].join(' · '), dReal: a.dR, dOrden: a.dO, dPick: n > 1 ? r1(a.dR / n) : 0,
      ahorro: a.dR > 0 ? r1((100 * (a.dR - a.dO)) / a.dR) : 0, cambiosPasillo: a.cp, cambiosZona: a.cz });
    if (o.usuario && usuario === o.usuario) det = { usuario, picks, a };
  }
  ranking.sort((x, y) => y.picks - x.picks);

  const tot = ranking.reduce((t, x) => ({ picks: t.picks + x.picks, unidades: t.unidades + x.unidades, dReal: t.dReal + x.dReal, dOrden: t.dOrden + x.dOrden,
    min: t.min + x.minActivos, cp: t.cp + x.cambiosPasillo }), { picks: 0, unidades: 0, dReal: 0, dOrden: 0, min: 0, cp: 0 });
  const segs = ranking.map((x) => x.segPick).filter((x) => x !== null).sort((a, b) => a - b);

  const out = {
    cd, fecha: o.fecha, turno: o.turno || '', desde, hasta, corte, sep, zona, med,
    total: { operarios: ranking.length, picks: tot.picks, unidades: tot.unidades, dReal: tot.dReal, dOrden: tot.dOrden,
      ahorro: tot.dReal > 0 ? r1((100 * (tot.dReal - tot.dOrden)) / tot.dReal) : 0, dPick: tot.picks ? r1(tot.dReal / tot.picks) : 0,
      dPickOrden: tot.picks ? r1(tot.dOrden / tot.picks) : 0, picksHora: tot.min ? r1((tot.picks / tot.min) * 60) : null,
      segPickMediana: segs.length ? segs[Math.floor(segs.length / 2)] : null, cambiosPasillo: tot.cp },
    ranking
  };

  if (det) {
    const zonas = [...new Set(det.picks.map((x) => x.z))];
    out.detalle = {
      usuario: det.usuario,
      // [hora, ubicación, zona, pasillo, bahía, nivel, SKU, unidades, transacción, contenedor, segundos desde el primer pick]
      picks: det.picks.map((x) => [x.f.slice(11), x.u, x.z, x.p, x.b, x.n, x.sku, x.c, x.trx, x.cont, x.t - det.picks[0].t]),
      vueltas: det.a.vueltas.map((v) => ({ desde: det.picks.indexOf(v.picks[0]), n: v.picks.length, hIni: v.picks[0].f.slice(11), hFin: v.picks[v.picks.length - 1].f.slice(11),
        seg: v.seg, dReal: v.dReal, dOrden: v.dOrden, cp: v.cp, cpOrden: v.cpOrden, cz: v.cz, orden: v.orden,
        pasillos: new Set(v.picks.map((x) => x.z + x.p)).size })),
      plano: zonas.map((z) => geo[z] || { zona: z, piso: '', pmin: Math.min(...det.picks.filter((x) => x.z === z).map((x) => x.p)),
        pmax: Math.max(...det.picks.filter((x) => x.z === z).map((x) => x.p)), L: Math.max(...det.picks.filter((x) => x.z === z).map((x) => x.b)) + 1 })
    };
  }
  return out;
}
