import React, { useState } from 'react';
import { api, qs, urlApi, fmt, fFecha } from './api.js';
import { toast, useCarga } from './ui.jsx';
import DispersionCds from './DispersionCd.jsx';
import EvolucionClases from './EvolucionClases.jsx';
import { useRecordado } from '../../lib/recordar.js';

const pc = (a, b, d = 1) => (b > 0 ? fmt((100 * a) / b, d) + '%' : '—');
const TONO = { A: 'm-0', B: 'm-2', C: 'm-4' };
const tono = (m) => 'm-' + ('ABC'.indexOf(m[0]) + 'XYZ'.indexOf(m[1]));

/** Barra apilada A/B/C (participación de las ubicaciones del CD). */
function Apilada({ v }) {
  const tot = v.A + v.B + v.C;
  if (!tot) return <span className="muted">—</span>;
  return (
    <div className="apil" role="img" aria-label={`A ${pc(v.A, tot)}, B ${pc(v.B, tot)}, C ${pc(v.C, tot)}`}>
      {['A', 'B', 'C'].map((a) => v[a] > 0 && (
        <i key={a} className={TONO[a]} style={{ flex: `${v[a]} 1 0`, minWidth: 34 }} title={`Clase ${a}: ${fmt(v[a])} ubicaciones (${pc(v[a], tot)})`}>
          {pc(v[a], tot, 0)}
        </i>
      ))}
    </div>
  );
}

// Leyenda de los colores de la barra por clase
const LEYENDA_ABC = [['A', 'Clase A: alta rotación'], ['B', 'Clase B: rotación media'], ['C', 'Clase C: baja rotación o sin venta']];
const LeyendaAbc = () => (
  <div className="row" style={{ gap: 14, margin: '2px 0 8px', fontSize: 12.5 }} aria-label="Leyenda de clases ABC">
    {LEYENDA_ABC.map(([a, l]) => <span key={a} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
      <i className={TONO[a]} style={{ width: 14, height: 14, borderRadius: 3, display: 'inline-block' }} />{l}</span>)}
  </div>
);

function Generar({ etiqueta, total, onGenerar }) {
  const [n, setN] = useState(Math.min(200, total) || 0);
  return (
    <div className="row" style={{ alignItems: 'flex-end' }}>
      <div><label className="lbl">SKU (los primeros)</label><input type="number" className="w90" min="1" max={total} value={n} onChange={(e) => setN(e.target.value)} /></div>
      <button className="btn primary" disabled={!total} onClick={() => onGenerar(n)}>{etiqueta}</button>
    </div>
  );
}

const TONO_ESTADO = { 'Consolidar': '', 'Consolidar fuera de OSR': 'm-1', 'Sin stock de seguridad fuera de OSR': 'm-4', 'Stock de seguridad insuficiente': 'm-3',
  'Consolidar en destino': 'm-0', 'Nuevo en destino': 'm-2', 'Llevar al CD de etiqueta': 'm-1', 'Abastecer picking desde buffer': 'm-2' };
const TIPOS_PICK = [['', 'Todos'], ['TAREA', 'Tarea'], ['ETIQUETA', 'Etiqueta'], ['MIXTO', 'Tarea y etiqueta'], ['SIN', 'Sin picking']];

