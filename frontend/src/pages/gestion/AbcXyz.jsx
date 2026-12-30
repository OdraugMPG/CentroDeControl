import React, { useEffect, useState } from 'react';
import { api, qs, fmt, fFecha, hora } from './api.js';
import { IrACarga, toast, useCarga } from './ui.jsx';
import Grafico from '../../components/Grafico.jsx';
import { css } from '../../lib/fmt.js';
import { useRecordado } from '../../lib/recordar.js';

// ---------- Venta por día del SKU buscado (picking por CD del mismo período que la clasificación) ----------
// color fijo por CD (sigue al CD, no al orden)
const COLOR_CD = { CD1: '--blue', CD2: '--violet', OSR: '--green', RCI: '--yellow', 'SHELVING 3': '--teal' };
const colorCd = (cd) => COLOR_CD[cd] || '--slate';
const diaMes = (f) => `${f.slice(8, 10)}-${f.slice(5, 7)}`;
const pcS = (x) => `${x > 0 ? '+' : ''}${fmt(x * 100, 0)}%`;

/** Dashboard de la venta diaria de un SKU: indicadores, barras por día apiladas por CD con promedio móvil de 7 días,
 *  promedio por día de la semana, participación por CD y una lectura en texto. */
function VentaDiaria({ sku, tipo, cdSel }) {
  const [v, err] = useCarga(() => api.get('/api/abcxyz/venta-dia' + qs({ sku, tipo })), [sku, tipo]);
  if (err) return <div className="sec"><h2>Venta por día</h2><p className="note">{err}</p></div>;
  if (!v) return <div className="sec"><h2>Venta por día</h2><p className="note">Cargando la venta por día…</p></div>;
  if (v.sinPicking) return <div className="sec"><h2>Venta por día</h2><p className="note">No hay picking por CD cargado para el período de la Base. <IrACarga id="venta" etiqueta="Cargar picking (en Datos)" /></p></div>;
  const t = v.tot;
  if (!t.u) return <div className="sec"><h2>Venta por día · SKU <span className="mono">{v.sku}</span></h2><p className="note">Sin picking del {fFecha(v.desde)} al {fFecha(v.hasta)}{v.tipo ? ` (${v.tipo.toLowerCase()})` : ''}: el SKU no vendió en el período de la clasificación.</p></div>;
  const cds = v.cds.map((c) => c.cd);
  const datos = {
    labels: v.serie.map((x) => diaMes(x.f)),
    datasets: [
      { type: 'line', label: 'Promedio móvil 7 días', data: v.serie.map((x) => Math.round(x.mm7 * 10) / 10), borderColor: css('--ink'), backgroundColor: css('--ink'), borderWidth: 2, pointRadius: 0, tension: 0.3, order: 0 },
      ...cds.map((cd) => ({ label: cd, data: v.serie.map((x) => x.porCd[cd] || 0), backgroundColor: css(colorCd(cd)), borderRadius: 3, borderSkipped: false, maxBarThickness: 22, order: 1, stack: 'u' })),
    ],
  };
  const opciones = {
    interaction: { mode: 'index', intersect: false },
    scales: { x: { stacked: true, ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 16 } }, y: { stacked: true } },
    plugins: { tooltip: { callbacks: {
      title: (it) => { const x = v.serie[it[0].dataIndex]; return `${fFecha(x.f)} · ${['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'][new Date(x.f + 'T12:00:00').getDay()]}`; },
      footer: (it) => { const x = v.serie[it[0].dataIndex]; return `Total ${fmt(x.u)} u. · ${fmt(x.l)} líneas · ${fmt(x.pedidos)} pedidos${x.pico ? ' · pico (sobre promedio + 2 desv.)' : ''}`; },
    } } },
  };
  const dow = v.porDow;
  const maxDow = dow.reduce((m, x) => (x.prom > m.prom ? x : m), dow[0]);
  const datosDow = { labels: dow.map((x) => x.dia), datasets: [{ label: 'Promedio por día', data: dow.map((x) => Math.round(x.prom * 10) / 10), backgroundColor: dow.map((x) => css(x.i === maxDow.i ? '--blue' : '--slate')), borderRadius: 4, borderSkipped: false, maxBarThickness: 34 }] };
  const estab = t.cv === null ? '—' : t.cv <= 0.5 ? 'Estable' : t.cv <= 1 ? 'Variable' : 'Errática';
  const pDias = v.dias ? t.diasVenta / v.dias : 0;
  const lectura = [
    `Vendió ${fmt(t.u)} u. en ${fmt(t.diasVenta)} de ${fmt(v.dias)} días (${fmt(pDias * 100, 0)}%), ${fmt(t.prom, 1)} u. por día en promedio.`,
    v.cds[0] && `${v.cds[0].pct >= 0.95 ? 'Sale casi todo de' : 'Sale sobre todo de'} ${v.cds[0].cd} (${fmt(v.cds[0].pct * 100, 0)}%).`,
    maxDow.prom > 0 && `El día que más vende es el ${maxDow.dia.toLowerCase()} (${fmt(maxDow.prom, 1)} u. en promedio).`,
    t.var7 !== null && `Últimos 7 días: ${fmt(t.ult7)} u., ${pcS(t.var7)} frente a los 7 anteriores.`,
    `Venta diaria ${estab.toLowerCase()} (CV ${t.cv === null ? '—' : fmt(t.cv, 2)})${t.picos ? `, con ${fmt(t.picos)} día${t.picos > 1 ? 's' : ''} de pico` : ''}.`,
  ].filter(Boolean).join(' ');
  return (
    <div className="sec">
      <div className="row spread" style={{ marginBottom: 4 }}>
        <h2 style={{ margin: 0 }}>Venta por día · SKU <span className="mono">{v.sku}</span>{v.desc ? ` · ${v.desc}` : ''}</h2>
      </div>
      <p className="note" style={{ marginTop: 0 }}>Picking por CD del {fFecha(v.desde)} al {fFecha(v.hasta)} ({fmt(v.dias)} días con archivo{v.tipo ? `, solo ${v.tipo.toLowerCase()}` : ''}; sin VE): el mismo período que usa la clasificación. Los días sin picking del SKU cuentan como 0.</p>
      <div className="grid-kpi kpi-fila">
        <div className="kpi"><div className="k">Unidades</div><div className="v">{fmt(t.u)}</div><div className="n">{fmt(t.l)} líneas · {fmt(t.pedidos)} pedidos</div></div>
        <div className="kpi"><div className="k">Promedio diario</div><div className="v">{fmt(t.prom, 1)}</div><div className="n">desv. {fmt(t.sd, 1)} u.</div></div>
        <div className="kpi"><div className="k">Días con venta</div><div className="v">{fmt(t.diasVenta)} / {fmt(v.dias)}</div><div className="n">{fmt(pDias * 100, 0)}% de los días</div></div>
        <div className="kpi"><div className="k">Día máximo</div><div className="v">{t.max ? fmt(t.max.u) : '—'}</div><div className="n">{t.max ? fFecha(t.max.f) : ''}{t.picos ? ` · ${fmt(t.picos)} picos` : ''}</div></div>
        <div className={'kpi ' + (t.var7 === null ? '' : t.var7 >= 0.1 ? 'good' : t.var7 <= -0.1 ? 'warn' : '')}><div className="k">Últimos 7 días</div><div className="v">{fmt(t.ult7)}</div><div className="n">{t.var7 === null ? 'sin 7 días anteriores' : `${pcS(t.var7)} vs 7 anteriores (${fmt(t.prev7)})`}</div></div>
        <div className="kpi"><div className="k">Variabilidad diaria</div><div className="v">{estab}</div><div className="n">CV {t.cv === null ? '—' : fmt(t.cv, 2)} (desv. / promedio)</div></div>
      </div>
      <p style={{ margin: '0 0 10px', fontSize: 14 }}>{lectura}</p>
      <Grafico datos={datos} opciones={opciones} alto={300} label={`Unidades vendidas por día del SKU ${v.sku}, por CD, con promedio móvil de 7 días`} />
      <div className="viz-row" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', marginTop: 14 }}>
        <div>
          <h3 style={{ margin: '0 0 6px', fontSize: 14 }}>Promedio por día de la semana</h3>
          <Grafico datos={datosDow} alto={210} leyenda={false} label="Unidades promedio por día de la semana" />
        </div>
        <div>
          <h3 style={{ margin: '0 0 6px', fontSize: 14 }}>Por CD</h3>
          <table>
            <thead><tr><th>CD</th><th className="num">Unidades</th><th className="num">% venta</th><th className="num">Días con venta</th><th className="num">Líneas</th></tr></thead>
            <tbody>{v.cds.map((c) => (
              <tr key={c.cd} aria-selected={c.cd === cdSel}>
                <td><span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, background: `var(${colorCd(c.cd)})`, marginRight: 6 }} /><b>{c.cd}</b></td>
                <td className="num">{fmt(c.u)}</td><td className="num">{fmt(c.pct * 100, 1)}%</td><td className="num">{fmt(c.diasVenta)}</td><td className="num">{fmt(c.l)}</td></tr>
            ))}</tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

