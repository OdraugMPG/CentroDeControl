// Operación → Simulador de empaque: el turno de las estaciones de empaque repetido con la actividad de Active (cada «Pack From
// Tote» es una unidad empacada en una estación). Layout de las estaciones, estado de cada una en cada momento, tiempos
// muertos por estación y hora con su causa probable, y productividad por empacador.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useCarga } from '../../lib/contexto.jsx';
import { api } from '../../lib/api.js';
import { Card, Cargando, PageHead } from '../../components/ui.jsx';
import Grafico from '../../components/Grafico.jsx';
import { N, css } from '../../lib/fmt.js';
import { useRecordado } from '../../lib/recordar.js';
import { usePantallaCompleta, ESTILO_COMPLETA } from '../gestion/pantallaCompleta.js';

// layout de las estaciones (de arriba hacia abajo): [número, estación]; entre filas, el pasillo de supervisión o la separación
const FILAS = [
  [[48, 'EM112'], [47, 'EM110'], [46, 'EM109'], [45, 'EMO80'], [44, 'EMO59'], [43, 'EM105'], [42, 'EMO41'], [41, 'EMO39'], [40, 'EM108'], [39, 'EM107'], [38, 'EM106'], [37, 'EMO90']],
  'supervision',
  [[25, 'EMO74'], [26, 'EMO75'], [27, 'EMO76'], [28, 'EMO79'], [29, 'EMO81'], [30, 'EMO36'], [31, 'EMO84'], [32, 'EMO85'], [33, 'EMO86'], [34, 'EMO87'], [35, 'EMO88'], [36, 'EMO89']],
  'separacion',
  [[24, 'EMO73'], [23, 'EMO72'], [22, 'EMO71'], [21, 'EMO70'], [20, 'EMO69'], [19, 'EMO66'], [18, 'EMO63'], [17, 'EMO61'], [16, 'EMO57'], [15, 'EMO56'], [14, 'EMO55'], [13, 'EMO54']],
  'supervision',
  [[1, 'EMO01'], [2, 'EMO03'], [3, 'EMO11'], [4, 'EMO12'], [5, 'EMO21'], [6, 'EMO29'], [7, 'EMO83'], [8, 'EMO38'], [9, 'EMO44'], [10, 'EMO45'], [11, 'EMO46'], [12, 'EMO52']],
];
const EN_LAYOUT = new Set(FILAS.filter(Array.isArray).flat().map(([, e]) => e));
const ORDEN_LAYOUT = FILAS.filter(Array.isArray).flat().map(([, e]) => e);
// estados (colores del layout de estaciones: activo verde, inactivo celeste, error rojo)
const EST = {
  emp: ['Empacando', '#86efac', '#14532d'], pau: ['Pausa', '#fcd34d', '#713f12'], det: ['Detenida', '#fca5a5', '#7f1d1d'],
  col: ['Colación', '#cbd5e1', '#334155'], sin: ['Sin actividad', '#93c5fd', '#1e3a8a'],
};
const VELS = [30, 60, 120, 300, 600];
const diaAntes = (iso) => { const d = new Date(`${iso}T12:00:00`); d.setDate(d.getDate() - 1); return d.toISOString().slice(0, 10); };
const hh = (s) => `${Math.floor(s / 3600)} h ${String(Math.round((s % 3600) / 60)).padStart(2, '0')} min`;
const horas = (s) => `${N(s / 3600, 1)} h`;
const pc = (a, b) => (b > 0 ? `${N((100 * a) / b, 0)}%` : '—');

