import React, { useEffect, useState } from 'react';
import { api, fmt, fFecha } from './api.js';
import { toast } from './ui.jsx';
import { useRecordado } from '../../lib/recordar.js';

// Dashboard gerencial del slow moving: tiempo de ocupación (antigüedad de cada ubicación desde su último almacenamiento)
// e inmovilización (capital-mes y cobertura). "Selección" = filtros de arriba; "ámbito" = los mismos CD, deptos, temporadas
// y meses con todo el stock (con y sin venta), para comparar.
const money = (v) => '$' + fmt(v / 1e6, Math.abs(v) >= 1e8 ? 0 : 1) + ' M';
const MEDIDAS = [['valor', 'Valor a costo', money], ['uni', 'Unidades', fmt], ['pos', 'Posiciones', fmt]];
const pc = (a, b, d = 0) => (b > 0 ? fmt((100 * a) / b, d) + '%' : '—');
const dias = (v) => (v === null || v === undefined ? '—' : fmt(v, 0) + ' d');
const meses = (v) => (v === null || v === undefined ? '—' : fmt(v / 30, 1) + ' meses');
const cobTxt = (v) => (v === null || v === undefined ? 'Sin venta' : v > 730 ? '> 2 años' : fmt(v, 0) + ' d');
const C_ROTA = 'color-mix(in srgb, var(--s1) 38%, var(--panel))', C_INM = 'var(--s2)';

/** Barra apilada horizontal: con venta y sin venta, proporcional al máximo. */
function Apilada({ a, b, max, f, titulo }) {
  const wa = max > 0 ? (100 * a) / max : 0, wb = max > 0 ? (100 * b) / max : 0;
  return (
    <span className="hb-t" title={titulo}>
      {a > 0 && <i style={{ width: `${wa}%`, background: C_ROTA, borderRadius: b > 0 ? 0 : undefined }} />}
      {b > 0 && <i style={{ left: `calc(${wa}% + ${a > 0 ? 2 : 0}px)`, width: `${wb}%`, background: C_INM }} />}
    </span>
  );
}

function Barra({ v, max, color }) {
  return <span className="hb-t"><i style={{ width: `${max > 0 ? (100 * v) / max : 0}%`, background: color }} /></span>;
}

