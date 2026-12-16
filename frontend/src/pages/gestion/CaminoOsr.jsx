// Ingreso OSR «Y» → Camino al 85 %: brecha de participación del OSR contra la meta, el mínimo de SKU que la cierran (en el
// orden y con los filtros del potencial OSR: clases, deptos, evento), si caben (recall y espacio) y en cuántos días según la
// capacidad diaria de ingreso y de recall. Mismos filtros del total que Ingreso OSR «Y» (tipo de picking y CD que entran).
import React, { useEffect, useRef, useState } from 'react';
import { api, fmt, pct, fFecha } from './api.js';
import { IrACarga, toast } from './ui.jsx';
import Grafico from '../../components/Grafico.jsx';
import SelDeptos from './SelDeptos.jsx';
import { css } from '../../lib/fmt.js';
import { useRecordado } from '../../lib/recordar.js';

const TIPOS = [['TAREA', 'Tarea'], ['ETIQUETA', 'Etiqueta'], ['TODOS', 'Ambos']];
const ORDENES = [['CLASE', 'Clase ABC (A primero) y más venta'], ['VENTA', 'Más venta desde otros CD'], ['TOTE', 'Más participación por tote']];
const tono = (m) => (m && m.length === 2 ? 'm-' + ('ABC'.indexOf(m[0]) + 'XYZ'.indexOf(m[1])) : 'm-4');
export const F0 = { tipo: 'TAREA', excluir: [], target: 85, cob: 21, ocupMax: 85, capDia: 2000, capRecall: 3000, conRecall: true, ampliar: true, orden: 'CLASE',
  clases: [], deptos: '', evento: '', evtModo: 'PRIORIZAR', evtMin: '', minVenta: '', maxSkus: '' };
const pp = (x) => `${fmt(x * 100, 1)}%`;

