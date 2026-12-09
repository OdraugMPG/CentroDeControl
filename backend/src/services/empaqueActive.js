// Simulador de empaque: el turno de las estaciones de empaque repetido con el Seguimiento de la actividad del almacén
// (Active). Cada «Pack From Tote» es una unidad empacada en una estación (ubic_obj), por un empacador, en un cartón.
// - Estado de cada estación en cada momento: empacando (hubo un empaque hace menos de «micro» segundos), pausa (entre
//   «micro» y «detención»), detenida (más de «detención») o sin actividad (antes de su primer o después de su último empaque).
// - Tiempo muerto = pausas + detenciones entre empaques, sin las colaciones programadas.
// - Causa probable de cada pausa larga: general si en ese lapso estaba empacando menos del 60% de las estaciones que suelen
//   estar activas en el turno (falta flujo: no llegan totes), puntual si el resto seguía empacando (dotación o la estación).
// - El empaque mono (Empa_Tote_Mono) no trae estación: se informa aparte.
import { q } from '../db.js';
import { cat } from '../lib/catalogos.js';
import { rango } from '../gestion/services/recorridoPicking.js';

const bad = (m) => Object.assign(new Error(m), { status: 400 });
const num = (v, d) => (v !== '' && v !== null && v !== undefined && Number.isFinite(Number(v)) ? Number(v) : d);
const seg = (f) => Date.parse(f.replace(' ', 'T') + 'Z') / 1000;
const r1 = (x) => Math.round(x * 10) / 10;

/** Días con empaque cargado y turnos, para los filtros. */
export async function opcionesEmpaque() {
  const c = await cat();
  const { rows: [r] } = await q(`SELECT to_char(min(fecha_act), 'YYYY-MM-DD') AS desde, to_char(max(fecha_act), 'YYYY-MM-DD') AS hasta
    FROM actividad_alm WHERE trx = 'Pack From Tote'`);
  return { desde: r.desde, hasta: r.hasta, turnos: c.turnos.map((t) => t.id) };
}

/** Colaciones «HH:MM-HH:MM, HH:MM-HH:MM» → intervalos en segundos desde el inicio del rango. */
function colacionesDe(txt, desde) {
  const base = seg(desde), d0 = desde.slice(0, 10), out = [];
  for (const m of String(txt || '').matchAll(/(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})/g)) {
    const a = (+m[1]) * 3600 + (+m[2]) * 60, b = (+m[3]) * 3600 + (+m[4]) * 60;
    // la hora puede caer el día siguiente (turno Noche): se toma la ocurrencia dentro del rango
    for (const k of [0, 86400]) {
      const ia = seg(`${d0} 00:00:00`) + a + k - base, ib = seg(`${d0} 00:00:00`) + (b > a ? b : b + 86400) + k - base;
      out.push([ia, ib]);
    }
  }
  return out;
}
const solape = (a, b, ints) => ints.reduce((s, [x, y]) => s + Math.max(0, Math.min(b, y) - Math.max(a, x)), 0);