export default function SlowDashboard({ f, hayCosto }) {
  const [d, setD] = useState(null);
  const [medK, setMedK] = useRecordado('slow:dashboard:medida', hayCosto ? 'valor' : 'uni');
  const clave = JSON.stringify(f);
  useEffect(() => {
    const t = setTimeout(() => api.post('/api/slow/dashboard', f).then(setD).catch((e) => toast(e.message, true)), 200);
    return () => clearTimeout(t);
  }, [clave]);
  if (!d) return <p className="muted">Calculando el dashboard…</p>;
  const med = MEDIDAS.find((x) => x[0] === medK);
  const [k, nom, fm] = med;
  const S = d.sel, A = d.ambito;
  if (!S.skus) return <div className="sec"><p className="muted" style={{ margin: 0 }}>No hay stock que cumpla los filtros.</p></div>;

  // lo realmente inmovilizado de la selección: más de 90 días en su ubicación (tramos 91-180, 181-365 y > 1 año)
  const viejos = d.edades.slice(3, 6).reduce((t, e) => ({ valor: t.valor + e.sel.valor, uni: t.uni + e.sel.uni, pos: t.pos + e.sel.pos }), { valor: 0, uni: 0, pos: 0 });
  const recientes = d.edades[0].sel;
  const totSel = d.edades.reduce((t, e) => t + e.sel[k], 0);
  const cdTop = [...d.porCd].sort((a, b) => b.sel.capitalMes - a.sel.capitalMes)[0];
  const cdViejo = [...d.porCd].filter((c) => c.sel.skus > 0 && c.sel.edadValor !== null).sort((a, b) => b.sel.edadValor - a.sel.edadValor)[0];
  const totCapMes = d.porCd.reduce((t, c) => t + c.sel.capitalMes, 0);
  const maxEdad = Math.max(...d.edades.map((e) => e.rota[k] + e.inmov[k]));
  const maxCelda = Math.max(1e-9, ...d.matriz.flat().map((c) => c[k]));
  const maxCdCap = Math.max(1e-9, ...d.porCd.map((c) => c.sel.capitalMes));
  const maxDep = Math.max(1e-9, ...d.deptos.map((x) => x.sel.capitalMes));
  const nCob = d.cobCols.length;

  return (
    <>
      <div className="sec" style={{ borderLeft: '4px solid var(--s1)' }}>
        <h2 style={{ marginTop: 0 }}>Lectura para la gerencia</h2>
        <ul style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 6, lineHeight: 1.45 }}>
          <li>El stock seleccionado suma <b>{money(S.valor)}</b> ({pc(S.valor, A.valor)} del valor del ámbito) en <b>{fmt(S.uni)}</b> unidades y ocupa <b>{fmt(S.pos)}</b> posiciones ({pc(S.pos, A.pos)} de las ocupadas).</li>
          <li>Lleva en promedio <b>{dias(S.edadValor)}</b> en su ubicación (ponderado por valor), contra {dias(A.edadValor)} del stock total del ámbito. Equivale a <b>{money(S.capitalMes)} de capital-mes</b> inmovilizado y <b>{fmt(S.posMes, 0)} posiciones-mes</b> ocupadas.</li>
          <li><b>{pc(recientes.valor, S.valor)}</b> del valor ({money(recientes.valor)}) se almacenó hace 30 días o menos: es ingreso reciente que aún no se vende. Lo que lleva <b>más de 90 días</b> en su ubicación es <b>{money(viejos.valor)}</b> ({pc(viejos.valor, S.valor)}) en {fmt(viejos.pos)} posiciones: es la inmovilización de fondo.</li>
          {cdTop && <li><b>{cdTop.cd}</b> concentra el {pc(cdTop.sel.capitalMes, totCapMes)} del capital-mes{cdViejo && cdViejo.cd !== cdTop.cd ? <>; el stock más antiguo está en <b>{cdViejo.cd}</b> ({dias(cdViejo.sel.edadValor)} en promedio)</> : ''}. Si se extrae, se liberan <b>{fmt(S.libera)}</b> ubicaciones completas.</li>}
          {d.cobRota !== null && <li>El stock que sí tiene venta en el ámbito ({money(d.rota.valor)}) tiene una <b>cobertura mediana de {cobTxt(d.cobRota)}</b> al ritmo de venta de los últimos 2 meses.</li>}
        </ul>
      </div>

      <div className="grid-kpi">
        <div className="kpi"><div className="k">Capital en la selección</div><div className="v">{money(S.valor)}</div><div className="n">{pc(S.valor, A.valor)} del valor del ámbito</div></div>
        <div className="kpi"><div className="k">Tiempo de ocupación</div><div className="v">{dias(S.edadValor)}</div><div className="n">promedio por valor · ámbito {dias(A.edadValor)}</div></div>
        <div className="kpi"><div className="k">Capital-mes inmovilizado</div><div className="v">{money(S.capitalMes)}</div><div className="n">valor × meses en su ubicación</div></div>
        <div className="kpi"><div className="k">Posiciones ocupadas</div><div className="v">{fmt(S.pos)}</div><div className="n">{pc(S.pos, A.pos)} del ámbito · {meses(S.edadPos)} en promedio</div></div>
        <div className="kpi good"><div className="k">Más de 90 días</div><div className="v">{money(viejos.valor)}</div><div className="n">{fmt(viejos.pos)} posiciones · {pc(viejos.valor, S.valor)} de la selección</div></div>
      </div>

      <div className="sec row spread" style={{ alignItems: 'center' }}>
        <div className="row" style={{ alignItems: 'center', gap: 10 }}>
          <span className="lbl" style={{ margin: 0 }}>Medir por</span>
          <div className="chips">{MEDIDAS.map(([mk, mn]) => <button key={mk} type="button" className="chip" aria-pressed={medK === mk} disabled={mk === 'valor' && !hayCosto} onClick={() => setMedK(mk)}>{mn}</button>)}</div>
        </div>
        <span className="note" style={{ margin: 0 }}>Base del {fFecha(d.carga.fecha)} · antigüedad = días desde el último almacenamiento de cada ubicación.</span>
      </div>

      <div className="grid-2">
        <div className="sec">
          <h2>Tiempo de ocupación · {nom.toLowerCase()} por antigüedad</h2>
          <div className="legend" style={{ marginTop: -4, marginBottom: 10 }}>
            <span style={{ '--c': C_ROTA }}>Con venta (rota)</span><span style={{ '--c': C_INM }}>Sin venta en 2 meses</span>
          </div>
          <div className="hb">
            {d.edades.map((e) => (
              <div key={e.nombre} className="hb-f">
                <span className="hb-l">{e.nombre}</span>
                <Apilada a={e.rota[k]} b={e.inmov[k]} max={maxEdad} f={fm} titulo={`${e.nombre}: con venta ${fm(e.rota[k])} · sin venta ${fm(e.inmov[k])}`} />
                <span className="hb-v">{fm(e.inmov[k])}<small>{pc(e.inmov[k], e.rota[k] + e.inmov[k])} sin venta</small></span>
              </div>
            ))}
          </div>
          <p className="note">Todo el stock del ámbito. El número es lo que no tiene venta en cada tramo; el % es su parte dentro del tramo.</p>
        </div>

        <div className="sec">
          <h2>La selección por antigüedad</h2>
          <div className="tbl">
            <table>
              <thead><tr><th>Antigüedad</th><th className="num">{nom}</th><th className="num">%</th><th className="num">% acum.</th><th className="num">Posiciones</th></tr></thead>
              <tbody>{(() => { let ac = 0; return d.edades.map((e) => { ac += e.sel[k]; return (
                <tr key={e.nombre}><td>{e.nombre}</td><td className="num">{fm(e.sel[k])}</td><td className="num">{pc(e.sel[k], totSel)}</td><td className="num">{pc(ac, totSel)}</td><td className="num">{fmt(e.sel.pos)}</td></tr>); }); })()}</tbody>
            </table>
          </div>
          <p className="note">Lo de 0-30 días suele ser ingreso reciente que todavía no se vende; la inmovilización de fondo está en los tramos de más de 90 días.</p>
        </div>
      </div>

      <div className="sec">
        <h2>Antigüedad frente a cobertura · {nom.toLowerCase()}</h2>
        <p className="note" style={{ marginTop: -4 }}>Filas: cuánto lleva el stock en su ubicación. Columnas: en cuánto tiempo se vendería el stock del SKU al ritmo de venta actual. Abajo a la derecha está lo viejo y sin salida: candidatos a liquidar, devolver o sacar de las zonas de picking.</p>
        <div className="tbl">
          <table>
            <thead><tr><th>Antigüedad \ cobertura</th>{d.cobCols.map((c) => <th key={c} className="num">{c}</th>)}<th className="num">Total</th></tr></thead>
            <tbody>
              {d.matriz.map((fila, i) => {
                const tot = fila.reduce((t, c) => t + c[k], 0);
                return (
                  <tr key={d.edades[i].nombre}><td>{d.edades[i].nombre}</td>
                    {fila.map((c, j) => {
                      const critico = i >= 3 && j >= nCob - 2;
                      return <td key={j} className="num" title={critico ? 'Stock antiguo con poca o ninguna salida' : undefined}
                        style={{ background: c[k] ? `color-mix(in srgb, ${critico ? 'var(--s2)' : 'var(--s1)'} ${Math.round(8 + (c[k] / maxCelda) * 55)}%, transparent)` : undefined, fontWeight: critico && c[k] ? 600 : undefined }}>
                        {c[k] ? fm(c[k]) : <span className="muted">—</span>}</td>;
                    })}
                    <td className="num"><b>{fm(tot)}</b></td></tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="note">Todo el stock del ámbito. En naranja: más de 90 días en la ubicación y cobertura de más de un año o sin venta.</p>
      </div>

      <div className="sec">
        <h2>Por CD</h2>
        <div className="tbl">
          <table>
            <thead><tr><th>CD</th><th className="num">Valor selección</th><th className="num">% del CD</th><th className="num">Antigüedad selección</th><th className="num">Antigüedad CD</th><th style={{ minWidth: 160 }}>Capital-mes</th><th className="num" /><th className="num">Posiciones</th><th className="num">Posiciones-mes</th><th className="num">Libera</th></tr></thead>
            <tbody>{d.porCd.map((c) => (
              <tr key={c.cd}><td>{c.cd}</td><td className="num">{money(c.sel.valor)}</td><td className="num">{pc(c.sel.valor, c.ambito.valor)}</td>
                <td className="num">{dias(c.sel.edadValor)}</td><td className="num muted">{dias(c.ambito.edadValor)}</td>
                <td><Barra v={c.sel.capitalMes} max={maxCdCap} /></td><td className="num">{money(c.sel.capitalMes)}</td>
                <td className="num">{fmt(c.sel.pos)} <span className="muted">({pc(c.sel.pos, c.ambito.pos)})</span></td><td className="num">{fmt(c.sel.posMes, 0)}</td><td className="num">{fmt(c.sel.libera)}</td></tr>))}</tbody>
          </table>
        </div>
        <p className="note">Antigüedad promedio ponderada por valor. Capital-mes = valor × meses en la ubicación; posiciones-mes = posiciones × meses ocupadas. Libera = ubicaciones que quedan vacías al extraer la selección.</p>
      </div>

      <div className="grid-2">
        <div className="sec">
          <h2>Departamentos con más capital inmovilizado</h2>
          <div className="hb">
            {d.deptos.map((x) => (
              <div key={x.depto} className="hb-f" title={`${x.depto}: ${money(x.sel.valor)} · ${dias(x.sel.edadValor)} promedio · ${pc(x.sel.valor, x.ambito.valor)} del depto`}>
                <span className="hb-l">{x.depto}</span>
                <Barra v={x.sel.capitalMes} max={maxDep} />
                <span className="hb-v">{money(x.sel.capitalMes)}<small>{dias(x.sel.edadValor)}</small></span>
              </div>
            ))}
          </div>
          <p className="note">Capital-mes y antigüedad promedio. {d.nDeptos > d.deptos.length ? `Los ${d.deptos.length} primeros de ${fmt(d.nDeptos)} deptos.` : ''}</p>
        </div>
        <div className="sec">
          <h2>Departamentos: cuánto del depto está en la selección</h2>
          <div className="tbl">
            <table>
              <thead><tr><th>Depto</th><th className="num">Valor</th><th className="num">% del depto</th><th className="num">Posiciones</th><th className="num">Antigüedad</th></tr></thead>
              <tbody>{d.deptos.map((x) => (
                <tr key={x.depto}><td>{x.depto}</td><td className="num">{money(x.sel.valor)}</td><td className="num">{pc(x.sel.valor, x.ambito.valor)}</td><td className="num">{fmt(x.sel.pos)}</td><td className="num">{dias(x.sel.edadValor)}</td></tr>))}</tbody>
            </table>
          </div>
        </div>
      </div>

      <div className="sec">
        <h2>SKU con más capital inmovilizado</h2>
        <div className="tbl" style={{ maxHeight: 520 }}>
          <table>
            <thead><tr><th className="num">#</th><th>CD</th><th>SKU</th><th>Descripción</th><th>Depto</th><th className="num">Unidades</th><th className="num">Valor</th><th className="num">Antigüedad</th><th className="num">Capital-mes</th><th className="num">Cobertura</th><th className="num">Posiciones</th><th className="num">Libera</th></tr></thead>
            <tbody>{d.topSku.map((x, i) => (
              <tr key={x.cd + x.sku}><td className="num">{i + 1}</td><td>{x.cd}</td><td className="mono">{x.sku}</td><td className="wrap">{x.desc}</td><td>{x.depto}</td>
                <td className="num">{fmt(x.uni)}</td><td className="num">{money(x.valor)}</td><td className="num">{dias(x.edad)}</td><td className="num"><b>{money(x.capitalMes)}</b></td>
                <td className="num">{cobTxt(x.cob)}</td><td className="num">{fmt(x.pos)}</td><td className="num">{fmt(x.libera)}</td></tr>))}</tbody>
          </table>
        </div>
        <p className="note">Los 20 SKU (por CD) de la selección con más capital-mes. Cobertura del SKU con su stock en todos los CD. El detalle completo y el Excel están en el Simulador.</p>
      </div>
    </>
  );
}
