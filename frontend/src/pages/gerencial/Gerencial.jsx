// Dashboard gerencial (vista ejecutiva): franja de 6 indicadores con medidor y 4 bloques (Ventas, OSR, Almacenamiento, Inventario)
// para un rango de fechas, contra su meta y contra el período anterior de igual largo. Se actualiza solo cada 5 minutos (salvo pausa)
// y en pantalla completa los bloques rotan cada 30 s (se pausa 60 s al usar el mouse, el teclado o tocar la pantalla).
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useCarga, useApp } from '../../lib/contexto.jsx';
import { api, qs, API_URL } from '../../lib/api.js';
import { Card, Cargando, PageHead } from '../../components/ui.jsx';
import Grafico from '../../components/Grafico.jsx';
import { N, dm, dmy, hhmm, ymd, css, REGIONES } from '../../lib/fmt.js';
import MapaChile, { regionesDe } from '../../components/MapaChile.jsx';
import { filtrar } from '../../lib/ops.jsx';
import { useRecordado } from '../../lib/recordar.js';

const div = (a, b) => (b > 0 ? a / b : null);
// dos decimales: OTIF y Fill rate se mueven en décimas cerca del 100%
const pct2 = (v) => (v === null || v === undefined ? '—' : `${(Math.round(v * 10000) / 100).toLocaleString('es-CL', { minimumFractionDigits: 2 })}%`);
const pct1 = (v) => (v === null || v === undefined ? '—' : `${(Math.round(v * 1000) / 10).toLocaleString('es-CL', { minimumFractionDigits: 1 })}%`);
const $M = (v) => (v === null || v === undefined ? '—' : v >= 1e9 ? `$${(v / 1e9).toLocaleString('es-CL', { maximumFractionDigits: 1 })} mil M` : v >= 1e6 ? `$${(v / 1e6).toLocaleString('es-CL', { maximumFractionDigits: 1 })} M` : `$${N(v)}`);
const sumar = (iso, n) => { const d = new Date(`${iso}T12:00:00`); d.setDate(d.getDate() + n); return ymd(d); };
const COLOR_CD = ['--blue', '--violet', '--teal', '--yellow', '--slate', '--green'];
const ESTADO = { ok: ['✓', 'En meta'], mid: ['!', 'Bajo meta'], bad: ['✕', 'Crítico'] };

// rangos rápidos
const RANGOS = {
  d7: ['Últimos 7 días', (h) => [sumar(h, -6), h]],
  d30: ['Últimos 30 días', (h) => [sumar(h, -29), h]],
  mes: ['Mes actual', (h) => [`${h.slice(0, 8)}01`, h]],
  mesAnt: ['Mes anterior', (h) => { const fin = sumar(`${h.slice(0, 8)}01`, -1); return [`${fin.slice(0, 8)}01`, fin]; }],
  otro: ['Otro rango', null]
};

// variación contra el período anterior: en puntos porcentuales (tasas) o en % (cantidades); más es mejor
function Delta({ v, ant, tasa }) {
  if (v === null || v === undefined || ant === null || ant === undefined) return <div className="ger-delta muted">Sin datos del período anterior</div>;
  const d = tasa ? (v - ant) * 100 : div(v - ant, Math.abs(ant)) * 100;
  if (d === null || !Number.isFinite(d)) return <div className="ger-delta muted">Sin datos del período anterior</div>;
  const r = Math.round(d * 10) / 10;
  const txt = `${r > 0 ? '▲ +' : r < 0 ? '▼ −' : '= '}${Math.abs(r).toLocaleString('es-CL')} ${tasa ? 'pp' : '%'}`;
  return <div className="ger-delta"><b className={r > 0 ? 'ok' : r < 0 ? 'warn' : ''}>{txt}</b> <span className="muted">vs período anterior</span></div>;
}

/** Tarjeta de indicador: valor, estado contra la meta (ícono y texto, no solo color), barra hacia la meta y variación */
function Kpi({ titulo, valor, estado, avance, meta, metaTxt, sub, delta, to }) {
  const e = ESTADO[estado];
  return (
    <div className={`ger-kpi ${estado || ''}`}>
      <div className="ger-kpi-h"><span>{titulo}</span>{e && <span className={`ger-chip ${estado}`}><b aria-hidden="true">{e[0]}</b> {e[1]}</span>}</div>
      <div className="ger-kpi-v">{valor}</div>
      {avance !== undefined && avance !== null && (
        <div className="ger-bar" role="img" aria-label={`${pct1(avance)}${meta !== undefined ? ` · meta ${pct1(meta)}` : ''}`}>
          <i style={{ width: `${Math.min(100, Math.max(0, avance * 100))}%` }} />
          {meta !== undefined && <b style={{ left: `${Math.min(100, meta * 100)}%` }} title={`Meta ${pct1(meta)}`} />}
        </div>
      )}
      {metaTxt && <div className="ger-kpi-m">{metaTxt}</div>}
      {sub && <div className="ger-kpi-s">{sub}</div>}
      {delta}
      {to && <Link className="ger-kpi-l" to={to}>Ver detalle</Link>}
    </div>
  );
}

