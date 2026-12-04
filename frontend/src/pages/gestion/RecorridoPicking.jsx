// Sloting → Recorrido de picking: cómo se mueve cada picker dentro de CD1, CD2 y SHELVING 3, con los Pick del Seguimiento de
// la actividad del almacén (Active) ubicados en el maestro de ubicaciones. Ranking de pickers del CD y, por picker, cada
// vuelta animada sobre la misma vista 3D del Layout (Clase actual, Clase simulada, Ocupación, Cambio de clase), con los
// parámetros de simulación que se usaron en el Layout.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api, qs, fmt, fFecha } from './api.js';
import { toast, useCarga } from './ui.jsx';
import { useRecordado } from '../../lib/recordar.js';
import Vista3D from './Layout3D.jsx';

const VELS = [10, 30, 60, 120, 300];
const AZUL = '#1565D8';
const COLS = [
  ['usuario', 'Picker', 'txt'], ['picks', 'Picks'], ['unidades', 'Unid.'], ['vueltas', 'Vueltas'], ['desde', 'Horario', 'txt'],
  ['minActivos', 'Min. activos'], ['picksHora', 'Picks / h'], ['segPick', 'Seg. / pick'], ['dPick', 'Distancia / pick'],
  ['ahorro', 'Ahorro ordenado'], ['cambiosPasillo', 'Cambios de pasillo'], ['cambiosZona', 'Cambios de zona'], ['zonas', 'Zonas', 'txt']
];
const diaAntes = (iso) => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() - 1); return d.toISOString().slice(0, 10); };
const aSeg = (h) => { const [a, b, c] = h.split(':').map(Number); return a * 3600 + b * 60 + c; };
const hms = (s) => { s = ((Math.round(s) % 86400) + 86400) % 86400; return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60].map((x) => String(x).padStart(2, '0')).join(':'); };
const dur = (s) => (s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min` : `${Math.round(s / 60)} min`);
const trxCorta = (t) => (t || '').replace('Transaccion_', '').replace(/_/g, ' ');
// parámetros de la simulación del Layout (los guarda la pantalla Layout); si son de otro CD, la simulación por defecto
const paramsLayout = (cd) => {
  try { const p = JSON.parse(sessionStorage.getItem('cc:layout:params') || 'null'); if (p && p.cdDestino === cd) return p; } catch { /* sin almacenamiento */ }
  return { cdDestino: cd };
};


const mmss = (s) => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60; return (h ? `${h}:${String(m).padStart(2, '0')}` : String(m)) + ':' + String(x).padStart(2, '0'); };
const vsPc = (x, base) => (base > 0 ? `${x <= base ? '−' : '+'}${fmt((100 * Math.abs(base - x)) / base, 0)}% vs actual` : '');

/**
 * Detalle de un picker: elegir vuelta y animarla sobre la vista 3D del Layout, con el almacenamiento actual (ubicaciones
 * reales de Active, colores de la clase actual) o con el mejorado (los mismos SKU en las ubicaciones de la simulación del
 * Layout, colores de la clase simulada), en el orden real o con los picks ordenados por ubicación.
 */
function Detalle({ d, dist, sep, lay, f }) {
  const [iv, setIv] = useState(0);
  const [esc, setEsc] = useState('act');
  const [verOrden, setVerOrden] = useState(false);
  const [play, setPlay] = useState(false);
  const [vel, setVel] = useState(60);
  const [t, setT] = useState(0);
  const [mj, setMj] = useState(null);
  const [mjCarga, setMjCarga] = useState(false);
  const lista = useRef(null);
  const v = d.vueltas[iv];
  const picks = useMemo(() => d.picks.slice(v.desde, v.desde + v.n).map((x) => ({ h: x[0], u: x[1], z: x[2], p: x[3], b: x[4], n: x[5], sku: x[6], c: x[7], trx: x[8], cont: x[9], s: x[10] - d.picks[v.desde][10] })), [d, v]);

  // almacenamiento mejorado: ubicaciones de la simulación del Layout para los SKU de esta vuelta
  useEffect(() => {
    if (esc !== 'mej') return undefined;
    let vivo = true;
    setMjCarga(true);
    api.post('/api/layout/recorrido', { ...paramsLayout(f.cd), fecha: f.fecha, turno: f.turno, corte: f.corte, sep: f.sep, zona: f.zona, usuario: d.usuario, vuelta: iv })
      .then((x) => { if (vivo) { setMj(x); setMjCarga(false); } })
      .catch((e) => { if (vivo) { toast(e.message, true); setMjCarga(false); } });
    return () => { vivo = false; };
  }, [esc, iv, d.usuario, f.cd, f.fecha, f.turno, f.corte, f.sep, f.zona]);
  const mjOk = esc === 'mej' && mj?.detalle && mj.usuario === d.usuario && mj.vuelta === iv ? mj : null;
  const mv = mjOk ? mj.vueltas[mj.vuelta] : null;

  const sec = useMemo(() => {
    if (esc === 'mej') {
      if (!mjOk) return [];
      return (verOrden ? mjOk.detalle.mejor : mjOk.detalle.mejorReal).map((x) => ({ h: verOrden ? '' : x[5], u: x[0], ua: x[3], sku: x[1], c: x[2], s: x[4] }));
    }
    if (!verOrden) return picks;
    // los mismos picks ordenados por ubicación, al ritmo promedio de la vuelta real
    const paso = picks.length > 1 ? picks[picks.length - 1].s / (picks.length - 1) : 0;
    return v.orden.map((k, j) => ({ ...picks[k], s: Math.round(j * paso) }));
  }, [esc, mjOk, picks, verOrden, v]);
  const total = sec.length ? sec[sec.length - 1].s : 0;

  useEffect(() => { setT(0); setPlay(false); }, [iv, d, verOrden, esc, mjOk]);
  useEffect(() => {
    if (!play) return undefined;
    let ult = performance.now(), id;
    const paso = (ahora) => {
      const dt = (ahora - ult) / 1000; ult = ahora;
      setT((x) => { const n = x + dt * vel; if (n >= total) { setPlay(false); return total; } return n; });
      id = requestAnimationFrame(paso);
    };
    id = requestAnimationFrame(paso);
    return () => cancelAnimationFrame(id);
  }, [play, vel, total]);

  let cur = 0;
  while (cur < sec.length - 1 && sec[cur + 1].s <= t) cur++;
  useEffect(() => {
    const c = lista.current, fila = c?.querySelector(`[data-i="${cur}"]`);
    if (c && fila) c.scrollTop = Math.max(0, fila.offsetTop - c.clientHeight / 2);
  }, [cur]);
  const nomEsc = `${esc === 'mej' ? 'mejorado' : 'actual'} · ${verOrden ? 'picks ordenados' : 'orden real'}`;
  const ruta = useMemo(() => (sec.length ? { pts: sec.map((x) => x.u.replace(/-/g, '')), s: sec.map((x) => x.s), color: AZUL, nombre: `${d.usuario} · V${iv + 1} · ${nomEsc}` } : null), [sec, d, iv, nomEsc]);
  // en los CD grandes la vista 3D va por piso: el piso con más picks de la vuelta
  const pisoRuta = useMemo(() => {
    if (!ruta || !lay?.vista || lay.vista.length <= 20000) return null;
    const de = new Map(lay.vista.map((x) => [x[0], x[1]])), c = new Map();
    for (const u of ruta.pts) { const ps = de.get(u); if (ps) c.set(ps, (c.get(ps) || 0) + 1); }
    return [...c].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  }, [lay, ruta]);
  const ahorro = v.dReal > 0 ? (100 * (v.dReal - v.dOrden)) / v.dReal : 0;
  const realHora = esc === 'act' && !verOrden;

  return (
    <div className="sec">
      <h3 style={{ marginTop: 0 }}>Recorrido de {d.usuario}</h3>
      <span className="lbl">Vuelta</span>
      <div className="chips">{d.vueltas.map((x, i) => (
        <button key={i} className="chip" aria-pressed={i === iv} onClick={() => setIv(i)}>V{i + 1} · {x.hIni.slice(0, 5)}–{x.hFin.slice(0, 5)} · {fmt(x.n)} picks</button>
      ))}</div>

      <div className="row" style={{ gap: 14, flexWrap: 'wrap', alignItems: 'flex-end', marginTop: 12 }}>
        <div>
          <span className="lbl">Almacenamiento</span>
          <div className="chips">
            <button className="chip" aria-pressed={esc === 'act'} onClick={() => setEsc('act')}>Actual (clase actual)</button>
            <button className="chip" aria-pressed={esc === 'mej'} onClick={() => setEsc('mej')}>Mejorado (clase simulada)</button>
          </div>
        </div>
        <div>
          <span className="lbl">Orden de los picks</span>
          <div className="chips">
            <button className="chip" aria-pressed={!verOrden} onClick={() => setVerOrden(false)}>Orden real de Active</button>
            <button className="chip" aria-pressed={verOrden} onClick={() => setVerOrden(true)}>Ordenados por ubicación</button>
          </div>
        </div>
      </div>

      {esc === 'act' ? <div className="grid-kpi kpi-fila" style={{ marginTop: 12 }}>
        <div className="kpi"><div className="k">Picks de la vuelta</div><div className="v">{fmt(v.n)}</div><div className="n">{dur(v.seg)} · {fmt(v.pasillos)} pasillos distintos</div></div>
        <div className="kpi"><div className="k">Recorrido real</div><div className="v">{dist(v.dReal)}</div><div className="n">{fmt(v.cp)} cambios de pasillo{v.cz ? ` · ${fmt(v.cz)} de zona` : ''}</div></div>
        <div className="kpi"><div className="k">Mismos picks ordenados</div><div className="v">{dist(v.dOrden)}</div><div className="n">{fmt(v.cpOrden)} cambios de pasillo</div></div>
        <div className={'kpi ' + (ahorro >= 30 ? 'warn' : '')}><div className="k">Ahorro posible</div><div className="v">{fmt(ahorro, 0)}%</div><div className="n">{dist(v.dReal - v.dOrden)} menos</div></div>
      </div> : mv ? <div className="grid-kpi kpi-fila" style={{ marginTop: 12 }}>
        <div className="kpi"><div className="k">Picks comparables</div><div className="v">{fmt(mv.n)}</div><div className="n">{mv.fuera ? `${fmt(mv.fuera)} picks de SKU que la simulación saca de ${d.cd || f.cd} (no se dibujan)` : `todos los SKU siguen en ${f.cd}`}</div></div>
        <div className="kpi"><div className="k">Actual · orden real</div><div className="v">{dist(mv.dReal)}</div><div className="n">tiempo estimado {mmss(mv.tReal)} · ordenado {dist(mv.dOrden)}</div></div>
        <div className={'kpi ' + (mv.dMejorReal > mv.dReal ? 'warn' : '')}><div className="k">Mejorado · orden real</div><div className="v">{dist(mv.dMejorReal)}</div><div className="n">{vsPc(mv.dMejorReal, mv.dReal)} · {mmss(mv.tMejorReal)}</div></div>
        <div className={'kpi ' + (mv.dMejor > mv.dOrden ? 'warn' : '')}><div className="k">Mejorado · ordenado</div><div className="v">{dist(mv.dMejor)}</div><div className="n">{vsPc(mv.dMejor, mv.dReal)} · {mmss(mv.tMejor)}{mv.dMejor > mv.dOrden ? ' · más que el actual ordenado' : ''}</div></div>
      </div> : <p className="muted" style={{ marginTop: 12 }}>{mjCarga ? 'Calculando las ubicaciones del almacenamiento mejorado… (la primera vez de cada simulación puede tardar unos segundos)' : 'Sin datos del almacenamiento mejorado.'}</p>}

      {ruta && <>
        <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'center', marginTop: 12 }}>
          <button className="btn" onClick={() => { if (t >= total) setT(0); setPlay(!play); }}>{play ? 'Pausa' : t >= total && t > 0 ? 'Repetir' : 'Reproducir'}</button>
          <button className="link" onClick={() => { setPlay(false); setT(0); }}>Al inicio</button>
          <label className="flt-campo" style={{ margin: 0 }}>Velocidad
            <select value={vel} onChange={(e) => setVel(Number(e.target.value))}>{VELS.map((x) => <option key={x} value={x}>×{x}</option>)}</select></label>
          {realHora ? <span className="mono" style={{ fontWeight: 600 }}>{hms(aSeg(v.hIni) + t)}</span>
            : <span><b className="mono">{mmss(t)}</b> / {mmss(total)} <span className="muted">{esc === 'mej' ? 'tiempo estimado' : 'al ritmo de la vuelta real'}</span></span>}
          <span className="muted">pick {fmt(cur + 1)} de {fmt(sec.length)}</span>
        </div>
        <input type="range" min="0" max={total || 1} step="1" value={t} style={{ width: '100%', marginTop: 6 }} aria-label="Momento de la vuelta"
          onChange={(e) => { setPlay(false); setT(Number(e.target.value)); }} />
      </>}

      <div className="viz-row" style={{ gridTemplateColumns: 'minmax(0,3fr) minmax(260px,1.1fr)', alignItems: 'start', marginTop: 8 }}>
        <div>
          {lay?.vista
            ? <Vista3D key={lay.dest} datos={lay.vista} clases={lay.clases} lineaPiso={lay.prioridad === 'linea' ? lay.lineaPiso : ''} lineaPasillo={lay.linea?.tipo === 'pasillo' ? lay.linea.pasillo : null}
                skus={lay.vistaSku} modoIni={esc === 'mej' ? 'sim' : 'act'} pisoRuta={pisoRuta} ruta={ruta ? { ...ruta, t } : null} />
            : <p className="muted">{lay?.error ? `No se pudo armar la vista 3D: ${lay.error}` : 'Preparando la vista 3D del layout…'}</p>}
        </div>
        <div ref={lista} style={{ maxHeight: 640, overflowY: 'auto', position: 'relative', border: '1px solid var(--line)', borderRadius: 8 }}>
          <table className="tbl" style={{ fontSize: 12.5 }}>
            <thead><tr><th>#</th>{sec.some((x) => x.h) && <th>Hora</th>}<th>{esc === 'mej' ? 'Ubicación actual → mejorada' : 'Ubicación'}</th><th>SKU</th><th className="num">U.</th></tr></thead>
            <tbody>{sec.map((x, i) => (
              <tr key={i} data-i={i} onClick={() => { setPlay(false); setT(x.s); }} style={{ cursor: 'pointer', background: i === cur ? 'color-mix(in srgb,var(--blue) 16%,transparent)' : undefined, opacity: i > cur ? 0.6 : 1 }}
                title={`${x.trx ? trxCorta(x.trx) + ' · ' : ''}${x.cont ? `contenedor ${x.cont}` : ''}${lay?.vistaSku?.[x.sku] ? ` · ${lay.vistaSku[x.sku][0]}` : ''}`}>
                <td>{i + 1}</td>{sec.some((y) => y.h) && <td className="mono">{x.h}</td>}
                <td className="mono">{esc === 'mej' ? <>{x.ua}{x.ua !== x.u ? <> → <b>{x.u}</b></> : ' (igual)'}</> : x.u}</td>
                <td className="mono">{x.sku}</td><td className="num">{fmt(x.c)}</td>
              </tr>))}</tbody>
          </table>
        </div>
      </div>
      <p className="note">La vista 3D es la misma del Layout, con los parámetros de simulación que se usaron allí{lay?.propios ? '' : ' (sin parámetros guardados para este CD: simulación por defecto)'}. Con «Actual», el picker va a las ubicaciones reales de Active y los cubos muestran la clase actual. Con «Mejorado», los mismos SKU están en la ubicación que les da la simulación y los cubos muestran la clase simulada. Los picks de SKU que la simulación saca del CD no se dibujan, porque se harían en otro CD. Puedes cambiar los colores con Visualización (Ocupación, Cambio de clase) sin cambiar el recorrido.</p>
      <p className="note">La distancia va en bahías mientras no tengamos las medidas físicas. Dentro de un pasillo cuenta las bahías entre los dos picks. Para pasar a otro pasillo de la misma zona, el picker sale por la cabecera más corta y cada pasillo que cruza vale {fmt(sep)} bahías. Cada cambio de zona o piso vale {fmt(Number(f.zona) || 0)} bahías. Ordenados por ubicación: zona por zona y pasillo por pasillo, cada pasillo en el sentido que da menos distancia. El tiempo del mejorado es estimado (segundos por pick calibrados con el turno + 1 s por bahía), porque Active no tiene horas para ese escenario. En el actual ordenado, el picker avanza al ritmo promedio de la vuelta real.</p>
    </div>
  );
}

export default function RecorridoPicking() {
  const [op, errOp] = useCarga(() => api.get('/api/recorrido/opciones'), []);
  const [f, setF] = useRecordado('recorrido:filtros', { cd: 'SHELVING 3', fecha: '', turno: 'PM', corte: 10, sep: 3, zona: 30, mBahia: '' });
  const [usuario, setUsuario] = useRecordado('recorrido:usuario', '');
  const [orden, setOrden] = useState(['picks', -1]);
  const [r, setR] = useState(null);
  const [cargando, setCargando] = useState(false);
  const [buscar, setBuscar] = useState('');
  const detRef = useRef(null);

  useEffect(() => { if (op && !f.fecha) setF({ ...f, fecha: op.hasta ? diaAntes(op.hasta) : '' }); }, [op]);
  // vista 3D del Layout del CD (clase actual y simulada), con los parámetros de simulación guardados por la pantalla Layout
  const [lay, setLay] = useState(null);
  useEffect(() => {
    let vivo = true;
    setLay(null);
    const p = paramsLayout(f.cd);
    api.post('/api/layout/simular', { ...p, vista3d: true })
      .then((x) => { if (vivo) setLay({ dest: x.dest, vista: x.vista, vistaSku: x.vistaSku, clases: x.clases, prioridad: x.prioridad, lineaPiso: x.lineaPiso, linea: x.linea, propios: Object.keys(p).length > 1 }); })
      .catch((e) => { if (vivo) setLay({ error: e.message }); });
    return () => { vivo = false; };
  }, [f.cd]);
  const clave = JSON.stringify([f.cd, f.fecha, f.turno, f.corte, f.sep, f.zona, usuario]);
  useEffect(() => {
    if (!f.fecha) return undefined;
    setCargando(true);
    let vivo = true;
    const t = setTimeout(() => api.get('/api/recorrido' + qs({ cd: f.cd, fecha: f.fecha, turno: f.turno, corte: f.corte, sep: f.sep, zona: f.zona, usuario }))
      .then((x) => { if (!vivo) return; setR(x); setCargando(false); if (usuario && !x.detalle) setUsuario(''); })
      .catch((e) => { if (vivo) { toast(e.message, true); setCargando(false); } }), 300);
    return () => { vivo = false; clearTimeout(t); };
  }, [clave]);

  const mB = Number(String(f.mBahia).replace(',', '.')) || 0;
  const dist = (x) => (mB > 0 ? `${fmt(x * mB)} m` : `${fmt(x)} bahías`);
  const set = (k) => (v) => { if (['cd', 'fecha', 'turno'].includes(k)) setUsuario(''); setF({ ...f, [k]: v }); };
  const elegir = (u) => { setUsuario(u === usuario ? '' : u); if (u !== usuario) setTimeout(() => detRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 400); };

  const filas = useMemo(() => {
    if (!r) return [];
    const b = buscar.trim().toLowerCase();
    const [k, s] = orden;
    return r.ranking.filter((x) => !b || x.usuario.toLowerCase().includes(b))
      .sort((a, c) => (typeof a[k] === 'string' ? a[k].localeCompare(c[k]) : (a[k] ?? -1) - (c[k] ?? -1)) * s);
  }, [r, buscar, orden]);

  if (errOp) return <><div className="top"><h1>Recorrido de picking</h1></div><div className="alert warn">{errOp}</div></>;
  if (!op) return <p className="muted">Cargando…</p>;
  const T = r?.total;

  return (
    <>
      <div className="top">
        <div>
          <h1>Recorrido de picking</h1>
          <div className="sub">Cómo se mueve cada picker dentro de {op.cds.join(', ')}. Sale de los Pick del Seguimiento de la actividad del almacén (Active), ubicados en el maestro de ubicaciones. Active cargado del {fFecha(op.desde)} al {fFecha(op.hasta)}. El OSR queda fuera porque es automático.</div>
        </div>
      </div>

      <div className="sec">
        <div className="row" style={{ gap: 14, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div>
            <span className="lbl">CD</span>
            <div className="chips">{op.cds.map((c) => <button key={c} className="chip" aria-pressed={c === f.cd} onClick={() => set('cd')(c)}>{c}</button>)}</div>
          </div>
          <label className="flt-campo">Día operativo
            <input type="date" value={f.fecha} min={op.desde} max={op.hasta} onChange={(e) => set('fecha')(e.target.value)} /></label>
          <div>
            <span className="lbl">Turno</span>
            <div className="chips">{[['', 'Todo el día'], ...op.turnos.map((x) => [x, x])].map(([k, n]) => <button key={k} className="chip" aria-pressed={f.turno === k} onClick={() => set('turno')(k)}>{n}</button>)}</div>
          </div>
          <label className="flt-campo">Corte de vuelta (min sin pick)
            <input className="w70" type="number" min="1" max="120" value={f.corte} onChange={(e) => set('corte')(e.target.value)} /></label>
          <label className="flt-campo">Bahías por cruce de pasillo
            <input className="w70" type="number" min="0" max="50" value={f.sep} onChange={(e) => set('sep')(e.target.value)} /></label>
          <label className="flt-campo">Bahías por cambio de zona o piso
            <input className="w70" type="number" min="0" max="500" value={f.zona} onChange={(e) => set('zona')(e.target.value)} /></label>
          <label className="flt-campo">Metros por bahía (opcional)
            <input className="w70" type="text" inputMode="decimal" placeholder="—" value={f.mBahia} onChange={(e) => setF({ ...f, mBahia: e.target.value })} /></label>
        </div>
        <p className="note" style={{ marginBottom: 0 }}>Una vuelta son los picks seguidos de un picker; se corta cuando pasan más de {fmt(Number(f.corte) || 10)} minutos sin pick, porque Active no trae la tarea ni la ola. Mientras no tengamos las medidas físicas la distancia va en bahías. Si ingresas los metros por bahía, se convierte a metros.</p>
      </div>

      {!r ? <div className="sec"><p className="muted">{cargando ? 'Leyendo los picks de Active…' : ''}</p></div> : <>
        <div className="sec" style={{ opacity: cargando ? 0.6 : 1 }}>
          <h3 style={{ marginTop: 0 }}>{r.cd} · {fFecha(r.fecha)}{r.turno ? ` · turno ${r.turno}` : ' · todo el día'} <small className="muted">({r.desde.slice(11, 16)} a {r.hasta.slice(11, 16)}{r.hasta.slice(0, 10) !== r.fecha ? ' del día siguiente' : ''})</small></h3>
          {!T.picks ? <div className="alert">No hay picks manuales de {r.cd} en ese día y turno.</div> : <div className="grid-kpi kpi-fila">
            <div className="kpi"><div className="k">Pickers</div><div className="v">{fmt(T.operarios)}</div><div className="n">con picks en {r.cd}</div></div>
            <div className="kpi"><div className="k">Picks</div><div className="v">{fmt(T.picks)}</div><div className="n">{fmt(T.unidades)} unidades</div></div>
            <div className="kpi"><div className="k">Picks por hora</div><div className="v">{fmt(T.picksHora, 1)}</div><div className="n">tiempo activo · mediana {fmt(T.segPickMediana)} s por pick</div></div>
            <div className="kpi"><div className="k">Distancia por pick</div><div className="v">{dist(T.dPick)}</div><div className="n">ordenado: {dist(T.dPickOrden)}</div></div>
            <div className={'kpi ' + (T.ahorro >= 30 ? 'warn' : '')}><div className="k">Ahorro posible ordenando</div><div className="v">{fmt(T.ahorro, 0)}%</div><div className="n">{dist(T.dReal - T.dOrden)} menos en el turno</div></div>
            <div className="kpi"><div className="k">Cambios de pasillo</div><div className="v">{fmt(T.cambiosPasillo)}</div><div className="n">{fmt(T.picks ? (100 * T.cambiosPasillo) / T.picks : 0, 0)}% de los picks cambia de pasillo</div></div>
          </div>}
        </div>

        {T.picks > 0 && <div className="sec" style={{ opacity: cargando ? 0.6 : 1 }}>
          <div className="row spread" style={{ gap: 10, flexWrap: 'wrap' }}>
            <h3 style={{ margin: 0 }}>Pickers <small className="muted">clic en un picker para ver su recorrido</small></h3>
            <input type="search" placeholder="Buscar picker…" value={buscar} onChange={(e) => setBuscar(e.target.value)} style={{ width: 200 }} />
          </div>
          <div style={{ overflowX: 'auto', maxHeight: 420, overflowY: 'auto', marginTop: 8 }}>
            <table className="tbl">
              <thead><tr>{COLS.map(([k, n, tx]) => (
                <th key={k} className={tx ? '' : 'num'} style={{ cursor: 'pointer', whiteSpace: 'nowrap' }} aria-sort={orden[0] === k ? (orden[1] > 0 ? 'ascending' : 'descending') : 'none'}
                  onClick={() => setOrden([k, orden[0] === k ? -orden[1] : tx ? 1 : -1])}>{n}{orden[0] === k ? (orden[1] > 0 ? ' ▲' : ' ▼') : ''}</th>))}</tr></thead>
              <tbody>{filas.map((x) => (
                <tr key={x.usuario} onClick={() => elegir(x.usuario)} style={{ cursor: 'pointer', background: x.usuario === usuario ? 'color-mix(in srgb,var(--blue) 14%,transparent)' : undefined }}>
                  <td className="mono">{x.usuario}</td><td className="num">{fmt(x.picks)}</td><td className="num">{fmt(x.unidades)}</td><td className="num">{fmt(x.vueltas)}</td>
                  <td>{x.desde}–{x.hasta}</td><td className="num">{fmt(x.minActivos)}</td><td className="num">{fmt(x.picksHora, 1)}</td><td className="num">{fmt(x.segPick)}</td>
                  <td className="num">{dist(x.dPick)}</td><td className="num">{fmt(x.ahorro, 0)}%</td><td className="num">{fmt(x.cambiosPasillo)}</td><td className="num">{fmt(x.cambiosZona)}</td><td>{x.zonas}</td>
                </tr>))}</tbody>
            </table>
          </div>
          <p className="note" style={{ marginBottom: 0 }}>Minutos activos: la suma de las vueltas, sin las pausas de más de {fmt(Number(f.corte) || 10)} min. Segundos por pick: el tiempo activo dividido por los picks (sin el primero de cada vuelta). Ahorro ordenado: cuánto menos se caminaría recorriendo los mismos picks de cada vuelta en serpentina.</p>
        </div>}

        <div ref={detRef}>{r.detalle && <Detalle key={r.detalle.usuario + clave} d={r.detalle} dist={dist} sep={r.sep} lay={lay?.dest === r.cd || lay?.error ? lay : null} f={{ cd: r.cd, fecha: r.fecha, turno: r.turno, corte: r.corte, sep: r.sep, zona: r.zona }} />}</div>
      </>}
    </>
  );
}