const TODOS = 'TODOS';
const ABC = { A: 'Alto', B: 'Medio', C: 'Bajo' };
const CLASES = ['AX', 'AY', 'AZ', 'BX', 'BY', 'BZ', 'CX', 'CY', 'CZ'];
// Interpretación de cada celda según cómo se calculó XYZ: [significado, comportamiento esperado]
const LECTURA = {
  // Lectura por cobertura del stock: [significado, acción, nombre corto]. Un SKU sin venta no puede ser A ni B (su demanda es 0 y cae en C):
  // AZ y BZ no aplican con este método. «Y» es rotación bajo el umbral configurado, es decir cobertura alta.
  rotacion: {
    eje: 'Cobertura del stock (ventas / stock)', X: 'Stock ajustado', Y: 'Stock alto', Z: 'Sin venta',
    AX: ['Vende mucho y el stock gira rápido', 'Asegurar disponibilidad y ubicarlo cerca del despacho', 'Estrella'],
    AY: ['Vende mucho, pero con alta cobertura de stock', 'Revisar la cobertura y ajustar las compras', 'Importante con cobertura alta'],
    AZ: ['No aplica: un SKU sin venta no puede ser A', 'Sin SKU posibles con este método', 'No aplica'],
    BX: ['Venta media con el stock justo', 'Mantener', 'Regular eficiente'],
    BY: ['Venta media con alta cobertura de stock', 'Revisar los parámetros de reposición', 'Regular con cobertura alta'],
    BZ: ['No aplica: un SKU sin venta no puede ser B', 'Sin SKU posibles con este método', 'No aplica'],
    CX: ['Vende poco y tiene poco stock', 'Bajo impacto: evaluar si conviene mantenerlo', 'Marginal ajustado'],
    CY: ['Vende poco y tiene stock de más', 'Consolidar, liquidar o dejar de comprar', 'Marginal con cobertura alta'],
    CZ: ['Tiene stock y no vende nada', 'Slow moving: liquidar, devolver o dar de baja', 'Stock inmóvil'],
  },
  historia: {
    eje: 'Variabilidad de la demanda', X: 'Estable', Y: 'Media', Z: 'Alta',
    AX: ['Alta demanda y estable', 'Alto volumen, predecible'],
    AY: ['Alta demanda y variable', 'Alto volumen, con variaciones'],
    AZ: ['Alta demanda y muy variable', 'Alto volumen, impredecible'],
    BX: ['Demanda media y estable', 'Volumen medio, predecible'],
    BY: ['Demanda media y variable', 'Volumen medio, con variaciones'],
    BZ: ['Demanda media y muy variable', 'Volumen medio, impredecible'],
    CX: ['Baja demanda y estable', 'Bajo volumen, predecible'],
    CY: ['Baja demanda y variable', 'Bajo volumen, con variaciones'],
    CZ: ['Baja demanda y muy variable', 'Bajo volumen, impredecible'],
  },
};
// Degradado diagonal: AX en verde, CZ en rojo (como la matriz del libro).
const tono = (m) => (m[1] === '-' ? 'm-n' : 'm-' + ('ABC'.indexOf(m[0]) + 'XYZ'.indexOf(m[1])));
const pc = (x, d = 1) => (Number.isFinite(x) ? fmt(x * 100, d) + '%' : '—');
const div = (a, b) => (b > 0 ? a / b : 0);

/** Tooltip flotante dentro de un contenedor con position: relative. */
function Tip({ t }) {
  if (!t) return null;
  return (
    <div className="viz-tip" style={{ left: t.x, top: t.y }} role="status">
      {t.filas.map(([v, l], i) => <div key={i}><b>{v}</b> <span>{l}</span></div>)}
    </div>
  );
}

