// Layout (Sloting) → Recorrido de picking: el mismo trabajo de un picker real (sus picks de Active, vuelta por vuelta) hecho
// con el almacenamiento actual y con el almacenamiento mejorado que simula el Layout, animado sobre la vista 3D con el
// mismo reloj en las dos vistas.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api, fmt, fFecha } from './api.js';
import { toast, useCarga } from './ui.jsx';
import { useRecordado } from '../../lib/recordar.js';
import Vista3D from './Layout3D.jsx';
import { usePantallaCompleta, ESTILO_COMPLETA } from './pantallaCompleta.js';

export const CDS_RUTA = ['CD1', 'CD2', 'SHELVING 3'];
const VELS = [10, 30, 60, 120, 300];
const AZUL = '#1565D8';
const diaAntes = (iso) => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() - 1); return d.toISOString().slice(0, 10); };
const mmss = (s) => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60; return (h ? `${h}:${String(m).padStart(2, '0')}` : String(m)) + ':' + String(x).padStart(2, '0'); };
const horas = (s) => `${fmt(s / 3600, 1)} h`;
const vs = (x, base) => (base > 0 ? `${x <= base ? '−' : '+'}${fmt((100 * Math.abs(base - x)) / base, 0)}%` : '—');

/** Tabla de los escenarios: almacenamiento actual y mejorado, cada uno en el orden real de Active y con los picks ordenados. */
function Escenarios({ x, picks }) {
  const filas = [['Almacenamiento actual · orden real de Active', x.dReal, x.tReal], ['Almacenamiento actual · picks ordenados', x.dOrden, x.tOrden],
    ['Almacenamiento mejorado · orden real de Active', x.dMejorReal, x.tMejorReal], ['Almacenamiento mejorado · picks ordenados', x.dMejor, x.tMejor]];
  return (
    <table className="tbl" style={{ fontSize: 13 }}>
      <thead><tr><th>Escenario</th><th className="num">Distancia (m)</th><th className="num">vs actual</th><th className="num">Tiempo estimado</th><th className="num">vs actual</th><th className="num">Picks / h</th></tr></thead>
      <tbody>{filas.map(([n, d, t], i) => (
        <tr key={n} style={i === 3 ? { fontWeight: 600 } : undefined}>
          <td>{n}</td><td className="num">{fmt(d)}</td><td className="num">{i ? vs(d, x.dReal) : ''}</td>
          <td className="num">{t >= 3600 ? horas(t) : mmss(t)}</td><td className="num">{i ? vs(t, x.tReal) : ''}</td><td className="num">{t > 0 ? fmt((picks / t) * 3600, 1) : '—'}</td>
        </tr>))}</tbody>
    </table>
  );
}