/** SKU repartidos en varios CD: simulación para dejarlos en un solo CD, con stock de seguridad fuera de OSR, o de una ruta Desde → Hasta. */
function ConsolidacionCds({ fecha }) {
  const [f, setF] = useRecordado('optimizacion:consolidacion', { criterio: 'unidades', diasSS: 7, estado: '', abc: '', desde: '', hasta: '', soloEnDestino: true, tipo: '', cdEtiqueta: null, mixtoPct: '', depto: '', orden: '', dir: 'desc', top: '' });
  const [vista, setVista] = useRecordado('optimizacion:consolidacion:vista', 'sku');
  const [r, setR] = useState(null);
  const [cargando, setCargando] = useState(false);
  // la ruta se simula solo con los dos CD elegidos; mientras falte uno, sigue la consolidación general
  const enRuta = !!(f.desde && f.hasta && f.desde !== f.hasta);
  const cuerpo = { ...f, fecha, desde: enRuta ? f.desde : '', hasta: enRuta ? f.hasta : '', mixtoPct: f.mixtoPct === '' ? '' : Number(f.mixtoPct) / 100 };
  React.useEffect(() => {
    setCargando(true);
    const t = setTimeout(() => api.post('/api/optimizacion/consolidacion/simular', cuerpo).then(setR).catch((e) => toast(e.message, true)).finally(() => setCargando(false)), 250);
    return () => clearTimeout(t);
  }, [JSON.stringify(cuerpo)]);
  const set = (k) => (v) => setF({ ...f, [k]: v });
  const alt = (k, v) => set(k)(f[k] === v ? '' : v);
  // al cambiar la ruta cambian los estados posibles: se limpia el filtro de estado
  const setRuta = (k) => (v) => setF({ ...f, [k]: v, estado: '', ...(k === 'desde' && v === f.hasta ? { hasta: '' } : {}) });
  const osr = r?.osr || 'OSR';
  const ruta = r?.ruta;
  const buf = r?.buffer?.join(' / ') || '';
  const cdEtq = f.cdEtiqueta ?? r?.cdEtq ?? '';
  const excel = urlApi('/api/optimizacion/consolidacion/excel' + qs({ fecha, criterio: f.criterio, diasSS: f.diasSS, desde: cuerpo.desde, hasta: cuerpo.hasta, soloEnDestino: f.soloEnDestino,
    tipo: f.tipo, cdEtiqueta: f.cdEtiqueta === null ? '' : f.cdEtiqueta || '-', mixtoPct: cuerpo.mixtoPct }));
  return (
    <div className="sec">
      <div className="row spread" style={{ marginBottom: 6 }}>
        <h2 style={{ margin: 0 }}>Consolidación de SKU entre CD{ruta ? ` · ruta ${ruta.desde} → ${ruta.hasta}` : ''}</h2>
        <a className="btn primary" href={excel}>Exportar a Excel</a>
      </div>
      <p className="note" style={{ marginTop: -2 }}>SKU con stock en 2 o más CD y simulación para dejarlos en un solo CD. El stock en {osr} se mantiene, pero cada SKU de {osr} debe tener stock de seguridad fuera de {osr} (días de venta) en un único CD; si no lo tiene, se propone extraer la diferencia desde {osr} (como máximo la mitad de su stock, para no vaciar el automático).{buf && ` ${buf} funciona como buffer de reabastecimiento: no es destino, su stock queda como reserva (cuenta como respaldo fuera de ${osr}) y a los SKU que solo están ahí se les abastecen los mismos días de venta en un CD de picking, para no pickear desde ${buf}.`}{cdEtq && ` Los SKU con picking de etiqueta (y los de tarea que salen en pedidos mixtos) se consolidan en ${cdEtq}, para que un pedido con tarea y etiqueta salga de un solo CD.`}{r?.primero?.length > 0 && ` Si el SKU tiene stock en ${r.primero.join(' o ')}, se consolida ahí directamente (parámetro en Configuración).`} El Excel trae todos los SKU, los movimientos por ubicación y el balance por CD.</p>
      <div className="row cons-ctrl" style={{ margin: '10px 0 14px', alignItems: 'flex-end' }}>
        <fieldset className="cons-ruta">
          <legend className="lbl">Simular ruta</legend>
          <div className="row" style={{ alignItems: 'flex-end' }}>
            <div><label className="lbl" htmlFor="c-de">Desde</label>
              <select id="c-de" value={f.desde} onChange={(e) => setRuta('desde')(e.target.value)}>
                <option value="">Todos los CD</option>
                {(r?.cdsRuta || []).map((cd) => <option key={cd} value={cd}>{cd}</option>)}
              </select></div>
            <span className="cons-flecha" aria-hidden="true">→</span>
            <div><label className="lbl" htmlFor="c-a">Hasta</label>
              <select id="c-a" value={f.hasta} onChange={(e) => setRuta('hasta')(e.target.value)} disabled={!f.desde}>
                <option value="">{f.desde ? 'Elegir CD' : '—'}</option>
                {(r?.cdsRuta || []).filter((cd) => cd !== f.desde).map((cd) => <option key={cd} value={cd}>{cd}</option>)}
              </select></div>
            {enRuta && <label className="inline" style={{ fontSize: 13 }}><input type="checkbox" checked={f.soloEnDestino} onChange={(e) => set('soloEnDestino')(e.target.checked)} /> Solo SKU que ya tienen stock en {f.hasta}</label>}
            {f.desde && <button className="btn sm" onClick={() => setF({ ...f, desde: '', hasta: '', estado: '' })}>Quitar ruta</button>}
          </div>
        </fieldset>
        {!enRuta && <>
          <div><label className="lbl" htmlFor="c-cr">CD destino</label>
            <select id="c-cr" value={f.criterio} onChange={(e) => set('criterio')(e.target.value)}>
              {Object.entries(r?.criterios || { unidades: 'CD con más unidades (menos movimiento)' }).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select></div>
          <div><label className="lbl" htmlFor="c-ss">Stock de seguridad fuera de {osr} (días)</label><input id="c-ss" type="number" className="w90" min="0" value={f.diasSS} onChange={(e) => set('diasSS')(e.target.value)} /></div>
          <div><label className="lbl" htmlFor="c-etq">CD de etiqueta</label>
            <select id="c-etq" value={cdEtq} onChange={(e) => setF({ ...f, cdEtiqueta: e.target.value, estado: '' })}>
              <option value="">Sin CD de etiqueta</option>
              {(r?.cdsEtq || []).map((cd) => <option key={cd} value={cd}>{cd}</option>)}
            </select></div>
          {cdEtq && <div><label className="lbl" htmlFor="c-mix">Tarea con pedidos mixtos ≥ %</label><input id="c-mix" type="number" className="w90" min="0" max="100" placeholder={r ? fmt(r.umbral * 100, 0) : ''} value={f.mixtoPct} onChange={(e) => set('mixtoPct')(e.target.value)} disabled={!!r && !r.hayPedidos} /></div>}
        </>}
        {cargando && <span className="note">Simulando…</span>}
      </div>
      <div className="row" style={{ alignItems: 'center', gap: 8, margin: '-4px 0 12px' }}>
        <span className="lbl" style={{ margin: 0 }}>Tipo de picking</span>
        <div className="chips">{TIPOS_PICK.map(([k, t]) => <button key={k} className="chip" aria-pressed={f.tipo === k} onClick={() => setF({ ...f, tipo: k, estado: '' })}>{t}{k && r?.porTipo ? ` · ${fmt(r.porTipo[k])}` : ''}</button>)}</div>
      </div>
      {r && !r.hayPicking && <div className="alert warn">No hay archivo de picking cargado: todos los SKU quedan como "Sin picking". Cárgalo en Participación por CD para clasificar los SKU por tipo de picking (tarea / etiqueta).</div>}
      {r && r.hayPicking && !r.hayPedidos && cdEtq && <div className="alert warn">El archivo de picking cargado no trae pedidos (SOLICITUD): no se pueden detectar los SKU de tarea que salen en pedidos mixtos. Vuelve a cargarlo en Participación por CD.</div>}
      {f.desde && !enRuta && <p className="note" style={{ marginTop: -6 }}>Elige el CD de destino para simular la ruta. Mientras tanto se muestra la consolidación general.</p>}
      {ruta && <p className="note" style={{ marginTop: -6 }}>Ruta: todo el stock de cada SKU en {ruta.desde} se mueve a {ruta.hasta}{ruta.soloEnDestino ? `, solo para los SKU que ya tienen stock en ${ruta.hasta}` : `, incluidos los SKU que hoy no están en ${ruta.hasta}`}. Los demás CD no se tocan; no aplican el criterio de destino ni la regla de prioridad.</p>}
      {r && (
        <>
          <div className="grid-kpi">
            <div className="kpi"><div className="k">SKU en 2 o más CD</div><div className="v">{fmt(r.tot.dispersos)}</div><div className="n">de {fmt(r.tot.skus)} SKU con stock · {fmt(r.tot.unCd)} ya en un solo CD</div></div>
            <div className="kpi good"><div className="k">{ruta ? `A mover ${ruta.desde} → ${ruta.hasta}` : 'A consolidar'}</div><div className="v">{fmt(r.resumen.uniMover)} u.</div><div className="n">{fmt(r.resumen.skus)} SKU · {fmt(r.resumen.ubMover)} ubicaciones de origen</div></div>
            <div className="kpi good"><div className="k">Ubicaciones que se liberan{ruta ? ` en ${ruta.desde}` : ''}</div><div className="v">{fmt(r.resumen.ubLibera)}</div><div className="n">quedan vacías al sacar el SKU</div></div>
            {ruta
              ? <div className="kpi"><div className="k">Quedan en un solo CD</div><div className="v">{fmt(r.resumen.quedanUno)}</div><div className="n">de {fmt(r.resumen.skus)} SKU de la ruta · el resto sigue también en otros CD</div></div>
              : <div className={'kpi ' + (r.resumen.extraerOsr ? 'warn' : '')}><div className="k">Stock de seguridad desde {osr}</div><div className="v">{fmt(r.resumen.extraerOsr)} u.</div><div className="n">a mover al CD de respaldo · {fmt(r.resumen.noCubreSS)} SKU de {osr} siguen sin cubrir {r.diasSS} días fuera (falta reposición)</div></div>}
            {!ruta && buf && <div className="kpi"><div className="k">Picking desde {buf}</div><div className="v">{fmt(r.pickBuf.total)} u.</div><div className="n">pickeadas en el periodo del archivo · {fmt(r.pickBuf.evitable)} u. son de SKU que quedan con CD de picking · abastecer {fmt(r.resumen.desdeBuffer)} u. desde {buf}</div></div>}
            {!ruta && r.cdEtq && <div className="kpi"><div className="k">Al CD de etiqueta {r.cdEtq}</div><div className="v">{fmt(r.resumen.alEtq)} SKU</div><div className="n">{fmt(r.resumen.uniEtq)} u. a mover · etiqueta, mixtos{r.umbral > 0 ? ` y tarea con ≥ ${fmt(r.umbral * 100, 0)}% de pedidos mixtos` : ''}</div></div>}
          </div>
          <div className="viz-row" style={{ gridTemplateColumns: 'minmax(0,3fr) minmax(0,2fr)' }}>
            <table>
              <thead><tr><th>CD</th><th className="num">SKU antes</th><th className="num">SKU después</th><th className="num">Unid. salen</th><th className="num">Unid. entran</th><th className="num">Ubic. liberadas</th></tr></thead>
              <tbody>{r.balance.map((b) => (
                <tr key={b.cd}><td><b>{b.cd}</b>{b.cd === r.osr && <span className="tag" style={{ marginLeft: 6 }}>OSR</span>}{b.cd === r.cdPri && <span className="tag" style={{ marginLeft: 6 }}>prioritario</span>}{r.buffer.includes(b.cd) && <span className="tag" style={{ marginLeft: 6 }}>buffer</span>}{b.cd === r.cdEtq && <span className="tag" style={{ marginLeft: 6 }}>etiqueta</span>}</td>
                  <td className="num">{fmt(b.skusAntes)}</td><td className="num">{fmt(b.skusDespues)}</td><td className="num">{fmt(b.sale)}</td><td className="num">{fmt(b.entra)}</td><td className="num">{fmt(b.ubLibera)}</td></tr>
              ))}</tbody>
            </table>
            <table>
              <thead><tr><th>Estado</th><th className="num">SKU</th><th className="num">Unid. a mover</th></tr></thead>
              <tbody>{r.porEstado.map((e) => (
                <tr key={e.estado}><td><span className={'pill ' + TONO_ESTADO[e.estado]}>{e.estado}</span></td><td className="num">{fmt(e.skus)}</td><td className="num">{fmt(e.uni)}</td></tr>
              ))}</tbody>
            </table>
          </div>
          <div className="row spread" style={{ margin: '14px 0 8px' }}>
            <div className="chips">
              {r.porEstado.filter((e) => e.skus).map((e) => <button key={e.estado} className="chip" aria-pressed={f.estado === e.estado} onClick={() => alt('estado', e.estado)}>{e.estado} · {fmt(e.skus)}</button>)}
            </div>
            <div className="chips">{['A', 'B', 'C'].map((a) => <button key={a} className="chip" aria-pressed={f.abc === a} onClick={() => alt('abc', a)}>Clase {a}</button>)}</div>
          </div>
          <div className="row spread" style={{ marginBottom: 8 }}>
            <div className="row" style={{ alignItems: 'center', gap: 12 }}>
              <div className="chips">
                <button className="chip" aria-pressed={vista === 'sku'} onClick={() => setVista('sku')}>Por SKU · {fmt(r.filtrados)}</button>
                <button className="chip" aria-pressed={vista === 'depto'} onClick={() => setVista('depto')}>Por departamento · {fmt(r.porDepto.length)}</button>
              </div>
              <label className="inline" style={{ fontSize: 13 }}>Mostrar
                <select value={f.top} onChange={(e) => set('top')(e.target.value)} style={{ width: 'auto', marginLeft: 6 }}>
                  <option value="">Todos</option>{[10, 20, 50, 100].map((n) => <option key={n} value={n}>Top {n}</option>)}
                </select></label>
              <span className="note" style={{ margin: 0 }}>Clic en un encabezado para ordenar: ▼ los más · ▲ los menos</span>
            </div>
            {f.depto && vista === 'sku' && <button className="chip" aria-pressed onClick={() => set('depto')('')}>{f.depto} ✕</button>}
          </div>
          {vista === 'depto'
            ? <TablaDeptos r={r} osr={osr} buf={buf} top={Number(f.top) || 0} onDepto={(d) => { setF({ ...f, depto: d }); setVista('sku'); }} />
            : <>
              <TablaConsolidacion r={r} osr={osr} buf={buf} orden={{ k: f.orden, dir: f.dir }} onOrden={(k, num) => setF({ ...f, ...cambiarOrden({ k: f.orden, dir: f.dir }, k, num) })} />
              {r.filtrados > r.detalle.length && <p className="note">Se muestran {fmt(r.detalle.length)} de {fmt(r.filtrados)} SKU ({f.orden ? 'según el orden elegido' : 'clase A primero, por venta diaria'}). El Excel trae todos.</p>}
            </>}
        </>
      )}
    </div>
  );
}

/** Cambio de orden al hacer clic en un encabezado: la primera vez números de mayor a menor y textos A-Z; la segunda, al revés. */
const cambiarOrden = (o, k, num) => (o.k === k ? { orden: k, dir: o.dir === 'asc' ? 'desc' : 'asc' } : { orden: k, dir: num ? 'desc' : 'asc' });
const valorCol = (x, k) => (k.startsWith('cd:') ? x.unidades[k.slice(3)] || 0 : k.startsWith('tipo:') ? x.tipos[k.slice(5)] || 0 : x[k]);
function ordenarFilas(l, o) {
  if (!o.k) return l;
  const s = o.dir === 'asc' ? 1 : -1;
  return [...l].sort((a, b) => {
    const va = valorCol(a, o.k), vb = valorCol(b, o.k);
    if (va === null || va === undefined) return vb === null || vb === undefined ? 0 : 1;
    if (vb === null || vb === undefined) return -1;
    return s * (typeof va === 'number' && typeof vb === 'number' ? va - vb : String(va).localeCompare(String(vb), 'es', { numeric: true }));
  });
}
/** Encabezado ordenable. */
function ThOrden({ k, num, orden, onOrden, children }) {
  if (!k) return <th className={num ? 'num' : ''}>{children}</th>;
  const act = orden.k === k;
  return (
    <th className={num ? 'num' : ''} aria-sort={act ? (orden.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button type="button" className="th-ord" onClick={() => onOrden(k, num)} title="Ordenar">{children}<span className="flecha" aria-hidden="true">{act ? (orden.dir === 'asc' ? '▲' : '▼') : '↕'}</span></button>
    </th>
  );
}

/**
 * Detalle de la consolidación entre CD. Las columnas sin datos en las filas que se muestran (CD sin stock, stock de
 * seguridad cuando no hay SKU de OSR, picking desde buffer, etc.) se ocultan para que la tabla quede legible.
 */
function TablaConsolidacion({ r, osr, buf, orden, onOrden }) {
  const d = r.detalle;
  const hay = (fn) => d.some(fn);
  const nota = (v) => <span className="muted">{v}</span>;
  const cdsVer = r.cds.filter((cd) => hay((x) => x.unidades[cd] > 0));
  // [encabezado, celda, clase, visible]
  const antes = [
    ['Clase', (x) => <span className={'pill ' + tono(x.matriz)}>{x.matriz}</span>, '', true, 'matriz'],
    ['Tipo picking', (x) => r.tipos[x.tipoPick], '', r.hayPicking, 'tipoPick'],
    ['% pedidos mixtos', (x) => (x.pctMixto > 0 ? fmt(x.pctMixto * 100, 0) + '%' : nota('—')), 'num', hay((x) => x.pctMixto > 0), 'pctMixto'],
    [`Pickeado en ${buf}`, (x) => (x.pickBuf > 0 ? fmt(x.pickBuf) : nota('—')), 'num', !!buf && hay((x) => x.pickBuf > 0), 'pickBuf'],
    ['SKU', (x) => x.sku, 'mono', true, 'sku'],
    ['Descripción', (x) => x.desc, 'wrap', true, 'desc'],
    ['Venta/día', (x) => fmt(x.ventaDia, 1), 'num', true, 'ventaDia'],
  ].filter((c) => c[3]);
  const despues = [
    ['CD destino', (x) => <><b>{x.destino}</b>{x.osrDespues > 0 && <span className="muted"> + {osr}</span>}<div className="note" style={{ margin: 0 }}>{x.motivoDestino}</div></>, '', true, 'destino'],
    ['Mover', (x) => fmt(x.uniMover), 'num', true, 'uniMover'],
    [`Desde ${buf}`, (x) => (x.desdeBuffer > 0 ? <b>{fmt(x.desdeBuffer)}</b> : nota('—')), 'num', !!buf && hay((x) => x.desdeBuffer > 0), 'desdeBuffer'],
    ['Libera', (x) => fmt(x.ubLibera), 'num', hay((x) => x.ubLibera > 0), 'ubLibera'],
    ['SS req.', (x) => (x.ss === null ? nota('—') : fmt(x.ss)), 'num', hay((x) => x.ss !== null), 'ss'],
    [`Extraer de ${osr}`, (x) => (x.extraerOsr ? <b>{fmt(x.extraerOsr)}</b> : nota('—')), 'num', hay((x) => x.extraerOsr > 0), 'extraerOsr'],
    [`Fuera de ${osr} después`, (x) => (x.ssDespues === null ? nota('—')
      : <span style={x.cubreSS === false ? { color: 'var(--bad)' } : undefined} title={x.cubreSS === false ? 'No alcanza el stock de seguridad' : undefined}>{fmt(x.ssDespues)}</span>), 'num', hay((x) => x.ssDespues !== null), 'ssDespues'],
    ['Estado', (x) => <span className={'pill ' + TONO_ESTADO[x.estado]}>{x.estado}</span>, '', true, 'estado'],
  ].filter((c) => c[3]);
  const ocultos = r.cds.length - cdsVer.length;
  return (
    <>
      <div className="tbl" style={{ maxHeight: 420 }}>
        <table>
          <thead>
            <tr><th colSpan={antes.length} /><th colSpan={cdsVer.length + 1} className="grp">Unidades por CD hoy</th><th colSpan={despues.length} /></tr>
            <tr>{antes.map(([h, , c, , k]) => <ThOrden key={h} k={k} num={c === 'num'} orden={orden} onOrden={onOrden}>{h}</ThOrden>)}
              {cdsVer.map((cd) => <ThOrden key={cd} k={'cd:' + cd} num orden={orden} onOrden={onOrden}>{cd}</ThOrden>)}<ThOrden k="total" num orden={orden} onOrden={onOrden}>Total</ThOrden>
              {despues.map(([h, , c, , k]) => <ThOrden key={h} k={k} num={c === 'num'} orden={orden} onOrden={onOrden}>{h}</ThOrden>)}</tr>
          </thead>
          <tbody>{d.map((x) => (
            <tr key={x.sku}>
              {antes.map(([h, f, c]) => <td key={h} className={c}>{f(x)}</td>)}
              {cdsVer.map((cd) => <td key={cd} className={'num' + (cd === x.destino ? ' cons-dest' : '')} title={cd === x.destino ? 'CD destino' : undefined}>{x.unidades[cd] ? fmt(x.unidades[cd]) : nota('—')}</td>)}
              <td className="num">{fmt(x.total)}</td>
              {despues.map(([h, f, c]) => <td key={h} className={c}>{f(x)}</td>)}
            </tr>
          ))}</tbody>
        </table>
      </div>
      {d.length > 0 && ocultos > 0 && <p className="note">Se ocultan las columnas sin datos en estas filas ({r.cds.filter((cd) => !cdsVer.includes(cd)).join(', ')} sin stock en estos SKU). El Excel trae todas.</p>}
    </>
  );
}

/** Apertura por departamento de la consolidación entre CD (mismos filtros de tipo, estado y clase). Clic en un depto: sus SKU. */
function TablaDeptos({ r, osr, buf, top, onDepto }) {
  const [orden, setOrden] = useState({ k: '', dir: 'desc' });
  const onOrden = (k, num) => { const o = cambiarOrden(orden, k, num); setOrden({ k: o.orden, dir: o.dir }); };
  const todos = r.porDepto;
  const ord = ordenarFilas(todos, orden);
  const d = top ? ord.slice(0, top) : ord;
  const hay = (fn) => d.some(fn);
  const nota = (v) => <span className="muted">{v}</span>;
  const n0 = (v) => (v ? fmt(v) : nota('—'));
  const cdsVer = r.cds.filter((cd) => hay((x) => x.unidades[cd] > 0));
  const tiposVer = Object.keys(r.tipos).filter((t) => hay((x) => x.tipos[t] > 0));
  // [encabezado, celda, clase, visible, clave de orden]
  const antes = [
    ['Depto', (x) => x.depto, 'wrap', true, 'depto'],
    ['SKU', (x) => fmt(x.skus), 'num', true, 'skus'],
    ['Venta/día', (x) => fmt(x.ventaDia, 1), 'num', true, 'ventaDia'],
    ...tiposVer.map((t) => [r.tipos[t], (x) => n0(x.tipos[t]), 'num', r.hayPicking, 'tipo:' + t]),
    [`Pickeado en ${buf}`, (x) => n0(x.pickBuf), 'num', !!buf && hay((x) => x.pickBuf > 0), 'pickBuf'],
  ].filter((c) => c[3]);
  const despues = [
    ['Mover', (x) => <b>{fmt(x.uniMover)}</b>, 'num', true, 'uniMover'],
    [`Desde ${buf}`, (x) => n0(x.desdeBuffer), 'num', !!buf && hay((x) => x.desdeBuffer > 0), 'desdeBuffer'],
    [`Extraer de ${osr}`, (x) => n0(x.extraerOsr), 'num', hay((x) => x.extraerOsr > 0), 'extraerOsr'],
    ['Ubic. a mover', (x) => fmt(x.ubMover), 'num', true, 'ubMover'],
    ['Libera', (x) => n0(x.ubLibera), 'num', hay((x) => x.ubLibera > 0), 'ubLibera'],
    [`Al CD ${r.cdEtq}`, (x) => n0(x.alEtq), 'num', !!r.cdEtq && hay((x) => x.alEtq > 0), 'alEtq'],
    ['Estados', (x) => Object.entries(x.estados).sort((a, b) => b[1] - a[1]).map(([e, n]) => (
      <span key={e} className={'pill ' + TONO_ESTADO[e]} style={{ marginRight: 4 }}>{e} · {fmt(n)}</span>)), '', true],
  ].filter((c) => c[3]);
  const tot = (k) => d.reduce((s, x) => s + x[k], 0);
  if (!d.length) return <p className="note">Sin SKU para este filtro.</p>;
  return (
    <>
      <div className="tbl" style={{ maxHeight: 420 }}>
        <table>
          <thead>
            <tr><th colSpan={antes.length} /><th colSpan={cdsVer.length + 1} className="grp">Unidades por CD hoy (SKU con acción)</th><th colSpan={despues.length} /></tr>
            <tr>{antes.map(([h, , c, , k]) => <ThOrden key={h} k={k} num={c === 'num'} orden={orden} onOrden={onOrden}>{h}</ThOrden>)}
              {cdsVer.map((cd) => <ThOrden key={cd} k={'cd:' + cd} num orden={orden} onOrden={onOrden}>{cd}</ThOrden>)}<ThOrden k="total" num orden={orden} onOrden={onOrden}>Total</ThOrden>
              {despues.map(([h, , c, , k]) => <ThOrden key={h} k={k} num={c === 'num'} orden={orden} onOrden={onOrden}>{h}</ThOrden>)}</tr>
          </thead>
          <tbody>
            {d.map((x) => (
              <tr key={x.depto} style={{ cursor: 'pointer' }} onClick={() => onDepto(x.depto)} title="Ver los SKU de este depto">
                {antes.map(([h, f, c]) => <td key={h} className={c}>{f(x)}</td>)}
                {cdsVer.map((cd) => <td key={cd} className="num">{n0(x.unidades[cd])}</td>)}
                <td className="num">{fmt(x.total)}</td>
                {despues.map(([h, f, c]) => <td key={h} className={c}>{f(x)}</td>)}
              </tr>
            ))}
            <tr className="tot"><td>{top && todos.length > d.length ? `Total top ${d.length}` : 'Total'}</td><td className="num">{fmt(tot('skus'))}</td><td className="num">{fmt(tot('ventaDia'), 1)}</td>
              {antes.slice(3).map(([h]) => <td key={h} />)}
              {cdsVer.map((cd) => <td key={cd} className="num">{fmt(d.reduce((s, x) => s + (x.unidades[cd] || 0), 0))}</td>)}
              <td className="num">{fmt(tot('total'))}</td><td className="num">{fmt(tot('uniMover'))}</td>{despues.slice(1).map(([h]) => <td key={h} />)}</tr>
          </tbody>
        </table>
      </div>
      <p className="note">{orden.k ? 'Departamentos en el orden elegido' : 'Departamentos ordenados por unidades a mover'}{top && todos.length > d.length ? ` · se muestran ${d.length} de ${todos.length}` : ''}. Clic en un depto para ver sus SKU. Se ocultan las columnas sin datos; el Excel (hoja "Por depto") trae todas.</p>
    </>
  );
}

const TONO_INT = { 'Queda en 1 ubicación': 'm-0', 'Consolidación parcial': 'm-2', 'No consolidable': 'm-4' };

/** SKU repartidos en varias ubicaciones de un mismo CD: simulación con el mismo motor de la asignación diaria. */
function ConsolidacionInterna({ fecha }) {
  const [f, setF] = useRecordado('optimizacion:interna', { cd: '', piso: '', estado: '', abc: '', orden: '', dir: '' });
  const ord = { k: f.orden, dir: f.dir };
  const onOrd = (k, num) => setF({ ...f, ...cambiarOrden(ord, k, num) });
  const [r, setR] = useState(null);
  const [cargando, setCargando] = useState(false);
  React.useEffect(() => {
    setCargando(true);
    const t = setTimeout(() => api.post('/api/optimizacion/interna/simular', { ...f, fecha }).then(setR).catch((e) => toast(e.message, true)).finally(() => setCargando(false)), 250);
    return () => clearTimeout(t);
  }, [JSON.stringify(f), fecha]);
  const set = (k) => (v) => setF({ ...f, [k]: v });
  const alt = (k, v) => set(k)(f[k] === v ? '' : v);
  const ambito = r ? `${r.cd}${r.piso ? ' · ' + r.piso : ''}` : '';
  return (
    <div className="sec">
      <div className="row spread" style={{ marginBottom: 6 }}>
        <h2 style={{ margin: 0 }}>Consolidación de SKU dentro del CD{r ? ` · ${ambito}` : ''}</h2>
        <a className="btn primary" href={urlApi('/api/optimizacion/interna/excel' + qs({ fecha, cd: r?.cd || f.cd, piso: f.piso }))}>Exportar a Excel</a>
      </div>
      <p className="note" style={{ marginTop: -2 }}>SKU con stock en 2 o más ubicaciones del mismo CD y simulación para juntarlos, con la misma regla de la asignación diaria: se mueve una ubicación completa que guarda un solo SKU a otra ubicación del mismo SKU, en la misma zona y con espacio (capacidad de referencia = la ubicación con más unidades). Cada movimiento libera una ubicación. Las ubicaciones reservadas{r ? ` (${fmt(r.reservadas)})` : ''} no se consideran. El Excel trae todos los SKU, los movimientos por ubicación y el balance por piso.</p>
      <div className="row cons-ctrl" style={{ margin: '10px 0 14px', alignItems: 'flex-end' }}>
        <fieldset className="cons-ruta">
          <legend className="lbl">Simular en</legend>
          <div className="row" style={{ alignItems: 'flex-end' }}>
            <div><label className="lbl" htmlFor="i-cd">CD</label>
              <select id="i-cd" value={r?.cd || f.cd} onChange={(e) => setF({ ...f, cd: e.target.value, piso: '', estado: '' })}>
                {(r?.cds || []).map((cd) => <option key={cd} value={cd}>{cd}</option>)}
              </select></div>
            <span className="cons-flecha" aria-hidden="true">›</span>
            <div><label className="lbl" htmlFor="i-pi">Piso</label>
              <select id="i-pi" value={f.piso} onChange={(e) => setF({ ...f, piso: e.target.value, estado: '' })}>
                <option value="">Todos los pisos</option>
                {(r?.pisos || []).map((pi) => <option key={pi} value={pi}>{pi}</option>)}
              </select></div>
            {f.piso && <button className="btn sm" onClick={() => setF({ ...f, piso: '', estado: '' })}>Quitar piso</button>}
          </div>
        </fieldset>
        {cargando && <span className="note">Simulando…</span>}
      </div>
      {r && (
        <>
          <div className="grid-kpi">
            <div className="kpi"><div className="k">SKU en 2 o más ubicaciones</div><div className="v">{fmt(r.tot.repartidos)}</div><div className="n">de {fmt(r.tot.skus)} SKU con stock en {r.cd} · {fmt(r.tot.unaUb)} ya en una sola ubicación</div></div>
            <div className="kpi good"><div className="k">A consolidar en {ambito}</div><div className="v">{fmt(r.resumen.uniMover)} u.</div><div className="n">{fmt(r.porEstado.filter((e) => e.estado !== 'No consolidable').reduce((s, e) => s + e.skus, 0))} SKU · {fmt(r.resumen.movimientos)} movimientos</div></div>
            <div className="kpi good"><div className="k">Ubicaciones que se liberan</div><div className="v">{fmt(r.resumen.ubLibera)}</div><div className="n">una por movimiento: la ubicación de origen queda vacía</div></div>
            <div className="kpi"><div className="k">Quedan en 1 ubicación</div><div className="v">{fmt(r.resumen.quedanUna)}</div><div className="n">de {fmt(r.resumen.skus)} SKU repartidos · el resto queda en menos ubicaciones o no se puede juntar</div></div>
          </div>
          <div className="viz-row" style={{ gridTemplateColumns: 'minmax(0,3fr) minmax(0,2fr)' }}>
            <table>
              <thead><tr><th>Piso</th><th className="num">SKU repartidos</th><th className="num">Movimientos</th><th className="num">Unid. a mover</th><th className="num">Ubic. liberadas</th></tr></thead>
              <tbody>
                {r.balance.map((b) => (
                  <tr key={b.piso}><td><b>{b.piso}</b></td><td className="num">{fmt(b.skus)}</td><td className="num">{fmt(b.movimientos)}</td><td className="num">{fmt(b.uni)}</td><td className="num">{fmt(b.ubLibera)}</td></tr>
                ))}
                {r.balance.length > 1 && <tr className="tot"><td>Total</td><td /><td className="num">{fmt(r.resumen.movimientos)}</td><td className="num">{fmt(r.resumen.uniMover)}</td><td className="num">{fmt(r.resumen.ubLibera)}</td></tr>}
              </tbody>
            </table>
            <table>
              <thead><tr><th>Estado</th><th className="num">SKU</th><th className="num">Unid. a mover</th></tr></thead>
              <tbody>{r.porEstado.map((e) => (
                <tr key={e.estado}><td><span className={'pill ' + TONO_INT[e.estado]}>{e.estado}</span></td><td className="num">{fmt(e.skus)}</td><td className="num">{fmt(e.uni)}</td></tr>
              ))}</tbody>
            </table>
          </div>
          <div className="row spread" style={{ margin: '14px 0 8px' }}>
            <div className="chips">
              {r.porEstado.filter((e) => e.skus).map((e) => <button key={e.estado} className="chip" aria-pressed={f.estado === e.estado} onClick={() => alt('estado', e.estado)}>{e.estado} · {fmt(e.skus)}</button>)}
            </div>
            <div className="chips">{['A', 'B', 'C'].map((a) => <button key={a} className="chip" aria-pressed={f.abc === a} onClick={() => alt('abc', a)}>Clase {a}</button>)}</div>
          </div>
          <div className="tbl" style={{ maxHeight: 420 }}>
            <table>
              <thead>
                <tr><th colSpan={4} /><th colSpan={r.pisos.length + 1} className="grp">Unidades por piso hoy</th><th colSpan={6} /></tr>
                <tr><ThOrden k="matriz" orden={ord} onOrden={onOrd}>Clase</ThOrden><ThOrden k="sku" orden={ord} onOrden={onOrd}>SKU</ThOrden><ThOrden k="desc" orden={ord} onOrden={onOrd}>Descripción</ThOrden>
                  <ThOrden k="ventaDia" num orden={ord} onOrden={onOrd}>Venta/día</ThOrden>{r.pisos.map((pi) => <ThOrden key={pi} k={'piso:' + pi} num orden={ord} onOrden={onOrd}>{pi}</ThOrden>)}<ThOrden k="total" num orden={ord} onOrden={onOrd}>Total</ThOrden>
                  <ThOrden k="nUb" num orden={ord} onOrden={onOrd}>Ubic. antes</ThOrden><ThOrden k="nMov" num orden={ord} onOrden={onOrd}>Movim.</ThOrden><ThOrden k="uniMover" num orden={ord} onOrden={onOrd}>Mover</ThOrden>
                  <ThOrden k="ubDespues" num orden={ord} onOrden={onOrd}>Ubic. después</ThOrden><ThOrden k="destinos" orden={ord} onOrden={onOrd}>Ubicaciones destino</ThOrden><ThOrden k="estado" orden={ord} onOrden={onOrd}>Estado</ThOrden></tr>
              </thead>
              <tbody>{r.detalle.map((x) => (
                <tr key={x.sku}><td><span className={'pill ' + tono(x.matriz)}>{x.matriz}</span></td><td className="mono">{x.sku}</td><td className="wrap">{x.desc}</td>
                  <td className="num">{fmt(x.ventaDia, 1)}</td>
                  {r.pisos.map((pi) => <td key={pi} className={'num' + (r.piso === pi ? ' cons-dest' : '')}>{x.porPiso[pi] ? fmt(x.porPiso[pi]) : <span className="muted">—</span>}</td>)}
                  <td className="num">{fmt(x.total)}</td>
                  <td className="num">{fmt(x.nUb)}</td><td className="num">{x.nMov ? fmt(x.nMov) : '—'}</td><td className="num">{x.uniMover ? <b>{fmt(x.uniMover)}</b> : '—'}</td>
                  <td className="num">{fmt(x.ubDespues)}</td>
                  <td className="mono note">{x.destinos.slice(0, 3).join(', ')}{x.destinos.length > 3 ? ` +${x.destinos.length - 3}` : ''}</td>
                  <td><span className={'pill ' + TONO_INT[x.estado]}>{x.estado}</span>{x.motivo && <div className="note" style={{ margin: 0 }}>{x.motivo}</div>}</td></tr>
              ))}</tbody>
            </table>
          </div>
          <div className="row spread" style={{ marginTop: 6 }}>
            <p className="note" style={{ margin: 0 }}>{r.filtrados > r.detalle.length ? `Se muestran ${fmt(r.detalle.length)} de ${fmt(r.filtrados)} SKU` : `${fmt(r.filtrados)} SKU`}{f.orden ? ', ordenados por la columna elegida (sobre todos los SKU, no solo los visibles)' : ' (clase A primero, por movimientos)'}. Clic en un encabezado para ordenar; otro clic invierte el orden. El Excel trae todos.</p>
            {f.orden && <button className="btn sm" onClick={() => setF({ ...f, orden: '', dir: '' })}>Quitar orden</button>}
          </div>
        </>
      )}
    </div>
  );
}

// Pestañas bajo los indicadores (para no hacer scroll): cada vista se calcula solo al abrirla
const SUBS_OPT = [
  ['clases', () => 'Clases por CD'], ['evolucion', () => 'Evolución de las clases'], ['reasignacion', (pri) => `Reasignación en ${pri}`], ['entreCd', () => 'Consolidación entre CD'],
  ['dispersion', () => 'Dispersión entre CD'], ['interna', () => 'Consolidación dentro del CD'], ['porClase', () => 'Por clase y flujo del día'],
];

export default function Optimizacion({ irA, fecha }) {
  const [d, err, rec] = useCarga(() => api.get('/api/optimizacion' + qs({ fecha })), [fecha]);
  const [ver, setVer] = useState('traer');
  const [sub, setSub] = useState(() => { try { return localStorage.getItem('optimizacion:sub') || 'clases'; } catch { return 'clases'; } });
  const ir = (k, v) => { setSub(k); if (v) setVer(v); try { localStorage.setItem('optimizacion:sub', k); } catch { /* sin almacenamiento */ } };
  if (err) return <><div className="top"><h1>Optimización ABC</h1></div><div className="alert warn">{err}</div></>;
  if (!d) return <p className="muted">Cruzando la clasificación ABC/XYZ con la Base…</p>;
  const R = d.reasignacion;
  const pri = d.cdPri;
  const cPri = d.cds.find((c) => c.cd === pri);
  const tot = (k) => d.cds.reduce((s, c) => s + k(c), 0);
  const enCola = (tipo) => d.cola.filter((x) => x.tipo === tipo).reduce((s, x) => s + x.n, 0);
  const generar = async (tipo, limite) => {
    try {
      const r = await api.post('/api/optimizacion/reasignar', { tipo, limite });
      toast(`${fmt(r.tareas)} tareas en cola (${fmt(r.skus)} SKU) hacia ${r.destino}. Entran a la próxima asignación diaria.`);
      rec();
    } catch (e) { toast(e.message, true); }
  };
  const vaciarReu = async () => { await api.del('/api/slow/cola?tipo=REU'); toast('Reubicaciones en cola eliminadas.'); rec(); };
  const consLib = tot((c) => c.cons.A.libera + c.cons.B.libera + c.cons.C.libera);
  const suTot = tot((c) => c.su.A + c.su.B + c.su.C);
  const invDia = d.inventario.reduce((s, x) => s + x.porDia, 0);

  return (
    <>
      <div className="top">
        <div>
          <h1>Optimización con ABC / XYZ</h1>
          <div className="sub">{(d.fechaPedida || '') !== (fecha || '') ? <b>Cargando la Base del {fFecha(fecha)}… · </b> : null}Base del {fFecha(String(d.carga.fecha).slice(0, 10))}{fecha && String(d.carga.fecha).slice(0, 10) !== fecha && (d.fechaPedida || '') === fecha ? ` (no hay Base del ${fFecha(fecha)}: se usa la última anterior)` : ''} · clasificación consolidada por SKU (XYZ por {d.metodo === 'historia' ? 'variabilidad mensual' : 'rotación'}). Cruza la clase de cada SKU con dónde está almacenado para priorizar las tareas del día.</div>
        </div>
        <button className="btn" onClick={() => irA('abc')}>Ver matriz ABC / XYZ</button>
      </div>

      <div className="grid-kpi">
        <div className="kpi good" style={{ cursor: 'pointer' }} title="Ver la reasignación (traer alta rotación)" onClick={() => ir('reasignacion', 'traer')}><div className="k">Alta rotación fuera de {pri}</div><div className="v">{fmt(R.traer.skus)}</div><div className="n">SKU {d.clasesTraer.join('/')} en {fmt(R.traer.ubic)} ubicaciones de otros CD</div></div>
        <div className="kpi warn" style={{ cursor: 'pointer' }} title="Ver la reasignación (liberar CZ)" onClick={() => ir('reasignacion', 'liberar')}><div className="k">Espacio CZ en {pri}</div><div className="v">{fmt(R.liberar.libera)}</div><div className="n">ubicaciones que se liberan sacando {fmt(R.liberar.skus)} SKU sin venta</div></div>
        <div className="kpi" style={{ cursor: 'pointer' }} title="Ver consolidación, stock unitario e inventario por clase" onClick={() => ir('porClase')}><div className="k">Consolidación</div><div className="v">{fmt(consLib)}</div><div className="n">ubicaciones liberables juntando SKU repartidos</div></div>
        <div className="kpi" style={{ cursor: 'pointer' }} title="Ver consolidación, stock unitario e inventario por clase" onClick={() => ir('porClase')}><div className="k">Inventario cíclico</div><div className="v">{fmt(invDia)}</div><div className="n">ubicaciones por día (A cada {d.dias.A} d, B {d.dias.B} d, C {d.dias.C} d)</div></div>
      </div>

      <div className="chips" role="tablist" aria-label="Vistas de optimización" style={{ margin: '14px 0 4px' }}>
        {SUBS_OPT.map(([k, n]) => <button key={k} type="button" role="tab" className="chip" aria-pressed={sub === k} aria-selected={sub === k} onClick={() => ir(k)}>{n(pri)}</button>)}
      </div>

      {sub === 'clases' && <div className="sec">
        <h2>Cómo se reparten las clases en cada CD</h2>
        <LeyendaAbc />
        <div className="tbl">
          <table>
            <thead><tr><th>CD</th><th className="num">Ubicaciones</th><th style={{ minWidth: 260 }}>Ubicaciones por clase ABC</th><th className="num">Unid. clase A</th><th className="num">Ubic. solo CZ</th><th className="num">SKU</th><th className="num">Unidades</th></tr></thead>
            <tbody>{d.cds.map((c) => (
              <tr key={c.cd}>
                <td><b>{c.cd}</b>{c.cd === pri && <span className="tag" style={{ marginLeft: 6 }}>prioritario</span>}{d.excluidos.includes(c.cd) && <span className="tag" style={{ marginLeft: 6 }}>excluido</span>}</td>
                <td className="num">{fmt(c.ubic)}</td><td><Apilada v={c.ubicAbc} /></td>
                <td className="num">{pc(c.uniAbc.A, c.uni)}</td>
                <td className="num">{fmt(c.cz.ubic)} <span className="muted">({pc(c.cz.ubic, c.ubic)})</span></td>
                <td className="num">{fmt(c.skus)}</td><td className="num">{fmt(c.uni)}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
        <p className="note">La clase de una ubicación es la mejor clase de los SKU que guarda. "Ubic. solo CZ" = ubicaciones ocupadas únicamente por SKU sin venta en 2 meses: espacio recuperable vía slow moving.</p>
      </div>}

      {sub === 'reasignacion' && <div className="sec">
        <div className="row spread" style={{ marginBottom: 6 }}>
          <h2 style={{ margin: 0 }}>Reasignación de stock en {pri} (más cerca de OSR y empaque)</h2>
          <div className="chips">
            <button className="chip" aria-pressed={ver === 'traer'} onClick={() => setVer('traer')}>Traer alta rotación ({fmt(R.traer.skus)})</button>
            <button className="chip" aria-pressed={ver === 'liberar'} onClick={() => setVer('liberar')}>Liberar CZ de {pri} ({fmt(R.liberar.skus)})</button>
          </div>
        </div>
        {!d.existePri && <div className="alert warn">{pri} no aparece en la Base. Cambia el "CD prioritario" en Configuración.</div>}
        <div className="flujo">
          <div><b>1 · Liberar</b><span>Sacar de {pri} los {fmt(R.liberar.skus)} SKU CZ → libera {fmt(R.liberar.libera)} ubicaciones (tareas slow moving).</span></div>
          <div><b>2 · Traer</b><span>Mover a {pri} los {fmt(R.traer.skus)} SKU {d.clasesTraer.join('/')} de otros CD → requieren ~{fmt(R.traer.ubic)} ubicaciones (tareas de reubicación).</span></div>
          <div className={R.liberar.libera >= R.traer.ubic ? 'ok' : 'warn'}><b>Balance</b><span>{R.liberar.libera >= R.traer.ubic ? `Alcanza: sobran ${fmt(R.liberar.libera - R.traer.ubic)} ubicaciones.` : `Faltan ${fmt(R.traer.ubic - R.liberar.libera)} ubicaciones: priorizar AX y consolidar ${pri}.`}</span></div>
        </div>
        {ver === 'traer' ? (
          <>
            <div className="row spread" style={{ margin: '10px 0' }}>
              <p className="note" style={{ margin: 0 }}>Ordenados por venta. Cada ubicación de origen genera una tarea "Reubicación ABC" con destino {pri}, en el turno de slow moving del CD de origen.</p>
              {d.vigente ? <Generar etiqueta={`Generar reubicaciones a ${pri}`} total={R.traer.skus} onGenerar={(n) => generar('traer', n)} /> : <span className="note">Las tareas se generan solo con la Base vigente.</span>}
            </div>
            <div className="tbl" style={{ maxHeight: 380 }}>
              <table>
                <thead><tr><th>Clase</th><th>CD origen</th><th>SKU</th><th>Descripción</th><th className="num">Ventas 2m</th><th className="num">Unidades</th><th className="num">Ubic.</th><th className="num">Ya en {pri}</th><th>Ubicaciones</th></tr></thead>
                <tbody>{R.traer.detalle.map((x) => (
                  <tr key={x.cd + x.sku}><td><span className={'pill ' + tono(x.matriz)}>{x.matriz}</span></td><td>{x.cd}</td><td className="mono">{x.sku}</td><td className="wrap">{x.desc}</td>
                    <td className="num">{fmt(x.ventas)}</td><td className="num">{fmt(x.uni)}</td><td className="num">{x.nUb}</td><td className="num">{x.enPri ? fmt(x.enPri) : '—'}</td><td className="mono note">{x.ubic.join(', ')}{x.nUb > 4 ? '…' : ''}</td></tr>
                ))}</tbody>
              </table>
            </div>
          </>
        ) : (
          <>
            <div className="row spread" style={{ margin: '10px 0' }}>
              <p className="note" style={{ margin: 0 }}>Ordenados por ubicaciones que liberan. Cada ubicación genera una tarea de slow moving hacia la zona de slow moving.</p>
              {d.vigente ? <Generar etiqueta={`Generar extracción CZ de ${pri}`} total={R.liberar.skus} onGenerar={(n) => generar('liberar', n)} /> : <span className="note">Las tareas se generan solo con la Base vigente.</span>}
            </div>
            <div className="tbl" style={{ maxHeight: 380 }}>
              <table>
                <thead><tr><th>Clase</th><th>SKU</th><th>Descripción</th><th>Depto</th><th className="num">Unidades</th><th className="num">Ubic.</th><th className="num">Libera</th><th>Ubicaciones</th></tr></thead>
                <tbody>{R.liberar.detalle.map((x) => (
                  <tr key={x.sku}><td><span className={'pill ' + tono(x.matriz)}>{x.matriz}</span></td><td className="mono">{x.sku}</td><td className="wrap">{x.desc}</td><td>{x.depto}</td>
                    <td className="num">{fmt(x.uni)}</td><td className="num">{x.nUb}</td><td className="num">{x.libera}</td><td className="mono note">{x.ubic.join(', ')}{x.nUb > 4 ? '…' : ''}</td></tr>
                ))}</tbody>
              </table>
            </div>
          </>
        )}
        <div className="row spread" style={{ marginTop: 10 }}>
          <p className="note" style={{ margin: 0 }}>En cola para la próxima asignación: {fmt(enCola('REU'))} reubicaciones · {fmt(enCola('SM'))} slow moving.</p>
          {enCola('REU') > 0 && <button className="btn sm danger" onClick={vaciarReu}>Vaciar reubicaciones</button>}
        </div>
      </div>}

      {sub === 'evolucion' && <EvolucionClases />}
      {sub === 'entreCd' && <ConsolidacionCds fecha={fecha} />}
      {sub === 'dispersion' && <DispersionCds fecha={fecha} />}
      {sub === 'interna' && <ConsolidacionInterna fecha={fecha} />}

      {sub === 'porClase' && <>
      <div className="viz-row">
        <div className="sec">
          <h2>Consolidación por clase</h2>
          <table>
            <thead><tr><th>CD</th>{['A', 'B', 'C'].map((a) => <th key={a} className="num">Clase {a}</th>)}</tr></thead>
            <tbody>{d.cds.map((c) => (
              <tr key={c.cd}><td>{c.cd}</td>{['A', 'B', 'C'].map((a) => <td key={a} className="num">{fmt(c.cons[a].libera)} <span className="muted">ubic · {fmt(c.cons[a].skus)} SKU</span></td>)}</tr>
            ))}</tbody>
          </table>
          <p className="note">Ubicaciones que se liberan juntando cada SKU en una sola ubicación del CD. La asignación diaria ahora consolida primero los SKU clase A (picking más frecuente y menos recorrido), y cada tarea lleva su clase en el detalle.</p>
        </div>
        <div className="sec">
          <h2>Stock unitario por clase</h2>
          <table>
            <thead><tr><th>CD</th>{['A', 'B', 'C'].map((a) => <th key={a} className="num">{a}</th>)}</tr></thead>
            <tbody>{d.cds.filter((c) => !d.excluidos.includes(c.cd)).map((c) => (
              <tr key={c.cd}><td>{c.cd}</td>{['A', 'B', 'C'].map((a) => <td key={a} className="num">{fmt(c.su[a])}</td>)}</tr>
            ))}</tbody>
          </table>
          <p className="note">{fmt(suTot)} SKU con 1 unidad en 1 ubicación. Clase C: llevarlos a las reservadas libera la ubicación completa. Clase A: la última unidad de un SKU que vende → alerta de reposición antes que reubicación.</p>
        </div>
      </div>

      <div className="viz-row">
        <div className="sec">
          <h2>Inventario cíclico por clase</h2>
          <table>
            <thead><tr><th>CD</th><th className="num">Ubic. A</th><th className="num">Ubic. B</th><th className="num">Ubic. C</th><th className="num">Ubic. / día</th></tr></thead>
            <tbody>{d.inventario.map((x) => (
              <tr key={x.cd}><td>{x.cd}</td><td className="num">{fmt(x.ubicAbc.A)}</td><td className="num">{fmt(x.ubicAbc.B)}</td><td className="num">{fmt(x.ubicAbc.C)}</td><td className="num"><b>{fmt(x.porDia)}</b></td></tr>
            ))}</tbody>
          </table>
          <p className="note">Contar más seguido lo que más se mueve: A cada {d.dias.A} días, B cada {d.dias.B}, C cada {d.dias.C} (Configuración). Hoy el ciclo recorre todas las zonas por igual.</p>
        </div>
        <div className="sec">
          <h2>Flujo del día con ABC / XYZ</h2>
          <ol className="steps">
            <li className="ok"><span className="n">1</span><div><b>Cargar Base y clasificar</b><div className="note">La matriz ABC/XYZ se recalcula con cada Base.</div></div></li>
            <li className="ok"><span className="n">2</span><div><b>Liberar espacio en {pri}</b><div className="note">CZ de {pri} a slow moving ({fmt(R.liberar.libera)} ubicaciones).</div></div></li>
            <li className="ok"><span className="n">3</span><div><b>Acercar la alta rotación</b><div className="note">AX/AY/BX de otros CD a {pri}, junto a OSR y empaque.</div></div></li>
            <li className="ok"><span className="n">4</span><div><b>Consolidar primero clase A</b><div className="note">Menos ubicaciones por SKU de alta venta = picking más corto.</div></div></li>
            <li className="ok"><span className="n">5</span><div><b>Stock unitario y conteo por clase</b><div className="note">C unitario a reservadas; A con conteo más frecuente.</div></div></li>
          </ol>
          <button className="btn primary" style={{ marginTop: 12 }} onClick={() => irA('hoy')}>Ir a la asignación del día</button>
        </div>
      </div>
      </>}
    </>
  );
}
