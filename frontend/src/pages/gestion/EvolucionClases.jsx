// Optimización ABC → Evolución de las clases: cómo cambia, Base por Base, el reparto de las clases A / B / C en cada CD
// (mismo criterio que «Clases por CD»: la clase de una ubicación es la mejor clase de los SKU que guarda). Cada Base se
// clasifica con la configuración de ABC / XYZ y la demanda conocida hasta ese día; el cálculo de las Bases que faltan corre
// en segundo plano y la vista vuelve a preguntar.
import React, { useState } from 'react';
import { api, fmt, fFecha } from './api.js';
import { toast } from './ui.jsx';
import { useRecordado } from '../../lib/recordar.js';

const DSEM = ['do', 'lu', 'ma', 'mi', 'ju', 'vi', 'sá'];
const diaCorto = (iso) => `${DSEM[new Date(iso + 'T12:00:00').getDay()]} ${iso.slice(8, 10)}-${iso.slice(5, 7)}`;
const CLASES = [['A', 'Clase A: alta rotación', 'var(--m0)'], ['B', 'Clase B: rotación media', 'var(--m2)'], ['C', 'Clase C: baja rotación o sin venta', 'var(--m4)']];
const MEDIDAS = { ubic: ['Ubicaciones', 'ubic', 'ubic'], uni: ['Unidades', 'uni', 'uni'] };
const p1 = (v) => (v === null || v === undefined ? '—' : `${fmt(v * 100, 1)}%`);
const pts = (v) => (v === null || v === undefined ? '—' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${fmt(Math.abs(v * 100), 1)} pts`);
const signo = (v) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${fmt(Math.abs(v))}`;
// subir la clase A y bajar la C es bueno; en las demás, neutro
const colorPts = (v, clase) => (!v || clase === 'B' ? undefined : (clase === 'A' ? v > 0 : v < 0) ? 'var(--good)' : 'var(--bad)');

/** Reparto A / B / C de una fila de la historia según la medida. */
function reparto(x, m) {
  const [, base] = MEDIDAS[m];
  const tot = x[base] || 0;
  const v = { A: x[base + 'A'] || 0, B: x[base + 'B'] || 0, C: x[base + 'C'] || 0 };
  return { tot, v, p: { A: tot ? v.A / tot : 0, B: tot ? v.B / tot : 0, C: tot ? v.C / tot : 0 } };
}

/** Columnas 100% apiladas (A abajo, C arriba) de un CD por Base, con lectura al pasar el mouse. */
function MiniCd({ cd, filas, m, sel, onSel, h, setH }) {
  const n = filas.length;
  const ih = filas.findIndex((x) => x.fecha === h);
  const i = ih >= 0 ? ih : n - 1;
  const x = filas[i], r = reparto(x, m), r0 = reparto(filas[0], m);
  return (
    <div className="sec" style={{ margin: 0, padding: 12, cursor: 'pointer', outline: sel ? '2px solid var(--s1)' : undefined }} onClick={onSel} title={`Ver el detalle de ${cd} por Base`}>
      <div className="row spread" style={{ alignItems: 'baseline', gap: 6 }}>
        <b>{cd}</b>
        <span className="note" style={{ margin: 0 }}>A {p1(r0.p.A)} → <b>{p1(reparto(filas[n - 1], m).p.A)}</b></span>
      </div>
      <div className="note" style={{ margin: '2px 0 6px', minHeight: 17 }}>{diaCorto(x.fecha)} · A {p1(r.p.A)} · B {p1(r.p.B)} · C {p1(r.p.C)} · {fmt(r.tot)} {MEDIDAS[m][0].toLowerCase()}</div>
      <div style={{ display: 'flex', gap: n > 40 ? 1 : 2, height: 120, alignItems: 'stretch' }} onMouseLeave={() => setH(null)}
        role="img" aria-label={`${cd}: clase A de ${p1(r0.p.A)} a ${p1(reparto(filas[n - 1], m).p.A)} de las ${MEDIDAS[m][0].toLowerCase()}`}>
        {filas.map((f) => {
          const q = reparto(f, m);
          return (
            <div key={f.fecha} onMouseEnter={() => setH(f.fecha)} style={{ flex: '1 1 0', display: 'flex', flexDirection: 'column-reverse', gap: 1, opacity: h === null || h === f.fecha ? 1 : 0.5 }}>
              {CLASES.map(([k, , color]) => q.p[k] > 0 && <div key={k} style={{ flex: `${q.p[k]} 1 0`, background: color, borderRadius: k === 'C' ? '3px 3px 0 0' : 0 }} />)}
            </div>);
        })}
      </div>
      <div className="row spread note" style={{ margin: '4px 0 0' }}><span>{diaCorto(filas[0].fecha)}</span><span>{diaCorto(filas[n - 1].fecha)}</span></div>
    </div>
  );
}

export default function EvolucionClases() {
  const [f, setF] = useRecordado('optimizacion:evolucion', { medida: 'ubic', desde: '', hasta: '', a: '', b: '', cd: '' });
  const [r, setR] = useState(null);
  const [h, setH] = useState(null);
  React.useEffect(() => {
    let vivo = true, t = null;
    const pedir = () => api.get('/api/optimizacion/historia').then((x) => {
      if (!vivo) return;
      setR(x);
      if (x.pendientes) t = setTimeout(pedir, 6000);   // Bases que aún se clasifican en segundo plano
    }).catch((e) => toast(e.message, true));
    pedir();
    return () => { vivo = false; clearTimeout(t); };
  }, []);

  if (!r) return <div className="sec"><p className="muted">Cargando la historia de las clases…</p></div>;
  const todas = [...new Set(r.filas.map((x) => x.fecha))].sort();
  if (!todas.length) return <div className="sec"><div className="alert">{r.pendientes ? `Clasificando ${fmt(r.pendientes)} Bases de stock en segundo plano (la primera vez tarda unos minutos)…` : 'No hay Bases de stock cargadas.'}</div></div>;
  const fechas = todas.filter((x) => (!f.desde || x >= f.desde) && (!f.hasta || x <= f.hasta));
  const ver = fechas.length ? fechas : todas;
  const fa = ver.includes(f.a) ? f.a : ver[0], fb = ver.includes(f.b) ? f.b : ver[ver.length - 1];
  const m = MEDIDAS[f.medida] ? f.medida : 'ubic';
  const porCd = new Map();
  for (const x of r.filas) if (ver.includes(x.fecha)) { if (!porCd.has(x.cd)) porCd.set(x.cd, []); porCd.get(x.cd).push(x); }
  const cds = [...porCd.keys()].sort((a, b) => (porCd.get(b).at(-1)?.ubic || 0) - (porCd.get(a).at(-1)?.ubic || 0));
  const total = (fecha) => {
    const l = r.filas.filter((x) => x.fecha === fecha);
    const s = { fecha, cd: 'Todos los CD' };
    for (const k of ['skus', 'uni', 'uniA', 'uniB', 'uniC', 'ubic', 'ubicA', 'ubicB', 'ubicC', 'ubicCz']) s[k] = l.reduce((a, x) => a + (x[k] || 0), 0);
    return s;
  };
  const de = (cd, fecha) => (cd === '' ? total(fecha) : porCd.get(cd)?.find((x) => x.fecha === fecha) || null);
  const comp = ['', ...cds].map((cd) => {
    const A = de(cd, fa), B = de(cd, fb);
    if (!A || !B) return { cd: cd || 'Todos los CD', sin: true };
    const ra = reparto(A, m), rb = reparto(B, m);
    return { cd: cd || 'Todos los CD', todos: cd === '', ra, rb, d: { A: rb.p.A - ra.p.A, B: rb.p.B - ra.p.B, C: rb.p.C - ra.p.C },
      czA: A.ubicCz, czB: B.ubicCz, pczA: A.ubic ? A.ubicCz / A.ubic : 0, pczB: B.ubic ? B.ubicCz / B.ubic : 0, totA: ra.tot, totB: rb.tot };
  });
  const cdSel = cds.includes(f.cd) ? f.cd : '';
  const serieSel = ver.map((fecha) => de(cdSel, fecha)).filter(Boolean);
  // CD con mayor cambio de clase A (lectura gerencial)
  const cambios = comp.filter((x) => !x.sin && !x.todos).sort((a, b) => Math.abs(b.d.A) - Math.abs(a.d.A));
  const T = comp[0];
  const set = (k) => (v) => setF({ ...f, [k]: v });

  return (
    <div className="sec">
      <div className="row spread" style={{ marginBottom: 6, gap: 8, flexWrap: 'wrap' }}>
        <h2 style={{ margin: 0 }}>Evolución de las clases en cada CD</h2>
        <div className="chips" role="group" aria-label="Medida">
          {Object.entries(MEDIDAS).map(([k, [nom]]) => <button key={k} className="chip" aria-pressed={m === k} onClick={() => set('medida')(k)}>{nom}</button>)}
        </div>
      </div>
      <div className="row" style={{ alignItems: 'flex-end', gap: 14, flexWrap: 'wrap', marginBottom: 10 }}>
        <div><label className="lbl" htmlFor="ec-d">Desde</label><input id="ec-d" type="date" value={f.desde} min={todas[0]} max={todas.at(-1)} onChange={(e) => setF({ ...f, desde: e.target.value, a: '', b: '' })} /></div>
        <div><label className="lbl" htmlFor="ec-h">Hasta</label><input id="ec-h" type="date" value={f.hasta} min={todas[0]} max={todas.at(-1)} onChange={(e) => setF({ ...f, hasta: e.target.value, a: '', b: '' })} /></div>
        <div><label className="lbl" htmlFor="ec-a">Comparar la Base del</label>
          <select id="ec-a" value={fa} onChange={(e) => set('a')(e.target.value)}>{ver.map((x) => <option key={x} value={x}>{diaCorto(x)}</option>)}</select></div>
        <div><label className="lbl" htmlFor="ec-b">con la del</label>
          <select id="ec-b" value={fb} onChange={(e) => set('b')(e.target.value)}>{ver.map((x) => <option key={x} value={x}>{diaCorto(x)}</option>)}</select></div>
        {(f.desde || f.hasta || f.a || f.b || f.cd) && <button className="btn sm" onClick={() => setF({ medida: m, desde: '', hasta: '', a: '', b: '', cd: '' })}>Quitar filtros</button>}
        {r.pendientes > 0 && <span className="note">Clasificando {fmt(r.pendientes)} Bases más en segundo plano; se agregan solas.</span>}
      </div>

      {!T.sin && <div className="grid-kpi kpi-linea" style={{ marginBottom: 12 }}>
        {CLASES.map(([k, nom]) => (
          <div key={k} className="kpi"><div className="k">{nom.split(':')[0]} · todos los CD</div><div className="v">{p1(T.rb.p[k])}</div>
            <div className="n" style={{ color: colorPts(T.d[k], k) }}>{pts(T.d[k])} vs el {fFecha(fa)} ({p1(T.ra.p[k])})</div></div>))}
        <div className="kpi"><div className="k">Ubicaciones solo CZ</div><div className="v">{fmt(T.czB)}</div>
          <div className="n" style={{ color: T.czB > T.czA ? 'var(--bad)' : T.czB < T.czA ? 'var(--good)' : undefined }}>{signo(T.czB - T.czA)} vs el {fFecha(fa)} · {p1(T.pczB)} de las ubicaciones</div></div>
        {cambios[0] && <div className="kpi"><div className="k">Mayor cambio en clase A</div><div className="v">{cambios[0].cd}</div>
          <div className="n" style={{ color: colorPts(cambios[0].d.A, 'A') }}>{pts(cambios[0].d.A)}: de {p1(cambios[0].ra.p.A)} a {p1(cambios[0].rb.p.A)}</div></div>}
      </div>}

      <h3 style={{ margin: '6px 0 8px' }}>Variación por CD · {diaCorto(fa)} → {diaCorto(fb)} · % de las {MEDIDAS[m][0].toLowerCase()}</h3>
      <div className="tbl">
        <table>
          <thead><tr><th>CD</th>{CLASES.map(([k]) => <React.Fragment key={k}><th className="num">{k} {fFecha(fa).slice(0, 5)}</th><th className="num">{k} {fFecha(fb).slice(0, 5)}</th><th className="num">Var. {k}</th></React.Fragment>)}
            <th className="num">Solo CZ {fFecha(fa).slice(0, 5)}</th><th className="num">Solo CZ {fFecha(fb).slice(0, 5)}</th><th className="num">{MEDIDAS[m][0]} {fFecha(fb).slice(0, 5)}</th><th className="num">Var.</th></tr></thead>
          <tbody>{comp.map((x) => x.sin ? (
            <tr key={x.cd}><td><b>{x.cd}</b></td><td colSpan={13} className="muted">Sin datos en alguna de las dos Bases</td></tr>
          ) : (
            <tr key={x.cd} className={x.todos ? 'sel' : ''} style={{ cursor: x.todos ? undefined : 'pointer' }} onClick={() => !x.todos && set('cd')(x.cd)} title={x.todos ? undefined : 'Ver la evolución de este CD'}>
              <td><b>{x.cd}</b></td>
              {CLASES.map(([k]) => <React.Fragment key={k}><td className="num">{p1(x.ra.p[k])}</td><td className="num"><b>{p1(x.rb.p[k])}</b></td><td className="num" style={{ color: colorPts(x.d[k], k) }}><b>{pts(x.d[k])}</b></td></React.Fragment>)}
              <td className="num">{fmt(x.czA)}</td><td className="num">{fmt(x.czB)}</td>
              <td className="num">{fmt(x.totB)}</td><td className="num">{signo(x.totB - x.totA)}</td>
            </tr>))}</tbody>
        </table>
      </div>
      <p className="note">En verde: sube la clase A o baja la C (más espacio para lo que rota). En rojo: lo contrario. «Solo CZ» = ubicaciones ocupadas únicamente por SKU sin venta (espacio recuperable vía slow moving).</p>

      <div className="row spread" style={{ margin: '16px 0 8px', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <h3 style={{ margin: 0 }}>Reparto de las clases por Base en cada CD</h3>
        <div className="row" style={{ gap: 14, fontSize: 12.5 }} aria-label="Leyenda de clases ABC">
          {CLASES.map(([k, nom, color]) => <span key={k} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><i style={{ width: 14, height: 14, borderRadius: 3, display: 'inline-block', background: color }} />{nom}</span>)}
        </div>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 12 }}>
        {cds.map((cd) => <MiniCd key={cd} cd={cd} filas={porCd.get(cd)} m={m} sel={cdSel === cd} onSel={() => set('cd')(cdSel === cd ? '' : cd)} h={h} setH={setH} />)}
      </div>
      <p className="note">Cada columna es una Base (100% de las {MEDIDAS[m][0].toLowerCase()} del CD): clase A abajo, C arriba. Pasa el mouse para leer una Base; clic en un CD para ver su detalle abajo.</p>

      <h3 style={{ margin: '16px 0 8px' }}>Por Base · {cdSel || 'todos los CD'}{cdSel && <button className="btn sm" style={{ marginLeft: 10 }} onClick={() => set('cd')('')}>Ver todos los CD</button>}</h3>
      <div className="tbl" style={{ maxHeight: 380 }}>
        <table>
          <thead><tr><th>Base</th><th className="num">{MEDIDAS[m][0]}</th>{CLASES.map(([k]) => <th key={k} className="num">Clase {k}</th>)}<th className="num">Var. A vs Base anterior</th><th className="num">Ubic. solo CZ</th><th className="num">SKU</th><th className="num">Unidades</th></tr></thead>
          <tbody>{[...serieSel].reverse().map((x) => {
            const i = serieSel.indexOf(x), q = reparto(x, m), qp = i ? reparto(serieSel[i - 1], m) : null;
            return (
              <tr key={x.fecha} className={x.fecha === fa || x.fecha === fb ? 'sel' : ''}>
                <td>{diaCorto(x.fecha)}</td><td className="num">{fmt(q.tot)}</td>
                {CLASES.map(([k]) => <td key={k} className="num">{fmt(q.v[k])} <span className="muted">({p1(q.p[k])})</span></td>)}
                <td className="num" style={{ color: qp ? colorPts(q.p.A - qp.p.A, 'A') : undefined }}>{qp ? pts(q.p.A - qp.p.A) : ''}</td>
                <td className="num">{fmt(x.ubicCz)}</td><td className="num">{fmt(x.skus)}</td><td className="num">{fmt(x.uni)}</td>
              </tr>);
          })}</tbody>
        </table>
      </div>
      <p className="note">Cada Base se clasifica con la configuración actual de ABC / XYZ ({r.config.criterio}, XYZ por {r.config.metodo === 'historia' ? 'variabilidad mensual' : 'rotación'}, fuente {r.config.fuente}) y la venta conocida hasta ese día; la clase de una ubicación es la mejor clase de los SKU que guarda, igual que en «Clases por CD». Si se cambia la configuración, la historia se recalcula. Si un día se cargó más de una Base, cuenta la última.</p>
    </div>
  );
}