export default function CaminoOsr({ tabs }) {
  const [f, setF] = useRecordado('ingresoY:camino', F0);
  const [r, setR] = useState(null);
  const [cargando, setCargando] = useState(false);
  const ultima = useRef(0);
  const cuerpo = { ...f, target: (Number(f.target) || 85) / 100, ocupMax: (Number(f.ocupMax) || 85) / 100, cob: Number(f.cob) || 21, temporada: 'AUTO', salidaN: true,
    minVenta: f.minVenta === '' ? 0 : Number(f.minVenta), maxSkus: f.maxSkus === '' ? 0 : Number(f.maxSkus), evtMin: f.evtMin === '' ? 0 : Number(f.evtMin) };
  useEffect(() => {
    const n = ++ultima.current;
    setCargando(true);
    const t = setTimeout(() => api.post('/api/participacion/camino-osr', cuerpo)
      .then((x) => { if (n === ultima.current) setR(x); }).catch((e) => toast(e.message, true)).finally(() => { if (n === ultima.current) setCargando(false); }), 400);
    return () => clearTimeout(t);
  }, [JSON.stringify(f)]);
  const set = (k) => (v) => setF({ ...f, [k]: v });
  const alt = (k, v) => setF({ ...f, [k]: f[k].includes(v) ? f[k].filter((x) => x !== v) : [...f[k], v] });
  const top = <>{tabs}<div className="top"><h1>Camino al {fmt(Number(f.target) || 85, 0)}% del OSR</h1></div></>;
  if (!r) return <>{top}<div className="sec"><p className="note">{cargando ? 'Calculando el camino a la meta (la primera vez puede tardar unos 20 segundos)…' : ''}</p></div></>;
  if (r.sinDatos) return <>{top}<div className="sec"><div className="alert">Falta el Picking por CD. <IrACarga id="venta" etiqueta="Cargar venta (en Datos)" /></div></div></>;
  if (!r.aplica) return <>{top}<div className="sec"><div className="alert">El CD objetivo ({r.cdObj}) no es el OSR.</div></div></>;

  const obj = r.cdObj, M = r.meta, S = r.sim, E = r.espacio, PO = r.potencial, T = r.target;
  const llega = PO.pct >= T - 1e-9;
  const deptosSel = f.deptos ? f.deptos.split('|') : [];
  const togDep = (d) => setF({ ...f, deptos: (deptosSel.includes(d) ? deptosSel.filter((x) => x !== d) : [...deptosSel, d]).join('|') });
  const ing = r.porAccion.find((x) => x.k === 'Ingresar'), amp = r.porAccion.find((x) => x.k === 'Ampliar');

  // 1) avance: participación real por día (pasado) y proyectada con el plan (desde hoy), contra la meta
  const pasado = r.porDia, futuro = S.serie;
  const labels = [...pasado.map((x) => x.fecha), ...futuro.map((x) => x.fecha)];
  const gAvance = {
    labels: labels.map((x) => fFecha(x).slice(0, 5)),
    datasets: [
      { type: 'line', label: 'Real (picking por día)', data: [...pasado.map((x) => x.pct * 100), ...futuro.map(() => null)], borderColor: css('--slate'), backgroundColor: css('--slate'), borderWidth: 2, pointRadius: 0, pointHoverRadius: 4, tension: 0.2, spanGaps: false },
      { type: 'line', label: `Proyectado (${fmt(r.conf.capDia)} u./día de ingreso)`, data: [...pasado.map((x, i) => (i === pasado.length - 1 ? r.hoy.pct * 100 : null)), ...futuro.map((x) => x.pct * 100)], borderColor: css('--teal'), backgroundColor: css('--teal'), borderWidth: 2.5, pointRadius: 0, pointHoverRadius: 4, tension: 0 },
      { type: 'line', label: `Meta ${fmt(T * 100, 0)}%`, data: labels.map(() => T * 100), borderColor: css('--red'), backgroundColor: css('--red'), borderDash: [6, 4], borderWidth: 2, pointRadius: 0, pointHoverRadius: 0 },
    ],
  };
  const optAvance = { interaction: { mode: 'index', intersect: false }, scales: { x: { ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 14 } }, y: { beginAtZero: false, suggestedMin: Math.max(0, Math.floor(Math.min(...pasado.map((x) => x.pct), r.hoy.pct) * 10) * 10 - 5), suggestedMax: 100, ticks: { callback: (v) => `${v}%` } } },
    plugins: { tooltip: { callbacks: { title: (it) => fFecha(labels[it[0].dataIndex]), label: (c) => (c.parsed.y === null ? null : `${c.dataset.label}: ${fmt(c.parsed.y, 1)}%`),
      footer: (it) => { const i = it[0].dataIndex - pasado.length; const x = futuro[i]; return x ? `Día ${x.d}: ${fmt(x.skus)} SKU · ${fmt(x.uIng)} u. ingresadas · recall ${fmt(x.recall)} u.` : ''; } } } } };

  // 2) participación acumulada a medida que se ingresan los SKU (en el orden elegido) y 3) totes que piden contra los disponibles
  const C = r.curva;
  const iMeta = M ? C.findIndex((p) => p.n >= M.skus) : -1;
  const gCurva = {
    labels: C.map((p) => fmt(p.n)),
    datasets: [
      { type: 'line', label: `Participación ${obj}`, data: C.map((p) => p.pct * 100), borderColor: css('--teal'), backgroundColor: css('--teal'), borderWidth: 2.5, tension: 0,
        pointRadius: C.map((_, i) => (i === iMeta ? 6 : 0)), pointBackgroundColor: css('--teal'), pointBorderColor: css('--panel'), pointBorderWidth: 2 },
      { type: 'line', label: `Meta ${fmt(T * 100, 0)}%`, data: C.map(() => T * 100), borderColor: css('--red'), backgroundColor: css('--red'), borderDash: [6, 4], borderWidth: 2, pointRadius: 0, pointHoverRadius: 0 },
    ],
  };
  const optCurva = { interaction: { mode: 'index', intersect: false }, scales: { x: { title: { display: true, text: 'SKU ingresados (en el orden elegido)' }, ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 10 } },
    y: { beginAtZero: false, suggestedMin: Math.floor(r.hoy.pct * 10) * 10 - 5, suggestedMax: 100, ticks: { callback: (v) => `${v}%` } } },
    plugins: { tooltip: { callbacks: { title: (it) => `${fmt(C[it[0].dataIndex].n)} SKU`, label: (c) => `${c.dataset.label}: ${fmt(c.parsed.y, 1)}%`,
      footer: (it) => { const p = C[it[0].dataIndex]; return `${fmt(p.u)} u. a mover · ${fmt(p.totes, 0)} totes`; } } } } };
  const gTotes = {
    labels: C.map((p) => fmt(p.n)),
    datasets: [
      { type: 'line', label: 'Totes que piden', data: C.map((p) => Math.round(p.totes)), borderColor: css('--violet'), backgroundColor: css('--violet'), borderWidth: 2.5, pointRadius: 0, tension: 0 },
      ...(E.cargada ? [
        { type: 'line', label: 'Disponibles hoy (libres + reempaque)', data: C.map(() => E.disp0), borderColor: css('--slate'), backgroundColor: css('--slate'), borderDash: [3, 3], borderWidth: 2, pointRadius: 0, pointHoverRadius: 0 },
        ...(E.recallExtra > 0 ? [{ type: 'line', label: 'Disponibles con el recall', data: C.map(() => E.dispFinal), borderColor: css('--green'), backgroundColor: css('--green'), borderDash: [6, 4], borderWidth: 2, pointRadius: 0, pointHoverRadius: 0 }] : []),
      ] : []),
    ],
  };
  const optTotes = { interaction: { mode: 'index', intersect: false }, scales: { x: { title: { display: true, text: 'SKU ingresados (en el orden elegido)' }, ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 10 } } },
    plugins: { tooltip: { callbacks: { title: (it) => `${fmt(C[it[0].dataIndex].n)} SKU`, label: (c) => `${c.dataset.label}: ${fmt(c.parsed.y)}` } } } };

  // 4) puente de participación: hoy + lo que suma cada clase ABC (de los candidatos) = potencial, contra la meta
  const pasos = [['Hoy', 0, r.hoy.pct]];
  let acc = r.hoy.pct;
  for (const c of r.porClase) { const v = c.gana / r.hoy.u; pasos.push([`+ clase ${c.k === '—' ? 'sin clase' : c.k}`, acc, acc + v]); acc += v; }
  pasos.push(['Potencial', 0, acc]);
  const gPuente = {
    labels: pasos.map((p) => p[0]),
    datasets: [
      { label: 'Participación', data: pasos.map((p) => [p[1] * 100, p[2] * 100]), backgroundColor: pasos.map((p, i) => css(i === 0 ? '--slate' : i === pasos.length - 1 ? (p[2] >= T ? '--green' : '--yellow') : '--teal')), borderRadius: 3, borderSkipped: false, maxBarThickness: 46, order: 1 },
      { type: 'line', label: `Meta ${fmt(T * 100, 0)}%`, data: pasos.map(() => T * 100), borderColor: css('--red'), backgroundColor: css('--red'), borderDash: [6, 4], borderWidth: 2, pointRadius: 0, pointHoverRadius: 0, order: 0 },
    ],
  };
  const optPuente = { scales: { y: { beginAtZero: false, suggestedMin: Math.floor(r.hoy.pct * 10) * 10 - 5, max: 100, ticks: { callback: (v) => `${v}%` } } },
    plugins: { tooltip: { callbacks: { label: (c) => (c.datasetIndex === 1 ? `${c.dataset.label}` : (() => { const p = pasos[c.dataIndex]; return c.dataIndex === 0 || c.dataIndex === pasos.length - 1 ? `${pp(p[2])}` : `+${fmt((p[2] - p[1]) * 100, 1)} pts (llega a ${pp(p[2])})`; })()) } } } };

  const ev = r.evento;
  const lectura = [
    `Hoy el ${obj} pickea el ${pp(r.hoy.pct)} (${fmt(r.hoy.obj)} de ${fmt(r.hoy.u)} u. en ${fmt(r.dias)} días).`,
    r.brecha.u > 0 ? `Para el ${fmt(T * 100, 0)}% faltan ${fmt(r.brecha.u)} u. de venta (${fmt(r.brecha.uDia)} u./día) que hoy salen de otros CD.` : 'Ya está sobre la meta.',
    M ? `Con el orden elegido se cierra con ${fmt(M.skus)} SKU: ${fmt(M.unidades)} u. a mover y ${fmt(M.totes, 0)} totes.` : `Con los candidatos elegidos no se llega: el máximo es ${pp(PO.pct)}.`,
    M && S.diaMeta !== null ? `A ${fmt(r.conf.capDia)} u./día se llega en ${fmt(S.diaMeta)} días (${fFecha(S.fechaMeta)}).` : M ? 'No se llega dentro de un año con esta capacidad o espacio.' : '',
    M && amp?.meta.skus ? `De esos, ${fmt(amp.meta.skus)} SKU ya están en el ${obj} pero se pickean en otros CD (${fmt(amp.meta.gana)} u.): se ganan reabasteciendo a tiempo, casi sin mover stock.` : '',
    ev ? (ev.diasHasta !== null && ev.diasHasta < 0 ? `${ev.evento} ya comenzó (${fFecha(ev.inicio)}).` : `${ev.evento} empieza en ${fmt(ev.diasHasta)} días: ${ev.llega ? 'se llega antes.' : 'no se llega antes con esta capacidad.'}`) : '',
  ].filter(Boolean).join(' ');

  return (
    <>
      {top}
      <div className="sec">
        <p className="note" style={{ marginTop: -4 }}>Participación del {obj} en el picking contra la meta: qué venta falta, qué SKU la cierran (en el orden y con los filtros del potencial OSR), si caben y en cuántos días según la capacidad diaria de ingreso al {obj} (aparte del reabastecimiento normal) y del recall. Venta: picking por CD de {fmt(r.dias)} días{r.porDia.length ? ` (real por día del ${fFecha(r.porDia[0].fecha)} al ${fFecha(r.porDia[r.porDia.length - 1].fecha)})` : ''}.</p>
        <div className="row" style={{ alignItems: 'flex-end', gap: 14, flexWrap: 'wrap' }}>
          <div><div className="lbl">Tipo de picking</div>
            <div className="chips">{TIPOS.map(([k, t]) => <button key={k} className="chip" aria-pressed={f.tipo === k} onClick={() => set('tipo')(k)}>{t}</button>)}</div></div>
          <div><div className="lbl">CD que entran en el total</div>
            <div className="chips">{r.info.cds.map((c) => <button key={c} className="chip" aria-pressed={!f.excluir.includes(c)} onClick={() => alt('excluir', c)}>{c}</button>)}</div></div>
          <div><label className="lbl" htmlFor="cm-meta">Meta {obj} %</label><input id="cm-meta" type="number" className="w90" min="1" max="100" value={f.target} onChange={(e) => set('target')(e.target.value)} /></div>
          <div><label className="lbl" htmlFor="cm-cob">Días de cobertura</label><input id="cm-cob" type="number" className="w90" min="1" max="90" value={f.cob} onChange={(e) => set('cob')(e.target.value)} /></div>
          <div><label className="lbl" htmlFor="cm-ocup">Ocupación máx. %</label><input id="cm-ocup" type="number" className="w90" min="1" max="100" value={f.ocupMax} onChange={(e) => set('ocupMax')(e.target.value)} /></div>
          {cargando && <span className="note">Calculando…</span>}
        </div>
        <div className="row" style={{ alignItems: 'flex-end', gap: 14, flexWrap: 'wrap', marginTop: 12, paddingTop: 10, borderTop: '1px solid var(--line)' }}>
          <div>
            <label className="lbl" htmlFor="cm-cap">Ingreso al {obj} (u./día)</label>
            <div className="row" style={{ gap: 8, alignItems: 'center' }}>
              <input type="range" min="1000" max="3000" step="100" value={Math.min(3000, Math.max(1000, Number(f.capDia) || 2000))} onChange={(e) => set('capDia')(Number(e.target.value))} style={{ width: 150 }} aria-label="Capacidad de ingreso por día" />
              <input id="cm-cap" type="number" className="w90" min="50" step="100" value={f.capDia} onChange={(e) => set('capDia')(Number(e.target.value) || 2000)} />
            </div>
          </div>
          <div><div className="lbl">Recall</div>
            <div className="chips"><button className="chip" aria-pressed={f.conRecall} onClick={() => set('conRecall')(true)}>Con recall</button><button className="chip" aria-pressed={!f.conRecall} onClick={() => set('conRecall')(false)}>Sin recall</button></div></div>
          {f.conRecall && <div><label className="lbl" htmlFor="cm-rec">Recall (u./día)</label><input id="cm-rec" type="number" className="w90" min="50" step="100" value={f.capRecall} onChange={(e) => set('capRecall')(Number(e.target.value) || 3000)} /></div>}
          <div><div className="lbl">SKU que ya están en {obj}</div>
            <div className="chips"><button className="chip" aria-pressed={f.ampliar} onClick={() => set('ampliar')(true)} title="SKU con stock en el OSR cuya venta sale en parte de otros CD: se ganan reabasteciendo a tiempo">Incluir (reabastecer)</button><button className="chip" aria-pressed={!f.ampliar} onClick={() => set('ampliar')(false)}>Solo SKU nuevos</button></div></div>
          <div><label className="lbl" htmlFor="cm-ord">Orden de ingreso</label>
            <select id="cm-ord" value={f.orden} onChange={(e) => set('orden')(e.target.value)}>{ORDENES.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></div>
        </div>
        <div className="row" style={{ alignItems: 'flex-start', gap: 18, flexWrap: 'wrap', marginTop: 12, paddingTop: 10, borderTop: '1px solid var(--line)' }}>
          <div>
            <span className="lbl">Clases a ingresar (vacío = todas)</span>
            <table className="pot-matriz">
              <thead><tr><th />{['X', 'Y', 'Z'].map((z) => <th key={z} className="num">{z}</th>)}</tr></thead>
              <tbody>{['A', 'B', 'C'].map((a) => (
                <tr key={a}><th>{a}</th>{['X', 'Y', 'Z'].map((z) => {
                  const k = a + z, m = r.matriz[k];
                  return <td key={k}><button type="button" className={'pot-celda ' + tono(k) + (f.clases.includes(k) ? ' on' : '')} aria-pressed={f.clases.includes(k)} onClick={() => alt('clases', k)}>
                    <b>{k}</b><span>{m ? `${fmt(m.skus)} SKU` : '—'}</span><span>{m ? `${fmt(m.gana)} u.` : ''}</span></button></td>;
                })}</tr>
              ))}</tbody>
            </table>
            {r.matriz.SIN?.skus > 0 && <button type="button" className="chip" style={{ marginTop: 6 }} aria-pressed={f.clases.includes('SIN')} onClick={() => alt('clases', 'SIN')}>Sin clase · {fmt(r.matriz.SIN.skus)} SKU</button>}
          </div>
          <div className="row" style={{ alignItems: 'flex-end', gap: 12, flexWrap: 'wrap', flex: 1 }}>
            <div><label className="lbl" htmlFor="cm-evt">Evento (simulador)</label>
              <select id="cm-evt" value={f.evento} onChange={(e) => set('evento')(e.target.value)}>
                <option value="">Sin evento</option>{r.eventos.map((e) => <option key={e.clave} value={e.clave}>{e.evento} · {fFecha(e.inicio)}</option>)}</select></div>
            {f.evento && <div><label className="lbl" htmlFor="cm-evm">Deptos del evento</label>
              <select id="cm-evm" value={f.evtModo} onChange={(e) => set('evtModo')(e.target.value)}><option value="PRIORIZAR">Priorizar (mayor factor primero)</option><option value="SOLO">Solo los potenciados</option></select></div>}
            {f.evento && f.evtModo === 'SOLO' && <div><label className="lbl" htmlFor="cm-evx">Factor mínimo</label><input id="cm-evx" type="number" className="w90" min="0" step="0.1" value={f.evtMin} onChange={(e) => set('evtMin')(e.target.value)} /></div>}
            <div><label className="lbl" htmlFor="cm-vta">Venta/día mínima</label><input id="cm-vta" type="number" className="w90" min="0" step="0.1" placeholder="0" value={f.minVenta} onChange={(e) => set('minVenta')(e.target.value)} /></div>
            <div><label className="lbl" htmlFor="cm-max">Máximo de SKU</label><input id="cm-max" type="number" className="w90" min="0" placeholder="sin tope" value={f.maxSkus} onChange={(e) => set('maxSkus')(e.target.value)} /></div>
            <div className="row" style={{ gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
              <SelDeptos opciones={r.opcDeptos.map((d) => ({ depto: d }))} sel={deptosSel} onToggle={togDep} onLimpiar={() => set('deptos')('')} />
              {deptosSel.map((d) => <button key={d} type="button" className="chip" aria-pressed onClick={() => togDep(d)}>{d} ✕</button>)}
            </div>
            {(f.clases.length || f.deptos || f.evento || f.minVenta || f.maxSkus) ? <button type="button" className="btn sm" onClick={() => setF({ ...f, clases: [], deptos: '', evento: '', evtModo: 'PRIORIZAR', evtMin: '', minVenta: '', maxSkus: '' })}>Limpiar filtros del potencial</button> : null}
          </div>
        </div>
      </div>

      <div className="grid-kpi kpi-fila">
        <div className={'kpi ' + (r.hoy.pct >= T ? 'good' : 'warn')}><div className="k">Participación hoy</div><div className="v">{pp(r.hoy.pct)}</div><div className="n">{fmt(r.hoy.obj)} de {fmt(r.hoy.u)} u.</div></div>
        <div className={'kpi ' + (r.brecha.u > 0 ? 'bad' : 'good')}><div className="k">Brecha a la meta {fmt(T * 100, 0)}%</div><div className="v">{fmt(r.brecha.u)}</div><div className="n">u. de venta · {fmt(r.brecha.uDia)} u./día</div></div>
        <div className={'kpi ' + (M ? '' : 'bad')}><div className="k">SKU para llegar</div><div className="v">{M ? fmt(M.skus) : 'No llega'}</div><div className="n">{M ? `${fmt(M.unidades)} u. a mover · ${fmt(M.totes, 0)} totes` : `máximo ${pp(PO.pct)} con ${fmt(PO.skus)} SKU`}</div></div>
        <div className={'kpi ' + (S.diaMeta === null ? 'bad' : ev && ev.diasHasta >= 0 && !ev.llega ? 'warn' : 'good')}><div className="k">Días a la meta</div><div className="v">{S.diaMeta === null ? '—' : fmt(S.diaMeta)}</div><div className="n">{S.diaMeta === null ? 'no se llega en un año' : `${fFecha(S.fechaMeta)} · a ${fmt(r.conf.capDia)} u./día`}</div></div>
        <div className={'kpi ' + (!E.cargada ? '' : M && M.totes <= E.disp0 ? 'good' : M && M.totes <= E.dispFinal ? 'warn' : 'bad')}><div className="k">Espacio (totes)</div><div className="v">{E.cargada ? fmt(E.disp0) : '—'}</div><div className="n">{!E.cargada ? 'sin capacidad del OSR cargada' : `disponibles hoy${E.recallExtra ? ` · +${fmt(E.recallExtra)} con el recall` : ''}`}</div></div>
        <div className={'kpi ' + (llega ? 'good' : 'bad')}><div className="k">Potencial con los filtros</div><div className="v">{pp(PO.pct)}</div><div className="n">{fmt(PO.skus)} SKU · {fmt(PO.gana)} u. de venta</div></div>
      </div>
      <div className={'alert ' + (M && S.diaMeta !== null ? 'info' : 'warn')} style={{ color: 'var(--ink)', marginBottom: 12 }}>{lectura}</div>

      <div className="sec">
        <h2 style={{ marginTop: 0 }}>Avance a la meta: real y proyectado</h2>
        <p className="note" style={{ marginTop: -4 }}>Gris: participación real del {obj} por día. Verde azulado: proyección desde hoy, ingresando los SKU en el orden elegido a {fmt(r.conf.capDia)} u./día{f.conRecall ? ` con el recall a ${fmt(r.conf.capRecall)} u./día liberando totes` : ''}. Cada día se cuenta como día de operación.</p>
        <Grafico datos={gAvance} opciones={optAvance} alto={300} label="Participación del OSR por día, real y proyectada, contra la meta" />
      </div>

      <div className="viz-row" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)' }}>
        <div className="sec">
          <h2 style={{ marginTop: 0 }}>Participación a medida que se ingresan SKU</h2>
          <p className="note" style={{ marginTop: -4 }}>{M ? `El punto marca dónde se cruza la meta: ${fmt(M.skus)} SKU de ${fmt(PO.skus)}.` : `Con estos candidatos la curva no llega a la meta (máximo ${pp(PO.pct)}).`}</p>
          <Grafico datos={gCurva} opciones={optCurva} alto={260} label="Participación acumulada según los SKU ingresados" />
          <h3 style={{ margin: '12px 0 4px', fontSize: 14 }}>Totes que piden, contra los disponibles</h3>
          <Grafico datos={gTotes} opciones={optTotes} alto={200} label="Totes acumulados que piden los SKU ingresados contra los disponibles" />
        </div>
        <div className="sec">
          <h2 style={{ marginTop: 0 }}>De dónde sale la participación</h2>
          <p className="note" style={{ marginTop: -4 }}>Lo que suma cada clase ABC de los candidatos (su venta que hoy sale de otros CD).</p>
          <Grafico datos={gPuente} opciones={optPuente} alto={240} leyenda={false} label="Puente de participación por clase ABC" />
          <table style={{ marginTop: 10 }}>
            <thead><tr><th>Palanca</th><th className="num">SKU para la meta</th><th className="num">Venta que suma</th><th className="num">u. a mover</th><th className="num">Totes</th></tr></thead>
            <tbody>
              {[ing, amp].filter((x) => x && x.skus).map((x) => (
                <tr key={x.k}><td><b>{x.k === 'Ingresar' ? 'Ingresar SKU nuevos' : `Reabastecer los que ya están en ${obj}`}</b></td>
                  <td className="num">{fmt(x.meta.skus)} <span className="muted">/ {fmt(x.skus)}</span></td><td className="num">{fmt(x.meta.gana)}</td><td className="num">{fmt(x.meta.unidades)}</td><td className="num">{fmt(x.meta.totes, 0)}</td></tr>))}
              {r.porClase.map((x) => (
                <tr key={x.k}><td><span className={'pill ' + (x.k === 'A' ? 'm-0' : x.k === 'B' ? 'm-2' : x.k === 'C' ? 'm-3' : 'm-4')}>Clase {x.k === '—' ? 'sin clase' : x.k}</span></td>
                  <td className="num">{fmt(x.meta.skus)} <span className="muted">/ {fmt(x.skus)}</span></td><td className="num">{fmt(x.meta.gana)}</td><td className="num">{fmt(x.meta.unidades)}</td><td className="num">{fmt(x.meta.totes, 0)}</td></tr>))}
            </tbody>
          </table>
          <h3 style={{ margin: '14px 0 4px', fontSize: 14 }}>Espacio y recall</h3>
          {E.cargada ? <table>
            <tbody>
              <tr><td>Totes ocupados hoy</td><td className="num">{fmt(E.occupied)} <span className="muted">de {fmt(E.positions)} ({pp(E.occupied / E.positions)})</span></td></tr>
              <tr><td>Libres hasta la ocupación máx. ({fmt(E.ocupMax * 100, 0)}%)</td><td className="num">{fmt(E.hastaMeta)}</td></tr>
              <tr><td>Libera reempacar lo que ya está</td><td className="num">{fmt(E.libera)}</td></tr>
              {f.conRecall && <tr><td>Libera además el recall ({fmt(r.recall.unidades)} u., {fmt(r.recall.skus)} SKU · {fmt(r.recall.dias)} días a {fmt(r.conf.capRecall)} u./día)</td><td className="num">+{fmt(E.recallExtra)}</td></tr>}
              <tr><td><b>Piden los SKU para la meta</b></td><td className="num"><b>{M ? fmt(M.totes, 0) : '—'}</b></td></tr>
              <tr><td>Reabastecimiento adicional por día</td><td className="num">{M ? `${fmt(M.uDiaReab)} u./día` : '—'}</td></tr>
            </tbody>
          </table> : <p className="note">Sin capacidad del OSR cargada: no se limita por espacio. <IrACarga id="osrcap" etiqueta="Cargar capacidad (en Datos)" /></p>}
        </div>
      </div>

      <div className="sec">
        <h2 style={{ marginTop: 0 }}>SKU en orden de ingreso</h2>
        <p className="note" style={{ marginTop: -4 }}>Los primeros {fmt(Math.min(400, r.nSkus))} de {fmt(r.nSkus)} candidatos. En verde los que hacen falta para la meta. «Día»: día de la simulación en que queda ingresado.</p>
        <div className="tbl" style={{ maxHeight: 480 }}>
          <table>
            <thead><tr><th className="num">#</th><th>SKU</th><th>Descripción</th><th>Clase</th><th>Acción</th>{r.evento && <th className="num">Factor evento</th>}<th className="num">Venta otros CD</th><th className="num">Venta/día</th><th className="num">u. a mover</th><th className="num">Totes</th><th className="num">% acumulado</th><th className="num">Día</th></tr></thead>
            <tbody>{r.skus.map((x) => (
              <tr key={x.sku} style={x.enMeta ? { background: 'color-mix(in srgb, var(--green) 8%, transparent)' } : undefined}>
                <td className="num">{x.n}</td><td className="mono">{x.sku}</td>
                <td className="wrap">{x.desc}<div className="note" style={{ margin: 0 }}>{x.depto}</div></td>
                <td><span className={'pill ' + tono(x.clase)}>{x.clase === 'SIN' ? '—' : x.clase}</span></td>
                <td className="note">{x.accion === 'Ampliar' ? 'Reabastecer' : 'Ingresar'}</td>
                {r.evento && <td className="num">{x.factor === null ? '—' : fmt(x.factor, 2)}</td>}
                <td className="num">{fmt(x.gana)}</td><td className="num">{fmt(x.ventaDia, 1)}</td><td className="num">{fmt(x.mover)}</td><td className="num">{fmt(x.totes, 2)}</td>
                <td className="num">{pp(x.pctAcum)}</td><td className="num">{x.salta ? <span className="muted" title="No cupo en el OSR">no cabe</span> : x.dia ?? '—'}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      </div>
    </>
  );
}
