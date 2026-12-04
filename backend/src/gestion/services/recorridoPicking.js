// Recorrido de picking: cómo se mueve cada picker dentro de CD1, CD2 y SHELVING 3, con los Pick del Seguimiento de la
// actividad del almacén (Active) cruzados con el maestro de ubicaciones (CD, zona, pasillo, bahía y nivel).
// - Solo picks manuales: el OSR es automático (la mercadería llega al operario) y queda fuera.
// - Vuelta: picks seguidos de un mismo usuario; se corta cuando pasan más de «corte» minutos sin pick (Active no trae la
//   tarea ni la ola).
// - Distancia, en bahías (sin medidas físicas todavía): dentro de un pasillo, las bahías entre los dos picks; a otro pasillo
//   de la misma zona, se sale por la cabecera más corta (bahía 0 o el fondo) y se cruzan los pasillos de diferencia (cada uno
//   vale «sep» bahías). Cada cambio de zona (otro sector o piso) suma «zona» bahías (parámetro, 30 por defecto).
// - Recorrido ordenado: los mismos picks de la vuelta ordenados por ubicación (zona por zona, pasillo por pasillo, cada
//   pasillo en el sentido que da menos distancia), para estimar cuánto se ahorraría con un orden de picking por ubicación.
import { q } from '../db.js';
import { cat } from '../../lib/catalogos.js';
import { addDias } from '../../lib/turnos.js';

export const CDS_RECORRIDO = ['CD1', 'CD2', 'SHELVING 3'];
const bad = (m) => Object.assign(new Error(m), { status: 400 });
const num = (v, d) => (Number.isFinite(Number(v)) && v !== '' && v !== null && v !== undefined ? Number(v) : d);
const r1 = (x) => Math.round(x * 10) / 10;

// geometría de las zonas de cada CD (largo de los pasillos en bahías), cacheada por CD
let geoCache = null;
export async function geometria() {
  if (geoCache && Date.now() - geoCache.t < 10 * 60000) return geoCache.g;
  const { rows } = await q(`SELECT cd, zona, coalesce(max(operacion), '') AS piso, min(pasillo::int) AS pmin, max(pasillo::int) AS pmax,
      min(bahia::int) AS bmin, max(bahia::int) AS bmax
    FROM ubic_maestro WHERE cd = ANY($1) AND pasillo ~ '^[0-9]+$' AND bahia ~ '^[0-9]+$' GROUP BY cd, zona ORDER BY cd, zona`, [CDS_RECORRIDO]);
  const g = {};
  for (const r of rows) (g[r.cd] = g[r.cd] || {})[r.zona] = { zona: r.zona, piso: r.piso, pmin: r.pmin, pmax: r.pmax, L: r.bmax + 1 };
  geoCache = { t: Date.now(), g };
  return g;
}

/** Distancia (bahías) entre dos picks de la misma zona; null si cambian de zona. Devuelve además la cabecera usada. */
export function tramo(a, b, L, sep) {
  if (a.z !== b.z) return null;
  if (a.p === b.p) return { d: Math.abs(a.b - b.b), cab: null };
  const fr = a.b + b.b, fo = 2 * L - a.b - b.b;
  return { d: Math.min(fr, fo) + Math.abs(a.p - b.p) * sep, cab: fr <= fo ? 0 : L };
}

export function medir(seq, geo, sep, pen = 0) {
  let d = 0, cz = 0, cp = 0;
  for (let i = 1; i < seq.length; i++) {
    const a = seq[i - 1], b = seq[i];
    const t = tramo(a, b, geo[a.z]?.L || 1, sep);
    if (!t) { cz++; d += pen; continue; }   // cambio de zona o piso: «pen» bahías
    d += t.d;
    if (a.p !== b.p) cp++;
  }
  return { d, cz, cp };
}

/**
 * Orden por ubicación de los picks de una vuelta (índices): zona por zona, pasillo por pasillo (ascendente o descendente,
 * el que dé menos distancia) y, en cada pasillo, el sentido (hacia el fondo o hacia el frente) que minimiza la distancia
 * total, elegido con programación dinámica. Así el picker atraviesa el pasillo cuando conviene (serpentina) o entra y sale
 * por la misma cabecera cuando los picks están cerca de ella.
 */
export function ordenar(seq, geo, sep) {
  const zonas = [...new Set(seq.map((x) => x.z))];   // en el orden en que el picker entró a cada zona
  const idx = seq.map((x, i) => ({ ...x, i }));
  let out = [];
  for (const z of zonas) {
    const enZ = idx.filter((x) => x.z === z), L = geo[z]?.L || 1;
    const dist = (a, b) => tramo(a, b, L, sep)?.d || 0;
    const porP = new Map();
    for (const x of enZ) (porP.get(x.p) || porP.set(x.p, []).get(x.p)).push(x);
    // cada pasillo en sus dos sentidos: 0 = hacia el fondo (bahías ascendentes), 1 = hacia el frente
    const sentidos = (p) => { const l = [...porP.get(p)].sort((a, b) => a.b - b.b || a.n - b.n); return [l, [...l].reverse()]; };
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
async function rango(fecha, turno) {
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
      a.contenedor AS cont, m.zona AS z, m.pasillo::int AS p, m.bahia::int AS b, m.lvl AS n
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
  return { cds: CDS_RECORRIDO.filter((cd) => geo[cd]), desde: r.desde, hasta: r.hasta, turnos: c.turnos.map((t) => t.id) };
}

/**
 * Recorrido de picking de un CD en un día operativo (y turno).
 * Sin usuario: el ranking de pickers del CD. Con usuario: además el detalle pick a pick, las vueltas y el plano.
 */
/** Parámetros comunes (CD, fecha, corte de vuelta, bahías por cruce de pasillo), validados. */
export function parametros(o = {}) {
  const cd = String(o.cd || '').toUpperCase();
  if (!CDS_RECORRIDO.includes(cd)) throw bad(`El recorrido de picking está disponible para ${CDS_RECORRIDO.join(', ')}.`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(o.fecha || '')) throw bad('Elige una fecha.');
  return { cd, fecha: o.fecha, turno: o.turno || '', corte: Math.min(120, Math.max(1, num(o.corte, 10))), sep: Math.min(50, Math.max(0, num(o.sep, 3))),
    zona: Math.min(500, Math.max(0, num(o.zona, 30))) };
}

/** Picks del CD en el día y turno, por usuario y partidos en vueltas (cada pick con su hora en segundos). */
export async function picksPorUsuario({ cd, fecha, turno, corte }) {
  const [desde, hasta] = await rango(fecha, turno);
  const geo = (await geometria())[cd] || {};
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
    const r = { ...r0, t: seg(r0.f), c: Number(r0.c) || 0 };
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
  return { desde, hasta, geo, porUsuario, vueltasDe };
}

export async function recorridoPicking(o = {}) {
  const { cd, corte, sep, zona } = parametros(o);
  const mBahia = num(o.mBahia, null);
  const { desde, hasta, geo, porUsuario, vueltasDe } = await picksPorUsuario(parametros(o));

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
    cd, fecha: o.fecha, turno: o.turno || '', desde, hasta, corte, sep, zona, mBahia,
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
