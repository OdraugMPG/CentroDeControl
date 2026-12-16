// Ingreso OSR «Y» → Dashboard por categoría (gerencial): por clase ABC (o ABC-XYZ o depto), la participación del OSR en el
// picking y el stock en el OSR hoy, cómo deben quedar con el plan del camino a la meta (SKU mínimos + recall), la brecha y el
// cumplimiento diario (participación de cada día y stock de cada foto de KiSoft). Comparte los filtros de «Camino al 85 %».
import React, { useEffect, useRef, useState } from 'react';
import { api, fmt, fFecha } from './api.js';
import { IrACarga, toast } from './ui.jsx';
import Grafico from '../../components/Grafico.jsx';
import { css } from '../../lib/fmt.js';
import { useRecordado } from '../../lib/recordar.js';
import { F0 } from './CaminoOsr.jsx';

const TIPOS = [['TAREA', 'Tarea'], ['ETIQUETA', 'Etiqueta'], ['TODOS', 'Ambos']];
const AGRUPAR = [['matriz', 'Clase ABC-XYZ'], ['abc', 'Clase ABC'], ['depto', 'Depto']];
const pp = (x) => (x === null || x === undefined ? '—' : `${fmt(x * 100, 1)}%`);
const pts = (x) => `${x >= 0 ? '+' : ''}${fmt(x * 100, 1)} pts`;
// color fijo por clase: A verde, B amarillo, C rojo (como el Pareto de ABC / XYZ); deptos y «sin clase» en gris azulado
const colorDe = (k) => (/^A/.test(k) ? '--green' : /^B/.test(k) ? '--yellow' : /^C/.test(k) ? '--red' : k === 'Sin clase' ? '--slate' : '--blue');
// relleno: el color de la clase ABC, más claro según XYZ (X lleno, Y 75 %, Z 50 %)
const relleno = (k) => { const c = css(colorDe(k)); return /^#[0-9a-f]{6}$/i.test(c) && /^[ABC][YZ]$/.test(k) ? c + (k[1] === 'Y' ? 'BF' : '80') : c; };
const nomGrupo = (k, ag) => (ag === 'abc' && /^[ABC]$/.test(k) ? `Clase ${k}` : k === 'Sin clase' ? 'Sin clase (no están en la Base)' : k);
const dm = (f) => `${f.slice(8, 10)}-${f.slice(5, 7)}`;

/** Gráfico chico de una categoría: participación diaria del OSR contra su meta proyectada y la meta global. */
function MiniParticipacion({ r, g }) {
  const datos = {
    labels: r.fechasVenta.map(dm),
    datasets: [
      { type: 'line', label: 'Participación del día', data: g.serie.part.map((v) => (v === null ? null : v * 100)), borderColor: css(colorDe(g.k)), backgroundColor: css(colorDe(g.k)), borderWidth: 2, pointRadius: 0, pointHoverRadius: 4, tension: 0.2, spanGaps: true },
      { type: 'line', label: 'Meta de la categoría', data: r.fechasVenta.map(() => g.pctMeta * 100), borderColor: css('--ink'), backgroundColor: css('--ink'), borderDash: [6, 4], borderWidth: 1.5, pointRadius: 0, pointHoverRadius: 0 },
    ],
  };
  return <Grafico datos={datos} alto={150} leyenda={false} label={`Participación diaria del OSR en ${g.k} contra su meta`}
    opciones={{ interaction: { mode: 'index', intersect: false }, scales: { x: { ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 6 } }, y: { beginAtZero: false, suggestedMin: Math.max(0, Math.floor(Math.min(g.pctHoy, ...g.serie.part.filter((v) => v !== null)) * 10) * 10 - 5), suggestedMax: Math.min(100, Math.ceil(g.pctMeta * 10) * 10 + 5), ticks: { callback: (v) => `${v}%` } } },
      plugins: { tooltip: { callbacks: { label: (c) => (c.parsed.y === null ? null : `${c.dataset.label}: ${fmt(c.parsed.y, 1)}%`) } } } }} />;
}

