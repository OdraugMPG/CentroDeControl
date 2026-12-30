// Sloting → Stock general: el stock de todos los CD con la Base de stock del día (unidades, SKU, ubicaciones, valor, variación
// contra la Base anterior, stock sin venta y antiguo), apertura por depto, piso, temporada y Logística OSR, evolución por CD
// con todas las Bases cargadas y el stock de cada SKU por CD.
import React, { useEffect, useState } from 'react';
import { api, qs, urlApi, fmt, fFecha } from './api.js';
import { toast } from './ui.jsx';
import Grafico from '../../components/Grafico.jsx';
import { css } from '../../lib/fmt.js';
import SelDeptos from './SelDeptos.jsx';
import { useRecordado, guardarRecordado } from '../../lib/recordar.js';
import { useNavigate } from 'react-router-dom';

// color fijo por CD (en el orden de la lista de CD de la Base, no del ranking, para que no cambie al filtrar)
const COLORES = ['--blue', '--violet', '--teal', '--yellow', '--green', '--red', '--slate'];
const pc = (v, d = 1) => `${fmt(v * 100, d)}%`;
// detalle bajo el resumen (filtros, indicadores, Por CD y Evolución), en pestañas para no hacer scroll
const SUBS = [['deptos', 'Por departamento'], ['sku', 'SKU'], ['temp', 'Temporada y Logística OSR'], ['piso', 'Por piso']];
const ORDENES = [['u', 'Más unidades'], ['cds', 'En más CD'], ['ubic', 'Más ubicaciones'], ['sinVenta', 'Sin venta primero'], ['antiguo', 'Almacenamiento más antiguo'], ['cob', 'Mayor cobertura']];

// ---- Dispersión de SKU dentro del CD (CD1, CD2 y SHELVING 3) y lo consolidable ----
const CDS_DISP = ['CD1', 'CD2', 'SHELVING 3'];
const ICONO = { pisos: '▤', pasillos: '▥', pasillo: '▦', unica: '■' };
/** Barras horizontales pareadas por nivel (dos series), con el valor al final de cada barra. */
function Pareadas({ filas, series }) {
  const max = Math.max(1, ...filas.flatMap((x) => series.map(([k]) => x[k] || 0)));
  return (
    <div className="disp-bars">
      {filas.map((x) => (
        <div key={x.k} className="disp-fila">
          <div className="disp-nivel"><span aria-hidden="true">{ICONO[x.k]}</span>{x.nombre}</div>
          <div className="disp-pares">
            {series.map(([k, nombre, color, extra]) => (
              <div key={k} className="disp-barra" title={`${x.nombre} · ${nombre}: ${fmt(x[k] || 0)}${extra ? ` · ${extra(x)}` : ''}`}>
                <i style={{ width: `${((x[k] || 0) / max) * 100}%`, background: `var(${color})` }} /><b>{fmt(x[k] || 0)}</b>
              </div>))}
          </div>
        </div>))}
      <div className="disp-leyenda">{series.map(([k, nombre, color]) => <span key={k}><i style={{ background: `var(${color})` }} />{nombre}</span>)}</div>
    </div>
  );
}

