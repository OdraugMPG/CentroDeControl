// Sloting · Sim_Traspaso: cruce de la Base de traspasos (cargada en Datos) con la Base de stock vigente.
// La cantidad solicitada es la columna V (Disp CD100) y el origen se elige por Tienda (columna N) combinada con Tda (columna O).
// Por SKU: cuánto cubre la Base, qué falta y de qué ubicaciones sacarlo (las de más unidades primero, para visitar menos).
import React, { useEffect, useState } from 'react';
import { api, fmt, pct, fFecha, urlApi } from './api.js';
import { toast, IrACarga } from './ui.jsx';
import { FiltroMulti } from './Slow.jsx';
import { useRecordado } from '../../lib/recordar.js';

const TONO = { 'Cubre todo': 'm-0', 'Cubre una parte': 'm-3', 'Sin stock en la Base': 'm-4' };
const TONO_ABC = { A: 'm-0', B: 'm-2', C: 'm-3' };
const F0 = { tiendas: [], cds: [], sale: '', estado: '', matriz: '', antig: '', buscar: '' };

/** Resumen por clase ABC-XYZ y por antigüedad del último almacenamiento en el OSR (clic para filtrar). */
function Clases({ r, f, alt }) {
  return <>
    <table>
      <thead><tr><th title="Clasificación de Sloting, ABC / XYZ en el OSR (si el SKU no está en el OSR, la consolidada)">ABC-XYZ{r.sale ? ' (salen del OSR)' : ''}</th><th className="num">SKU</th><th className="num">Solicitado</th><th className="num">Cubre</th><th className="num">Falta</th></tr></thead>
      <tbody>{r.porAbc.map((x) => (
        <tr key={x.k} className={f.matriz === x.k ? 'sel' : ''} style={{ cursor: 'pointer' }} onClick={() => alt('matriz', x.k)}>
          <td><span className={'pill ' + (TONO_ABC[x.k[0]] || 'm-4')}>{x.k}</span></td><td className="num">{fmt(x.skus)}</td><td className="num">{fmt(x.qty)}</td><td className="num">{fmt(x.cubre)}</td><td className="num">{fmt(x.falta)}</td></tr>
      ))}</tbody>
    </table>
    <table>
      <thead><tr><th title={`Desde la fecha de almacenamiento más reciente en el OSR (KiSoft, foto del ${fFecha(r.fotoOsr)}); sin KiSoft, la Base de stock`}>Último almacenamiento en OSR</th><th className="num">SKU</th><th className="num">Solicitado</th><th className="num">Cubre</th></tr></thead>
      <tbody>{r.porAntig.map((x) => (
        <tr key={x.k} className={f.antig === x.k ? 'sel' : ''} style={{ cursor: 'pointer' }} onClick={() => alt('antig', x.k)}>
          <td>{x.k === 'Sin fecha' ? <span className="muted">Sin stock en OSR</span> : x.k}</td><td className="num">{fmt(x.skus)}</td><td className="num">{fmt(x.qty)}</td><td className="num">{fmt(x.cubre)}</td></tr>
      ))}</tbody>
    </table>
  </>;
}