export default function SimuladorEmpaque() {
  const op = useCarga(() => api.get('/empaque/opciones'), []);
  const [f, setF] = useRecordado('empaque:filtros', { fecha: '', turno: 'PM', micro: 120, detencion: 900, colaciones: '' });
  const [r, setR] = useState(null);
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => { if (op.data?.hasta && !f.fecha) setF({ ...f, fecha: diaAntes(op.data.hasta) }); }, [op.data]);
  const clave = JSON.stringify(f);
  useEffect(() => {
    if (!f.fecha) return undefined;
    let vivo = true;
    setCargando(true); setError(null);
    const t = setTimeout(() => api.get('/empaque' + '?' + new URLSearchParams({ fecha: f.fecha, turno: f.turno, micro: f.micro, detencion: f.detencion, colaciones: f.colaciones }))
      .then((x) => { if (vivo) { setR(x); setCargando(false); } })
      .catch((e) => { if (vivo) { setError(e.message); setCargando(false); } }), 300);
    return () => { vivo = false; clearTimeout(t); };
  }, [clave]);
  const set = (k) => (v) => setF({ ...f, [k]: v });

  return (
    <div>
      <PageHead title="Simulador de empaque" sub="El turno de las estaciones de empaque repetido con el Seguimiento de la actividad del almacén (Active): cada «Pack From Tote» es una unidad empacada en una estación. Estado de cada estación, tiempos muertos con su causa probable y productividad." />
      {!op.data ? <Cargando error={op.error} /> : <>
        <Card>
          <div className="row" style={{ gap: 14, flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <label className="lbl" style={{ display: 'grid', gap: 4 }}>Día operativo
              <input type="date" value={f.fecha} min={op.data.desde} max={op.data.hasta} onChange={(e) => set('fecha')(e.target.value)} /></label>
            <div>
              <span className="lbl">Turno</span>
              <div className="chips">{[['', 'Todo el día'], ...op.data.turnos.map((x) => [x, x])].map(([k, n]) => <button key={k} type="button" className="chip" aria-pressed={f.turno === k} onClick={() => set('turno')(k)}>{n}</button>)}</div>
            </div>
            <label className="lbl" style={{ display: 'grid', gap: 4 }} title="Hasta estos segundos entre dos empaques la estación se considera empacando">Pausa desde (s)
              <input type="number" min="30" max="1800" style={{ width: 80 }} value={f.micro} onChange={(e) => set('micro')(e.target.value)} /></label>
            <label className="lbl" style={{ display: 'grid', gap: 4 }} title="Desde estos segundos sin empacar la estación se considera detenida">Detenida desde (s)
              <input type="number" min="60" max="7200" style={{ width: 80 }} value={f.detencion} onChange={(e) => set('detencion')(e.target.value)} /></label>
            <label className="lbl" style={{ display: 'grid', gap: 4 }} title="Horarios de colación del turno: no se cuentan como tiempo muerto">Colaciones (ej. 18:00-18:30, 19:00-19:30)
              <input type="text" style={{ width: 230 }} placeholder="sin colaciones" value={f.colaciones} onChange={(e) => set('colaciones')(e.target.value)} /></label>
            {cargando && <span className="muted">Calculando…</span>}
          </div>
          <p className="hint" style={{ marginBottom: 0 }}>Entre dos empaques de una estación: hasta {N(f.micro)} s es trabajo normal; hasta {N(f.detencion)} s, pausa; más, detenida. Las colaciones no cuentan como tiempo muerto. Pausa general: en ese lapso empacaba menos del 60% de las estaciones que suelen estar activas (falta flujo: no llegan totes); puntual: el resto seguía empacando (dotación o la estación).</p>
        </Card>
        {error && <div className="alert warn">{error}</div>}
        {r && <Resultado r={r} />}
      </>}
    </div>
  );
}

function Resultado({ r }) {
  const T = r.total;
  const muerto = T.pau + T.det;
  return (<>
    <div className="kpis" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12, margin: '12px 0' }}>
      {[
        ['Estaciones con actividad', N(T.estaciones), `${N(T.empacadores)} empacadores`],
        ['Unidades empacadas', N(T.u), `${N(T.cartones)} cartones${T.mono?.u ? ` · ${N(T.mono.u)} u. mono sin estación` : ''}`],
        ['Empacando', horas(T.act), `${pc(T.act, T.act + muerto)} del tiempo entre empaques`],
        ['Tiempo muerto', horas(muerto), `${horas(T.pau)} en pausa · ${horas(T.det)} detenida`],
        ['Causa probable', `${pc(T.pausasGeneral, T.pausasGeneral + T.pausasPuntual)} general`, `${horas(T.pausasGeneral)} falta flujo · ${horas(T.pausasPuntual)} puntual`],
        ['Ritmo', `${N(T.act > 0 ? (T.u / T.act) * 3600 : 0)} u/h`, 'por estación, en el tiempo empacando'],
      ].map(([k, v, n]) => <div key={k} className="card" style={{ padding: '10px 14px' }}><div className="muted" style={{ fontSize: 12 }}>{k}</div><div style={{ font: '700 24px var(--display)' }}>{v}</div><div className="muted" style={{ fontSize: 12 }}>{n}</div></div>)}
    </div>
    <Repeticion r={r} />
    <Calor r={r} />
    <div className="grid">
      <Card className="s7" title="Pausas largas (5 min o más)">
        <div className="tscroll" style={{ maxHeight: 360 }}><table>
          <thead><tr><th>Estación</th><th>Desde</th><th>Hasta</th><th className="num">Minutos</th><th>Tipo</th><th>Causa probable</th><th className="num">Estaciones activas</th><th>Empacador</th></tr></thead>
          <tbody>{r.pausas.map((p, i) => <tr key={i}><td className="mono">{p.est}</td><td>{reloj(r, p.desde)}</td><td>{reloj(r, p.hasta)}</td><td className="num">{N(p.seg / 60)}</td><td>{p.tipo}</td>
            <td>{p.causa === 'general' ? 'General (falta flujo)' : 'Puntual'}</td><td className="num">{N(p.activos, 1)} de ~{N(T.tipico)}</td><td className="mono">{p.usuario}</td></tr>)}</tbody>
        </table></div>
      </Card>
      <Card className="s5" title="Productividad por empacador">
        <div className="tscroll" style={{ maxHeight: 360 }}><table>
          <thead><tr><th>Empacador</th><th className="num">Unid.</th><th className="num">Cartones</th><th className="num">u/h empacando</th><th>Horario</th><th>Estaciones</th></tr></thead>
          <tbody>{r.empacadores.map((e) => <tr key={e.usuario}><td className="mono">{e.usuario}</td><td className="num">{N(e.u)}</td><td className="num">{N(e.cartones)}</td><td className="num">{N(e.uHoraActiva)}</td>
            <td>{reloj(r, e.ini)}–{reloj(r, e.fin)}</td><td className="mono">{e.estaciones}</td></tr>)}</tbody>
        </table></div>
      </Card>
    </div>
  </>);
}
const reloj = (r, s) => { const d = new Date(Date.parse(r.desde.replace(' ', 'T') + 'Z') + s * 1000); return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`; };

/** Estado de una estación en el segundo t: empacando, pausa, detenida, colación o sin actividad. */
function estadoEn(e, t, r) {
  const ev = e.ev;
  let lo = 0, hi = ev.length - 1, k = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (ev[m][0] <= t) { k = m; lo = m + 1; } else hi = m - 1; }
  if (k < 0) return ['sin', null, 0];
  const dt = t - ev[k][0], ult = k === ev.length - 1;
  if (r.colaciones.some(([a, b]) => t >= a && t < b) && dt > r.micro) return ['col', ev[k][1], k + 1];
  if (dt <= r.micro) return ['emp', ev[k][1], k + 1];
  if (ult && dt > r.detencion) return ['sin', ev[k][1], k + 1];
  return [dt <= r.detencion ? 'pau' : 'det', ev[k][1], k + 1];
}

/** Repetición del turno sobre el layout de estaciones. */
function Repeticion({ r }) {
  const [t, setT] = useState(0);
  const [play, setPlay] = useState(false);
  const [vel, setVel] = useState(120);
  const [tip, setTip] = useState(null);
  const caja = useRef(null);
  const [completa, alternar, altoVentana, hayCompleta] = usePantallaCompleta(caja);
  const porEst = useMemo(() => new Map(r.estaciones.map((e) => [e.est, e])), [r]);
  const otras = r.estaciones.filter((e) => !EN_LAYOUT.has(e.est)).map((e) => e.est).sort();
  useEffect(() => { setT(0); setPlay(false); }, [r]);
  useEffect(() => {
    if (!play) return undefined;
    let ult = performance.now(), id;
    const paso = (a) => { const dt = (a - ult) / 1000; ult = a; setT((x) => { const n = x + dt * vel; if (n >= r.dur) { setPlay(false); return r.dur; } return n; }); id = requestAnimationFrame(paso); };
    id = requestAnimationFrame(paso);
    return () => cancelAnimationFrame(id);
  }, [play, vel, r]);

  const estados = new Map();
  const cuenta = { emp: 0, pau: 0, det: 0, col: 0, sin: 0 };
  for (const e of r.estaciones) { const s = estadoEn(e, t, r); estados.set(e.est, s); cuenta[s[0]]++; }
  const celda = (num, est) => {
    const e = porEst.get(est), s = e ? estados.get(est) : ['sin', null, 0], [, fondo, tinta] = EST[s[0]];
    return (
      <div key={est} onMouseEnter={(ev) => setTip({ est, x: ev.currentTarget.offsetLeft, y: ev.currentTarget.offsetTop })} onMouseLeave={() => setTip(null)}
        style={{ background: fondo, color: tinta, borderRadius: 6, padding: '6px 4px', textAlign: 'center', minWidth: 0, cursor: 'default', opacity: e ? 1 : 0.55, transition: 'background .3s' }}>
        {num != null && <div style={{ font: '700 clamp(15px, 1.6vw, 24px) var(--display)', lineHeight: 1.1 }}>{num}</div>}
        <div style={{ fontSize: 11 }}>{est}</div>
        <div style={{ fontSize: 10.5, opacity: 0.85 }}>{e ? `${N(s[2])} u.` : 'sin datos'}</div>
      </div>
    );
  };
  const fila = (l, i) => <div key={i} style={{ display: 'grid', gridTemplateColumns: 'repeat(12, minmax(0, 1fr))', gap: 8 }}>{l.map(([n, e]) => celda(n, e))}</div>;
  const te = tip && porEst.get(tip.est), ts = te && estados.get(tip.est);
  // estaciones empacando por minuto, con una marca en el momento actual
  const graf = {
    labels: r.activos.map((_, m) => reloj(r, m * 60)),
    datasets: [{ type: 'line', label: 'Estaciones empacando', data: r.activos, borderColor: css('--blue'), backgroundColor: css('--blue'), borderWidth: 1.5, pointRadius: 0, tension: 0.2 },
      { type: 'line', label: 'Nivel normal del turno', data: r.activos.map(() => r.total.tipico), borderColor: css('--muted'), borderDash: [6, 4], borderWidth: 1.2, pointRadius: 0 },
      { type: 'line', label: 'Ahora', data: r.activos.map((_, m) => (m === Math.floor(t / 60) ? r.total.tipico * 1.15 : null)), borderColor: css('--red'), backgroundColor: css('--red'), pointRadius: 5, showLine: false }],
  };
  return (
    <Card title="Repetición del turno">
      <div ref={caja} style={completa ? ESTILO_COMPLETA : undefined}>
        <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <button type="button" className="btn" onClick={() => { if (t >= r.dur) setT(0); setPlay(!play); }}>{play ? 'Pausa' : t >= r.dur && t > 0 ? 'Repetir' : 'Reproducir'}</button>
          <button type="button" className="link" onClick={() => { setPlay(false); setT(0); }}>Al inicio</button>
          <label className="lbl" style={{ display: 'flex', gap: 6, alignItems: 'center', margin: 0 }}>Velocidad
            <select value={vel} onChange={(e) => setVel(Number(e.target.value))}>{VELS.map((x) => <option key={x} value={x}>×{x}</option>)}</select></label>
          <b className="mono" style={{ fontSize: 18 }}>{reloj(r, t)}</b>
          <input type="range" min="0" max={r.dur} step="10" value={t} style={{ flex: '1 1 240px' }} aria-label="Momento del turno" onChange={(e) => { setPlay(false); setT(Number(e.target.value)); }} />
          {hayCompleta && <button type="button" className="chip" aria-pressed={completa} onClick={alternar}>{completa ? '✕ Salir de pantalla completa' : '⛶ Pantalla completa'}</button>}
        </div>
        <div className="row" style={{ gap: 16, flexWrap: 'wrap', margin: '10px 0', fontSize: 13.5 }}>
          {Object.entries(EST).map(([k, [n, c]]) => <span key={k} style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}><i style={{ width: 13, height: 13, borderRadius: 3, background: c, display: 'inline-block' }} />{n}: <b>{N(cuenta[k])}</b></span>)}
        </div>
        {/* layout de las estaciones de empaque */}
        <div style={{ position: 'relative', background: '#1e293b', borderRadius: 12, padding: 14, display: 'grid', gridTemplateColumns: '34px minmax(0,1fr) 22px', gap: 12 }}>
          <div style={{ background: '#334155', borderRadius: 8, color: '#94a3b8', writingMode: 'vertical-rl', transform: 'rotate(180deg)', textAlign: 'center', fontSize: 11, letterSpacing: '.3em', fontWeight: 600 }}>TRÁNSITO DE PERSONAL</div>
          <div style={{ display: 'grid', gap: completa ? Math.max(8, (altoVentana - 520) / 12) : 10 }}>
            {FILAS.map((x, i) => (x === 'supervision'
              ? <div key={i} style={{ background: '#334155', borderRadius: 6, color: '#94a3b8', textAlign: 'center', fontSize: 11, letterSpacing: '.3em', fontWeight: 600, padding: '7px 0' }}>PASILLO DE SUPERVISIÓN</div>
              : x === 'separacion' ? <div key={i} style={{ height: 12, borderRadius: 4, background: 'repeating-linear-gradient(135deg,#475569 0 8px,#1e293b 8px 16px)' }} />
                : fila(x, i)))}
          </div>
          <div style={{ borderRadius: 8, background: 'repeating-linear-gradient(135deg,#475569 0 8px,#1e293b 8px 16px)' }} title="Muro" />
          {te && <div className="viz-tip" role="status" style={{ left: tip.x + 60, top: tip.y + 10, transform: 'none', zIndex: 5 }}>
            <div><b className="mono">{tip.est}</b> <span>{EST[ts[0]][0]}</span></div>
            <div><span>Empacador {ts[1] != null ? r.usuarios[ts[1]] : '—'} · {N(ts[2])} u. hasta {reloj(r, t)}</span></div>
            <div><span>Turno: {N(te.u)} u. · {N(te.cartones)} cartones · {N(te.uHoraActiva)} u/h empacando</span></div>
            <div><span>Empacando {hh(te.act)} · pausa {hh(te.pau)} · detenida {hh(te.det)}</span></div>
          </div>}
        </div>
        {otras.length > 0 && <>
          <p className="hint" style={{ margin: '10px 0 6px' }}>Otras estaciones con actividad (no están en el layout):</p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(78px, 1fr))', gap: 6 }}>{otras.map((e) => celda(null, e))}</div>
        </>}
        <div style={{ marginTop: 12 }}>
          <Grafico alto={completa ? 150 : 170} label="Estaciones empacando por minuto del turno" datos={graf} opciones={{ scales: { x: { ticks: { maxTicksLimit: 16 } }, y: { beginAtZero: true } } }} />
        </div>
      </div>
    </Card>
  );
}

/** Tiempo muerto por estación y hora: % del tiempo en pausa o detenida (y unidades). */
function Calor({ r }) {
  const nH = r.estaciones[0]?.porHora.length || 0;
  const orden = [...r.estaciones].sort((a, b) => {
    const ia = ORDEN_LAYOUT.indexOf(a.est), ib = ORDEN_LAYOUT.indexOf(b.est);
    return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib) || a.est.localeCompare(b.est);
  });
  const color = (x) => {
    if (x === null) return 'transparent';
    const k = Math.min(1, Math.max(0, x));
    return `color-mix(in srgb, #dc2626 ${Math.round(k * 85)}%, #dcfce7)`;
  };
  return (
    <Card title="Tiempo muerto por estación y hora">
      <div className="tscroll" style={{ maxHeight: 520 }}><table style={{ fontSize: 12 }}>
        <thead><tr><th>Estación</th>{Array.from({ length: nH }, (_, h) => <th key={h} className="num">{reloj(r, h * 3600)}</th>)}<th className="num">Muerto</th><th className="num">Unid.</th></tr></thead>
        <tbody>{orden.map((e) => <tr key={e.est}>
          <td className="mono">{e.est}</td>
          {e.porHora.map(([act, pau, det, u], h) => { const tot = act + pau + det, x = tot > 0 ? (pau + det) / tot : null; return (
            <td key={h} className="num" title={`${reloj(r, h * 3600)}: empacando ${N(act / 60)} min, pausa ${N(pau / 60)} min, detenida ${N(det / 60)} min · ${N(u)} u.`}
              style={{ background: color(x), color: x !== null && x > 0.55 ? '#fff' : undefined }}>{tot > 0 ? `${N(x * 100)}%` : '·'}</td>); })}
          <td className="num"><b>{pc(e.pau + e.det, e.act + e.pau + e.det)}</b></td><td className="num">{N(e.u)}</td>
        </tr>)}</tbody>
      </table></div>
      <p className="hint" style={{ marginBottom: 0 }}>% del tiempo entre empaques de cada hora en pausa o detenida (rojo = más tiempo muerto); «·» = la estación no empacó en esa hora. Pasa el mouse por una celda para ver los minutos y las unidades.</p>
    </Card>
  );
}