export default function RecorridoLayout({ f, r, orden }) {
  const [op] = useCarga(() => api.get('/api/recorrido/opciones'), []);
  const [p, setP] = useRecordado('layoutRuta:filtros', { activo: false, fecha: '', turno: 'PM', segMetro: 1 });
  const [usuario, setUsuario] = useState('');
  const [vuelta, setVuelta] = useState('');
  const [d, setD] = useState(null);
  const [cargando, setCargando] = useState(false);
  const [t, setT] = useState(0);
  const [play, setPlay] = useState(false);
  const [vel, setVel] = useState(60);
  const [cam, setCam] = useState(null);
  const anim = useRef(null);
  const [completa, alternarCompleta, altoVentana, hayCompleta] = usePantallaCompleta(anim);
  const dest = r.dest;

  useEffect(() => { if (op?.hasta && !p.fecha) setP({ ...p, fecha: diaAntes(op.hasta) }); }, [op]);
  useEffect(() => { setUsuario(''); setVuelta(''); }, [dest, p.fecha, p.turno]);
  // medidas del CD ajustadas en Recorrido de picking (misma sesión); si no hay, las de referencia del servidor
  const med = (() => { try { return JSON.parse(sessionStorage.getItem('cc:filtros:recorrido:filtros') || 'null')?.med?.[dest] || {}; } catch { return {}; } })();
  const clave = JSON.stringify([f, p.fecha, p.turno, p.segMetro, usuario, vuelta, med]);
  useEffect(() => {
    if (!p.activo || !p.fecha) return undefined;
    setCargando(true);
    let vivo = true;
    const tm = setTimeout(() => api.post('/api/layout/recorrido', { ...f, ...med, fecha: p.fecha, turno: p.turno, segMetro: p.segMetro, usuario, vuelta })
      .then((x) => { if (vivo) { setD(x); setCargando(false); } })
      .catch((e) => { if (vivo) { toast(e.message, true); setCargando(false); } }), 400);
    return () => { vivo = false; clearTimeout(tm); };
  }, [clave, p.activo]);

  const det = d?.detalle;
  const sA = useMemo(() => (det ? det.actual.map((x) => x[4]) : []), [det]);
  const sM = useMemo(() => (det ? det.mejor.map((x) => x[4]) : []), [det]);
  const finA = sA.length ? sA[sA.length - 1] : 0, finM = sM.length ? sM[sM.length - 1] : 0, fin = Math.max(finA, finM);
  useEffect(() => { setT(0); setPlay(false); }, [det]);
  useEffect(() => {
    if (!play) return undefined;
    let ult = performance.now(), id;
    const paso = (ahora) => {
      const dt = (ahora - ult) / 1000; ult = ahora;
      setT((x) => { const n = x + dt * vel; if (n >= fin) { setPlay(false); return fin; } return n; });
      id = requestAnimationFrame(paso);
    };
    id = requestAnimationFrame(paso);
    return () => cancelAnimationFrame(id);
  }, [play, vel, fin]);

  // en los CD grandes la vista 3D va por piso: se muestra el piso con más picks de la vuelta
  const pisoDe = useMemo(() => (r.vista && r.vista.length > 20000 ? new Map(r.vista.map((x) => [x[0], x[1]])) : null), [r.vista]);
  const pisoMas = (l) => {
    if (!pisoDe || !l?.length) return null;
    const c = new Map();
    for (const x of l) { const ps = pisoDe.get(x[0]); if (ps) c.set(ps, (c.get(ps) || 0) + 1); }
    return [...c].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  };
  const rutaA = useMemo(() => (det ? { pts: det.actual.map((x) => x[0]), s: sA, color: AZUL, nombre: 'Almacenamiento actual · orden real' } : null), [det, sA]);
  const rutaM = useMemo(() => (det ? { pts: det.mejor.map((x) => x[0]), s: sM, color: AZUL, nombre: 'Almacenamiento mejorado · ordenado' } : null), [det, sM]);

  if (!CDS_RUTA.includes(dest)) return null;
  const set = (k) => (v) => setP({ ...p, [k]: v });
  const v = d?.vueltas?.[d.vuelta];

  return (
    <div className="sec">
      <div className="row spread" style={{ gap: 10, flexWrap: 'wrap' }}>
        <div>
          <h2 style={{ margin: 0 }}>Recorrido de picking: almacenamiento actual vs mejorado</h2>
          <p className="note" style={{ margin: '4px 0 0' }}>Toma el trabajo real de un picker en {dest} (sus picks en Active) y lo hace con el almacenamiento de hoy y con el que propone esta simulación.</p>
        </div>
        <button className="btn sm" onClick={() => set('activo')(!p.activo)}>{p.activo ? 'Ocultar recorrido' : 'Simular recorrido'}</button>
      </div>
      {p.activo && <>
        {!r.vista && <div className="alert" style={{ marginTop: 10 }}>Activa la vista 3D (botón «Ver en 3D») para ver el recorrido sobre el layout.</div>}
        <div className="row" style={{ gap: 14, flexWrap: 'wrap', alignItems: 'flex-end', marginTop: 12 }}>
          <label className="flt-campo">Día operativo
            <input type="date" value={p.fecha} min={op?.desde} max={op?.hasta} onChange={(e) => set('fecha')(e.target.value)} /></label>
          <div>
            <span className="lbl">Turno</span>
            <div className="chips">{[['', 'Todo el día'], ...(op?.turnos || ['AM', 'PM', 'Noche']).map((x) => [x, x])].map(([k, n]) => <button key={k} className="chip" aria-pressed={p.turno === k} onClick={() => set('turno')(k)}>{n}</button>)}</div>
          </div>
          {d?.pickers?.length > 0 && <label className="flt-campo">Picker
            <select value={d.usuario || ''} onChange={(e) => { setUsuario(e.target.value); setVuelta(''); }}>
              {d.pickers.map((x) => <option key={x.usuario} value={x.usuario}>{x.usuario} · {fmt(x.picks)} picks</option>)}
            </select></label>}
          <label className="flt-campo">Segundos por metro caminado
            <input className="w70" type="number" min="0" max="30" step="0.1" value={p.segMetro} onChange={(e) => set('segMetro')(e.target.value)} /></label>
          {cargando && <span className="muted">Calculando… (la primera vez de cada simulación puede tardar unos segundos)</span>}
        </div>

        {d && !d.total.picks && <div className="alert" style={{ marginTop: 10 }}>No hay picks manuales de {dest} en ese día y turno con SKU que sigan en {dest} en la simulación.</div>}
        {d && d.total.picks > 0 && <div ref={anim} style={{ opacity: cargando ? 0.6 : 1, ...(completa ? ESTILO_COMPLETA : {}) }}>
          {completa && <h3 style={{ margin: '0 0 4px' }}>Recorrido de {d.usuario} en {dest}: almacenamiento actual vs mejorado</h3>}
          <div className="viz-row" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 460px), 1fr))', alignItems: 'start', marginTop: 12 }}>
            <div>
              <h3 style={{ marginTop: 0 }}>Turno completo · {fmt(d.total.pickers)} pickers · {fmt(d.total.picks)} picks</h3>
              <Escenarios x={d.total} picks={d.total.picks} />
            </div>
            {v && <div>
              <h3 style={{ marginTop: 0 }}>Vuelta de {d.usuario} · {v.hIni}–{v.hFin} · {fmt(v.n)} picks</h3>
              <Escenarios x={v} picks={v.n} />
            </div>}
          </div>
          <p className="note">Se comparan los mismos picks en los dos escenarios: los de SKU que siguen en {dest} con el layout mejorado. {fmt(d.total.fuera)} picks del turno son de SKU que la simulación saca de {dest} (se pickearían en otro CD) y no entran en la comparación. Tiempo estimado = {fmt(d.segPick, 1)} s por pick + {fmt(d.segMetro, 1)} s por metro caminado. Los segundos por pick se calibran para que el escenario actual dé el tiempo activo real del turno. Distancia en metros con las medidas de {dest} ({fmt(d.med?.mB, 2)} m por bahía{d.med?.columnas ? ' y la columna de 6 niveles dentro de la bahía' : ''}; para cambiar de pasillo, por la cabecera más corta, y cada pasillo cruzado vale {fmt(d.sep, 2)} m: pasillo de {fmt(d.med?.ancho, 2)} m + 2 racks de {fmt(d.med?.fondo, 2)} m; cada cambio de zona o piso vale {fmt(d.zona)} m). Las medidas se ajustan en Recorrido de picking. Picks ordenados: zona por zona y pasillo por pasillo, cada pasillo en el sentido que da menos distancia. No incluye el ir y volver a la línea o al punto de entrega. Ubicaciones mejoradas: simulación con la Base del {fFecha(String(d.base || '').slice(0, 10))}.</p>

          {d.vueltas?.length > 1 && <>
            <span className="lbl">Vuelta de {d.usuario}</span>
            <div className="chips">{d.vueltas.map((x, i) => (
              <button key={i} className="chip" aria-pressed={i === d.vuelta} onClick={() => setVuelta(String(i))}>V{i + 1} · {x.hIni}–{x.hFin} · {fmt(x.n)} picks{x.fuera ? ` (+${fmt(x.fuera)} fuera)` : ''}</button>))}</div>
          </>}

          {det && r.vista && <>
            <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'center', marginTop: 12 }}>
              <button className="btn" onClick={() => { if (t >= fin) setT(0); setPlay(!play); }}>{play ? 'Pausa' : t >= fin && t > 0 ? 'Repetir' : 'Reproducir'}</button>
              <button className="link" onClick={() => { setPlay(false); setT(0); }}>Al inicio</button>
              <label className="flt-campo" style={{ margin: 0 }}>Velocidad
                <select value={vel} onChange={(e) => setVel(Number(e.target.value))}>{VELS.map((x) => <option key={x} value={x}>×{x}</option>)}</select></label>
              <span>Actual <b className="mono">{mmss(Math.min(t, finA))}</b> / {mmss(finA)}</span>
              <span>Mejorado <b className="mono">{mmss(Math.min(t, finM))}</b> / {mmss(finM)}</span>
              {finA > 0 && <span className="muted">{finM <= finA ? `el mejorado termina ${mmss(finA - finM)} antes` : `el mejorado tarda ${mmss(finM - finA)} más`}</span>}
              {hayCompleta && <button className="chip" style={{ marginLeft: 'auto' }} aria-pressed={completa} title={completa ? 'Salir de pantalla completa (Esc)' : 'Ver la animación en pantalla completa'} onClick={alternarCompleta}>{completa ? '✕ Salir de pantalla completa' : '⛶ Pantalla completa'}</button>}
            </div>
            <input type="range" min="0" max={fin || 1} step="1" value={t} style={{ width: '100%', marginTop: 6 }} aria-label="Momento de la vuelta" onChange={(e) => { setPlay(false); setT(Number(e.target.value)); }} />
            <div className="viz-row" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 460px), 1fr))', alignItems: 'start', marginTop: 8 }}>
              <div>
                <h3 style={{ margin: '0 0 6px' }}>Almacenamiento actual <small className="muted">orden real de Active · {fmt(v.dReal)} m</small></h3>
                <Vista3D key={'a' + dest} datos={r.vista} clases={orden} lineaPiso={r.prioridad === 'linea' ? r.lineaPiso : ''} lineaPasillo={r.linea?.tipo === 'pasillo' ? r.linea.pasillo : null} skus={r.vistaSku}
                  modoIni="act" cam={cam} onCam={setCam} pisoRuta={pisoMas(det.actual)} alto={completa ? Math.max(340, altoVentana - 520) : 460} compacta ruta={{ ...rutaA, t }} />
              </div>
              <div>
                <h3 style={{ margin: '0 0 6px' }}>Almacenamiento mejorado <small className="muted">picks ordenados · {fmt(v.dMejor)} m</small></h3>
                <Vista3D key={'m' + dest} datos={r.vista} clases={orden} lineaPiso={r.prioridad === 'linea' ? r.lineaPiso : ''} lineaPasillo={r.linea?.tipo === 'pasillo' ? r.linea.pasillo : null} skus={r.vistaSku}
                  modoIni="sim" cam={cam} onCam={setCam} pisoRuta={pisoMas(det.mejor)} alto={completa ? Math.max(340, altoVentana - 520) : 460} compacta ruta={{ ...rutaM, t }} />
              </div>
            </div>
            <p className="note">Las dos vistas comparten la cámara (girar o acercar una mueve la otra). A la izquierda los colores son la clase actual de cada ubicación; a la derecha, la clase simulada. La línea firme es lo ya recorrido y la tenue lo que falta. El operario con el carro es el picker (atenuado cuando un rack lo tapa) y el círculo marca la ubicación que está pickeando.</p>

            <details style={{ marginTop: 6 }}>
              <summary style={{ cursor: 'pointer', color: 'var(--blue)' }}>Picks de la vuelta: ubicación actual y mejorada ({fmt(det.mejor.length)}{det.fuera.length ? ` · ${fmt(det.fuera.length)} fuera de ${dest}` : ''})</summary>
              <div className="viz-row" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 420px), 1fr))', alignItems: 'start', marginTop: 8 }}>
                <div style={{ maxHeight: 360, overflowY: 'auto' }}>
                  <table className="tbl" style={{ fontSize: 12.5 }}>
                    <thead><tr><th>#</th><th>SKU</th><th>Descripción</th><th>Ubicación actual</th><th>Ubicación mejorada</th><th className="num">U.</th></tr></thead>
                    <tbody>{det.mejor.map((x, i) => (
                      <tr key={i}><td>{i + 1}</td><td className="mono">{x[1]}</td><td>{r.vistaSku?.[x[1]]?.[0] || ''}</td><td className="mono">{x[3]}</td><td className="mono">{x[0]}</td><td className="num">{fmt(x[2])}</td></tr>))}</tbody>
                  </table>
                  <p className="note">En el orden del recorrido mejorado.</p>
                </div>
                {det.fuera.length > 0 && <div style={{ maxHeight: 360, overflowY: 'auto' }}>
                  <table className="tbl" style={{ fontSize: 12.5 }}>
                    <thead><tr><th>Hora</th><th>SKU</th><th>Ubicación actual</th><th className="num">U.</th></tr></thead>
                    <tbody>{det.fuera.map((x, i) => <tr key={i}><td className="mono">{x[3]}</td><td className="mono">{x[1]}</td><td className="mono">{x[0]}</td><td className="num">{fmt(x[2])}</td></tr>)}</tbody>
                  </table>
                  <p className="note">SKU que la simulación saca de {dest}: no entran en la comparación.</p>
                </div>}
              </div>
            </details>
          </>}
        </div>}
      </>}
    </div>
  );
}