export default function SimTraspaso() {
  const [f, setF] = useRecordado('simTraspaso:filtros', F0);
  const [r, setR] = useState(null);
  const [cargando, setCargando] = useState(false);
  const [rec, setRec] = useState(0);
  useEffect(() => {
    let vigente = true;
    setCargando(true);
    const t = setTimeout(() => api.post('/api/traspaso/resultado', f)
      .then((x) => { if (vigente) setR(x); }).catch((e) => toast(e.message, true)).finally(() => { if (vigente) setCargando(false); }), 200);
    return () => { vigente = false; clearTimeout(t); };
  }, [JSON.stringify(f), rec]);
  const alt = (k, v) => setF({ ...f, [k]: f[k] === v ? '' : v });
  const quitar = async () => { if (!window.confirm('¿Quitar la Base de traspasos cargada?')) return; try { await api.post('/api/traspaso/borrar'); setRec(rec + 1); } catch (e) { toast(e.message, true); } };
  if (!r) return <p className="note">{cargando ? 'Cruzando la Base de traspasos con la Base de stock…' : ''}</p>;
  if (r.sinBase) return (
    <div className="sec">
      <h2 style={{ marginTop: 0 }}>Sim_Traspaso</h2>
      <div className="alert warn">Aún no hay una Base de traspasos. Cárgala en Datos (Base_Traspasos.xlsx, hoja BASE): la columna V es la cantidad solicitada y las columnas N (Tienda) y O (Tda) el origen. <IrACarga id="traspaso" etiqueta="Cargar Base de traspasos (en Datos)" /></div>
    </div>);
  const t = r.tot;
  const cdsVer = r.cdsBase.filter((cd) => r.detalle.some((x) => x.unidades[cd]));
  const excel = urlApi('/api/traspaso/excel') + '?filtros=' + encodeURIComponent(JSON.stringify({ tiendas: f.tiendas, cds: f.cds, sale: f.cds.length ? '' : f.sale }));
  const etqTienda = (k) => { const o = r.tiendas.find((x) => x.k === k); return o ? `${k} · ${fmt(o.solicitado)} u.` : k; };
  const sinSolicitud = f.tiendas.length > 0 && !t.skus;
  return (
    <div className="sec">
      <div className="row spread" style={{ marginBottom: 6, flexWrap: 'wrap', gap: 8 }}>
        <h2 style={{ margin: 0 }}>Sim_Traspaso · {r.archivo}</h2>
        <div className="row" style={{ gap: 8 }}>
          <IrACarga id="traspaso" etiqueta="Reemplazar base (en Datos)" />
          <button className="btn sm" onClick={quitar}>Quitar</button>
          <a className="btn primary" href={excel}>Exportar a Excel</a>
        </div>
      </div>
      <p className="note" style={{ marginTop: -2 }}>Cantidad solicitada: columna V <b>«{r.nomSolicitado}»</b> de la hoja {r.hoja} (cargada el {fFecha(r.cargado)}). Se cruza con la Base de stock vigente ({fFecha(String(r.carga.fecha).slice(0, 10))}): cuánto se puede cubrir, qué falta y de qué ubicaciones sacarlo (primero las de más unidades, para visitar menos).</p>

      <div className="flt-bar" style={{ padding: '6px 0 10px' }}>
        <FiltroMulti titulo="Origen (Tienda · Tda)" opciones={r.tiendas.map((x) => x.k)} valor={f.tiendas} onCambio={(v) => setF({ ...f, tiendas: v })} etiqueta={etqTienda} ancho={380} />
        <FiltroMulti titulo="CD de donde sale" opciones={r.cdsBase} valor={f.cds} onCambio={(v) => setF({ ...f, cds: v })} ancho={220} />
        {(f.tiendas.length + f.cds.length > 0 || f.sale || f.estado || f.matriz || f.antig || f.buscar) && <button type="button" className="btn sm" onClick={() => setF(F0)}>Limpiar filtros</button>}
        {cargando && <span className="note" style={{ margin: 0 }}>Calculando…</span>}
      </div>

      {sinSolicitud ? <div className="alert warn">El origen elegido no tiene cantidad solicitada en la columna V ({r.nomSolicitado}): {fmt(t.lineas)} líneas, todas en 0.</div> : <>
        <div className="grid-kpi kpi-5">
          <div className="kpi"><div className="k">SKU solicitados</div><div className="v">{fmt(t.skus)}</div><div className="n">{fmt(t.conStock)} con stock en la Base · {fmt(t.skus - t.conStock)} sin stock</div></div>
          <div className="kpi"><div className="k">Unidades solicitadas</div><div className="v">{fmt(t.qty)}</div><div className="n">costo ${fmt(t.costo / 1e6, 1)} M</div></div>
          <div className={'kpi ' + (t.falta ? 'warn' : 'good')}><div className="k">{r.modoOsr ? 'Cubre el OSR' : 'Cubre la Base'}</div><div className="v">{fmt(t.cubre)}</div><div className="n">{t.qty ? pct(t.cubre / t.qty) : '—'} de lo solicitado</div></div>
          <div className={'kpi ' + (t.falta ? 'bad' : 'good')}><div className="k">Faltante</div><div className="v">{fmt(t.falta)}</div><div className="n">{r.modoOsr ? 'unidades sin stock en el OSR' : 'unidades sin stock en la Base'}</div></div>
          <div className="kpi"><div className="k">Ubicaciones a visitar</div><div className="v">{fmt(t.ubicPlan)}</div><div className="n">para extraer lo que se cubre</div></div>
        </div>

        <div className="viz-row" style={{ gridTemplateColumns: r.modoOsr ? 'repeat(3,minmax(0,1fr))' : 'minmax(0,1fr) minmax(0,1fr)' }}>
          <table>
            <thead><tr><th>Estado</th><th className="num">SKU</th><th className="num">Solicitado</th><th className="num">Cubre</th><th className="num">Falta</th></tr></thead>
            <tbody>{r.porEstado.filter((e) => e.skus).map((e) => (
              <tr key={e.estado} className={f.estado === e.estado ? 'sel' : ''} style={{ cursor: 'pointer' }} onClick={() => alt('estado', e.estado)}>
                <td><span className={'pill ' + TONO[e.estado]}>{e.estado}</span></td><td className="num">{fmt(e.skus)}</td><td className="num">{fmt(e.qty)}</td><td className="num">{fmt(e.cubre)}</td><td className="num">{fmt(e.falta)}</td></tr>
            ))}</tbody>
          </table>
          {!r.modoOsr && <table>
            <thead><tr><th title="Clic en un CD para ver solo los SKU que salen de él (en el OSR, con su clase ABC/XYZ y la fecha de almacenamiento)">CD de donde sale</th><th className="num">SKU</th><th className="num">Unidades</th><th className="num">Ubicaciones</th><th>Piso</th></tr></thead>
            <tbody>{r.porCd.map((c) => (
              <tr key={c.cd} className={f.sale === c.cd ? 'sel' : ''} style={{ cursor: 'pointer' }} onClick={() => alt('sale', c.cd)} title={`Ver los SKU que salen de ${c.cd}`}>
                <td><b>{c.cd}</b></td><td className="num">{fmt(c.skus)}</td><td className="num">{fmt(c.unidades)}</td><td className="num">{fmt(c.ubicaciones)}</td>
                <td className="note">{c.pisos.slice(0, 3).map((p) => `${p.piso} ${fmt(p.u)}`).join(' · ')}</td></tr>
            ))}{!r.porCd.length && <tr><td colSpan={5} className="note">Nada que extraer con estos filtros.</td></tr>}</tbody>
          </table>}
          {r.modoOsr && <Clases r={r} f={f} alt={alt} />}
        </div>
        {r.sale === 'OSR' && <div className="viz-row" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', marginTop: 10 }}><Clases r={r} f={f} alt={alt} /></div>}

        {r.porDepto.length > 1 && <details style={{ marginTop: 10 }}>
          <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Por depto ({fmt(r.porDepto.length)})</summary>
          <div className="tbl" style={{ maxHeight: 320, marginTop: 6 }}><table>
            <thead><tr><th>Depto</th><th className="num">SKU</th><th className="num">Solicitado</th><th className="num">Cubre</th><th className="num">Falta</th><th className="num">% cubierto</th></tr></thead>
            <tbody>{r.porDepto.map((x) => <tr key={x.k}><td>{x.k}</td><td className="num">{fmt(x.skus)}</td><td className="num">{fmt(x.qty)}</td><td className="num">{fmt(x.cubre)}</td><td className="num">{fmt(x.falta)}</td><td className="num">{x.qty ? pct(x.cubre / x.qty) : '—'}</td></tr>)}</tbody>
          </table></div>
        </details>}

        <div className="row spread" style={{ margin: '14px 0 8px' }}>
          <input type="search" placeholder="Buscar SKU o descripción" value={f.buscar} onChange={(e) => setF({ ...f, buscar: e.target.value })} style={{ maxWidth: 280 }} />
          <div className="chips">{['sale', 'estado', 'matriz', 'antig'].filter((k) => f[k] && (k !== 'sale' || !f.cds.length)).map((k) => <button key={k} className="chip" aria-pressed onClick={() => alt(k, f[k])}>{k === 'sale' ? `Sale de ${f[k]}` : f[k]} ✕</button>)}</div>
        </div>
        {r.vistaOsr ? <div className="tbl" style={{ maxHeight: 520 }}>
          <table>
            <thead><tr><th>SKU</th><th>Descripción</th><th className="num">Solicitado</th><th className="num">Stock OSR</th>{r.sale && <th className="num" title="Unidades que el plan de extracción saca del OSR">Sale de OSR</th>}<th className="num">Falta</th><th>Estado</th>
              <th title="Clasificación de Sloting, ABC / XYZ en el OSR; «cons.» = consolidada (el SKU no está clasificado en el OSR)">ABC-XYZ</th><th className="num" title="Rotación usada para la clase XYZ">Rotación</th>
              <th title={`Fecha de almacenamiento más reciente del SKU en el OSR (KiSoft, foto del ${fFecha(r.fotoOsr)})`}>Último almacenamiento</th><th className="num">Totes OSR</th><th>Origen</th></tr></thead>
            <tbody>{r.detalle.map((x) => (
              <tr key={x.sku}>
                <td className="mono">{x.sku}</td>
                <td className="wrap">{x.desc || <span className="muted">—</span>}{x.depto && <div className="note" style={{ margin: 0 }}>{x.depto}{x.marca ? ` · ${x.marca}` : ''}</div>}</td>
                <td className="num"><b>{fmt(x.qty)}</b></td>
                <td className="num">{(r.sale ? x.unidades.OSR : x.stock) ? fmt(r.sale ? x.unidades.OSR : x.stock) : <span className="muted">—</span>}</td>
                {r.sale && <td className="num"><b>{fmt(x.toma?.OSR || 0)}</b>{x.toma && Object.keys(x.toma).length > 1 && <div className="note" style={{ margin: 0 }}>{Object.entries(x.toma).filter(([cd]) => cd !== 'OSR').map(([cd, u]) => `${cd} ${fmt(u)}`).join(' · ')}</div>}</td>}
                <td className="num" style={{ color: x.falta ? 'var(--bad)' : 'var(--good)' }}>{fmt(x.falta)}</td>
                <td><span className={'pill ' + TONO[x.estado]}>{x.estado}</span></td>
                <td>{x.matriz ? <><span className={'pill ' + (TONO_ABC[x.abc] || 'm-4')}>{x.matriz}</span>{x.ambitoAbc !== 'OSR' && <span className="note" style={{ marginLeft: 4 }}>cons.</span>}</> : <span className="muted">—</span>}</td>
                <td className="num">{x.rot !== null && x.rot !== undefined ? fmt(x.rot, 2) : '—'}</td>
                <td>{x.ultAlm ? <>{fFecha(x.ultAlm)}<div className="note" style={{ margin: 0 }}>hace {fmt(x.diasAlm)} d{x.fuenteAlm === 'Base' ? ' · Base' : ''}</div></> : <span className="muted">—</span>}</td>
                <td className="num">{x.totesOsr ? fmt(x.totesOsr) : <span className="muted">—</span>}</td>
                <td className="note">{x.origenes.join(' · ')}</td>
              </tr>
            ))}</tbody>
          </table>
        </div> : <div className="tbl" style={{ maxHeight: 520 }}>
          <table>
            <thead>
              <tr><th colSpan={4} /><th colSpan={cdsVer.length + 1} className="grp">Stock en la Base por CD</th><th colSpan={4} /></tr>
              <tr><th>SKU</th><th>Descripción</th><th className="num">Solicitado</th><th className="num">Stock tienda</th>{cdsVer.map((cd) => <th key={cd} className="num">{cd}</th>)}<th className="num">Total</th>
                <th className="num">Falta</th><th>Estado</th><th>Sacar de</th><th>Origen</th></tr>
            </thead>
            <tbody>{r.detalle.map((x) => (
              <tr key={x.sku}>
                <td className="mono">{x.sku}</td>
                <td className="wrap">{x.desc || <span className="muted">—</span>}{x.depto && <div className="note" style={{ margin: 0 }}>{x.depto}{x.marca ? ` · ${x.marca}` : ''}</div>}</td>
                <td className="num"><b>{fmt(x.qty)}</b></td>
                <td className="num">{fmt(x.stockTienda)}</td>
                {cdsVer.map((cd) => <td key={cd} className="num">{x.unidades[cd] ? fmt(x.unidades[cd]) : <span className="muted">—</span>}</td>)}
                <td className="num">{fmt(x.stock)}</td>
                <td className="num" style={{ color: x.falta ? 'var(--bad)' : 'var(--good)' }}>{fmt(x.falta)}</td>
                <td><span className={'pill ' + TONO[x.estado]}>{x.estado}</span></td>
                <td className="mono note">{x.plan.slice(0, 4).map((u) => `${u.cd} ${u.ubic} (${fmt(u.tomar)})`).join(' · ')}{x.nPlan > 4 ? ` · +${x.nPlan - 4}` : ''}</td>
                <td className="note">{x.origenes.join(' · ')}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>}
        {r.filtrados > r.detalle.length && <p className="note">Se muestran {fmt(r.detalle.length)} de {fmt(r.filtrados)} SKU (mayor faltante primero). El Excel trae todos con el plan de extracción por ubicación.</p>}
        {!r.filtrados && <p className="note">Sin SKU para este filtro.</p>}
        {r.modoOsr && t.sinOsr > 0 && <p className="note">Solo se muestran los SKU con stock en el OSR: {fmt(t.sinOsr)} SKU solicitados sin stock en el OSR no se listan (cuentan en el faltante; el Excel los trae).</p>}
        {t.sinSolicitud > 0 && <p className="note">{fmt(t.sinSolicitud)} SKU del origen elegido vienen con la columna V en 0 o vacía: no se cruzan.</p>}
      </>}
    </div>
  );
}