/** Gráfico chico de una categoría: stock en el OSR de cada foto de KiSoft contra cómo debe quedar. */
function MiniStock({ r, g }) {
  const datos = {
    labels: r.fechasStock.map(dm),
    datasets: [
      { type: 'line', label: 'Stock en el OSR', data: g.serie.stock, borderColor: css(colorDe(g.k)), backgroundColor: css(colorDe(g.k)), borderWidth: 2, pointRadius: 2, tension: 0.1 },
      { type: 'line', label: 'Como debe quedar', data: r.fechasStock.map(() => Math.round(g.stockMeta)), borderColor: css('--ink'), backgroundColor: css('--ink'), borderDash: [6, 4], borderWidth: 1.5, pointRadius: 0, pointHoverRadius: 0 },
    ],
  };
  return <Grafico datos={datos} alto={150} leyenda={false} label={`Stock en el OSR de ${g.k} por día contra cómo debe quedar`}
    opciones={{ interaction: { mode: 'index', intersect: false }, scales: { x: { ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 6 } } } }} />;
}

export default function CategoriasOsr({ tabs }) {
  const [f, setF] = useRecordado('ingresoY:camino', F0);
  const [c, setC] = useRecordado('ingresoY:categorias2', { agrupar: 'matriz', inicio: '' });
  const [r, setR] = useState(null);
  const [cargando, setCargando] = useState(false);
  const ultima = useRef(0);
  const cuerpo = { ...f, ...c, target: (Number(f.target) || 85) / 100, ocupMax: (Number(f.ocupMax) || 85) / 100, cob: Number(f.cob) || 21, temporada: 'AUTO', salidaN: true,
    minVenta: f.minVenta === '' ? 0 : Number(f.minVenta), maxSkus: f.maxSkus === '' ? 0 : Number(f.maxSkus), evtMin: f.evtMin === '' ? 0 : Number(f.evtMin) };
  useEffect(() => {
    const n = ++ultima.current;
    setCargando(true);
    const t = setTimeout(() => api.post('/api/participacion/camino-osr/categorias', cuerpo)
      .then((x) => { if (n === ultima.current) setR(x); }).catch((e) => toast(e.message, true)).finally(() => { if (n === ultima.current) setCargando(false); }), 400);
    return () => clearTimeout(t);
  }, [JSON.stringify(f), JSON.stringify(c)]);
  const set = (k) => (v) => setF({ ...f, [k]: v });
  const altCd = (cd) => setF({ ...f, excluir: f.excluir.includes(cd) ? f.excluir.filter((x) => x !== cd) : [...f.excluir, cd] });
  const top = <>{tabs}<div className="top"><h1>Participación del OSR por categoría</h1></div></>;
  if (!r) return <>{top}<div className="sec"><p className="note">{cargando ? 'Calculando el dashboard (la primera vez puede tardar unos 30 segundos)…' : ''}</p></div></>;
  if (r.sinDatos) return <>{top}<div className="sec"><div className="alert">Falta el Picking por CD. <IrACarga id="venta" etiqueta="Cargar venta (en Datos)" /></div></div></>;
  if (!r.aplica) return <>{top}<div className="sec"><div className="alert">El CD objetivo ({r.cdObj}) no es el OSR.</div></div></>;

  const T = r.target, tot = r.tot, obj = r.cdObj, ag = r.agrupar;
  const G = r.grupos.filter((g) => g.u > 0 || g.stockHoy > 0);
  const conVenta = G.filter((g) => g.u > 0);
  const vistos = ag === 'depto' ? conVenta.slice(0, 12) : conVenta;
  const vistosStock = ag === 'depto' ? vistos : G;
  const n7 = r.partTot.slice(-7).filter((v) => v !== null);
  const pct7 = n7.length ? n7.reduce((a, v) => a + v, 0) / n7.length : null;

  // participación por categoría: hoy y proyectada con el plan, contra la meta global
  // la barra «con el plan» se apila: lo que ya está hoy (tono claro) + la brecha a cerrar (tono lleno, con su valor encima)
  const COL_HOY = css('--slate'), COL_PLAN = css('--teal');
  const claro = (c) => (/^#[0-9a-f]{6}$/i.test(c) ? c + '73' : c);
  const gPart = {
    labels: vistos.map((g) => nomGrupo(g.k, ag)),
    datasets: [
      { label: 'Hoy', data: vistos.map((g) => g.pctHoy * 100), backgroundColor: COL_HOY, borderRadius: 3, borderSkipped: false, maxBarThickness: 26, stack: 'hoy', order: 1 },
      { label: 'Con el plan: lo que ya está hoy', data: vistos.map((g) => g.pctHoy * 100), backgroundColor: claro(COL_PLAN), borderRadius: 0, borderSkipped: false, maxBarThickness: 26, stack: 'plan', order: 1 },
      { label: 'Brecha a cerrar', data: vistos.map((g) => Math.max(0, g.pctMeta - g.pctHoy) * 100), backgroundColor: COL_PLAN, borderRadius: { topLeft: 3, topRight: 3 }, borderSkipped: false, maxBarThickness: 26, stack: 'plan', order: 1 },
      { type: 'line', label: `Meta global ${fmt(T * 100, 0)}%`, data: vistos.map(() => T * 100), borderColor: css('--red'), backgroundColor: css('--red'), borderDash: [6, 4], borderWidth: 2, pointRadius: 0, pointHoverRadius: 0, stack: 'meta', order: 0 },
    ],
  };
  const optPart = { scales: { x: { stacked: true }, y: { stacked: true, max: 100, ticks: { callback: (v) => `${v}%` } } },
    interaction: { mode: 'index', intersect: false },
    plugins: { tooltip: { callbacks: {
      label: (x) => (x.datasetIndex === 1 ? null : x.datasetIndex === 2 ? `Brecha a cerrar: ${pts(x.parsed.y / 100)} → llega a ${pp(vistos[x.dataIndex].pctMeta)}` : `${x.dataset.label}: ${fmt(x.parsed.y, 1)}%`),
      afterBody: (it) => { const g = vistos[it[0].dataIndex]; return [`Venta ${fmt(g.u)} u. · brecha ${fmt(g.brechaU)} u. de venta · ${fmt(g.skusMeta)} SKU a ingresar`]; } } } } };
  // rótulo de la brecha sobre cada barra «con el plan» (solo si es visible)
  const rotuloBrecha = {
    id: 'rotuloBrecha',
    afterDatasetsDraw(chart) {
      const meta = chart.getDatasetMeta(2);
      if (!meta || meta.hidden) return;
      const { ctx } = chart;
      ctx.save();
      ctx.font = `600 11px ${css('--body') || 'sans-serif'}`;
      ctx.fillStyle = css('--ink');
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      meta.data.forEach((bar, i) => {
        const g = vistos[i];
        const d = g.pctMeta - g.pctHoy;
        if (d < 0.003) return;
        ctx.fillText(`+${fmt(d * 100, 1)} pts`, bar.x, bar.y - 3);
      });
      ctx.restore();
    },
  };
  // stock en el OSR por categoría: hoy y cómo debe quedar
  const gStock = {
    labels: vistosStock.map((g) => nomGrupo(g.k, ag)),
    datasets: [
      { label: 'Stock hoy', data: vistosStock.map((g) => Math.round(g.stockHoy)), backgroundColor: COL_HOY, borderRadius: 3, borderSkipped: false, maxBarThickness: 26 },
      { label: 'Como debe quedar', data: vistosStock.map((g) => Math.round(g.stockMeta)), backgroundColor: COL_PLAN, borderRadius: 3, borderSkipped: false, maxBarThickness: 26 },
    ],
  };
  const optStock = { plugins: { tooltip: { callbacks: { afterBody: (it) => { const g = vistosStock[it[0].dataIndex]; return [`Sale por recall ${fmt(g.recall)} u. · entra ${fmt(g.ingreso)} u.`]; } } } } };
  // total por día: participación contra la meta y stock de cada foto
  const gDia = {
    labels: r.fechasVenta.map(dm),
    datasets: [
      { type: 'line', label: `Participación ${obj} del día`, data: r.partTot.map((v) => (v === null ? null : v * 100)), borderColor: css('--teal'), backgroundColor: css('--teal'), borderWidth: 2.5, pointRadius: 2, tension: 0.2, spanGaps: true },
      { type: 'line', label: `Meta ${fmt(T * 100, 0)}%`, data: r.fechasVenta.map(() => T * 100), borderColor: css('--red'), backgroundColor: css('--red'), borderDash: [6, 4], borderWidth: 2, pointRadius: 0, pointHoverRadius: 0 },
    ],
  };
  const optDia = { interaction: { mode: 'index', intersect: false }, scales: { x: { ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 12 } }, y: { beginAtZero: false, suggestedMin: 50, suggestedMax: 100, ticks: { callback: (v) => `${v}%` } } },
    plugins: { tooltip: { callbacks: { title: (it) => fFecha(r.fechasVenta[it[0].dataIndex]), label: (x) => (x.parsed.y === null ? null : `${x.dataset.label}: ${fmt(x.parsed.y, 1)}%`) } } } };
  const cumpleCls = (g) => (g.cumple === null ? '' : g.cumple >= 0.98 ? 'good' : g.cumple >= 0.9 ? 'warn' : 'bad');

  return (
    <>
      {top}
      <div className="sec">
        <p className="note" style={{ marginTop: -4 }}>Por cada categoría: cuánta venta se pickea hoy desde el {obj} y cuánto stock tiene, cómo deben quedar con el plan para llegar al {fmt(T * 100, 0)}% (los SKU mínimos en el orden de «Camino al 85 %» y el recall de lo que sobra sobre {fmt(r.conf.cob)} días de cobertura) y la brecha. El seguimiento diario usa la participación de cada día del picking por CD y el stock de cada foto de KiSoft.</p>
        <div className="row" style={{ alignItems: 'flex-end', gap: 14, flexWrap: 'wrap' }}>
          <div><div className="lbl">Ver por</div>
            <div className="chips">{AGRUPAR.map(([k, t]) => <button key={k} className="chip" aria-pressed={c.agrupar === k} onClick={() => setC({ ...c, agrupar: k })}>{t}</button>)}</div></div>
          <div><div className="lbl">Tipo de picking</div>
            <div className="chips">{TIPOS.map(([k, t]) => <button key={k} className="chip" aria-pressed={f.tipo === k} onClick={() => set('tipo')(k)}>{t}</button>)}</div></div>
          <div><div className="lbl">CD que entran en el total</div>
            <div className="chips">{(r.cds || []).map((cd) => <button key={cd} className="chip" aria-pressed={!f.excluir.includes(cd)} onClick={() => altCd(cd)}>{cd}</button>)}</div></div>
          <div><label className="lbl" htmlFor="ct-meta">Meta {obj} %</label><input id="ct-meta" type="number" className="w90" min="1" max="100" value={f.target} onChange={(e) => set('target')(e.target.value)} /></div>
          <div><label className="lbl" htmlFor="ct-cob">Días de cobertura</label><input id="ct-cob" type="number" className="w90" min="1" max="90" value={f.cob} onChange={(e) => set('cob')(e.target.value)} /></div>
          <div><div className="lbl">Recall</div>
            <div className="chips"><button className="chip" aria-pressed={f.conRecall} onClick={() => set('conRecall')(true)}>Con recall</button><button className="chip" aria-pressed={!f.conRecall} onClick={() => set('conRecall')(false)}>Sin recall</button></div></div>
          <div><label className="lbl" htmlFor="ct-ini">Seguimiento desde</label><input id="ct-ini" type="date" value={c.inicio || r.inicio} onChange={(e) => setC({ ...c, inicio: e.target.value })} /></div>
          {cargando && <span className="note">Calculando…</span>}
        </div>
        <p className="note" style={{ margin: '8px 0 0' }}>El orden de ingreso, la capacidad diaria y los filtros de clases, deptos y evento se eligen en «Camino al 85 %» y se aplican aquí.</p>
      </div>

      <div className="grid-kpi kpi-fila">
        <div className={'kpi ' + (tot.pctHoy >= T ? 'good' : 'warn')}><div className="k">Participación {obj} hoy</div><div className="v">{pp(tot.pctHoy)}</div><div className="n">{fmt(tot.uObj)} de {fmt(tot.u)} u. en {fmt(r.dias)} días</div></div>
        <div className="kpi"><div className="k">Con el plan</div><div className="v">{pp(tot.pctMeta)}</div><div className="n">meta {fmt(T * 100, 0)}% · {pts(tot.pctMeta - tot.pctHoy)}</div></div>
        <div className={'kpi ' + (r.brecha.u > 0 ? 'bad' : 'good')}><div className="k">Brecha</div><div className="v">{fmt(r.brecha.u)}</div><div className="n">u. de venta · {fmt(r.brecha.uDia)} u./día</div></div>
        <div className={'kpi ' + (pct7 === null ? '' : pct7 >= T ? 'good' : 'warn')}><div className="k">Últimos 7 días</div><div className="v">{pp(pct7)}</div><div className="n">participación promedio por día</div></div>
        <div className="kpi"><div className="k">Stock {obj} hoy → plan</div><div className="v">{fmt(tot.stockHoy)}</div><div className="n">→ {fmt(tot.stockMeta)} u. (sale {fmt(tot.recall)}, entra {fmt(tot.ingreso)})</div></div>
        <div className={'kpi ' + (r.sim.diaMeta === null ? 'bad' : '')}><div className="k">Días a la meta</div><div className="v">{r.sim.diaMeta === null ? '—' : fmt(r.sim.diaMeta)}</div><div className="n">{r.sim.fechaMeta ? `${fFecha(r.sim.fechaMeta)} · a ${fmt(r.conf.capDia)} u./día` : 'no se llega con el plan'}</div></div>
      </div>

      <div className="viz-row" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)' }}>
        <div className="sec">
          <h2 style={{ marginTop: 0 }}>Participación por {r.nomAgrupar.toLowerCase()}: hoy y con el plan</h2>
          <p className="note" style={{ marginTop: -4 }}>% de la venta de cada categoría que se pickea desde el {obj}.{ag === 'depto' && conVenta.length > 12 ? ` Los 12 deptos con más venta de ${fmt(conVenta.length)}.` : ''}</p>
          <Grafico datos={gPart} opciones={optPart} alto={280} plugins={[rotuloBrecha]} label="Participación del OSR por categoría hoy y con el plan, con la brecha a cerrar" />
        </div>
        <div className="sec">
          <h2 style={{ marginTop: 0 }}>Stock en el {obj} por {r.nomAgrupar.toLowerCase()}</h2>
          <p className="note" style={{ marginTop: -4 }}>Hoy ({r.fuenteStock}{r.ultFoto ? `, foto del ${fFecha(r.ultFoto)}` : ''}) y cómo debe quedar: hoy − recall + ingreso para la meta.</p>
          <Grafico datos={gStock} opciones={optStock} alto={260} label="Stock en el OSR por categoría hoy y cómo debe quedar" />
        </div>
      </div>

      <div className="sec">
        <h2 style={{ marginTop: 0 }}>Brecha y cumplimiento por {r.nomAgrupar.toLowerCase()}</h2>
        <p className="note" style={{ marginTop: -4 }}>Cumplimiento = participación de los últimos 7 días / meta de la categoría. Avance del stock = cuánto se movió desde la primera foto del seguimiento ({r.fechasStock[0] ? fFecha(r.fechasStock[0]) : '—'}) hacia como debe quedar.</p>
        <div className="tbl" style={{ maxHeight: 460 }}>
          <table>
            <thead>
              <tr><th /><th colSpan={6} className="grp">Participación en el picking</th><th colSpan={6} className="grp">Stock en el {obj} (u.)</th></tr>
              <tr><th>{r.nomAgrupar}</th><th className="num">Venta</th><th className="num">% hoy</th><th className="num">% con el plan</th><th className="num">Brecha (u. venta)</th><th className="num">Últ. 7 días</th><th className="num">Cumplimiento</th>
                <th className="num">Hoy</th><th className="num">Sale (recall)</th><th className="num">Entra</th><th className="num">Debe quedar</th><th className="num">Brecha</th><th className="num">Avance</th></tr>
            </thead>
            <tbody>{G.map((g) => (
              <tr key={g.k}>
                <td><span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, background: relleno(g.k), marginRight: 6 }} /><b>{nomGrupo(g.k, ag)}</b><div className="note" style={{ margin: 0 }}>{fmt(g.skus)} SKU «Y» · {fmt(g.skusMeta)} a ingresar</div></td>
                <td className="num">{fmt(g.u)}</td><td className="num">{pp(g.pctHoy)}</td><td className="num"><b>{pp(g.pctMeta)}</b></td>
                <td className="num" style={{ color: g.brechaU ? 'var(--bad)' : undefined }}>{fmt(g.brechaU)}<div className="note" style={{ margin: 0 }}>{pts(g.brechaPts)}</div></td>
                <td className="num">{pp(g.pct7)}</td>
                <td className="num"><span className={'pill ' + (cumpleCls(g) === 'good' ? 'm-0' : cumpleCls(g) === 'warn' ? 'm-3' : cumpleCls(g) === 'bad' ? 'm-4' : '')}>{g.cumple === null ? '—' : `${fmt(g.cumple * 100, 0)}%`}</span></td>
                <td className="num">{fmt(g.stockHoy)}</td><td className="num">{fmt(g.recall)}</td><td className="num">{fmt(g.ingreso)}</td><td className="num"><b>{fmt(g.stockMeta)}</b></td>
                <td className="num">{g.brechaStock > 0 ? '+' : ''}{fmt(g.brechaStock)}</td>
                <td className="num">{g.avanceStock === null ? '—' : `${fmt(Math.max(-999, Math.min(999, g.avanceStock * 100)), 0)}%`}</td>
              </tr>
            ))}
              <tr style={{ fontWeight: 700, borderTop: '2px solid var(--line)' }}>
                <td>Total</td><td className="num">{fmt(tot.u)}</td><td className="num">{pp(tot.pctHoy)}</td><td className="num">{pp(tot.pctMeta)}</td><td className="num">{fmt(tot.gana)}</td><td className="num">{pp(pct7)}</td><td />
                <td className="num">{fmt(tot.stockHoy)}</td><td className="num">{fmt(tot.recall)}</td><td className="num">{fmt(tot.ingreso)}</td><td className="num">{fmt(tot.stockMeta)}</td><td className="num">{fmt(tot.stockMeta - tot.stockHoy)}</td><td />
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div className="sec">
        <h2 style={{ marginTop: 0 }}>Cumplimiento diario total</h2>
        <p className="note" style={{ marginTop: -4 }}>Participación del {obj} en el picking de cada día, desde el {fFecha(r.inicio)}, contra la meta.</p>
        <Grafico datos={gDia} opciones={optDia} alto={240} label="Participación del OSR por día contra la meta" />
      </div>

      <div className="sec">
        <h2 style={{ marginTop: 0 }}>Seguimiento diario por {r.nomAgrupar.toLowerCase()}</h2>
        <p className="note" style={{ marginTop: -4 }}>Arriba, participación de cada día contra la meta de la categoría (línea punteada). Abajo, stock en el {obj} de cada foto de KiSoft contra cómo debe quedar.{ag === 'depto' && conVenta.length > 12 ? ' Los 12 deptos con más venta.' : ''}</p>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: 12 }}>
          {vistos.filter((g) => g.u > 0).map((g) => (
            <div key={g.k} className="card">
              <div className="row spread" style={{ alignItems: 'baseline' }}>
                <b><span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, background: relleno(g.k), marginRight: 6 }} />{nomGrupo(g.k, ag)}</b>
                <span className="note" style={{ margin: 0 }}>{pp(g.pctHoy)} → meta {pp(g.pctMeta)}</span>
              </div>
              <MiniParticipacion r={r} g={g} />
              <MiniStock r={r} g={g} />
              <p className="note" style={{ margin: '4px 0 0' }}>Últ. 7 días {pp(g.pct7)} · stock {fmt(g.stockHoy)} → {fmt(g.stockMeta)} u.</p>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