/** Curva de Pareto: % de SKU (ordenados por venta) contra % de venta acumulada, con las zonas A, B y C. */
function Pareto({ puntos, abc, total, u }) {
  const [t, setT] = useState(null);
  const W = 560, H = 270, m = { l: 44, r: 22, t: 26, b: 34 };
  const iw = W - m.l - m.r, ih = H - m.t - m.b;
  const X = (v) => m.l + v * iw, Y = (v) => m.t + (1 - v) * ih;
  if (!puntos.length) return <p className="muted">Sin ventas para dibujar la curva.</p>;
  const fA = div(abc.A.skus, total.skus), fB = div(abc.B.skus, total.skus);
  const zonas = [['A', 0, fA, 'm-0', `0–${u.a}%`], ['B', fA, fA + fB, 'm-2', `${u.a}–${u.b}%`], ['C', fA + fB, 1, 'm-4', `> ${u.b}%`]];
  const d = puntos.map(([x, y], i) => `${i ? 'L' : 'M'}${X(x).toFixed(1)},${Y(y).toFixed(1)}`).join('');
  const mover = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    const fx = Math.min(1, Math.max(0, ((e.clientX - r.left) * (W / r.width) - m.l) / iw));
    const p = puntos.reduce((a, b) => (Math.abs(b[0] - fx) < Math.abs(a[0] - fx) ? b : a));
    setT({ p, x: (X(p[0]) / W) * r.width, y: (Y(p[1]) / H) * r.height, filas: [[pc(p[1]), 'de la venta acumulada'], [pc(p[0]), `de los SKU (${fmt(p[0] * total.skus)})`]] });
  };
  return (
    <div className="viz">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Curva de Pareto: el ${pc(fA)} de los SKU genera el ${pc(div(abc.A.metrica, total.metrica))} de la venta`}
        onPointerMove={mover} onPointerLeave={() => setT(null)}>
        {zonas.map(([k, a, b, cl, txt]) => b > a && (
          <g key={k}>
            <rect className={'zona ' + cl} x={X(a)} y={m.t} width={Math.max(0, X(b) - X(a))} height={ih} />
            {X(b) - X(a) > 12 && <text className="zona-t" x={(X(a) + X(b)) / 2} y={m.t - 8} textAnchor="middle"><tspan fontWeight="700">{k}</tspan> {X(b) - X(a) > 90 ? txt : ''}</text>}
          </g>
        ))}
        {[0, 0.2, 0.4, 0.6, 0.8, 1].map((v) => (
          <g key={v}>
            <line className="grid" x1={m.l} x2={W - m.r} y1={Y(v)} y2={Y(v)} />
            <text className="eje" x={m.l - 6} y={Y(v) + 4} textAnchor="end">{v * 100}%</text>
            <text className="eje" x={X(v)} y={H - m.b + 16} textAnchor="middle">{v * 100}%</text>
          </g>
        ))}
        <text className="eje" x={m.l + iw / 2} y={H - 4} textAnchor="middle">% de SKU (ordenados por venta)</text>
        <path d={d} fill="none" className="serie-1" strokeWidth="2" strokeLinejoin="round" />
        {t && <><line className="cruz" x1={X(t.p[0])} x2={X(t.p[0])} y1={m.t} y2={m.t + ih} /><circle className="serie-1-f punto" cx={X(t.p[0])} cy={Y(t.p[1])} r="4" /></>}
      </svg>
      <Tip t={t} />
    </div>
  );
}

/** Barras agrupadas por clase ABC: % de SKU, % de unidades almacenadas y % de venta. */
function BarrasClase({ abc, total, criterio }) {
  const [t, setT] = useState(null);
  const series = [['% SKU', 'skus', 'serie-1-f'], ['% unidades', 'stock', 'serie-2-f'], [criterio === 'valor' ? '% venta ($)' : '% venta', 'metrica', 'serie-3-f']];
  const W = 380, H = 270, m = { l: 12, r: 12, t: 22, b: 40 };
  const ih = H - m.t - m.b, gw = (W - m.l - m.r) / 3, bw = 26, gap = 2;
  const max = Math.max(0.0001, ...['A', 'B', 'C'].flatMap((k) => series.map(([, c]) => div(abc[k][c], total[c]))));
  return (
    <div className="viz">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Representación por clase ABC" onPointerLeave={() => setT(null)}>
        <line className="grid" x1={m.l} x2={W - m.r} y1={m.t + ih} y2={m.t + ih} />
        {['A', 'B', 'C'].map((k, i) => {
          const x0 = m.l + i * gw + (gw - (bw * 3 + gap * 2)) / 2;
          return (
            <g key={k}>
              {series.map(([nom, c, cl], j) => {
                const v = div(abc[k][c], total[c]), h = (v / max) * ih, x = x0 + j * (bw + gap), y = m.t + ih - h;
                return (
                  <g key={c} onPointerMove={(e) => { const r = e.currentTarget.ownerSVGElement.getBoundingClientRect(); setT({ x: ((x + bw / 2) / W) * r.width, y: (y / H) * r.height, filas: [[pc(v), `${nom} · clase ${k}`]] }); }}>
                    <rect x={x - 3} y={m.t} width={bw + 6} height={ih} fill="transparent" />
                    <path className={cl} d={`M${x},${m.t + ih}V${y + Math.min(4, h)}q0,-${Math.min(4, h)} ${Math.min(4, h)},-${Math.min(4, h)}h${bw - 2 * Math.min(4, h)}q${Math.min(4, h)},0 ${Math.min(4, h)},${Math.min(4, h)}V${m.t + ih}Z`} />
                    <text className="val" x={x + bw / 2} y={y - 5} textAnchor="middle">{fmt(v * 100, 0)}%</text>
                  </g>
                );
              })}
              <text className="eje-k" x={x0 + (bw * 3 + gap * 2) / 2} y={H - m.b + 18} textAnchor="middle">{k}</text>
            </g>
          );
        })}
      </svg>
      <div className="legend">{series.map(([nom, , cl]) => <span key={nom} className={'lg ' + cl}>{nom}</span>)}</div>
      <Tip t={t} />
    </div>
  );
}

/** Matriz 3x3 con ejes ABC (columnas) y XYZ (filas), como la del libro. */
function Matriz({ celdas, total, lectura, celda, setCelda, metodo }) {
  const sinHist = ['A-', 'B-', 'C-'].some((k) => celdas[k].skus);
  return (
    <div className="mtx-wrap">
      <div className="mtx-eje-y">{lectura.eje} (XYZ)</div>
      <div>
        <div className="mtx" style={{ gridTemplateColumns: '84px repeat(3, minmax(0, 1fr))' }}>
          {['X', 'Y', 'Z', ...(sinHist ? ['-'] : [])].map((z) => (
            <React.Fragment key={z}>
              <div className="mtx-h"><b>{z === '-' ? '—' : z}</b><small>{z === '-' ? 'Sin historia' : lectura[z]}</small></div>
              {['A', 'B', 'C'].map((a) => {
                const k = a + z, c = celdas[k];
                // con el método de rotación AZ y BZ no pueden tener SKU: se muestran en gris, sin acción
                const na = metodo === 'rotacion' && (k === 'AZ' || k === 'BZ') && !c.skus;
                if (na) return <div key={k} className="mtx-c" title={lectura[k][0]} style={{ background: 'var(--line, #e5e7eb)', opacity: 0.55, cursor: 'default' }}><b style={{ color: 'var(--muted)' }}>{k}</b><span>No aplica</span><small>Sin venta no puede ser {a}</small></div>;
                return (
                  <button key={k} className={'mtx-c ' + tono(k)} aria-pressed={celda === k} title={lectura[k] ? `${lectura[k][2] ? lectura[k][2] + ' · ' : ''}${lectura[k][0]} · ${lectura[k][1]}` : `Clase ${a} sin historia de ventas`} onClick={() => setCelda(celda === k ? '' : k)}>
                    <b>{z === '-' ? a + ' —' : k}</b>
                    {lectura[k]?.[2] && <small style={{ fontWeight: 600 }}>{lectura[k][2]}</small>}
                    <span>{fmt(c.skus)} SKU</span>
                    <small>{pc(div(c.skus, total.skus))} SKU · {pc(div(c.stock, total.stock))} unid.</small>
                    <small>{pc(div(c.metrica, total.metrica))} venta</small>
                  </button>
                );
              })}
            </React.Fragment>
          ))}
          <div />
          {['A', 'B', 'C'].map((a) => <div key={a} className="mtx-h"><b>{a}</b><small>({ABC[a]})</small></div>)}
        </div>
        <div className="mtx-eje-x">Volumen de demanda (ABC)</div>
        {metodo !== 'rotacion' && sinHist && <p className="note">La fila "—" son SKU {metodo === 'semanal' ? 'sin picking en el período' : 'que no están en el archivo de ventas mensuales'}.</p>}
      </div>
    </div>
  );
}

/** Clase ABC-XYZ por CD (vista consolidada): composición de cada CD y dónde se almacena cada clase. */
function PorCd({ porCd, cds }) {
  const [modo, setModo] = useRecordado('abcxyz:porCd:modo', 'comp');
  const tot = (cd) => CLASES.reduce((s, k) => s + (porCd[cd]?.[k]?.stock || 0), 0);
  const totClase = (k) => cds.reduce((s, cd) => s + (porCd[cd]?.[k]?.stock || 0), 0);
  const totGeneral = cds.reduce((s, cd) => s + tot(cd), 0);
  const val = (cd, k) => {
    const c = porCd[cd]?.[k] || { skus: 0, stock: 0 };
    if (modo === 'comp') return pc(div(c.stock, tot(cd)));
    if (modo === 'donde') return pc(div(c.stock, totClase(k)));
    return <>{fmt(c.skus)} <span className="muted">/ {fmt(c.stock)}</span></>;
  };
  // intensidad de la celda (escala de un solo tono, como el formato condicional del libro)
  const fondo = (cd, k) => {
    if (modo === 'abs') return undefined;
    const c = porCd[cd]?.[k]?.stock || 0;
    const v = modo === 'comp' ? div(c, tot(cd)) : div(c, totClase(k));
    return { background: `color-mix(in srgb, var(--accent) ${Math.round(v * 55)}%, transparent)` };
  };
  return (
    <div className="sec">
      <div className="row spread" style={{ marginBottom: 10 }}>
        <h2 style={{ margin: 0 }}>Clases ABC-XYZ por CD</h2>
        <div className="chips">
          <button className="chip" aria-pressed={modo === 'comp'} onClick={() => setModo('comp')}>% de las unidades del CD</button>
          <button className="chip" aria-pressed={modo === 'donde'} onClick={() => setModo('donde')}>Dónde se almacena cada clase</button>
          <button className="chip" aria-pressed={modo === 'abs'} onClick={() => setModo('abs')}>SKU / unidades</button>
        </div>
      </div>
      <div className="tbl">
        <table>
          <thead><tr><th>Clase</th>{cds.map((cd) => <th key={cd} className="num">{cd}</th>)}{modo !== 'comp' && <th className="num">Unidades de la clase</th>}</tr></thead>
          <tbody>
            {CLASES.map((k) => (
              <tr key={k}><td><span className={'pill ' + tono(k)}>{k}</span></td>
                {cds.map((cd) => <td key={cd} className="num" style={fondo(cd, k)}>{val(cd, k)}</td>)}
                {modo !== 'comp' && <td className="num">{fmt(totClase(k))}</td>}</tr>
            ))}
            <tr className="tot"><td>Total</td>{cds.map((cd) => <td key={cd} className="num">{modo === 'abs' ? fmt(tot(cd)) : modo === 'comp' ? '100%' : pc(div(tot(cd), totGeneral))}</td>)}{modo !== 'comp' && <td className="num">{fmt(totGeneral)}</td>}</tr>
          </tbody>
        </table>
      </div>
      <p className="note">
        {modo === 'comp' && 'Cada columna suma 100%: qué parte de las unidades almacenadas en el CD es de cada clase.'}
        {modo === 'donde' && 'Cada fila suma 100%: en qué CD están las unidades de cada clase. La fila Total es la participación de cada CD en el almacenamiento.'}
        {modo === 'abs' && 'SKU con stock en el CD / unidades almacenadas. Un SKU almacenado en varios CD cuenta en cada uno.'}
      </p>
    </div>
  );
}

/** Resumen por departamento: tamaño, venta y mezcla de clases de cada depto del ámbito. Un clic en la fila filtra la vista. */
function PorDepto({ deptos, depto, setDepto, ambito, criterio }) {
  const [modo, setModo] = useRecordado('abcxyz:porDepto:modo', 'abc');
  const T = deptos.reduce((t, x) => ({ skus: t.skus + x.skus, stock: t.stock + x.stock, metrica: t.metrica + x.metrica, ventas: t.ventas + x.ventas, sinVenta: t.sinVenta + x.sinVenta }),
    { skus: 0, stock: 0, metrica: 0, ventas: 0, sinVenta: 0 });
  const totAbc = (k, c) => deptos.reduce((t, x) => t + (x.abc[k]?.[c] || 0), 0);
  const totCel = (k, c) => deptos.reduce((t, x) => t + (x.celdas[k]?.[c] || 0), 0);
  const met = (x) => (criterio === 'valor' ? '$' + fmt(x) : fmt(x));
  const rot = (x) => (x.stock > 0 ? fmt(x.ventas / x.stock, 2) : '—');
  const fondo = (v) => ({ background: `color-mix(in srgb, var(--accent) ${Math.round(v * 55)}%, transparent)` });
  const celda = (x, k) => {
    const c = x.celdas[k];
    if (!c) return <span className="muted">—</span>;
    return modo === 'mtx' ? pc(div(c.stock, x.stock)) : <>{fmt(c.skus)} <span className="muted">/ {fmt(c.stock)}</span></>;
  };
  const csv = () => {
    const filas = [['Depto', 'SKU', '% SKU', 'Unidades', '% unidades', criterio === 'valor' ? 'Venta ($)' : 'Venta 2m (u.)', '% venta', 'Rotación', 'Sin venta',
      ...['A', 'B', 'C'].flatMap((k) => [`SKU ${k}`, `Unidades ${k}`, `Venta ${k}`]), ...CLASES.flatMap((k) => [`SKU ${k}`, `Unidades ${k}`])],
    ...deptos.map((x) => [x.depto, x.skus, fmt(div(x.skus, T.skus) * 100, 1), x.stock, fmt(div(x.stock, T.stock) * 100, 1), Math.round(x.metrica), fmt(div(x.metrica, T.metrica) * 100, 1),
      x.stock > 0 ? fmt(x.ventas / x.stock, 3) : '', x.sinVenta,
      ...['A', 'B', 'C'].flatMap((k) => [x.abc[k]?.skus || 0, x.abc[k]?.stock || 0, Math.round(x.abc[k]?.metrica || 0)]), ...CLASES.flatMap((k) => [x.celdas[k]?.skus || 0, x.celdas[k]?.stock || 0])])];
    const txt = filas.map((f) => f.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(';')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\ufeff' + txt], { type: 'text/csv;charset=utf-8' }));
    a.download = `abc_xyz_por_depto_${ambito.replace(/\s+/g, '_')}.csv`;
    a.click(); URL.revokeObjectURL(a.href);
  };
  if (!deptos.length) return null;
  return (
    <div className="sec">
      <div className="row spread" style={{ marginBottom: 10 }}>
        <h2 style={{ margin: 0 }}>Resumen por departamento · {ambito}</h2>
        <div className="row" style={{ alignItems: 'center' }}>
          <div className="chips">
            <button className="chip" aria-pressed={modo === 'abc'} onClick={() => setModo('abc')}>Clases ABC</button>
            <button className="chip" aria-pressed={modo === 'mtx'} onClick={() => setModo('mtx')}>ABC-XYZ (% unidades del depto)</button>
            <button className="chip" aria-pressed={modo === 'abs'} onClick={() => setModo('abs')}>ABC-XYZ (SKU / unidades)</button>
          </div>
          <button className="btn sm" onClick={csv}>Descargar CSV</button>
        </div>
      </div>
      <div className="tbl" style={{ maxHeight: 560 }}>
        <table>
          <thead>
            {modo === 'abc' ? (
              <tr><th>Depto</th><th className="num">SKU</th><th className="num">Unidades</th><th className="num">Venta 2m</th><th className="num">Rotación</th><th className="num">Sin venta</th>
                {['A', 'B', 'C'].map((k) => <th key={k} className="num"><span className={'pill ' + tono(k + 'X')}>{k}</span> SKU · % venta</th>)}</tr>
            ) : (
              <tr><th>Depto</th><th className="num">Unidades</th>{CLASES.map((k) => <th key={k} className="num"><span className={'pill ' + tono(k)}>{k}</span></th>)}</tr>
            )}
          </thead>
          <tbody>
            {deptos.map((x) => (
              <tr key={x.depto} aria-selected={depto === x.depto} style={{ cursor: 'pointer' }} title="Clic para filtrar la vista por este depto" onClick={() => setDepto(depto === x.depto ? '' : x.depto)}>
                <td>{x.depto}</td>
                {modo === 'abc' ? <>
                  <td className="num">{fmt(x.skus)} <span className="muted">({pc(div(x.skus, T.skus), 0)})</span></td>
                  <td className="num">{fmt(x.stock)} <span className="muted">({pc(div(x.stock, T.stock), 0)})</span></td>
                  <td className="num">{met(x.metrica)} <span className="muted">({pc(div(x.metrica, T.metrica), 0)})</span></td>
                  <td className="num">{rot(x)}</td>
                  <td className="num">{fmt(x.sinVenta)} <span className="muted">({pc(div(x.sinVenta, x.skus), 0)})</span></td>
                  {['A', 'B', 'C'].map((k) => <td key={k} className="num" style={fondo(div(x.abc[k]?.metrica || 0, x.metrica))}>{fmt(x.abc[k]?.skus || 0)} <span className="muted">· {pc(div(x.abc[k]?.metrica || 0, x.metrica), 0)}</span></td>)}
                </> : <>
                  <td className="num">{fmt(x.stock)}</td>
                  {CLASES.map((k) => <td key={k} className="num" style={modo === 'mtx' ? fondo(div(x.celdas[k]?.stock || 0, x.stock)) : undefined}>{celda(x, k)}</td>)}
                </>}
              </tr>
            ))}
            <tr className="tot">
              <td>Total</td>
              {modo === 'abc' ? <>
                <td className="num">{fmt(T.skus)}</td><td className="num">{fmt(T.stock)}</td><td className="num">{met(T.metrica)}</td>
                <td className="num">{T.stock > 0 ? fmt(T.ventas / T.stock, 2) : '—'}</td><td className="num">{fmt(T.sinVenta)}</td>
                {['A', 'B', 'C'].map((k) => <td key={k} className="num">{fmt(totAbc(k, 'skus'))} · {pc(div(totAbc(k, 'metrica'), T.metrica), 0)}</td>)}
              </> : <>
                <td className="num">{fmt(T.stock)}</td>
                {CLASES.map((k) => <td key={k} className="num">{modo === 'mtx' ? pc(div(totCel(k, 'stock'), T.stock)) : <>{fmt(totCel(k, 'skus'))} <span className="muted">/ {fmt(totCel(k, 'stock'))}</span></>}</td>)}
              </>}
            </tr>
          </tbody>
        </table>
      </div>
      <p className="note">
        {modo === 'abc' && 'Entre paréntesis, la participación del depto en el ámbito. En A / B / C: SKU de la clase y % de la venta del depto que generan. Rotación = venta 2 meses / unidades almacenadas.'}
        {modo === 'mtx' && 'Cada fila suma 100%: qué parte de las unidades del depto es de cada clase. Mucho CY / CZ indica stock que no se vende.'}
        {modo === 'abs' && 'SKU / unidades almacenadas del depto en cada clase.'}
        {' '}La clase de cada SKU es la del ámbito completo ({ambito}). Clic en una fila para filtrar toda la vista por ese depto.
      </p>
    </div>
  );
}

/** Clase ABC-XYZ por piso: cómo se reparten las clases en los pisos del ámbito (un CD o todos, agrupados por CD). */
function PorPiso({ porPiso, ambito, todos }) {
  const [modo, setModo] = useRecordado('abcxyz:porPiso:modo', 'comp');
  const pisos = Object.keys(porPiso).sort((a, b) => a.localeCompare(b, 'es', { numeric: true }));
  // totales del piso con todas las celdas (incluye A-/B-/C- sin historia, que no tienen columna)
  const tot = (kp) => Object.values(porPiso[kp]).reduce((s, c) => s + c.stock, 0);
  const totClase = (k) => pisos.reduce((s, kp) => s + (porPiso[kp]?.[k]?.stock || 0), 0);
  const totGeneral = pisos.reduce((s, kp) => s + tot(kp), 0);
  const skus = (kp) => Object.values(porPiso[kp]).reduce((s, c) => s + c.skus, 0);
  const v = (kp, k) => {
    const c = porPiso[kp]?.[k]?.stock || 0;
    return modo === 'comp' ? div(c, tot(kp)) : div(c, totClase(k));
  };
  const val = (kp, k) => {
    const c = porPiso[kp]?.[k];
    if (modo === 'abs') return c ? <>{fmt(c.skus)} <span className="muted">/ {fmt(c.stock)}</span></> : <span className="muted">—</span>;
    const x = v(kp, k);
    return x > 0 ? pc(x) : <span className="muted">—</span>;
  };
  const fondo = (kp, k) => (modo === 'abs' ? undefined : { background: `color-mix(in srgb, var(--accent) ${Math.round(v(kp, k) * 55)}%, transparent)` });
  if (!pisos.length) return null;
  return (
    <div className="sec">
      <div className="row spread" style={{ marginBottom: 10 }}>
        <h2 style={{ margin: 0 }}>Clases ABC-XYZ por piso · {ambito}</h2>
        <div className="chips">
          <button className="chip" aria-pressed={modo === 'comp'} onClick={() => setModo('comp')}>% de las unidades del piso</button>
          <button className="chip" aria-pressed={modo === 'donde'} onClick={() => setModo('donde')}>Dónde se almacena cada clase</button>
          <button className="chip" aria-pressed={modo === 'abs'} onClick={() => setModo('abs')}>SKU / unidades</button>
        </div>
      </div>
      <div className="tbl" style={{ maxHeight: 560 }}>
        <table>
          <thead><tr>{todos && <th>CD</th>}<th>Piso</th>{CLASES.map((k) => <th key={k} className="num"><span className={'pill ' + tono(k)}>{k}</span></th>)}<th className="num">Unidades</th><th className="num">SKU</th></tr></thead>
          <tbody>
            {pisos.map((kp, i) => {
              const [cd, piso] = kp.split('|');
              const nuevoCd = todos && (i === 0 || pisos[i - 1].split('|')[0] !== cd);
              return (
                <tr key={kp} style={nuevoCd && i ? { borderTop: '2px solid var(--line)' } : undefined}>
                  {todos && <td>{nuevoCd ? <b>{cd}</b> : ''}</td>}
                  <td>{piso}</td>
                  {CLASES.map((k) => <td key={k} className="num" style={fondo(kp, k)}>{val(kp, k)}</td>)}
                  <td className="num">{fmt(tot(kp))} <span className="muted">({pc(div(tot(kp), totGeneral), 0)})</span></td>
                  <td className="num">{fmt(skus(kp))}</td>
                </tr>
              );
            })}
            <tr className="tot">
              {todos && <td />}<td>Total</td>
              {CLASES.map((k) => <td key={k} className="num">{modo === 'comp' ? pc(div(totClase(k), totGeneral)) : modo === 'donde' ? '100%' : fmt(totClase(k))}</td>)}
              <td className="num">{fmt(totGeneral)}</td><td />
            </tr>
          </tbody>
        </table>
      </div>
      <p className="note">
        {modo === 'comp' && 'Cada fila suma 100%: qué parte de las unidades almacenadas en el piso es de cada clase. La fila Total es la mezcla de clases de todo el ámbito.'}
        {modo === 'donde' && 'Cada columna suma 100%: en qué pisos están las unidades de cada clase. Lo ideal es que AX/AY/BX se concentren en los pisos más cercanos al despacho.'}
        {modo === 'abs' && 'SKU con stock en el piso / unidades almacenadas. Un SKU almacenado en varios pisos cuenta en cada uno (por eso la columna SKU no suma el total del ámbito).'}
        {todos && ' Vista consolidada: la clase de cada SKU es la de todos los CD juntos.'}
      </p>
    </div>
  );
}

export default function AbcXyz() {
  const [cd, setCd] = useRecordado('abcxyz:cd', TODOS);
  const [criterio, setCriterio] = useRecordado('abcxyz:criterio', 'unidades');
  const [metodo, setMetodo] = useRecordado('abcxyz:metodo', 'rotacion');
  const [fuente, setFuente] = useRecordado('abcxyz:fuente', 'picking');
  const [tipo, setTipo] = useRecordado('abcxyz:tipo', '');
  const [celda, setCelda] = useRecordado('abcxyz:celda', '');
  const [depto, setDepto] = useRecordado('abcxyz:depto', '');
  const [sku, setSku] = useRecordado('abcxyz:sku', '');
  const [skuTxt, setSkuTxt] = useState(sku);
  // la búsqueda se aplica al dejar de escribir
  useEffect(() => { const t = setTimeout(() => setSku(skuTxt.trim()), 400); return () => clearTimeout(t); }, [skuTxt]);
  const [d, err, rec] = useCarga(() => api.get('/api/abcxyz' + qs({ cd, criterio, metodo, celda, depto, sku, fuente, tipo })), [cd, criterio, metodo, celda, depto, sku, fuente, tipo]);

  const borrarHist = async () => { await api.del('/api/abcxyz/historia'); toast('Historia de ventas borrada.'); setMetodo('rotacion'); rec(); };
  const guardar = async () => {
    try { const r = await api.post('/api/abcxyz/guardar', { criterio, metodo, fuente, tipo }); toast(`Clasificación guardada: ${fmt(r.skus)} SKU en ${r.cds} CD (demanda: ${r.fuente === 'picking' ? `picking por CD${r.tipoPicking ? ' · ' + r.tipoPicking.toLowerCase() : ''}` : 'venta de la Base'}; XYZ por ${r.metodo === 'historia' ? 'variabilidad mensual' : r.metodo === 'semanal' ? 'variabilidad semanal' : 'rotación'}). Los demás módulos usan esta clasificación.`); rec(); } catch (e) { toast(e.message, true); }
  };

  if (err) return <><div className="top"><h1>Análisis ABC / XYZ</h1></div><div className="alert warn">{err}</div></>;
  if (!d) return <p className="muted">Calculando clasificación…</p>;
  const { celdas, abc, total, porCd } = d.resumen;
  const u = d.umbrales;
  const lectura = d.metodo === 'semanal' ? { ...LECTURA.historia, eje: 'Variabilidad semanal del picking' } : LECTURA[d.metodo];
  const pick = d.fuente === 'picking', dm = d.demanda;
  const conVar = d.metodo !== 'rotacion';
  const promTxt = d.metodo === 'semanal' ? 'Prom. semana' : 'Prom. mes';
  const demTxt = pick ? 'Picking 2m' : 'Ventas 2m';
  const marcaBase = (x) => (pick && x.fuente === 'base' ? <span className="muted" title="Sin picking en el período: se usa la venta de la Base (en cada CD, según su stock)"> *</span> : null);
  const ambitoCd = d.cd === TODOS ? 'todos los CD' : d.cd;
  const ambito = ambitoCd + (d.depto ? ' · ' + d.depto : '') + (d.sku ? ` · SKU "${d.sku}"` : '');
  const met = (x) => (criterio === 'valor' ? '$' + fmt(x) : criterio === 'lineas' ? fmt(x) + ' líneas' : fmt(x) + ' u.');
  const xyzTxt = d.metodo === 'semanal'
    ? `XYZ por variabilidad semanal del picking, ${dm?.semanas} semanas (X ≤ ${u.sx}, Y ≤ ${u.sy} de coeficiente de variación)`
    : d.metodo === 'historia'
    ? `XYZ por variabilidad de la venta mensual (X ≤ ${u.x}, Y ≤ ${u.y} de coeficiente de variación)`
    : `XYZ por rotación ventas / stock (X ≥ ${u.r}, Y > 0, Z sin venta o sin stock)`;
  const cambiar = (f) => (v) => { f(v); setCelda(''); };

  return (
    <>
      <div className="top">
        <div>
          <h1>Análisis ABC / XYZ</h1>
          <div className="sub">Base del {fFecha(d.carga.fecha)} · demanda: {pick ? `picking por CD${d.tipoPicking ? ` (${d.tipoPicking.toLowerCase()})` : ''} del ${fFecha(dm.desde)} al ${fFecha(dm.hasta)}${dm.dias < 60 ? ` (${dm.dias} días, llevados a 60)` : ' (60 días)'}` : 'venta de la Base (2 meses)'} · ABC por {criterio === 'valor' ? 'valor (unidades × costo)' : criterio === 'lineas' ? 'líneas de picking (frecuencia)' : 'unidades'} (A hasta {u.a}%, B hasta {u.b}%) · {xyzTxt}.</div>
        </div>
        <div className="row">
          {d.guardado && <span className="note">Guardada el {fFecha(d.guardado.en.slice(0, 10))} {hora(d.guardado.en)}</span>}
          <button className="btn primary" onClick={guardar}>Guardar clasificación</button>
        </div>
      </div>

      {!d.hayVentas && <div className="alert warn">La Base no trae columna VENTAS: todos los SKU quedan en C.</div>}
      {/* sin aviso de días faltantes: el picking se cuenta por fecha de entrega al cliente, así que es normal que el último día con venta quede antes de la Base (domingos, salidas futuras) */}
      {fuente === 'picking' && !d.picking && <div className="alert warn">No hay picking por CD cargado antes de la Base del {fFecha(d.carga.fecha)}: se usa la venta de la Base.</div>}

      <div className="sec flt">
        <div>
          <span className="lbl">Ámbito</span>
          <div className="chips">
            <button className="chip" aria-pressed={d.cd === TODOS} onClick={() => cambiar(setCd)(TODOS)}>Todos los CD</button>
            {d.cds.map((x) => <button key={x} className="chip" aria-pressed={x === d.cd} onClick={() => cambiar(setCd)(x)}>{x}</button>)}
          </div>
          <label className="lbl" htmlFor="abc-depto" style={{ marginTop: 12, display: 'block' }}>Departamento</label>
          <select id="abc-depto" value={d.depto} onChange={(e) => cambiar(setDepto)(e.target.value)}>
            <option value="">Todos los deptos ({fmt(d.listaDeptos.length)})</option>
            {[...d.listaDeptos].sort((a, b) => a.depto.localeCompare(b.depto, 'es', { numeric: true })).map((x) => <option key={x.depto} value={x.depto}>{x.depto} · {fmt(x.skus)} SKU</option>)}
          </select>
          <label className="lbl" htmlFor="abc-sku" style={{ marginTop: 12, display: 'block' }}>SKU</label>
          <div className="row" style={{ alignItems: 'center', gap: 6 }}>
            <input id="abc-sku" type="search" value={skuTxt} placeholder="Código o parte de la descripción" onChange={(e) => setSkuTxt(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') setSku(skuTxt.trim()); }} style={{ flex: 1 }} />
            {skuTxt && <button className="btn sm" onClick={() => { setSkuTxt(''); setSku(''); }}>Limpiar</button>}
          </div>
        </div>
        <div>
          <span className="lbl">Demanda</span>
          <div className="chips">
            <button className="chip" aria-pressed={pick} disabled={!d.picking} title={d.picking ? 'Lo pickeado desde cada CD (Participación por CD)' : 'Carga primero el archivo de Picking por CD'} onClick={() => cambiar(setFuente)('picking')}>Picking por CD</button>
            <button className="chip" aria-pressed={!pick} onClick={() => { setFuente('base'); setTipo(''); setCelda(''); if (criterio === 'lineas') setCriterio('unidades'); if (metodo === 'semanal') setMetodo('rotacion'); }}>Venta de la Base</button>
          </div>
          {pick && <div className="chips" style={{ marginTop: 8 }} role="group" aria-label="Tipo de picking">
            <span className="lbl" style={{ margin: '0 4px 0 0', alignSelf: 'center' }}>Tipo</span>
            {[['', 'Todos'], ['TAREA', 'Tarea'], ['ETIQUETA', 'Etiqueta']].map(([k, t]) => <button key={k} className="chip" aria-pressed={(d.tipoPicking || '') === k} onClick={() => cambiar(setTipo)(k)}>{t}</button>)}
          </div>}
          <p className="note" style={{ marginBottom: 12 }}>{pick
            ? (d.tipoPicking
              ? `Solo el picking por ${d.tipoPicking.toLowerCase()} de cada CD (sin VE ni fechas futuras). Un SKU sin picking de este tipo queda sin demanda.`
              : `Cada CD con lo que se despacha desde él (tarea y etiqueta; sin VE ni fechas futuras). ${fmt(dm.skusPicking)} SKU con picking${dm.skusBase ? `; ${fmt(dm.skusBase)} sin picking usan la venta de la Base (*)` : ''}.`)
            : 'La venta de 2 meses del SKU que trae la Base: es la misma en todos los CD, así que la clase por CD es aproximada.'}</p>
          <span className="lbl">ABC por</span>
          <div className="chips">
            <button className="chip" aria-pressed={criterio === 'unidades'} onClick={() => cambiar(setCriterio)('unidades')}>Unidades</button>
            <button className="chip" aria-pressed={criterio === 'valor'} disabled={!d.hayCosto} title={d.hayCosto ? '' : 'La Base no trae COSTO'} onClick={() => cambiar(setCriterio)('valor')}>Valor (unidades × costo)</button>
            <button className="chip" aria-pressed={criterio === 'lineas'} disabled={!pick} title={pick ? 'Líneas de picking: cuántas veces se pickea el SKU' : 'Solo con la demanda del picking por CD'} onClick={() => cambiar(setCriterio)('lineas')}>Frecuencia (líneas)</button>
          </div>
        </div>
        <div>
          <span className="lbl">XYZ por</span>
          <div className="chips">
            <button className="chip" aria-pressed={d.metodo === 'rotacion'} onClick={() => cambiar(setMetodo)('rotacion')}>Rotación (ventas / stock)</button>
            <button className="chip" aria-pressed={d.metodo === 'semanal'} disabled={!pick} title={pick ? 'Coeficiente de variación del picking semana a semana' : 'Solo con la demanda del picking por CD'} onClick={() => cambiar(setMetodo)('semanal')}>Variabilidad semanal (picking)</button>
            <button className="chip" aria-pressed={d.metodo === 'historia'} disabled={!d.historia} title={d.historia ? '' : 'Carga primero las ventas mensuales'} onClick={() => cambiar(setMetodo)('historia')}>Variabilidad mensual</button>
          </div>
          <div className="row" style={{ alignItems: 'center', marginTop: 8 }}>
            <IrACarga id="historia" etiqueta="Cargar ventas mensuales (en Datos)" />
            {d.historia && <button className="btn sm danger" onClick={borrarHist}>Borrar historia</button>}
          </div>
          <p className="note" style={{ marginBottom: 0 }}>
            {d.historia
              ? `${d.historia.meses} meses cargados (${d.historia.desde} a ${d.historia.hasta}), ${fmt(d.historia.skus)} SKU. Se analizan ${d.historia.ventana[0]} a ${d.historia.ventana[d.historia.ventana.length - 1]}.`
              : 'Opcional: con la venta por mes (SKU, CD, MES, UNIDADES o una columna por mes) XYZ mide la variabilidad de la demanda.'}
          </p>
        </div>
      </div>

      {d.sku && <div className="sec">
        <div className="row spread" style={{ marginBottom: 10 }}>
          <h2 style={{ margin: 0 }}>{d.skuCds ? <>SKU <span className="mono">{d.detalle[0].sku}</span> · {d.detalle[0].desc}</> : <>Búsqueda "{d.sku}"</>}</h2>
          <button className="btn sm" onClick={() => { setSkuTxt(''); setSku(''); }}>Quitar filtro de SKU</button>
        </div>
        {!d.skusBusqueda && <p className="muted" style={{ margin: 0 }}>No hay SKU que coincidan con "{d.sku}" en {ambitoCd}{d.depto ? ' · ' + d.depto : ''} (Base del {fFecha(d.carga.fecha)}).</p>}
        {d.skusBusqueda > 1 && <p className="note" style={{ margin: 0 }}>{fmt(d.skusBusqueda)} SKU coinciden: todos los reportes de la página muestran solo esos SKU. Escribe el código completo para ver la clase de uno en cada CD.</p>}
        {d.skuCds && <>
          <p className="note" style={{ marginTop: 0 }}>Depto {d.detalle[0].depto}. Clase del SKU en la vista consolidada (todos los CD) y en cada CD donde aparece; en cada CD la clase se calcula solo con {pick ? 'el picking' : 'la venta'} y el stock de ese CD.</p>
          <div className="tbl">
            <table>
              <thead><tr><th>Ámbito</th><th>Clase</th><th>Significado</th><th className="num">Posición</th><th className="num">{demTxt}</th>{pick && <th className="num">Líneas 2m</th>}{criterio === 'valor' && <th className="num">Valor</th>}<th className="num">% acum.</th><th className="num">Stock</th><th className="num">Rotación</th>{conVar && <><th className="num">{promTxt}</th><th className="num">CV</th></>}</tr></thead>
              <tbody>{d.skuCds.map((x) => (
                <tr key={x.cd} aria-selected={x.cd === d.cd} style={{ cursor: 'pointer' }} title="Clic para ver este ámbito" onClick={() => cambiar(setCd)(x.cd)}>
                  <td>{x.cd === TODOS ? <b>Todos los CD</b> : x.cd}</td>
                  <td><span className={'pill ' + tono(x.matriz)}>{x.xyz ? x.matriz : x.abc + ' —'}</span></td>
                  <td className="wrap muted">{lectura[x.matriz]?.[0] || 'Sin historia de ventas'}</td>
                  <td className="num">{fmt(x.posicion)}</td><td className="num">{fmt(x.ventas)}{marcaBase(x)}</td>{pick && <td className="num">{x.lineas == null ? '—' : fmt(x.lineas)}</td>}{criterio === 'valor' && <td className="num">${fmt(x.metrica)}</td>}
                  <td className="num">{fmt(x.pctAcum, 1)}%</td><td className="num">{fmt(x.stock)}</td><td className="num">{x.rot === null ? '—' : fmt(x.rot, 2)}</td>
                  {conVar && <><td className="num">{x.promMes == null ? '—' : fmt(x.promMes, 1)}</td><td className="num">{x.cv == null ? '—' : fmt(x.cv, 2)}</td></>}
                </tr>
              ))}</tbody>
            </table>
          </div>
        </>}
      </div>}

      <div className="grid-kpi">
        <div className="kpi"><div className="k">SKU · {ambito}</div><div className="v">{fmt(total.skus)}</div><div className="n">{fmt(d.sinVenta)} sin venta en 2 meses</div></div>
        <div className="kpi"><div className="k">Unidades almacenadas</div><div className="v">{fmt(total.stock)}</div><div className="n">{met(total.metrica)} vendidos en 2 meses</div></div>
        <div className="kpi good"><div className="k">Clase A · % SKU / % venta</div><div className="v">{pc(div(abc.A.skus, total.skus), 0)} / {pc(div(abc.A.metrica, total.metrica), 0)}</div><div className="n">{fmt(abc.A.skus)} SKU</div></div>
        <div className="kpi"><div className="k">AX · % SKU / % unidades</div><div className="v">{pc(div(celdas.AX.skus, total.skus), 0)} / {pc(div(celdas.AX.stock, total.stock), 0)}</div><div className="n">{fmt(celdas.AX.skus)} SKU · {pc(div(celdas.AX.metrica, total.metrica), 0)} de la venta</div></div>
      </div>

      <div className="viz-row">
        <div className="sec">
          <h2>Curva ABC (Pareto)</h2>
          <p className="note" style={{ marginTop: -4 }}>El {pc(div(abc.A.skus, total.skus))} de los SKU genera el {pc(div(abc.A.metrica, total.metrica))} de la venta.</p>
          <Pareto puntos={d.pareto} abc={abc} total={total} u={u} />
        </div>
        <div className="sec">
          <h2>Representación por clase</h2>
          <p className="note" style={{ marginTop: -4 }}>Si una clase ocupa más % de unidades que % de venta, tiene más stock del que vende.</p>
          <BarrasClase abc={abc} total={total} criterio={criterio} />
        </div>
      </div>

      <div className="sec">
        <div className="row spread" style={{ marginBottom: 10 }}>
          <h2 style={{ margin: 0 }}>Matriz de clasificación ABC / XYZ · {ambito}</h2>
          {celda && <button className="btn sm" onClick={() => setCelda('')}>Ver todas las celdas</button>}
        </div>
        <div className="mtx-row">
          <Matriz celdas={celdas} total={total} lectura={lectura} celda={celda} setCelda={setCelda} metodo={d.metodo} />
          <div className="tbl">
            <table>
              <thead><tr><th>Clase</th><th>Significado</th><th>{lectura.AX[2] ? 'Acción recomendada' : 'Comportamiento esperado'}</th></tr></thead>
              <tbody>{CLASES.map((k) => (
                <tr key={k} aria-selected={celda === k} onClick={() => setCelda(celda === k ? '' : k)} style={{ cursor: 'pointer' }}>
                  <td><span className={'pill ' + tono(k)}>{k}</span></td><td className="wrap">{lectura[k][0]}</td><td className="wrap muted">{lectura[k][1]}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        </div>
        <p className="note">Haz clic en una celda o una fila para filtrar el detalle.</p>
      </div>

      <PorDepto deptos={d.deptos} depto={d.depto} setDepto={cambiar(setDepto)} ambito={ambitoCd + (d.sku ? ` · SKU "${d.sku}"` : '')} criterio={criterio} />

      {d.cd === TODOS && <PorCd porCd={porCd} cds={d.cds} />}

      <div className="sec">
        <h2>Detalle {celda ? `· ${celda[1] === '-' ? 'clase ' + celda[0] + ' sin historia' : celda}` : ''}{d.sku ? ` · SKU "${d.sku}"` : ''}</h2>
        <div className="tbl" style={{ maxHeight: 520 }}>
          <table>
            <thead><tr><th className="num">#</th><th>SKU</th><th>Descripción</th><th>Depto</th><th className="num">{demTxt}</th>{pick && <th className="num">Líneas 2m</th>}{criterio === 'valor' && <th className="num">Valor</th>}<th className="num">% {criterio === 'lineas' ? 'líneas' : 'venta'}</th><th className="num">% acum.</th><th className="num">Stock</th><th className="num">Rotación</th>{conVar && <><th className="num">{promTxt}</th><th className="num">CV</th></>}<th>Clase</th></tr></thead>
            <tbody>{d.detalle.map((x) => (
              <tr key={x.sku}>
                <td className="num">{x.posicion}</td><td className="mono">{x.sku}</td><td className="wrap">{x.desc}</td><td>{x.depto}</td>
                <td className="num">{fmt(x.ventas)}{marcaBase(x)}</td>{pick && <td className="num">{x.lineas == null ? '—' : fmt(x.lineas)}</td>}{criterio === 'valor' && <td className="num">${fmt(x.metrica)}</td>}
                <td className="num">{fmt(x.pctMetrica, 2)}%</td><td className="num">{fmt(x.pctAcum, 1)}%</td>
                <td className="num">{fmt(x.stock)}</td><td className="num">{x.rot === null ? '—' : fmt(x.rot, 2)}</td>
                {conVar && <><td className="num">{x.promMes == null ? '—' : fmt(x.promMes, 1)}</td><td className="num">{x.cv == null ? '—' : fmt(x.cv, 2)}</td></>}
                <td><span className={'pill ' + tono(x.matriz)}>{x.xyz ? x.matriz : x.abc + ' —'}</span></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
        {d.filas > d.detalle.length && <p className="note">Se muestran {fmt(d.detalle.length)} de {fmt(d.filas)} SKU (ordenados por venta).</p>}
      </div>

      <PorPiso porPiso={d.resumen.porPiso || {}} ambito={ambito} todos={d.cd === TODOS} />

      {d.skuCds && <VentaDiaria sku={d.detalle[0].sku} tipo={d.tipoPicking || ''} cdSel={d.cd} />}
    </>
  );
}