function Dispersion({ f, fecha }) {
  const navigate = useNavigate();
  const [d, setD] = useState(null);
  const [cargando, setCargando] = useState(false);
  // CD de la tarjeta (propio): por defecto el del filtro de arriba si es CD1, CD2 o SHELVING 3; si no, todos
  const [cdLoc, setCdLoc] = useRecordado('stockGeneral:dispersion:cd', null);
  const cdEf = cdLoc || (CDS_DISP.includes(f.cd) ? f.cd : 'TODOS');
  const [esc, setEsc] = useRecordado('stockGeneral:dispersion:escenario', 'pot');
  const [med, setMed] = useRecordado('stockGeneral:dispersion:medida', 'ubic');
  const p = { fecha, cd: cdEf === 'TODOS' ? '' : cdEf, deptos: f.deptos, piso: cdEf === f.cd ? f.piso : '', temporada: f.temporada, logOsr: f.logOsr, buscar: f.buscar };
  const clave = JSON.stringify(p);
  useEffect(() => {
    setCargando(true);
    const t = setTimeout(() => api.get('/api/stock/dispersion' + qs(p)).then(setD).catch((e) => toast(e.message, true)).finally(() => setCargando(false)), 300);
    return () => clearTimeout(t);
  }, [clave]);  // eslint-disable-line react-hooks/exhaustive-deps
  // «Simular en detalle»: abre Optimización → Consolidación dentro del CD con el CD (y piso) ya elegidos
  const detalle = (cd) => {
    guardarRecordado('optimizacion:interna', { cd, piso: cd === f.cd ? f.piso || '' : '', estado: '', abc: '', orden: '', dir: '' });
    try { localStorage.setItem('optimizacion:sub', 'interna'); } catch { /* sin almacenamiento */ }
    navigate('/gestion/optimizacion');
  };
  const cdDet = cdEf === 'TODOS' ? 'CD1' : cdEf;
  const cab = (
    <div className="row spread" style={{ alignItems: 'flex-start', gap: 10, flexWrap: 'wrap' }}>
      <div>
        <h3 style={{ margin: 0 }}>Dispersión de SKU y consolidación dentro del CD</h3>
        <p className="note" style={{ margin: '4px 0 0' }}>Con los filtros de arriba (depto, temporada, Logística OSR y búsqueda). <b>Sugerencia aproximada:</b> las ubicaciones no están cubicadas; el espacio se estima con la ubicación del SKU que más unidades guarda.</p>
        <div className="chips" role="group" aria-label="CD de la dispersión" style={{ marginTop: 8 }}>
          {['TODOS', ...CDS_DISP].map((c) => <button key={c} type="button" className="chip" aria-pressed={cdEf === c} onClick={() => setCdLoc(c)}>{c === 'TODOS' ? 'Todos (CD1, CD2, SHELVING 3)' : c}</button>)}
        </div>
      </div>
      <div className="row" style={{ gap: 8, alignItems: 'center' }}>
        {cargando && <span className="note" style={{ margin: 0 }}>Calculando…</span>}
        <button type="button" className="btn" onClick={() => detalle(cdDet)}>Simular en detalle ({cdDet}) →</button>
      </div>
    </div>
  );
  if (!d) return <div className="disp">{cab}</div>;
  if (d.sinDatos) return null;
  if (!d.aplica) return <div className="disp">{cab}<p className="muted" style={{ marginBottom: 0 }}>La consolidación dentro del CD aplica solo a CD1, CD2 y SHELVING 3. Elige uno de ellos (o Todos) en el filtro CD.</p></div>;
  const N = d.niveles, T = d.total, con = N.filter((x) => x.k !== 'unica');
  // actual contra mejora (después de los liberables de hoy o de todo el potencial)
  const M = d.mejora || [], sfx = esc === 'hoy' ? 'Hoy' : 'Pot', kMej = (med === 'ubic' ? 'ubic' : 'skus') + sfx;
  const sumM = (k) => M.reduce((s, x) => s + (x[k] || 0), 0);
  const ubAct = sumM('ubic'), ubMej = sumM('ubic' + sfx);
  const uniAct = M.find((x) => x.k === 'unica')?.skus || 0, uniMej = M.find((x) => x.k === 'unica')?.[`skus${sfx}`] || 0;
  const dispAct = sumM('skus') - uniAct, dispMej = sumM('skus') - uniMej;
  const pcR = (a, b) => (a ? `${fmt(((a - b) / a) * 100, 1)}%` : '—');
  return (
    <div className="disp">
      {cab}
      <div className="row" style={{ gap: 10, alignItems: 'center', flexWrap: 'wrap', marginTop: 12 }}>
        <span className="lbl" style={{ margin: 0 }}>Mejora con</span>
        <div className="chips" role="group" aria-label="Escenario de mejora">
          <button type="button" className="chip" aria-pressed={esc === 'hoy'} onClick={() => setEsc('hoy')}>Liberables hoy</button>
          <button type="button" className="chip" aria-pressed={esc === 'pot'} onClick={() => setEsc('pot')}>Potencial</button>
        </div>
        <span className="lbl" style={{ margin: '0 0 0 8px' }}>Ver</span>
        <div className="chips" role="group" aria-label="Medida">
          <button type="button" className="chip" aria-pressed={med === 'ubic'} onClick={() => setMed('ubic')}>Ubicaciones</button>
          <button type="button" className="chip" aria-pressed={med === 'skus'} onClick={() => setMed('skus')}>SKU</button>
        </div>
      </div>
      <div className="grid-kpi" style={{ marginTop: 10, marginBottom: 0 }}>
        <div className="kpi"><div className="k">Ubicaciones ocupadas</div><div className="v">{fmt(ubAct)} → {fmt(ubMej)}</div><div className="n">se liberan {fmt(ubAct - ubMej)} ({pcR(ubAct, ubMej)})</div></div>
        <div className="kpi"><div className="k">SKU repartidos (2 o más ubic.)</div><div className="v">{fmt(dispAct)} → {fmt(dispMej)}</div><div className="n">{fmt(dispAct - dispMej)} quedan en una sola ubicación ({pcR(dispAct, dispMej)})</div></div>
        <div className="kpi"><div className="k">SKU en pisos distintos</div><div className="v">{fmt(M[0]?.skus || 0)} → {fmt(M[0]?.[`skus${sfx}`] || 0)}</div><div className="n">{esc === 'hoy' ? 'con los movimientos de hoy' : 'con todo el potencial'}</div></div>
      </div>
      <div className="disp-graf">
        <div className="disp-panel">
          <h4>Actual vs mejora <small>{med === 'ubic' ? 'ubicaciones' : 'SKU'} por nivel de dispersión · {esc === 'hoy' ? 'liberables hoy' : 'potencial'}</small></h4>
          <Pareadas filas={M} series={[[med === 'ubic' ? 'ubic' : 'skus', 'Actual', '--blue'], [kMej, esc === 'hoy' ? 'Con liberables hoy' : 'Con el potencial', '--teal']]} />
          <p className="note" style={{ marginBottom: 0 }}>Al consolidar, los SKU bajan de nivel (de pisos distintos a pasillos distintos o a ubicación única) y sus ubicaciones vacías quedan libres.</p>
        </div>
        <div className="disp-panel">
          <h4>Liberables hoy y potencial <small>SKU que se pueden consolidar</small></h4>
          <Pareadas filas={con} series={[['libSkus', 'Liberables hoy', '--blue', (x) => `${fmt(x.libUbic)} ubicaciones se liberan`], ['potSkus', 'Potencial', '--yellow', (x) => `hasta ${fmt(x.potUbic)} ubicaciones`]]} />
        </div>
      </div>
      <div className="disp-oport">
        <div className="disp-oport-t">Principales oportunidades</div>
        {[['pisos', 'entre pisos'], ['pasillos', 'entre pasillos'], ['pasillo', 'en el mismo pasillo']].map(([k, txt]) => { const x = N.find((n) => n.k === k); return (
          <div key={k} className="disp-oport-i"><b>{fmt(x.potSkus)}</b><span>SKU pueden consolidarse {txt}</span><small>{fmt(x.libSkus)} hoy · libera {fmt(x.libUbic)} a {fmt(x.potUbic)} ubic.</small></div>); })}
      </div>
      <div className="tbl" style={{ marginTop: 10 }}><table>
        <thead><tr><th>CD</th>{con.map((x) => <th key={x.k} className="num" colSpan={2}>{x.nombre}<br /><small className="muted">liberables hoy · potencial</small></th>)}<th className="num">Ubic. que se liberan hoy</th><th /></tr></thead>
        <tbody>{d.porCd.map((c) => (
          <tr key={c.cd}><td><b>{c.cd}</b></td>
            {c.niveles.filter((x) => x.k !== 'unica').map((x) => <React.Fragment key={x.k}><td className="num">{fmt(x.libSkus)}</td><td className="num muted">{fmt(x.potSkus)}</td></React.Fragment>)}
            <td className="num">{fmt(c.niveles.reduce((s, x) => s + x.libUbic, 0))}</td>
            <td><button type="button" className="link" onClick={() => detalle(c.cd)}>Simular →</button></td></tr>))}
          {d.porCd.length > 1 && <tr className="tot"><td>Total</td>{con.map((x) => <React.Fragment key={x.k}><td className="num">{fmt(x.libSkus)}</td><td className="num">{fmt(x.potSkus)}</td></React.Fragment>)}<td className="num">{fmt(T.libUbic)}</td><td /></tr>}
        </tbody>
      </table></div>
      <p className="note">Nivel de cada SKU en su CD: <b>pisos distintos</b> (ubicaciones en más de un piso), <b>pasillos distintos</b> (un piso, varias zonas pasillo), <b>mismo pasillo</b> (varias ubicaciones en una zona pasillo) o <b>ubicación única</b>. <b>Liberables hoy</b>: lo que propone Consolidación dentro del CD (ubicación con un solo SKU que se vacía en otra del mismo SKU, en la misma zona y con espacio). <b>Potencial</b>: SKU repartidos con ubicaciones de un solo SKU, sin exigir zona ni espacio. Las ubicaciones reservadas no se cuentan.</p>
    </div>
  );
}