export async function simularEmpaque(o = {}) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(o.fecha || '')) throw bad('Elige una fecha.');
  const micro = Math.min(1800, Math.max(30, num(o.micro, 120)));
  const deten = Math.min(7200, Math.max(micro + 30, num(o.detencion, 900)));
  const [desde, hasta] = await rango(o.fecha, o.turno || '');
  const base = seg(desde), dur = seg(hasta) - base;
  const col = colacionesDe(o.colaciones, desde).filter(([a, b]) => b > 0 && a < dur);

  const [{ rows }, { rows: [mono] }] = await Promise.all([
    q(`SELECT ubic_obj AS est, usuario, contenedor AS cont, to_char(fecha_act, 'YYYY-MM-DD HH24:MI:SS') AS f
      FROM actividad_alm WHERE trx = 'Pack From Tote' AND ubic_obj IS NOT NULL AND fecha_act >= $1::timestamp AND fecha_act < $2::timestamp
      ORDER BY ubic_obj, fecha_act`, [desde, hasta]),
    q(`SELECT count(*)::int AS u, count(DISTINCT contenedor)::int AS cartones FROM actividad_alm
      WHERE trx = 'Empa_Tote_Mono' AND fecha_act >= $1::timestamp AND fecha_act < $2::timestamp`, [desde, hasta]),
  ]);

  // eventos por estación
  const usuarios = [], uIdx = new Map();
  const ui = (u) => { if (!uIdx.has(u)) { uIdx.set(u, usuarios.length); usuarios.push(u); } return uIdx.get(u); };
  const est = new Map();
  for (const r of rows) {
    const s = seg(r.f) - base;
    let e = est.get(r.est);
    if (!e) est.set(r.est, e = { est: r.est, ev: [], cart: new Set(), usu: new Set() });
    e.ev.push([s, ui(r.usuario || '?')]);
    e.cart.add(r.cont); e.usu.add(r.usuario);
  }

  // estaciones activas por minuto (empaque en los últimos «micro» segundos) para la causa probable de las pausas
  const nMin = Math.ceil(dur / 60);
  const activos = new Array(nMin).fill(0);
  for (const e of est.values()) {
    const marca = new Uint8Array(nMin);
    for (const [s] of e.ev) for (let m = Math.floor(s / 60); m <= Math.min(nMin - 1, Math.floor((s + micro) / 60)); m++) marca[m] = 1;
    for (let m = 0; m < nMin; m++) activos[m] += marca[m];
  }
  const conActividad = activos.filter((x) => x > 0).sort((a, b) => a - b);
  const tipico = conActividad.length ? conActividad[Math.floor(conActividad.length * 0.75)] : 0;   // nivel normal del turno
  const promedio = (a, b) => { const i = Math.max(0, Math.floor(a / 60)), j = Math.min(nMin - 1, Math.floor(b / 60)); let s = 0; for (let m = i; m <= j; m++) s += activos[m]; return j >= i ? s / (j - i + 1) : 0; };

  // por estación: tiempos y pausas; por hora: segundos empacando / en pausa / detenida y unidades
  const nHoras = Math.ceil(dur / 3600);
  const pausas = [];
  const emp = new Map();
  const estaciones = [...est.values()].map((e) => {
    const h = Array.from({ length: nHoras }, () => ({ act: 0, pau: 0, det: 0, u: 0 }));
    const sumaPorHora = (a, b, k) => { for (let t = a; t < b;) { const hi = Math.floor(t / 3600), fin = Math.min(b, (hi + 1) * 3600); if (h[hi]) h[hi][k] += fin - t - solape(t, fin, col); t = fin; } };
    let act = 0, pau = 0, det = 0, colacion = 0;
    e.ev.forEach(([s, u], i) => {
      if (h[Math.floor(s / 3600)]) h[Math.floor(s / 3600)].u++;
      const p = emp.get(u) || emp.set(u, { u: 0, cart: new Set(), est: new Set(), act: 0, ini: s, fin: s }).get(u);
      p.u++; p.est.add(e.est); p.fin = Math.max(p.fin, s); p.ini = Math.min(p.ini, s);
      if (!i) return;
      const a = e.ev[i - 1][0], dt = s - a, enCol = solape(a, s, col);
      colacion += enCol;
      if (dt <= micro) { act += dt; p.act += dt; sumaPorHora(a, s, 'act'); return; }
      const neto = dt - enCol;
      if (neto <= micro) { act += neto; sumaPorHora(a, s, 'act'); return; }
      const tipo = dt <= deten ? 'pausa' : 'detención';
      if (tipo === 'pausa') pau += neto; else det += neto;
      sumaPorHora(a, s, tipo === 'pausa' ? 'pau' : 'det');
      const nivel = promedio(a + micro, s);
      pausas.push({ est: e.est, desde: a, hasta: s, seg: neto, tipo, causa: tipico && nivel < 0.6 * tipico ? 'general' : 'puntual', activos: r1(nivel), usuario: usuarios[e.ev[i - 1][1]] });
    });
    const ini = e.ev[0][0], fin = e.ev[e.ev.length - 1][0];
    return { est: e.est, u: e.ev.length, cartones: e.cart.size, empacadores: [...e.usu].filter(Boolean), ini, fin, act, pau, det, colacion,
      uHoraActiva: act > 0 ? r1((e.ev.length / act) * 3600) : null, porHora: h.map((x) => [Math.round(x.act), Math.round(x.pau), Math.round(x.det), x.u]),
      ev: e.ev };
  }).sort((a, b) => b.u - a.u);
  // cartones por empacador (un cartón se cuenta una vez por empacador)
  const cartUsu = new Map();
  for (const r of rows) { const k = r.usuario || '?'; (cartUsu.get(k) || cartUsu.set(k, new Set()).get(k)).add(r.cont); }

  const sum = (k) => estaciones.reduce((s, x) => s + x[k], 0);
  const pausasLargas = pausas.filter((p) => p.tipo === 'detención' || p.seg >= 300);
  const general = pausas.filter((p) => p.causa === 'general'), puntual = pausas.filter((p) => p.causa === 'puntual');
  return {
    fecha: o.fecha, turno: o.turno || '', desde, hasta, dur, micro, detencion: deten, colaciones: col.map(([a, b]) => [Math.max(0, a), Math.min(dur, b)]),
    total: {
      estaciones: estaciones.length, empacadores: usuarios.length, u: rows.length, cartones: new Set(rows.map((r) => r.cont)).size,
      act: sum('act'), pau: sum('pau'), det: sum('det'), colacion: sum('colacion'),
      // horas‑estación en uso: de la primera a la última actividad de cada estación
      enUso: estaciones.reduce((s, x) => s + (x.fin - x.ini), 0),
      pausasGeneral: general.reduce((s, p) => s + p.seg, 0), pausasPuntual: puntual.reduce((s, p) => s + p.seg, 0),
      tipico, mono: mono || { u: 0, cartones: 0 },
    },
    usuarios,
    estaciones,
    // estaciones activas por minuto (para el gráfico del turno)
    activos,
    pausas: pausasLargas.sort((a, b) => b.seg - a.seg).slice(0, 300),
    empacadores: [...emp.entries()].map(([u, p]) => ({ usuario: usuarios[u], u: p.u, cartones: cartUsu.get(usuarios[u])?.size || 0, estaciones: [...p.est].join(' · '),
      ini: p.ini, fin: p.fin, act: p.act, uHoraActiva: p.act > 0 ? r1((p.u / p.act) * 3600) : null })).sort((a, b) => b.u - a.u),
  };
}