const estadoDe = (v, meta, critico) => (v === null || v === undefined ? null : v >= meta ? 'ok' : v >= critico ? 'mid' : 'bad');
const sinDatos = (txt) => <p className="empty">{txt}</p>;
const verDetalle = (to) => <Link className="muted" to={to}>Ver detalle</Link>;
const pctEje = { ticks: { callback: (v) => `${Math.round(v * 100)}%` } };
const tipPct = { plugins: { tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${pct1(c.parsed.y)}` } } } };

export default function Gerencial() {
  const hoy = ymd(new Date());
  const [rango, setRango] = useRecordado('gerencial:rango', 'd30');
  const [fechas, setFechas] = useRecordado('gerencial:fechas', () => RANGOS.d30[1](hoy));
  const [desde, hasta] = fechas;
  const d = useCarga(() => api.get(`/gerencial?${qs({ desde, hasta })}`), [desde, hasta]);
  const caja = useRef(null);
  const [full, setFull] = useState(false);

  // se actualiza solo cada 5 minutos
  const { recargar } = d;
  const { pausa } = useApp();
  useEffect(() => { if (pausa) return; const t = setInterval(recargar, 5 * 60000); return () => clearInterval(t); }, [recargar, pausa]);
  useEffect(() => {
    const f = () => setFull(document.fullscreenElement === caja.current);
    document.addEventListener('fullscreenchange', f);
    return () => document.removeEventListener('fullscreenchange', f);
  }, []);
  const pantalla = () => (document.fullscreenElement ? document.exitFullscreen() : caja.current?.requestFullscreen?.())?.catch?.(() => null);
  // recalcula en el servidor sin esperar los 5 minutos de la respuesta guardada
  const actualizar = async () => { d.setData(null); try { d.setData(await api.get(`/gerencial?${qs({ desde, hasta, fresco: 1 })}`)); } catch { recargar(); } };
  const elegir = (k) => { setRango(k); if (RANGOS[k][1]) setFechas(RANGOS[k][1](hoy)); };

  const r = d.data;
  return (
    <div ref={caja} className={`ger ${full ? 'ger-full' : ''}`}>
      <PageHead title="Dashboard gerencial" sub={r ? `Del ${dmy(r.desde)} al ${dmy(r.hasta)} · comparado con el ${dmy(r.ant.desde)} al ${dmy(r.ant.hasta)} · actualizado ${hhmm(r.calculado)}` : 'Ventas, OSR, almacenamiento e inventario en una vista'}>
        <label className="field"><span>Período</span>
          <select value={rango} onChange={(e) => elegir(e.target.value)}>{Object.entries(RANGOS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select></label>
        {rango === 'otro' && <>
          <label className="field"><span>Desde</span><input type="date" value={desde} max={hasta} onChange={(e) => e.target.value && setFechas([e.target.value, hasta])} /></label>
          <label className="field"><span>Hasta</span><input type="date" value={hasta} min={desde} onChange={(e) => e.target.value && setFechas([desde, e.target.value])} /></label>
        </>}
        <button className="btn" onClick={actualizar}>Actualizar</button>
        <button className="btn" onClick={pantalla}>{full ? 'Salir de pantalla completa' : 'Pantalla completa'}</button>
      </PageHead>
      {!r ? <Cargando error={d.error} /> : <Tablero r={r} full={full} />}
    </div>
  );
}

// ---------- vista ejecutiva: franja de 6 indicadores con medidor circular y 4 bloques (pestañas; en pantalla completa rotan cada 30 s) ----------
const COL_CD = { OSR: '--teal', CD1: '--blue', CD2: '--violet', RCI: '--yellow', 'SHELVING 3': '--green', VE: '--red' };
const colCd = (cd) => COL_CD[cd] || '--slate';
const BLOQUES = [['ventas', 'Ventas'], ['osr', 'OSR'], ['alm', 'Almacenamiento'], ['inv', 'Inventario'], ['serv', 'Servicio']];
const ROTA_MS = 30000, PAUSA_MS = 60000;

/** Medidor circular (anillo) con el valor en %, la marca de la meta y el color del estado */
function Anillo({ v, meta, estado, tam = 86 }) {
  const r = 34, c = 2 * Math.PI * r, x = Math.min(1, Math.max(0, v ?? 0));
  const col = estado === 'ok' ? '--green' : estado === 'mid' ? '--yellow' : estado === 'bad' ? '--red' : '--blue';
  const ang = meta !== undefined && meta !== null ? Math.min(1, meta) * 2 * Math.PI - Math.PI / 2 : null;
  return (
    <svg width={tam} height={tam} viewBox="0 0 80 80" role="img" aria-label={`${pct1(v)}${meta != null ? ` · meta ${pct1(meta)}` : ''}`} style={{ flex: '0 0 auto' }}>
      <circle cx="40" cy="40" r={r} fill="none" stroke="var(--empty, var(--line))" strokeWidth="8" />
      <circle cx="40" cy="40" r={r} fill="none" stroke={`var(${col})`} strokeWidth="8" strokeLinecap="round" strokeDasharray={`${x * c} ${c}`} transform="rotate(-90 40 40)" />
      {ang !== null && <line x1={40 + 27 * Math.cos(ang)} y1={40 + 27 * Math.sin(ang)} x2={40 + 41 * Math.cos(ang)} y2={40 + 41 * Math.sin(ang)} stroke="var(--ink)" strokeWidth="2.5" />}
      {/* un valor bajo 100% nunca se muestra como 100% (99,97% → 99,9%) */}
      <text x="40" y="45" textAnchor="middle" style={{ font: '700 15px var(--display)', fill: 'var(--ink)' }}>{v === null || v === undefined ? '—' : `${v < 1 && Math.round(v * 1000) >= 1000 ? Math.floor(v * 1000) / 10 : Math.round(v * 1000) / 10}%`.replace('.', ',')}</text>
    </svg>
  );
}

/** Indicador ejecutivo: medidor (tasas) o número grande, estado contra la meta, una línea de contexto y la variación */
function KpiEj({ titulo, valor, anillo, meta, estado, sub, delta, to, chip }) {
  const e = chip || ESTADO[estado];
  return (
    <div className={`ger-kpi ger-ej ${estado || ''}`}>
      <div className="ger-kpi-h"><span>{titulo}</span>{e && <span className={`ger-chip ${estado}`}><b aria-hidden="true">{e[0]}</b> {e[1]}</span>}</div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, minHeight: 86 }}>
        {anillo !== undefined ? <Anillo v={anillo} meta={meta} estado={estado} /> : <div className="ger-kpi-v">{valor}</div>}
        <div style={{ fontSize: 12.5, color: 'var(--muted)', lineHeight: 1.35 }}>{sub}</div>
      </div>
      {delta}
      {to && <Link className="ger-kpi-l" to={to}>Ver detalle</Link>}
    </div>
  );
}

// ---------- Evento del calendario en el OSR (bloque OSR del tablero) ----------
// Vista ejecutiva: franja del evento, 3 indicadores con el mismo formato que la franja superior (participación al cierre,
// uso del abastecimiento y slow moving), el gráfico de la proyección por día y los deptos con más stock sin venta.
// Las tablas de análisis y la metodología quedan en «Detalle del evento», cerrado por defecto.
const lnEv = (label, data, color, extra = {}) => ({ type: 'line', label, data, borderColor: css(color), backgroundColor: css(color), borderWidth: 2, pointRadius: 3, tension: 0.2, spanGaps: true, ...extra });
const estadoPart = (v, target) => (v === null || v === undefined ? null : v >= target ? 'ok' : v >= target - 0.05 ? 'mid' : 'bad');
const pie = (txt) => <div className="ger-kpi-s" style={{ marginTop: 'auto' }}>{txt}</div>;

function EventoOsr({ P, E }) {
  const okP = P && !P.error && !P.sinDatos, okE = E && !E.error && !E.sinDatos;
  if (!okP && !okE) {
    const m = (P && (P.error || P.motivo)) || (E && (E.error || E.motivo));
    return m ? <div className="ger-sec"><div><span className="ger-sec-t">Evento</span></div><p className="muted" style={{ margin: 0 }}>{m}</p></div> : null;
  }
  const ev = okP ? P : E, osr = ev.osr;
  const fin = okP ? P.fin : E.fin, enCurso = okP ? true : E.enCurso;
  const princ = okP ? (P.escenarios.find((e) => e.k === 'fin') || P.escenarios[0] || null) : null;
  const cob = okP ? (P.escenarios.find((e) => e.k === 'cob') || princ) : null;
  const A = okE ? E.abasto : null, S = okE ? E.sinVenta : null, I = okE ? E.ingresados : null;
  const pSin = I && I.skus ? S.skus / I.skus : null;

  // proyección por día: real + días que faltan (pedidos ya cargados hasta fin + cobertura)
  let graf = null;
  if (okP && princ) {
    const reales = P.real.porDia, fut = cob.porDia, nR = reales.length, ult = nR ? reales[nR - 1].pct : null, vacio = (n) => Array(n).fill(null);
    const labels = [...reales.map((d) => dm(d.fecha)), ...fut.map((d) => dm(d.fecha))];
    graf = { labels, datasets: [
      lnEv('Real', [...reales.map((d) => d.pct), ...vacio(fut.length)], '--blue', { pointRadius: 4 }),
      lnEv('Sin reabastecer', [...vacio(Math.max(0, nR - 1)), ult, ...fut.map((d) => d.sin)], '--red', { borderDash: [6, 4] }),
      lnEv('Reabasteciendo', [...vacio(Math.max(0, nR - 1)), ult, ...fut.map((d) => d.con)], '--green', { borderDash: [6, 4] }),
      lnEv(`Target ${pct1(P.target)}`, labels.map(() => P.target), '--muted', { borderDash: [2, 4], pointRadius: 0, borderWidth: 1.5 }),
    ] };
  }
  const maxDep = okE ? Math.max(1, ...E.porDepto.map((x) => x.uHoy)) : 1;

  return (<>
    <div className="ger-sec">
      <div><span className="ger-sec-t">Evento · {ev.evento}</span>
        <span className="muted">{dm(ev.inicio)} al {dm(fin)}</span>
        {enCurso && <span className="ger-chip mid" style={{ marginLeft: 8 }}>En curso</span>}</div>
      <span style={{ display: 'inline-flex', gap: 14, flexWrap: 'wrap' }}>
        <Link to="/gerencial/evento" style={{ fontSize: 13, fontWeight: 600 }}>Ver reporte del evento (detalle y Excel) →</Link></span>
    </div>

    <div className="ger-kpis" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))' }}>
      {okP && princ && <KpiEj titulo="Participación OSR al cierre del evento" anillo={princ.sin.pctAcum} meta={P.target} estado={estadoPart(princ.sin.pctAcum, P.target)}
        sub={<>si no se reabastece<br />Hoy: <b style={{ color: 'var(--ink)' }}>{pct1(P.real.pct)}</b><br />Reabasteciendo: <b style={{ color: 'var(--ink)' }}>{pct1(princ.con.pctAcum)}</b><br />Target: {pct1(P.target)}</>}
        delta={pie(<><b style={{ color: 'var(--ink)' }}>{N(princ.agotan)} SKU</b> en riesgo de quiebre · {N(princ.desvio)} u.</>)} />}
      {A && <KpiEj titulo="Uso del abastecimiento para el evento" anillo={A.pctUso}
        sub={<>{N(A.usadas)} de {N(A.ingresadas)} u. ingresadas<br />vendidas desde el {osr}<br />{pct1(A.pctSkuAcierto)} de los SKU vendió</>}
        delta={pie(<><b style={{ color: 'var(--ink)' }}>{N(A.agotados)} SKU agotados</b> · {N(A.reabastecidos)} repuestos · {N(A.conVentaOtroCd)} vía otro CD · <span className={A.sinCubrir ? 'bad' : ''}>{N(A.sinCubrir)} sin cubrir</span></>)} />}
      {S && <KpiEj titulo="Slow moving del evento en el OSR" valor={<>{N(S.skus)} <small>SKU</small></>}
        sub={<>sin venta en el evento<br />{pct1(pSin)} de lo ingresado<br /><b style={{ color: 'var(--ink)' }}>{N(S.uHoy)} u.</b> en el {osr}</>}
        delta={pie(<>Más stock sin venta: {E.porDepto.slice(0, 2).map((d) => d.depto.replace(/^\d+\s*/, '')).join(' · ')}</>)} />}
    </div>

    <div className="grid" style={{ marginTop: 12 }}>
      {graf && <Card className="s7" title="Participación del OSR por día: real y proyectada">
        <Grafico alto={240} label="Participación del OSR por día, real y proyectada sin reabastecer y reabasteciendo" datos={graf} opciones={{ scales: { y: { ...pctEje, min: 0.5, max: 0.9 } }, ...tipPct }} />
      </Card>}
      {okE && <Card className={graf ? 's5' : 's12'} title="Stock sin venta en el evento, por depto">
        <ul className="ger-top">{E.porDepto.slice(0, 7).map((x) => (
          <li key={x.depto}><span className="ger-top-n" title={x.depto}>{x.depto.replace(/^\d+\s*/, '')}</span>
            <span className="ger-top-b"><i style={{ width: `${Math.round((x.uHoy / maxDep) * 100)}%` }} /></span>
            <span className="num" style={{ whiteSpace: 'nowrap' }}><b>{N(x.uHoy)}</b> <span className="muted">u. · {N(x.skus)} SKU</span></span></li>))}</ul>
      </Card>}
    </div>

    <details className="ger-det">
      <summary>Detalle del evento y metodología</summary>
      {okP && <>
        <h4>Escenarios de la proyección</h4>
        <table className="ger-tabla" style={{ width: '100%' }}>
          <thead><tr><th>Escenario</th><th className="num">Días que faltan</th><th className="num">Al cierre, sin reabastecer</th><th className="num">Al cierre, reabasteciendo</th><th className="num">SKU en riesgo</th><th className="num">Unidades fuera del {osr}</th></tr></thead>
          <tbody>{P.escenarios.map((e) => (<tr key={e.k}><td>{e.nombre}<div className="muted" style={{ fontSize: 12 }}>{e.dias.map(dm).join(', ')} · {N(e.demanda)} u.</div></td>
            <td className="num">{pct1(e.sin.pctDias)}</td><td className="num"><b>{pct1(e.sin.pctAcum)}</b></td><td className="num">{pct1(e.con.pctAcum)}</td><td className="num">{N(e.agotan)}</td><td className="num">{N(e.desvio)}</td></tr>))}</tbody>
        </table>
      </>}
      {A && <div className="ger-det-g">
        {A.antesAgotar && <div>
          <h4>Stock el día anterior a agotarse ({N(A.agotados)} SKU)</h4>
          <table className="ger-tabla" style={{ width: '100%' }}><thead><tr><th>Rango</th><th className="num">SKU</th><th className="num">Unidades</th></tr></thead><tbody>
            {A.antesAgotar.rangos.map((r) => <tr key={r.rango}><td>{r.rango}</td><td className="num">{N(r.skus)}</td><td className="num">{N(r.u)}</td></tr>)}
          </tbody></table>
          <p className="muted" style={{ fontSize: 12.5 }}>Al inicio del evento tenían {N(A.antesAgotar.uIni)} u. y vendieron {N(A.antesAgotar.ventaOsr)} desde el {osr}.
            Se agotaron: {A.antesAgotar.porDia.map((d) => `${dm(d.fecha)} ${N(d.skus)}`).join(' · ')}.</p>
        </div>}
      </div>}
      {okE && <p className="muted" style={{ fontSize: 12.5 }}>El detalle por SKU (ingreso vs proyección, slow moving, quiebres y más vendidos) está en el <Link to="/gerencial/evento">Reporte del evento OSR</Link>, con su Excel.</p>}
      <h4>Cómo se calcula</h4>
      <ul className="muted" style={{ fontSize: 12.5, margin: '0 0 4px', paddingLeft: 18 }}>
        <li>Evento: el del calendario de eventos (Sloting) que está en curso o el último que empezó; la venta se cuenta hasta el fin + días de cobertura{okE ? ` (${dm(E.finVenta)})` : ''}.</li>
        {okP && <li>Participación: mismo universo y fecha que la del dashboard (Tarea, Logística OSR «Y», deptos OSR, fecha de {P.fechaBase === 'salida' ? 'salida' : 'picking'}). Real: lo pickeado hasta hoy. Días que faltan: al ritmo diario de cada SKU en los {N(P.real.diasRitmo)} días completos del evento. Sin reabastecer, el {osr} entrega solo hasta el stock que le queda (Base del {dm(P.base)} menos lo ya pickeado desde ella); lo demás sale de otro CD o se pierde.</li>}
        {okE && <li>Ingresado para el evento: SKU cuyo stock en el {osr} subió entre la Base del {dm(E.bases.prep)} (inicio de la preparación) y la del {dm(E.bases.inicio)} (inicio del evento). Proyección del evento: el Pro_Evt de Abastecimiento OSR → Reabasto por proyección.</li>}
        {okE && <li>Uso: unidades vendidas desde el {osr} durante el evento, por SKU y hasta lo ingresado. Agotado: el stock en el {osr} llegó a 0 en una Base diaria del evento; repuesto: una Base posterior vuelve a tener stock.</li>}
        {okE && <li>Slow moving: SKU ingresados sin ninguna venta en ningún CD durante el evento; unidades = su stock en el {osr} en la Base del {dm(E.bases.actual)}.</li>}
      </ul>
    </details>
  </>);
}

// ---------- Proyección vs real (bloque OSR): cómo proyectábamos cada día del evento y qué pasó ----------
// Se carga aparte (recalcula la proyección con corte en cada día pasado del evento) para no demorar el tablero.
const pp = (v, abs) => (v === null || v === undefined ? '—' : `${abs ? '±' : v > 0.0005 ? '+' : v < -0.0005 ? '−' : ''}${Math.abs(v * 100).toLocaleString('es-CL', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} pp`);

function ProyVsReal() {
  const d = useCarga(() => api.get('/gestion/osr/evento-proyeccion/comparativo'), []);
  const C = d.data;
  if (!C) return d.error ? null : <div className="ger-sec"><div><span className="ger-sec-t">Proyección vs real</span></div><p className="muted" style={{ margin: 0 }}>Calculando…</p></div>;
  if (C.sinDatos) return <div className="ger-sec"><div><span className="ger-sec-t">Proyección vs real{C.evento ? ` · ${C.evento}` : ''}</span></div><p className="muted" style={{ margin: 0 }}>{C.motivo}</p></div>;
  const U = C.unDia, osr = C.osr;
  const h1 = new Map(C.filas.filter((x) => x.horizonte === 1).map((x) => [x.fecha, x]));
  const dias = C.real.porDia.filter((x) => x.pct !== null);
  const labels = dias.map((x) => (x.fecha === C.hoy && C.hasta === C.hoy ? `${dm(x.fecha)} (hoy, parcial)` : dm(x.fecha)));
  const serie = (k) => dias.map((x) => h1.get(x.fecha)?.[k] ?? null);
  const vals = [...dias.map((x) => x.pct), ...serie('sin'), ...serie('con'), C.target].filter((v) => v !== null && v !== undefined);
  const yMin = Math.max(0, Math.floor((Math.min(...vals) - 0.03) * 20) / 20), yMax = Math.min(1, Math.ceil((Math.max(...vals) + 0.03) * 20) / 20);
  const graf = { labels, datasets: [
    lnEv('Real', dias.map((x) => x.pct), '--blue', { pointRadius: 4 }),
    lnEv('Proyectado el día anterior · reabasteciendo', serie('con'), '--green', { borderDash: [6, 4] }),
    lnEv('Proyectado el día anterior · sin reabastecer', serie('sin'), '--red', { borderDash: [6, 4] }),
    lnEv(`Target ${pct1(C.target)}`, labels.map(() => C.target), '--muted', { borderDash: [2, 4], pointRadius: 0, borderWidth: 1.5 }),
  ] };
  const relDem = div(U.demProy, U.demReal);
  const cierreReal = C.real.alFin;

  return (<>
    <div className="ger-sec">
      <div><span className="ger-sec-t">Proyección vs real · {C.evento}</span>
        <span className="muted">del {dm(C.inicio)} al {dm(C.hasta || C.cerrado)}{C.hasta === C.hoy ? ' · hoy va parcial y no entra en el error' : ''}</span></div>
    </div>
    <div className="ger-kpis" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))' }}>
      <KpiEj titulo="Error de la proyección a 1 día" valor={pp(U.maeCon, true)}
        sub={<>promedio, escenario reabasteciendo<br />Sin reabastecer: <b style={{ color: 'var(--ink)' }}>{pp(U.maeSin, true)}</b><br />{N(U.n)} día(s) comparados</>}
        delta={pie(<>Lo real quedó entre los dos escenarios en <b style={{ color: 'var(--ink)' }}>{N(U.dentro)} de {N(U.n)}</b> día(s)</>)} />
      <KpiEj titulo="Desvío de lo real contra lo proyectado" valor={pp(U.sesgoCon)}
        sub={<>promedio vs reabasteciendo<br />vs sin reabastecer: <b style={{ color: 'var(--ink)' }}>{pp(U.sesgoSin)}</b><br />{U.sesgoCon > 0.0005 ? `el ${osr} entregó más de lo proyectado` : U.sesgoCon < -0.0005 ? `el ${osr} entregó menos de lo proyectado` : 'en línea con lo proyectado'}</>}
        delta={cierreReal !== null ? pie(<>Cierre real del evento ({dm(C.fin)}): <b style={{ color: 'var(--ink)' }}>{pct1(cierreReal)}</b></>) : null} />
      <KpiEj titulo="Demanda proyectada vs real" anillo={relDem === null ? null : Math.min(1, relDem)}
        sub={<>de las unidades reales se proyectaron<br /><b style={{ color: 'var(--ink)' }}>{N(U.demProy)}</b> u. proyectadas<br /><b style={{ color: 'var(--ink)' }}>{N(U.demReal)}</b> u. reales (a 1 día)</>}
        delta={C.sinSalidas.length ? pie(<>Sin salidas reales: {C.sinSalidas.map(dm).join(', ')} (se proyectaron con venta)</>) : null} />
    </div>

    <div className="grid" style={{ marginTop: 12 }}>
      <Card className="s7" title="Participación del OSR por día: real vs proyectada el día anterior">
        <Grafico alto={240} label="Participación del OSR por día, real contra la proyección hecha el día anterior en los dos escenarios" datos={graf} opciones={{ scales: { y: { ...pctEje, min: yMin, max: yMax } }, ...tipPct }} />
      </Card>
      <Card className="s5" title="Cierre del evento proyectado cada día">
        <table className="ger-tabla" style={{ width: '100%' }}>
          <thead><tr><th>Proyectado el</th><th className="num">Real a esa fecha</th><th className="num">Sin reabastecer</th><th className="num">Reabasteciendo</th></tr></thead>
          <tbody>{C.cortes.map((c) => <tr key={c.corte}><td>{dm(c.corte)}<div className="muted" style={{ fontSize: 12 }}>ritmo de {N(c.diasRitmo)} día(s) · Base {dm(c.base)}</div></td>
            <td className="num">{pct1(c.realAlCorte)}</td><td className="num">{pct1(c.finSin)}</td><td className="num">{pct1(c.finCon)}</td></tr>)}
            {cierreReal !== null && <tr><td><b>Real al {dm(C.fin)}</b></td><td /><td className="num" colSpan={2} style={{ textAlign: 'right' }}><b>{pct1(cierreReal)}</b></td></tr>}</tbody>
        </table>
        <p className="muted" style={{ fontSize: 12.5, margin: '6px 0 0' }}>Participación acumulada al fin del evento ({dm(C.fin)}) según la proyección de cada día.</p>
      </Card>
    </div>

    <details className="ger-det">
      <summary>Detalle de proyección vs real y metodología</summary>
      <h4>Error según la anticipación</h4>
      <table className="ger-tabla" style={{ width: '100%' }}>
        <thead><tr><th>Proyectado con</th><th className="num">Días comparados</th><th className="num">Error reabasteciendo</th><th className="num">Error sin reabastecer</th><th className="num">Real vs reabasteciendo</th><th className="num">Real entre escenarios</th><th className="num">Demanda proyectada / real</th></tr></thead>
        <tbody>{C.porHorizonte.map((h) => <tr key={h.horizonte}><td>{h.horizonte} día(s) de anticipación</td><td className="num">{N(h.n)}</td><td className="num">{pp(h.maeCon, true)}</td><td className="num">{pp(h.maeSin, true)}</td>
          <td className="num">{pp(h.sesgoCon)}</td><td className="num">{N(h.dentro)} de {N(h.n)}</td><td className="num">{N(h.demProy)} / {N(h.demReal)} u.</td></tr>)}</tbody>
      </table>
      <h4>Cada día proyectado</h4>
      <table className="ger-tabla" style={{ width: '100%' }}>
        <thead><tr><th>Día</th><th>Proyectado el</th><th className="num">Unid. proyectadas</th><th className="num">Unid. reales</th><th className="num">Sin reabastecer</th><th className="num">Reabasteciendo</th><th className="num">Real</th><th className="num">Real − reabasteciendo</th></tr></thead>
        <tbody>{C.filas.map((x) => <tr key={`${x.fecha}-${x.corte}`}><td>{dm(x.fecha)}</td><td className="muted">{dm(x.corte)} ({x.horizonte} d)</td>
          <td className="num">{N(x.demProy)}</td><td className="num">{N(x.demReal)}</td><td className="num">{pct1(x.sin)}</td><td className="num">{pct1(x.con)}</td>
          <td className="num"><b>{x.real === null ? 'sin salidas' : pct1(x.real)}</b></td><td className="num">{pp(x.difCon)}</td></tr>)}</tbody>
      </table>
      <h4>Cómo se calcula</h4>
      <ul className="muted" style={{ fontSize: 12.5, margin: '0 0 4px', paddingLeft: 18 }}>
        <li>Cada día ya pasado del evento se toma como «día de proyección»: se proyecta igual que hoy, con la Base de stock vigente ese día y el ritmo de los días del evento anteriores a él.</li>
        <li>Cada día proyectado que ya cerró (hasta ayer, o hasta el fin + cobertura si el evento terminó) se compara con su participación real: mismo universo y fecha que el dashboard (Tarea, Logística OSR «Y», deptos OSR, fecha de {C.fechaBase === 'salida' ? 'salida' : 'picking'}).</li>
        <li>Error: diferencia promedio, sin signo, en puntos porcentuales. Desvío: promedio con signo (positivo = lo real fue mayor que lo proyectado).</li>
        <li>Se recalcula con los archivos cargados hoy: mide el modelo de proyección, no exactamente lo que se vio en pantalla ese día.</li>
      </ul>
    </details>
  </>);
}

/** Dona de participación (SVG): segmentos con el color de cada CD y leyenda con unidades y % */
function Dona({ items, total, centro }) {
  const r = 52, c = 2 * Math.PI * r;
  let acc = 0;
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
      <svg width="150" height="150" viewBox="0 0 140 140" role="img" aria-label="Participación por CD">
        <circle cx="70" cy="70" r={r} fill="none" stroke="var(--line)" strokeWidth="20" />
        {items.map(([k, v]) => { const f = total ? v / total : 0; const el = <circle key={k} cx="70" cy="70" r={r} fill="none" stroke={`var(${colCd(k)})`} strokeWidth="20"
          strokeDasharray={`${Math.max(0, f * c - 2)} ${c}`} strokeDashoffset={-acc * c} transform="rotate(-90 70 70)"><title>{`${k}: ${N(v)} u. · ${pct1(f)}`}</title></circle>; acc += f; return el; })}
        <text x="70" y="66" textAnchor="middle" style={{ font: '700 17px var(--display)', fill: 'var(--ink)' }}>{centro[0]}</text>
        <text x="70" y="84" textAnchor="middle" style={{ font: '500 11px var(--body)', fill: 'var(--muted)' }}>{centro[1]}</text>
      </svg>
      <table className="ger-tabla" style={{ flex: 1, minWidth: 180 }}><tbody>{items.map(([k, v]) => (
        <tr key={k}><td><i style={{ display: 'inline-block', width: 9, height: 9, borderRadius: 5, background: `var(${colCd(k)})`, marginRight: 6 }} />{k}</td>
          <td className="num"><b>{N(v)}</b></td><td className="num muted">{pct1(total ? v / total : 0)}</td></tr>))}</tbody></table>
    </div>
  );
}

function Tablero({ r, full }) {
  const M = r.metas, A = r.ant, P = r.prod, I = r.inv, G = r.prog, V = r.ventas || {}, O = r.osrB || {};
  const [blq, setBlq] = useState(() => { try { return localStorage.getItem('ger:bloque') || 'ventas'; } catch { return 'ventas'; } });
  const elegir = (k) => { setBlq(k); try { localStorage.setItem('ger:bloque', k); } catch { /* sin almacenamiento */ } };
  // pantalla completa: rota de bloque cada 30 s; se pausa 60 s al mover el mouse, tocar o usar el teclado
  const [quieto, setQuieto] = useState(0);
  useEffect(() => {
    if (!full) return undefined;
    const toque = () => setQuieto(Date.now());
    ['mousemove', 'mousedown', 'touchstart', 'keydown'].forEach((ev) => window.addEventListener(ev, toque, { passive: true }));
    return () => ['mousemove', 'mousedown', 'touchstart', 'keydown'].forEach((ev) => window.removeEventListener(ev, toque));
  }, [full]);
  useEffect(() => {
    if (!full) return undefined;
    const t = setInterval(() => {
      if (Date.now() - quieto < PAUSA_MS) return;
      setBlq((b) => BLOQUES[(BLOQUES.findIndex(([k]) => k === b) + 1) % BLOQUES.length][0]);
    }, ROTA_MS);
    return () => clearInterval(t);
  }, [full, quieto]);
  const mover = (n) => { setQuieto(Date.now()); setBlq((b) => BLOQUES[(BLOQUES.findIndex(([k]) => k === b) + n + BLOQUES.length) % BLOQUES.length][0]); };
  const pausado = full && Date.now() - quieto < PAUSA_MS;

  const cdsAlm = [...new Set(r.alm.filas.map((x) => x.cd))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const colorCdAlm = (cd) => css(COL_CD[cd] || COLOR_CD[Math.max(0, cdsAlm.indexOf(cd)) % COLOR_CD.length]);
  const promDia = (u, dias) => div(u, dias);
  const linea = (label, data, color, extra = {}) => ({ type: 'line', label, data, borderColor: css(color), backgroundColor: css(color), borderWidth: 2, pointRadius: 2.5, tension: 0.25, ...extra });
  // participación del OSR como en Participación por CD (Tarea, solo «Y», deptos OSR, temporada según la fecha); si no hay, sobre la venta total
  const PT = V.part, pctPart = PT ? PT.pct : V.pctOsr;
  const estPart = V.target && pctPart !== null && pctPart !== undefined ? estadoDe(pctPart, V.target, V.target - 0.1) : null;

  // ---------- franja superior: 6 indicadores ----------
  const franja = (
    <div className="ger-kpis">
      <KpiEj titulo="Venta del período" valor={V.u ? N(V.u) : '—'}
        sub={V.dias ? <>{N(V.uDia)} u. por día · {N(V.dias)} días<br />{(V.tipos || []).map((t) => `${t === 'TAREA' ? 'Tarea' : 'Etiqueta'} ${pct1(div(V.porTipo[t], V.u))}`).join(' · ')}</> : 'Sin Picking por CD en el período'}
        delta={<Delta v={V.uDia} ant={V.ant?.uDia} />} to="/gestion/participacion" />
      <KpiEj titulo={`Participación ${V.osr || 'OSR'} en la venta`} anillo={pctPart} meta={V.target} estado={estPart}
        sub={PT ? <span title={PT.filtros}>{N(PT.obj)} de {N(PT.u)} u. (Tarea, SKU «Y», deptos OSR){V.target ? <><br />target {pct1(V.target)}{V.targetProy ? ` · proyección ${pct1(V.targetProy)}` : ''}</> : null}</span>
          : V.dias ? <>{N(V.porCd?.[V.osr] || 0)} de {N(V.u)} u.{V.target ? <><br />target {pct1(V.target)}</> : null}</> : 'Sin datos'}
        delta={<Delta v={pctPart} ant={PT ? PT.ant : V.ant?.pctOsr} tasa />} to="/gestion/participacion" />
      <KpiEj titulo="Cumplimiento productivo" anillo={P.pct} meta={M.cumplimiento} estado={estadoDe(P.pct, M.cumplimiento, M.umbral)}
        sub={P.dias ? <>{N(P.u)} de {N(P.meta)} u.<br />meta {pct1(M.cumplimiento)} · {N(P.dias)} días</> : 'Sin producción cargada'}
        delta={<Delta v={P.pct} ant={A.prod.pct} tasa />} to="/control" />
      <KpiEj titulo="Unidades almacenadas" valor={N(r.alm.u)}
        sub={r.alm.dias ? <>{N(r.alm.lpn)} LPN<br />{N(promDia(r.alm.u, r.alm.dias))} u. por día</> : 'Sin almacenado en el período'}
        delta={<Delta v={promDia(r.alm.u, r.alm.dias)} ant={promDia(A.alm.u, A.alm.dias)} />} to="/recepcion" />
      <KpiEj titulo="ERI · exactitud de inventario" anillo={I.eri} meta={M.eri} estado={estadoDe(I.eri, M.eri, M.eriCritico)}
        sub={I.dias ? <>meta {pct1(M.eri)}<br />{N(I.unidSis)} u. en {N(I.dias)} días de toma</> : 'Sin toma en el período'}
        delta={<Delta v={I.eri} ant={A.inv.eri} tasa />} to="/inventario/dashboard" />
      <KpiEj titulo="ERU · exactitud de ubicación" anillo={I.eru} meta={M.eru} estado={estadoDe(I.eru, M.eru, M.eruCritico)}
        sub={I.dias ? <>meta {pct1(M.eru)}<br />{N(I.ubicOk)} de {N(I.ubicaciones)} ubic.</> : 'Sin toma en el período'}
        delta={<Delta v={I.eru} ant={A.inv.eru} tasa />} to="/inventario/dashboard" />
    </div>
  );

  // ---------- bloque Ventas ----------
  const ventas = () => {
    if (V.error) return sinDatos(`Ventas: ${V.error}`);
    if (!V.dias) return sinDatos('Sin Picking por CD cargado en el período (Sloting → Participación por CD).');
    const porTipo = {
      labels: V.porDia.map((x) => dm(x.fecha)),
      datasets: [...V.tipos.map((t, i) => ({ label: t === 'TAREA' ? 'Tarea' : 'Etiqueta', data: V.porDia.map((x) => x.porTipo[t] || 0), backgroundColor: css(i ? '--yellow' : '--blue'), borderRadius: 3, borderSkipped: false, maxBarThickness: 30 }))],
    };
    const DP = PT ? PT.porDia : V.porDia.map((x) => ({ fecha: x.fecha, pct: x.pctOsr }));
    const partDia = {
      labels: DP.map((x) => dm(x.fecha)),
      datasets: [linea(`${V.osr}`, DP.map((x) => x.pct), '--teal', { borderWidth: 3, pointRadius: 4 }),
        ...(PT ? [linea('Venta total', DP.map((x) => V.porDia.find((d) => d.fecha === x.fecha)?.pctOsr ?? null), '--slate', { borderDash: [3, 3], pointRadius: 0, borderWidth: 1.5 })] : []),
        ...(V.target ? [linea(`Target ${pct1(V.target)}`, DP.map(() => V.target), '--muted', { borderDash: [6, 4], pointRadius: 0, borderWidth: 1.5 })] : []),
        ...(V.targetProy ? [linea(`Proyección ${pct1(V.targetProy)}`, DP.map(() => V.targetProy), '--green', { borderDash: [2, 4], pointRadius: 0, borderWidth: 1.5 })] : [])],
    };
    // participación por CD y top deptos: los de Participación por CD (mismos filtros); sin esa simulación, la venta total
    const cds = PT ? PT.porCd.filter((c) => c.u > 0).map((c) => [c.cd, c.u]) : V.cds.map((c) => [c, V.porCd[c] || 0]);
    const totCds = cds.reduce((a, [, u]) => a + u, 0);
    const DEP = PT ? PT.deptos : V.deptos;
    const maxD = Math.max(1, ...DEP.map((d) => d.u));
    return (<>
      <div className="grid">
        <Card className="s7" title="Venta por día y tipo de picking" actions={verDetalle('/gestion/participacion')}>
          <div className="ger-mini">{V.tipos.map((t) => <span key={t}><b>{N(V.porTipo[t])}</b> u. {t === 'TAREA' ? 'Tarea' : 'Etiqueta'} <small className="muted">{pct1(div(V.porTipo[t], V.u))}</small></span>)}<span><b>{N(V.u)}</b> u. en total</span></div>
          <p className="muted ger-nota" style={{ margin: '0 0 4px' }}>Picking por CD, total del archivo (todos los SKU y deptos, sin CANCELLED), como en Abastecimiento en evento.</p>
          <Grafico apilado alto={220} label="Unidades vendidas por día y tipo de picking" datos={porTipo} />
        </Card>
        <Card className="s5" title="Participación por CD" actions={verDetalle('/gestion/participacion')}>
          <Dona items={cds} total={totCds} centro={[pct1(PT ? PT.pct : V.pctOsr), `${V.osr} en la venta`]} />
          {PT && <p className="muted ger-nota">Igual que Participación por CD: {PT.filtros}.</p>}
        </Card>
      </div>
      <div className="grid">
        <Card className="s4" title={`Participación del ${V.osr} por día`} actions={verDetalle('/gestion/participacion')}>
          {PT && <p className="muted" style={{ margin: '-4px 0 6px', fontSize: 12 }}>Tarea · SKU «Y» · deptos OSR (como Participación por CD)</p>}
          <Grafico alto={300} label={`Participación del ${V.osr} en la venta de cada día`} datos={partDia}
            opciones={{ scales: { y: { ...pctEje, min: 0, max: 1 } }, plugins: { ...tipPct.plugins, legend: { position: 'bottom', labels: { boxWidth: 10, boxHeight: 10, font: { size: 11 } } } } }} />
        </Card>
        <Card className="s4" title={PT ? 'Top 10 deptos OSR por venta' : 'Top 10 deptos por venta'} actions={verDetalle('/gestion/participacion')}>
          <div className="ger-dep">
            <div className="ger-dep-h"><span>Depto</span><span /><span className="num">Unid.</span><span className="num">% {V.osr}</span></div>
            {DEP.map((d) => (
              <div key={d.depto} className="ger-dep-f">
                <span className="ger-top-n" title={d.depto}>{d.depto}</span>
                <span className="ger-top-b"><i style={{ width: `${(d.u / maxD) * 100}%`, background: 'var(--teal)' }} /></span>
                <b className="num">{N(d.u)}</b>
                <span className="num" style={{ color: V.target && d.pctOsr >= V.target ? 'var(--green)' : 'var(--muted)' }} title={`% de la venta del depto que sale del ${V.osr}`}>{pct1(d.pctOsr)}</span>
              </div>))}
          </div>
        </Card>
        <Card className="s4" title="Pedidos por región (ahora)" actions={verDetalle('/mapa')}><MapaRegiones /></Card>
      </div>
    </>);
  };

  // ---------- bloque OSR ----------
  const osr = () => {
    if (O.error) return sinDatos(`OSR: ${O.error}`);
    const S = O.serie || [];
    if (!S.length) return sinDatos('Sin Bases de stock ni fotos de KiSoft en el período.');
    const stockOsr = {
      labels: S.map((x) => dm(x.fecha)),
      datasets: [{ label: `Unidades en ${O.osr}`, data: S.map((x) => x.uOsr), backgroundColor: css('--teal'), borderRadius: 3, maxBarThickness: 26, yAxisID: 'y' }],
    };
    const part = {
      labels: S.map((x) => dm(x.fecha)),
      datasets: [linea('% de la venta', S.map((x) => x.pctVenta), '--teal', { spanGaps: true }), linea('% del stock apto OSR', S.map((x) => x.pctStock), '--violet', { spanGaps: true }),
        ...(O.target ? [linea(`Target venta ${pct1(O.target)}`, S.map(() => O.target), '--muted', { borderDash: [6, 4], pointRadius: 0, borderWidth: 1.5 })] : []),
        ...(O.targetProy ? [linea(`Proyección ${pct1(O.targetProy)}`, S.map(() => O.targetProy), '--green', { borderDash: [2, 4], pointRadius: 0, borderWidth: 1.5 })] : [])],
    };
    const C = O.capacidad, U = O.ultimo, Pr = O.primero;
    const tot = [...S].reverse().find((x) => x.totes);
    return (<>
      <div className="ger-sec" style={{ marginTop: 0 }}><div><span className="ger-sec-t">{O.osr} hoy</span>{U && <span className="muted">Base del {dm(U.fecha)}</span>}</div></div>
      <div className="ger-kpis" style={{ marginTop: 0 }}>
        {C ? <KpiEj titulo="Ocupación de posiciones" anillo={C.ocup} meta={0.85} estado={C.ocup > 0.9 ? 'bad' : C.ocup > 0.85 ? 'mid' : 'ok'}
          chip={C.ocup > 0.9 ? ['✕', 'Sobre 90%'] : C.ocup > 0.85 ? ['!', 'Sobre 85%'] : ['✓', 'Bajo 85%']}
          sub={<>{N(C.occupied)} de {N(C.positions)} posiciones<br />{N(C.libre)} libres<br />meta ≤ 85,0%</>} to="/gestion/osr" />
          : <KpiEj titulo="Ocupación de posiciones" valor="—" sub="Sin capacidad del OSR cargada" />}
        {U && <KpiEj titulo={`Unidades en el ${O.osr}`} valor={N(U.uOsr)} sub={<>{N(U.skusOsr)} SKU</>}
          delta={Pr && Pr.fecha !== U.fecha ? pie(<><span className={U.uOsr >= Pr.uOsr ? '' : 'warn'}>{U.uOsr >= Pr.uOsr ? '▲ +' : '▼ −'}{N(Math.abs(U.uOsr - Pr.uOsr))} u.</span> vs {dm(Pr.fecha)}</>) : null} to="/gestion/stock" />}
        {tot && <KpiEj titulo="Totes con stock" valor={N(tot.totes)} sub={<>KiSoft<br />al {dm(tot.fecha)}</>} to="/gestion/osr" />}
      </div>
      <div className="grid" style={{ marginTop: 12 }}>
        <Card className="s6" title={`Unidades en el ${O.osr} por día`} actions={verDetalle('/gestion/osr-historia')}>
          <Grafico alto={230} leyenda={false} label={`Unidades en ${O.osr} por Base de stock`} datos={stockOsr} opciones={{ scales: { y: { beginAtZero: false } } }} />
        </Card>
        <Card className="s6" title={`Participación del ${O.osr}: venta y stock`} actions={verDetalle('/gestion/osr-historia')}>
          <Grafico alto={230} label={`Participación del ${O.osr} en la venta y en el stock`} datos={part} opciones={{ scales: { y: { ...pctEje, min: 0, max: 1 } }, ...tipPct }} />
        </Card>
      </div>
      <EventoOsr P={r.proyEv} E={r.slowEv} />
      <ProyVsReal />
    </>);
  };

  // ---------- bloque Almacenamiento (producción, desvíos, pendiente y almacenado) ----------
  const alm = () => {
    const tendProd = {
      labels: P.porDia.map((x) => dm(x.fecha)),
      datasets: [
        { type: 'line', label: `Meta ${pct1(M.cumplimiento)}`, data: P.porDia.map(() => M.cumplimiento), borderColor: css('--muted'), borderDash: [6, 4], borderWidth: 2, pointRadius: 0, order: 0 },
        { label: 'Cumplimiento', data: P.porDia.map((x) => x.pct), backgroundColor: P.porDia.map((x) => css(x.pct >= M.cumplimiento ? '--green' : x.pct >= M.umbral ? '--yellow' : '--red')), borderRadius: 4, maxBarThickness: 36, order: 1 }
      ]
    };
    const fases = { labels: P.fases.map((x) => x.fase), datasets: [{ label: 'Cumplimiento', data: P.fases.map((x) => x.pct), backgroundColor: P.fases.map((x) => css(x.pct >= M.cumplimiento ? '--green' : x.pct >= M.umbral ? '--yellow' : '--red')), borderRadius: 4, maxBarThickness: 26 }] };
    const diasAlm = [...new Set(r.alm.filas.map((x) => x.fecha))];
    const almD = { labels: diasAlm.map(dm), datasets: cdsAlm.map((cd) => ({ label: cd, data: diasAlm.map((f) => r.alm.filas.find((x) => x.fecha === f && x.cd === cd)?.u || 0), backgroundColor: colorCdAlm(cd), borderRadius: 3, borderSkipped: false, maxBarThickness: 36 })) };
    const causas = r.dev.causas.slice(0, 5), maxC = Math.max(1, ...causas.map((x) => x.brecha));
    return (<>
      <div className="grid">
        <Card className="s5" title="Unidades almacenadas por día y CD" actions={verDetalle('/recepcion')}>
          {diasAlm.length ? <Grafico apilado alto={230} label="Unidades almacenadas por día y CD" datos={almD} /> : sinDatos('Sin almacenado cargado en el período.')}
        </Card>
        <Card className="s3" title="Por almacenar ahora" actions={verDetalle('/almacenamiento')}>
          {r.pend ? <div className="ger-stack">
            <div><small>LPN pendientes</small><b>{N(r.pend.lpn)}</b></div><div><small>Unidades</small><b>{N(r.pend.u)}</b></div>
            <div><small>Valor</small><b>{$M(r.pend.valor)}</b></div>
            <div><small>Con más de {N(M.minUbicar ?? 90)} min</small><b className={r.pend.antiguos ? 'warn' : ''}>{N(r.pend.antiguos)}</b></div>
            {r.pend.corte && <p className="muted ger-nota">Última carga: {dmy(r.pend.corte.slice(0, 10))} {hhmm(r.pend.corte)}</p>}
          </div> : sinDatos('Sin carga de lo pendiente por almacenar.')}
        </Card>
        <Card className="s4" title="Productividad" actions={verDetalle('/control')}>
          <div className="ger-stack">
            <div><small>U. por persona-hora</small><b>{P.prod === null ? '—' : N(P.prod)}</b></div>
            <div><small>Personas-hora</small><b>{N(P.personasHora)}</b></div>
          </div>
          <Delta v={P.prod} ant={A.prod.prod} />
        </Card>
      </div>
      <div className="grid">
        <Card className="s5" title="Cumplimiento productivo por día" actions={verDetalle('/control')}>
          {P.porDia.length ? <Grafico alto={220} label="Cumplimiento productivo por día contra la meta" datos={tendProd} opciones={{ scales: { y: pctEje }, ...tipPct }} /> : sinDatos('Sin producción cargada en el período.')}
        </Card>
        <Card className="s3" title="Cumplimiento por fase" actions={verDetalle('/control')}>
          {P.fases.length ? <Grafico horizontal alto={220} leyenda={false} label="Cumplimiento por fase contra la meta" datos={fases}
            opciones={{ scales: { x: pctEje }, plugins: { tooltip: { callbacks: { label: (c) => { const x = P.fases[c.dataIndex]; return `${pct1(x.pct)} · ${N(x.u)} de ${N(x.meta)} u.`; } } } } }} /> : sinDatos('Sin producción cargada.')}
        </Card>
        <Card className="s4" title="Top 5 causas de desvío" actions={verDetalle('/cierre')}>
          {causas.length ? <>
            <div className="ger-mini"><span><b>{N(r.dev.brecha)}</b> u. de brecha</span><span><b>{N(r.dev.desvios)}</b> desvíos</span><span><b>{N(r.dev.turnosCerrados)}</b> turnos cerrados</span></div>
            <ol className="ger-top">{causas.map((c) => (
              <li key={c.causa}><span className="ger-top-n">{c.causa}</span><span className="ger-top-b"><i style={{ width: `${(c.brecha / maxC) * 100}%` }} /></span>
                <span className="num"><b>{N(c.brecha)} u.</b> <small className="muted">{pct1(div(c.brecha, r.dev.brecha))}</small></span></li>))}</ol>
          </> : sinDatos('Sin desvíos registrados en el período.')}
        </Card>
      </div>
    </>);
  };

  // ---------- bloque Inventario ----------
  const inv = () => {
    const invD = {
      labels: I.porDia.map((x) => dm(x.fecha)),
      datasets: [linea('ERI', I.porDia.map((x) => x.eri), '--blue'), linea('ERU', I.porDia.map((x) => x.eru), '--teal'),
        linea(`Meta ERI ${pct1(M.eri)}`, I.porDia.map(() => M.eri), '--muted', { borderDash: [6, 4], pointRadius: 0, borderWidth: 1.5 })]
    };
    const minInv = Math.min(0.9, ...I.porDia.flatMap((x) => [x.eri, x.eru]).filter((v) => v !== null)) - 0.01;
    const stock = { labels: r.stock.serie.map((x) => dm(x.fecha)), datasets: [linea('Unidades en stock', r.stock.serie.map((x) => x.u), '--violet', { fill: true, backgroundColor: 'transparent' })] };
    const mov = { labels: r.mov.serie.map((x) => dm(x.fecha)), datasets: [
      { label: 'Dentro del mismo CD', data: r.mov.serie.map((x) => x.traslados - x.entre_cd), backgroundColor: css('--blue'), borderRadius: 3, borderSkipped: false, maxBarThickness: 32 },
      { label: 'Entre CD', data: r.mov.serie.map((x) => x.entre_cd), backgroundColor: css('--yellow'), borderRadius: 3, borderSkipped: false, maxBarThickness: 32 }] };
    return (<>
      <div className="grid">
        <Card className="s5" title="ERI y ERU por día de toma" actions={verDetalle('/inventario/dashboard')}>
          {I.porDia.length ? <Grafico alto={220} label="ERI y ERU por día de toma" datos={invD} opciones={{ scales: { y: { ...pctEje, beginAtZero: false, min: Math.max(0, Math.floor(minInv * 100) / 100), max: 1 } }, ...tipPct }} /> : sinDatos('Sin toma de inventario en el período.')}
        </Card>
        <Card className="s3" title="Accuracy programación CE" actions={verDetalle('/inventario/dashboard')}>
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6 }}>
            <Anillo v={G?.accOrig} meta={M.programacion} estado={G ? estadoDe(G.accOrig, M.programacion, M.programacion * 0.8) : null} tam={120} />
            <div className="muted" style={{ fontSize: 13, textAlign: 'center' }}>{G ? <>meta {pct1(M.programacion)} · con re-programación {pct1(G.accVig)}<br />{N(G.enOrig)} de {N(G.evaluables)} ubicaciones en la fecha programada</> : 'Sin toma de CE en el período'}</div>
            <Delta v={G?.accOrig} ant={A.prog?.accOrig} tasa />
          </div>
        </Card>
        <Card className="s4" title="Inventario por CD" actions={verDetalle('/inventario/dashboard')}>
          {I.porCd.length ? (
            <table className="ger-tabla"><thead><tr><th>CD</th><th className="num">ERI</th><th className="num">ERU</th><th className="num" title="Sobrante − faltante">Neto u.</th><th className="num" title="Sobrante + faltante">Absoluto u.</th></tr></thead>
              <tbody>{I.porCd.map((x) => (
                <tr key={x.cd}><td>{x.cd}</td>
                  <td className={`num ${x.eri < M.eriCritico ? 'warn' : x.eri >= M.eri ? 'ok' : ''}`}>{pct1(x.eri)}</td>
                  <td className={`num ${x.eru < M.eruCritico ? 'warn' : x.eru >= M.eru ? 'ok' : ''}`}>{pct1(x.eru)}</td>
                  <td className={`num ${x.neto < 0 ? 'warn' : ''}`}>{x.neto > 0 ? '+' : x.neto < 0 ? '−' : ''}{N(Math.abs(x.neto))}</td>
                  <td className="num">{N(x.abs)}</td></tr>))}</tbody></table>
          ) : sinDatos('Sin toma de inventario en el período.')}
        </Card>
      </div>
      <div className="grid">
        <Card className="s6" title="Stock en la Base" actions={verDetalle('/gestion/stock')}>
          {r.stock.ultimo ? <>
            <div className="ger-mini"><span><b>{N(r.stock.ultimo.u)}</b> u.</span><span><b>{$M(r.stock.ultimo.valor)}</b></span><span><b>{N(r.stock.ultimo.skus)}</b> SKU</span><span className="muted">al {dm(r.stock.ultimo.fecha)}</span></div>
            <Grafico alto={190} leyenda={false} label="Unidades en stock por día" datos={stock} opciones={{ scales: { y: { beginAtZero: false } } }} />
          </> : sinDatos('Sin Base de stock cargada en el período.')}
        </Card>
        <Card className="s6" title="Movimientos internos por día" actions={verDetalle('/inventario/movimientos')}>
          {r.mov.serie.length ? <>
            <div className="ger-mini"><span><b>{N(r.mov.traslados)}</b> cambios de ubicación</span><span><b>{N(r.mov.entreCd)}</b> entre CD</span></div>
            <Grafico apilado alto={190} label="Cambios de ubicación por día (sin ventas)" datos={mov} />
          </> : sinDatos('Sin fotos de stock consecutivas en el período.')}
        </Card>
      </div>
    </>);
  };

  // ---------- bloque Servicio: OTIF por reclamos y Fill rate ----------
  const servicio = () => {
    const S = r.serv || {}, OT = S.otif || {}, FR = S.fill || {};
    if (S.error) return sinDatos(`Servicio: ${S.error}`);
    const ejePct = (min) => ({ ticks: { callback: (v) => pct2(v) }, min, max: 1 });
    const tip2 = { plugins: { tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${pct2(c.parsed.y)}` } } } };
    // OTIF por semana de despacho; las semanas en maduración van punteadas (sus reclamos aún no llegan)
    const SEM = OT.porSemana || [];
    const inmadura = (ctx) => (SEM[ctx.p1DataIndex] && !SEM[ctx.p1DataIndex].madura ? [5, 4] : undefined);
    const lnS = (label, k, color, extra = {}) => linea(label, SEM.map((x) => x[k]), color, { segment: { borderDash: inmadura }, pointStyle: SEM.map((x) => (x.madura ? 'circle' : 'rectRot')), ...extra });
    const minOt = Math.min(M.otif ?? 1, ...SEM.flatMap((x) => [x.otif, x.onTime, x.inFull]).filter((v) => v !== null && v !== undefined));
    const otSem = { labels: SEM.map((x) => `sem. ${dm(x.semana)}`), datasets: [
      lnS('OTIF', 'otif', '--blue', { borderWidth: 3, pointRadius: 4 }), lnS('On time', 'onTime', '--teal'), lnS('In full', 'inFull', '--violet'),
      linea(`Meta ${pct1(M.otif)}`, SEM.map(() => M.otif), '--muted', { borderDash: [6, 4], pointRadius: 0, borderWidth: 1.5 })] };
    const FD = FR.porDia || [];
    const minFr = Math.min(M.fillRate ?? 1, ...FD.flatMap((x) => [x.frLineas, x.frUnidades, x.frPedidos]).filter((v) => v !== null && v !== undefined));
    const frDia = { labels: FD.map((x) => dm(x.fecha)), datasets: [
      linea('Por líneas', FD.map((x) => x.frLineas), '--blue', { borderWidth: 3, pointRadius: 3 }),
      ...(FR.conQty ? [linea('Por unidades', FD.map((x) => x.frUnidades), '--teal')] : []),
      linea('Por pedidos', FD.map((x) => x.frPedidos), '--violet'),
      linea(`Meta ${pct1(M.fillRate)}`, FD.map(() => M.fillRate), '--muted', { borderDash: [6, 4], pointRadius: 0, borderWidth: 1.5 })] };
    const piso = (m) => Math.max(0, Math.floor((m - 0.002) * 200) / 200);
    const sinFill = !FR.dias;
    return (<>
      <div className="ger-kpis">
        <KpiEj titulo="OTIF por reclamos" anillo={OT.otif} meta={M.otif} estado={estadoDe(OT.otif, M.otif, M.otif - 0.005)}
          sub={OT.pedidos ? <>{pct2(OT.otif)} · {N(OT.pedidos - OT.fallas)} de {N(OT.pedidos)} pedidos sin reclamo<br />meta {pct2(M.otif)} · {N(OT.diasMaduros)} días maduros</> : 'Sin despachos maduros en el período'}
          delta={<Delta v={OT.otif} ant={OT.ant?.otif} tasa />} />
        <KpiEj titulo="On time (reclamos)" anillo={OT.onTime} meta={M.otif} estado={estadoDe(OT.onTime, M.otif, M.otif - 0.005)}
          sub={OT.pedidos ? <>{pct2(OT.onTime)} · {N(OT.atraso)} con reclamo de atraso<br />{N(OT.atrasoCd)} salieron del CD el día comprometido o después</> : '—'}
          delta={<Delta v={OT.onTime} ant={OT.ant?.onTime} tasa />} />
        <KpiEj titulo="In full (reclamos)" anillo={OT.inFull} meta={M.otif} estado={estadoDe(OT.inFull, M.otif, M.otif - 0.005)}
          sub={OT.pedidos ? <>{pct2(OT.inFull)} · {N(OT.incompleto)} incompletos, equivocados o dañados</> : '—'}
          delta={<Delta v={OT.inFull} ant={OT.ant?.inFull} tasa />} />
        <KpiEj titulo="Fill rate (líneas)" anillo={sinFill ? null : FR.frLineas} meta={M.fillRate} estado={sinFill ? null : estadoDe(FR.frLineas, M.fillRate, M.fillRate - 0.02)}
          sub={sinFill ? 'Vuelve a cargar Picking por CD para calcularlo' : <>{pct2(FR.frLineas)} · {N(FR.lineasAnul)} de {N(FR.lineas)} líneas canceladas<br />meta {pct1(M.fillRate)} · {N(FR.dias)} días de salida</>}
          delta={sinFill ? null : <Delta v={FR.frLineas} ant={FR.ant?.frLineas} tasa />} to="/gestion/participacion" />
        <KpiEj titulo="Fill rate (unidades)" anillo={sinFill || !FR.conQty ? null : FR.frUnidades} meta={M.fillRate} estado={sinFill || !FR.conQty ? null : estadoDe(FR.frUnidades, M.fillRate, M.fillRate - 0.02)}
          sub={sinFill ? '—' : !FR.conQty ? 'El archivo de Picking por CD no trae la columna QTY (lo pedido)' : <>{pct2(FR.frUnidades)} · {N(FR.uPick)} de {N(FR.uPedida)} u. pedidas<br />{N(FR.uAnul)} u. canceladas</>}
          delta={sinFill || !FR.conQty ? null : <Delta v={FR.frUnidades} ant={FR.ant?.frUnidades} tasa />} />
        <KpiEj titulo="Fill rate (pedidos completos)" anillo={sinFill ? null : FR.frPedidos} meta={M.fillRate} estado={sinFill ? null : estadoDe(FR.frPedidos, M.fillRate, M.fillRate - 0.02)}
          sub={sinFill ? '—' : <>{pct2(FR.frPedidos)} · {N(FR.pedidosIncompletos)} de {N(FR.pedidos)} pedidos con alguna línea cancelada</>}
          delta={sinFill ? null : <Delta v={FR.frPedidos} ant={FR.ant?.frPedidos} tasa />} />
      </div>
      <div className="grid" style={{ marginTop: 12 }}>
        <Card className="s7" title="OTIF por reclamos por semana de despacho" actions={verDetalle('/auditoria')}>
          {SEM.length ? <Grafico alto={240} label="OTIF, On time e In full por semana de despacho; punteado = semanas en maduración" datos={otSem} opciones={{ scales: { y: ejePct(piso(minOt)) }, ...tip2 }} />
            : sinDatos('Sin despachos de Active en el período.')}
          <p className="muted ger-nota" style={{ margin: '6px 0 0' }}>Pedidos despachados (LOAD en Active) sin reclamo de atraso (On time) ni de despacho incompleto, equivocado o dañado (In full). Mide lo que el cliente reclamó, no todos los incumplimientos.
            {OT.ultimaCarga ? ` Última carga de reclamos: ${dmy(OT.ultimaCarga)}; lo despachado después del ${dmy(OT.corte)} está en maduración (punteado: sus reclamos aún llegan, ${N(OT.pedidosMaduracion)} pedidos) y no entra en los indicadores.` : ''}</p>
        </Card>
        <Card className="s5" title="Reclamos de despacho del período">
          {(OT.porSubtipo || []).length ? <div className="tscroll"><table>
            <thead><tr><th>Tipo de reclamo</th><th className="num">Pedidos</th><th>Cuenta en</th><th className="num">Salió tarde del CD</th></tr></thead>
            <tbody>{OT.porSubtipo.map((x) => <tr key={x.subtipo}><td>{x.subtipo}</td><td className="num">{N(x.pedidos)}</td><td>{x.cuenta}</td><td className="num">{x.cuenta === 'On time' ? N(x.cd) : '—'}</td></tr>)}</tbody>
          </table></div> : sinDatos('Sin reclamos de despacho de pedidos despachados en el período.')}
          <p className="muted ger-nota" style={{ margin: '6px 0 0' }}>Incluye los días en maduración. «Salió tarde del CD»: el cartón reclamado se cargó el día comprometido o después; el resto de los atrasos se produjo en el transporte. Desconocimiento de entrega no entra en el OTIF.</p>
        </Card>
        <Card className="s12" title="Fill rate por día de salida" actions={verDetalle('/gestion/participacion')}>
          {FD.length ? <Grafico alto={220} label="Fill rate por líneas, unidades y pedidos por día de salida" datos={frDia} opciones={{ scales: { y: ejePct(piso(minFr)) }, ...tip2 }} />
            : sinDatos('Sin Fill rate en el período: vuelve a cargar los archivos de Picking por CD (Datos → Cargas). Desde ahora cada carga guarda también las líneas canceladas.')}
          <p className="muted ger-nota" style={{ margin: '6px 0 0' }}>Del Picking por CD: líneas cerradas (pickeadas o canceladas) de cada día de salida; las que aún no se pickean no entran. Por líneas = líneas no canceladas ÷ líneas cerradas; por unidades = QTY_PICKING ÷ QTY; por pedidos = pedidos sin ninguna línea cancelada ÷ pedidos.</p>
        </Card>
      </div>
    </>);
  };

  const CONTENIDO = { ventas, osr, alm, inv, serv: servicio };
  return (
    <>
      {franja}
      <div className="row spread" style={{ margin: '14px 0 6px', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <div className="seg-inv" role="tablist" aria-label="Bloques del dashboard">
          {BLOQUES.map(([k, n]) => <button key={k} type="button" role="tab" aria-pressed={blq === k} aria-selected={blq === k} onClick={() => { setQuieto(Date.now()); elegir(k); }}>{n}</button>)}
        </div>
        {full && <div className="row" style={{ gap: 6, alignItems: 'center' }}>
          <span className="muted" style={{ fontSize: 12.5 }}>{pausado ? 'Rotación en pausa (se reanuda sola)' : 'Rota cada 30 s'}</span>
          <button type="button" className="btn" onClick={() => mover(-1)} aria-label="Bloque anterior">◀</button>
          <button type="button" className="btn" onClick={() => mover(1)} aria-label="Bloque siguiente">▶</button>
        </div>}
      </div>
      {CONTENIDO[blq] ? CONTENIDO[blq]() : ventas()}
    </>
  );
}

/** Mapa de pedidos por región: el mismo del Resumen (pedidos de la foto vigente, con los filtros de pedidos) */
function MapaRegiones() {
  const { snap, filtros } = useApp();
  const nav = useNavigate();
  if (!snap?.pedidos) return sinDatos('Sin pedidos en la foto vigente.');
  const reg = regionesDe(filtrar(snap.pedidos, filtros));
  const ranked = Object.entries(reg).filter(([, v]) => v.qty).sort((a, b) => b[1].qty - a[1].qty);
  const rmax = Math.max(1, ...ranked.map(([, v]) => v.qty));
  return (
    <div className="mapbox" style={{ minHeight: 0 }}>
      <MapaChile valores={reg} onSelect={(k) => nav(`/mapa?region=${k}`)} />
      <div className="rlist">
        {ranked.slice(0, 8).map(([k, v]) => (
          <button key={k} type="button" onClick={() => nav(`/mapa?region=${k}`)}><span>{REGIONES[k] || k}</span><b>{N(v.qty)}</b><i style={{ width: `${(v.qty / rmax) * 100}%` }} /></button>))}
        <span className="muted" style={{ fontSize: 12, marginTop: 4 }}>Unidades por región de destino · foto vigente</span>
      </div>
    </div>
  );
}