export default function StockGeneral() {
  const [f, setF] = useRecordado('stockGeneral:filtros', { fecha: '', cd: '', deptos: '', piso: '', temporada: '', logOsr: '', antiguo: '', buscar: '', orden: 'u' });
  const [busca, setBusca] = useState(() => f.buscar || '');
  const [r, setR] = useState(null);
  const [cargando, setCargando] = useState(false);
  const [sub, setSub] = useState(() => { try { return localStorage.getItem('stockGeneral:sub') || 'deptos'; } catch { return 'deptos'; } });
  const elegirSub = (k) => { setSub(k); try { localStorage.setItem('stockGeneral:sub', k); } catch { /* sin almacenamiento */ } };
  useEffect(() => {
    setCargando(true);
    const t = setTimeout(() => api.get('/api/stock/general' + qs(f)).then(setR).catch((e) => toast(e.message, true)).finally(() => setCargando(false)), 200);
    return () => clearTimeout(t);
  }, [JSON.stringify(f)]);
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v, ...(k === 'cd' ? { piso: '' } : {}) }));
  const tile = (k, v, cls = '', n = '') => <div className={'kpi ' + cls}><div className="k">{k}</div><div className="v">{v}</div>{n && <div className="n">{n}</div>}</div>;

  if (!r) return <><div className="top"><h1>Stock general</h1></div><div className="sec"><p className="muted">{cargando ? 'Leyendo la Base de stock… la primera vez puede tardar unos segundos.' : ''}</p></div></>;
  if (r.sinDatos) return <><div className="top"><h1>Stock general</h1></div><div className="sec"><div className="alert">No hay Bases de stock cargadas (Datos → Cargas, Base del inicio de la jornada).</div></div></>;
  const t = r.tot, todos = r.opciones.cds;
  const colorCd = (cd) => `var(${COLORES[Math.max(0, todos.indexOf(cd)) % COLORES.length]})`;
  const hayFiltro = f.cd || f.deptos || f.piso || f.temporada || f.logOsr || f.buscar;
  // varios deptos, separados por '|'
  const depSel = f.deptos ? f.deptos.split('|') : [];
  const togDep = (d) => set('deptos')((depSel.includes(d) ? depSel.filter((x) => x !== d) : [...depSel, d]).join('|'));
  const excel = urlApi('/api/stock/general/excel' + qs({ ...f, fecha: r.base.fecha }));
  const evo = {
    labels: r.evolucion.map((e) => fFecha(e.fecha).slice(0, 5)),
    datasets: r.orden.map((cd) => ({ label: cd, data: r.evolucion.map((e) => e.porCd[cd] || 0), backgroundColor: css(COLORES[Math.max(0, todos.indexOf(cd)) % COLORES.length]), borderRadius: 3, borderSkipped: false, maxBarThickness: 34 })),
  };
  const dif = (v) => (v === null || v === undefined ? '—' : <span style={{ color: v > 0 ? 'var(--teal)' : v < 0 ? 'var(--red)' : undefined }}>{v > 0 ? '+' : ''}{fmt(v)}</span>);
  const barra = (v, cd) => <div style={{ height: 6, borderRadius: 3, background: 'var(--line)', marginTop: 3 }}><div style={{ width: `${Math.min(100, v * 100)}%`, height: '100%', borderRadius: 3, background: colorCd(cd) }} /></div>;
  const verSku = (sku) => setF((x) => ({ ...x, buscar: sku }));

  return (
    <>
      <div className="top">
        <h1>Stock general</h1>
        <div className="row" style={{ gap: 10, alignItems: 'center' }}>
          {cargando && <span className="note">Calculando…</span>}
          <a className="btn primary" href={excel}>Exportar a Excel</a>
        </div>
      </div>
      <div className="sec">
        <p className="note" style={{ marginTop: 0 }}>Stock de todos los CD con la Base del {fFecha(r.base.fecha)} ({r.base.archivo}){r.anterior ? `, comparado con la del ${fFecha(r.anterior.fecha)}` : ''}. «Sin venta» = SKU con VENTAS (últimos 2 meses) en 0; «antiguo» = última fecha de almacenamiento hace más de {r.antiguo} días. La cobertura usa la venta de 2 meses ÷ 60.</p>
        <div className="row cons-ctrl" style={{ margin: '8px 0 12px', alignItems: 'flex-end', flexWrap: 'wrap', gap: 12 }}>
          <div><label className="lbl" htmlFor="sg-f">Base</label>
            <select id="sg-f" value={f.fecha || r.base.fecha} onChange={(e) => set('fecha')(e.target.value)}>{[...r.fechas].reverse().map((x, i) => <option key={x} value={x}>{fFecha(x)}{i === 0 ? ' (última)' : ''}</option>)}</select></div>
          <div><label className="lbl" htmlFor="sg-cd">CD</label>
            <select id="sg-cd" value={f.cd} onChange={(e) => set('cd')(e.target.value)}><option value="">Todos</option>{todos.map((c) => <option key={c}>{c}</option>)}</select></div>
          <div><span className="lbl">Depto</span>
            <SelDeptos opciones={r.opciones.deptos.map((d) => ({ depto: d }))} sel={depSel} onToggle={togDep} onLimpiar={() => set('deptos')('')} etiqueta="Deptos" /></div>
          {f.cd && <div><label className="lbl" htmlFor="sg-p">Piso</label>
            <select id="sg-p" value={f.piso} onChange={(e) => set('piso')(e.target.value)}><option value="">Todos</option>{r.opciones.pisos.map((p) => <option key={p}>{p}</option>)}</select></div>}
          <div><label className="lbl" htmlFor="sg-t">Temporada</label>
            <select id="sg-t" value={f.temporada} onChange={(e) => set('temporada')(e.target.value)}><option value="">Todas</option>{r.temporada.map((x) => <option key={x.k}>{x.k}</option>)}</select></div>
          <div><label className="lbl" htmlFor="sg-l">Logística OSR</label>
            <select id="sg-l" value={f.logOsr} onChange={(e) => set('logOsr')(e.target.value)}><option value="">Todas</option>{r.logOsr.map((x) => <option key={x.k}>{x.k}</option>)}</select></div>
          <div><label className="lbl" htmlFor="sg-a" title="Stock antiguo: última fecha de almacenamiento hace más de estos días">Antiguo desde (días)</label>
            <input id="sg-a" type="number" className="w90" min="1" placeholder="180" value={f.antiguo} onChange={(e) => set('antiguo')(e.target.value)} /></div>
          <div><label className="lbl" htmlFor="sg-b">SKU o descripción</label>
            <input id="sg-b" type="search" placeholder="Enter para buscar" value={busca} style={{ width: 180 }} onChange={(e) => { setBusca(e.target.value); if (!e.target.value) set('buscar')(''); }}
              onKeyDown={(e) => e.key === 'Enter' && set('buscar')(busca.trim())} /></div>
          {hayFiltro && <button type="button" className="chip" onClick={() => { setBusca(''); setF((x) => ({ ...x, cd: '', deptos: '', piso: '', temporada: '', logOsr: '', buscar: '' })); }}>Quitar filtros</button>}
        </div>

        {!t.u ? <p className="muted">Sin stock con estos filtros.</p> : <>
          <div className="grid-kpi kpi-fila">
            {tile('Unidades', fmt(t.u), '', <>{t.dif !== null ? <>vs Base anterior: {dif(t.dif)} ({t.uAnt ? pc(t.dif / t.uAnt) : '—'})</> : 'sin Base anterior'}
              <br />cobertura {t.cobertura === null ? '—' : `${fmt(t.cobertura, 0)} días`} (venta {fmt(t.ventaDia, 0)} u./día)</>)}
            {tile('SKU', fmt(t.skus), '', `${fmt(t.multi)} con stock en 2 o más CD (${fmt(t.uMulti)} u.)`)}
            {tile('Ubicaciones', fmt(t.ubic), '', `${fmt(t.ubic ? t.u / t.ubic : 0, 1)} unidades por ubicación${r.osrTotes ? ` · en ${r.osr}, totes con stock (KiSoft)` : ''}`)}
            {tile('Valor a costo', `$${fmt(t.valor / 1e6, 0)} MM`, '', 'unidades × costo de la Base')}
            {tile('Sin venta en 2 meses', fmt(t.sinVenta), t.sinVenta / t.u > 0.25 ? 'warn' : '', `${pc(t.sinVenta / t.u)} de las unidades`)}
            {tile(`Antiguo (+${r.antiguo} días)`, fmt(t.antiguo), '', `${pc(t.antiguo / t.u)} sin almacenar desde hace más de ${r.antiguo} días`)}
          </div>

          <div className="viz-row" style={{ marginTop: 14, gridTemplateColumns: 'minmax(0,3fr) minmax(0,2fr)', alignItems: 'start' }}>
            <div>
              <h3 style={{ marginTop: 0 }}>Por CD</h3>
              <div className="tbl"><table>
                <thead><tr><th>CD</th><th className="num">Unidades</th><th className="num">% del total</th><th className="num">SKU</th><th className="num">Ubicaciones</th><th className="num">U./ubic.</th>
                  <th className="num">Valor (MM)</th><th className="num">vs anterior</th><th className="num">Sin venta</th><th className="num">Antiguo</th></tr></thead>
                <tbody>{r.cds.map((c) => (
                  <tr key={c.cd} className={f.cd === c.cd ? 'sel' : ''} style={{ cursor: 'pointer' }} title="Clic para filtrar por este CD" onClick={() => set('cd')(f.cd === c.cd ? '' : c.cd)}>
                    <td><span style={{ display: 'inline-block', width: 9, height: 9, borderRadius: 5, background: colorCd(c.cd), marginRight: 6 }} /><b>{c.cd}</b></td>
                    <td className="num"><b>{fmt(c.u)}</b></td><td className="num" style={{ minWidth: 90 }}>{pc(c.pct)}{barra(c.pct, c.cd)}</td><td className="num">{fmt(c.skus)}</td><td className="num" title={c.totes ? 'Totes con stock según KiSoft (la Base del WMS trae una ubicación virtual por SKU)' : undefined}>{fmt(c.ubic)}{c.totes && <span className="note" style={{ margin: 0 }}> totes</span>}</td>
                    <td className="num">{fmt(c.uUbic, 1)}</td><td className="num">{fmt(c.valor / 1e6, 0)}</td><td className="num">{dif(c.dif)}</td>
                    <td className="num" title={`${fmt(c.skusSinVenta)} SKU`}>{fmt(c.sinVenta)} <span className="note" style={{ margin: 0 }}>{pc(c.u ? c.sinVenta / c.u : 0, 0)}</span></td>
                    <td className="num">{fmt(c.antiguo)}</td></tr>))}
                  <tr className="tot"><td>Total</td><td className="num"><b>{fmt(t.u)}</b></td><td className="num">100%</td><td className="num">{fmt(t.skus)}</td><td className="num">{fmt(t.ubic)}</td><td className="num">{fmt(t.ubic ? t.u / t.ubic : 0, 1)}</td>
                    <td className="num">{fmt(t.valor / 1e6, 0)}</td><td className="num">{dif(t.dif)}</td><td className="num">{fmt(t.sinVenta)}</td><td className="num">{fmt(t.antiguo)}</td></tr>
                </tbody>
              </table></div>
              {r.osrTotes && (() => { const o = r.osrTotes, cap = o.capacidad; return (
                <div className="note" style={{ marginTop: 6, padding: '8px 10px', border: '1px solid var(--line)', borderRadius: 8 }}>
                  <b>{r.osr}</b>: la Base del WMS trae una ubicación virtual por SKU, así que los totes salen de KiSoft ({o.archivo}{o.mismaFecha ? '' : `, del ${fFecha(o.fecha)}: no hay uno del día de la Base`}).
                  {' '}<b>{fmt(o.totes)} totes con stock</b> y {fmt(o.compart)} compartimentos{o.filtrado ? ' (de los SKU filtrados)' : ''}:
                  {' '}{o.porTipo.map((x) => `${x.nom} ${fmt(x.totes)} totes${x.compart !== x.totes ? ` (${fmt(x.compart)} compart.)` : ''}`).join(' · ')}.
                  {cap && <> Posiciones ocupadas: <b>{fmt(cap.occupied)}</b> de {fmt(cap.positions)} ({pc(cap.ocup)}; capacidad {cap.archivo}).</>}
                  {' '}KiSoft: {fmt(o.u)} u. y {fmt(o.skus)} SKU (la Base: {fmt(r.cds.find((c) => c.cd === r.osr)?.u || 0)} u.).
                </div>); })()}
              <p className="note">SKU por CD cuenta cada SKU en cada CD donde está; el total cuenta SKU distintos. Clic en un CD para filtrar.</p>
            </div>
            <div>
              <h3 style={{ marginTop: 0 }}>Evolución por CD</h3>
              {r.evolucion.length > 1 ? <Grafico apilado alto={260} label="Unidades por CD en cada Base de stock" datos={evo} /> : <p className="muted">Hace falta más de una Base cargada.</p>}
              <p className="note">Unidades por CD en cada Base cargada (una por día){hayFiltro ? ', con los filtros elegidos' : ''}.</p>
            </div>
          </div>

          <Dispersion f={f} fecha={r.base.fecha} />

          <div className="chips" role="tablist" aria-label="Detalle" style={{ margin: '18px 0 10px' }}>
            {SUBS.map(([k, n]) => <button key={k} type="button" role="tab" className="chip" aria-pressed={sub === k} aria-selected={sub === k} onClick={() => elegirSub(k)}>
              {n}{k === 'sku' ? ` (${fmt(r.nSkus)})` : k === 'deptos' ? ` (${fmt(r.deptos.length)})` : ''}</button>)}
          </div>

          {sub === 'deptos' && <>
          <h3 style={{ marginTop: 0 }}>Por departamento y CD</h3>
          <div className="tbl" style={{ maxHeight: 520 }}><table>
            <thead><tr><th>Depto</th><th className="num">Unidades</th>{r.orden.map((c) => <th key={c} className="num">{c}</th>)}</tr></thead>
            <tbody>{r.deptos.map((d) => (
              <tr key={d.depto} className={depSel.includes(d.depto) ? 'sel' : ''} style={{ cursor: 'pointer' }} title="Clic para agregar o quitar este depto del filtro" onClick={() => togDep(d.depto)}>
                <td>{d.depto}</td><td className="num"><b>{fmt(d.u)}</b></td>
                {r.orden.map((c) => { const v = d.porCd[c] || 0, p = d.u ? v / d.u : 0; return (
                  <td key={c} className="num" style={{ background: v ? `color-mix(in srgb, ${colorCd(c)} ${Math.round(8 + p * 40)}%, transparent)` : undefined }} title={`${c}: ${fmt(v)} u. · ${pc(p)} del depto`}>
                    {v ? <>{fmt(v)} <span className="note" style={{ margin: 0 }}>{pc(p, 0)}</span></> : <span className="muted">—</span>}</td>); })}
              </tr>))}</tbody>
          </table></div>
          <p className="note">Cada celda: unidades del depto en el CD y su % del depto (más intenso = más concentrado en ese CD). Clic en un depto para agregarlo o quitarlo del filtro (se pueden elegir varios).</p>
          </>}

          {sub === 'temp' && <div className="viz-row" style={{ alignItems: 'start' }}>
            {[['Temporada', r.temporada], ['Logística OSR', r.logOsr]].map(([tit, l]) => (
              <div key={tit}>
                <h3 style={{ marginTop: 0 }}>Por {tit.toLowerCase()}</h3>
                <div className="tbl"><table>
                  <thead><tr><th>{tit}</th><th className="num">Unidades</th>{r.orden.map((c) => <th key={c} className="num">{c}</th>)}</tr></thead>
                  <tbody>{l.map((x) => <tr key={x.k}><td><b>{x.k}</b></td><td className="num">{fmt(x.u)} <span className="note" style={{ margin: 0 }}>{pc(x.u / t.u, 0)}</span></td>
                    {r.orden.map((c) => <td key={c} className="num">{x.porCd[c] ? fmt(x.porCd[c]) : <span className="muted">—</span>}</td>)}</tr>)}</tbody>
                </table></div>
              </div>))}
          </div>}

          {sub === 'piso' && <>
          <h3 style={{ marginTop: 0 }}>Por piso{f.cd ? ` · ${f.cd}` : ''}</h3>
          <div className="tbl" style={{ maxHeight: 520 }}><table>
            <thead><tr><th>CD</th><th>Piso / tipo de tote</th><th className="num">Unidades</th><th className="num">SKU</th><th className="num">Ubicaciones</th><th className="num">U./ubic.</th></tr></thead>
            <tbody>{r.pisos.map((p) => <tr key={p.cd + p.piso}><td>{p.cd}</td><td>{p.piso}</td><td className="num"><b>{fmt(p.u)}</b></td>
              <td className="num">{p.compart ? <span title="Compartimentos con stock (cada uno es de un SKU)">{fmt(p.skus)} compart.</span> : fmt(p.skus)}</td>
              <td className="num">{fmt(p.ubic)}{p.compart && <span className="note" style={{ margin: 0 }}> totes</span>}</td><td className="num">{fmt(p.ubic ? p.u / p.ubic : 0, 1)}</td></tr>)}</tbody>
          </table></div>
          <p className="note">Elige un CD en los filtros para ver solo sus pisos y filtrar por piso.</p>
          </>}

          {sub === 'sku' && <>
          <div className="row spread" style={{ margin: '0 0 8px', flexWrap: 'wrap', gap: 8 }}>
            <h3 style={{ margin: 0 }}>SKU ({fmt(r.nSkus)})</h3>
            <div className="row" style={{ gap: 8, alignItems: 'center' }}>
              <label className="lbl" htmlFor="sg-o" style={{ margin: 0 }}>Orden</label>
              <select id="sg-o" value={f.orden} onChange={(e) => set('orden')(e.target.value)}>{ORDENES.map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select>
            </div>
          </div>
          <div className="tbl" style={{ maxHeight: 520 }}><table>
            <thead><tr><th>SKU</th><th>Descripción</th><th>Depto</th><th>Temp.</th><th>Log. OSR</th><th className="num">Unidades</th>{r.orden.map((c) => <th key={c} className="num">{c}</th>)}
              <th className="num">N° CD</th><th className="num">Ubic.</th><th className="num">Venta 2 meses</th><th className="num">Cobertura</th><th>Almac. más antiguo</th></tr></thead>
            <tbody>{r.skus.map((x) => (
              <tr key={x.sku}>
                <td><button type="button" className="link mono" title="Filtrar por este SKU" onClick={() => { setBusca(x.sku); verSku(x.sku); }}>{x.sku}</button></td>
                <td className="wrap" style={{ fontSize: 12.5 }}>{x.descr || '—'}</td><td style={{ fontSize: 12.5 }}>{x.depto || '—'}</td><td>{x.temp || '—'}</td><td>{x.log || '—'}</td>
                <td className="num"><b>{fmt(x.u)}</b></td>{r.orden.map((c) => <td key={c} className="num">{x.porCd[c] ? fmt(x.porCd[c]) : <span className="muted">—</span>}</td>)}
                <td className="num">{x.ncd}</td><td className="num">{fmt(x.ubic)}</td><td className="num">{x.venta ? fmt(x.venta) : <span className="muted">0</span>}</td>
                <td className="num">{x.cob === null ? <span className="muted">sin venta</span> : `${fmt(x.cob, 0)} d`}</td><td>{x.falm ? fFecha(x.falm) : '—'}</td>
              </tr>))}</tbody>
          </table></div>
          {r.nSkus > r.skus.length && <p className="note">Se muestran los primeros {fmt(r.skus.length)} según el orden elegido; el Excel trae todos (hoja SKU).</p>}
          </>}
        </>}
      </div>
    </>
  );
}
