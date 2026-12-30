// Agendamiento de recepción (ruta /agendamiento): cada archivo cargado es una versión de la agenda (llega dos veces al día).
// Todo el análisis es por orden de compra (OC). Agenda: OC, unidades y monto por día, local de destino, tipo de flujo, origen, depto y proveedor. Cumplimiento: lo agendado
// contra lo almacenado (ALM_USER), por ASN o por SKU. Variación: la versión elegida contra otra (OC nuevas, eliminadas,
// reagendados o con cambio de unidades) y la evolución de la proyección de cada día a lo largo de las versiones.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useApp, useCarga } from '../../lib/contexto.jsx';
import { api } from '../../lib/api.js';
import { Kpis, Card, Cargando, PageHead } from '../../components/ui.jsx';
import Grafico from '../../components/Grafico.jsx';
import { TablaOrden } from './Recepcion.jsx';
import { N, pctf, css, fechaHora, dmy, dm, diaNombre, ymd } from '../../lib/fmt.js';
import { useRecordado } from '../../lib/recordar.js';

const COLORES = ['--blue', '--teal', '--violet', '--yellow', '--slate', '--red', '--green'];
const plata = (v) => (v === null || v === undefined ? '—' : '$' + N(v));
const dia = (f) => (f ? `${diaNombre(f).slice(0, 3)} ${dm(f)}` : '—');
const VISTAS = [['agenda', 'Agenda'], ['cumplimiento', 'Cumplimiento'], ['variacion', 'Variación entre versiones']];
const COL_ESTADO = { Cumplido: 'cerrada', Parcial: 'abierta', 'Sin recepción': 'vencida' };
// El CD es el local 100: la agenda trae todos los locales, pero se muestra el 100 salvo que se elija otro (o Todos).
const LOCAL_DEF = '100';
const COL_CAMBIO = { Nueva: '--teal', Eliminada: '--red', Reagendada: '--yellow', 'Cambio de unidades': '--blue' };

function Agenda({ d, depto, setDepto }) {
  const [estSku, setEstSku] = useState('');
  const hoy = ymd(new Date());
  const flujos = [...new Set(d.porDia.flatMap((x) => Object.keys(x.flujos)))].sort();
  const graf = {
    labels: d.porDia.map((x) => dia(x.fecha)),
    datasets: flujos.map((fl, i) => ({ label: fl, data: d.porDia.map((x) => x.flujos[fl] || 0), backgroundColor: css(COLORES[i % COLORES.length]), borderRadius: 3, borderSkipped: false, maxBarThickness: 40 })),
  };
  const t = d.tot;
  const grupo = (titulo, filas, etiqueta, elegir) => (
    <Card className="s6" title={titulo} hint={elegir ? 'Clic en un depto para ver sus SKU esperados.' : undefined}>
      <TablaOrden filas={filas} inicial={['unidades', -1]} max={12} clave={(x) => x.k} cols={[
        ['k', etiqueta, false, elegir ? (v) => <button type="button" className="link" style={{ padding: 0 }} onClick={() => elegir(v)}>{v}</button> : undefined], ['ocs', 'OC', true, N], ['proveedores', 'Proveedores', true, N], ['skus', 'SKU', true, N], ['unidades', 'Unidades', true, N],
        ['pct', '% unid.', true, (_, x) => pctf(t.unidades ? x.unidades / t.unidades : 0)], ['monto', 'Monto', true, plata]]} />
    </Card>
  );
  return (
    <>
      <Kpis items={[['OC', N(t.ocs)], ['Proveedores', N(t.proveedores)], ['SKU', N(t.skus)], ['Unidades', N(t.unidades)], ['Monto', plata(t.monto)],
        ['Citas', t.desde ? `${dmy(t.desde)} al ${dmy(t.hasta)}` : '—']]} />
      <div className="grid" style={{ marginTop: 12 }}>
        <Card className="s8" title="Unidades agendadas por día" hint="Por fecha de cita y tipo de flujo.">
          {d.porDia.length ? <Grafico apilado alto={280} label="Unidades agendadas por día" datos={graf} /> : <p className="empty">Sin citas con estos filtros.</p>}
        </Card>
        <Card className="s4" title="Agenda por día">
          <div className="tscroll" style={{ maxHeight: 300, overflow: 'auto' }}><table>
            <thead><tr><th>Día</th><th className="num">OC</th><th className="num">Prov.</th><th className="num">Unidades</th></tr></thead>
            <tbody>{d.porDia.map((x) => (
              <tr key={x.fecha} style={x.fecha === hoy ? { fontWeight: 700 } : x.fecha < hoy ? { opacity: 0.6 } : undefined}>
                <td>{dia(x.fecha)}{x.fecha === hoy ? ' · hoy' : ''}</td><td className="num">{N(x.ocs)}</td><td className="num">{N(x.proveedores)}</td><td className="num">{N(x.unidades)}</td></tr>))}</tbody>
          </table></div>
        </Card>
        {grupo('Por local de destino', d.porLocal, 'Local')}
        {grupo('Por tipo de flujo', d.porFlujo, 'Tipo de flujo')}
        {grupo('Por origen', d.porOrigen, 'Origen')}
        {grupo('Por departamento', d.porDepto, 'Depto', setDepto)}
      </div>
      {d.skus && <Card title={`SKU esperados · ${depto || 'todos los deptos'} (${N(d.tot.skus)})`}
        hint={`Los SKU agendados con los filtros de arriba: si hoy están almacenados y en qué CD (última Base de stock), si no tienen stock hoy pero estuvieron antes, o si son nuevos (nunca vistos en las Bases ni en lo almacenado).${d.skus.length < d.tot.skus ? ` Se evalúan los ${N(d.skus.length)} SKU con más unidades: acota el rango de fechas o elige un depto para verlos todos.` : ''}`}
        actions={depto ? <button type="button" className="ghost" onClick={() => setDepto('')}>Quitar depto</button> : undefined}>
        <div className="row" style={{ gap: 6, marginBottom: 8, flexWrap: 'wrap' }}>
          <button type="button" className={!estSku ? 'btn' : 'ghost'} onClick={() => setEstSku('')}>Todos · {N(d.skus.length)}</button>
          {['Almacenado', 'Sin stock hoy', 'Nuevo'].map((e) => d.resumenSkus?.[e] && <button key={e} type="button" className={estSku === e ? 'btn' : 'ghost'} onClick={() => setEstSku(estSku === e ? '' : e)}
            title={`${N(d.resumenSkus[e].unidades)} unidades agendadas`}>{e} · {N(d.resumenSkus[e].skus)} SKU · {N(d.resumenSkus[e].unidades)} u.</button>)}
        </div>
        <TablaOrden filas={estSku ? d.skus.filter((x) => x.estado === estSku) : d.skus} inicial={['unidades', -1]} max={100} clave={(x) => x.sku} cols={[
          ['sku', 'SKU'], ['descripcion', 'Descripción', false, (v) => <span style={{ fontSize: 12.5 }}>{v || '—'}</span>],
          ...(depto ? [] : [['depto', 'Depto', false, (v) => <span style={{ fontSize: 12.5 }}>{v || '—'}</span>]]),
          ['estado', 'Estado', false, (v) => <span className={`st ${v === 'Almacenado' ? 'cerrada' : v === 'Nuevo' ? 'abierta' : ''}`} style={v === 'Sin stock hoy' ? { background: 'var(--empty)' } : undefined}>{v}</span>],
          ['cds', 'Almacenado en (u.)', false, (v, x) => (v ? <span style={{ fontSize: 12.5 }}>{v}</span> : x.ultimaVez ? <span className="muted" style={{ fontSize: 12.5 }}>último stock {dmy(x.ultimaVez)}</span> : '—')],
          ['stock', 'Stock hoy', true, N], ['primera', 'Primera cita', false, dia], ['citas', 'Citas', true, N], ['ocs', 'OC', true, N, (v, x) => <span title={x.oc_lista || ''}>{N(v)}</span>],
          ['proveedor', 'Proveedor', false, (v) => <span style={{ fontSize: 12.5 }}>{v || '—'}</span>], ['local', 'Local'], ['unidades', 'Unidades agendadas', true, N], ['monto', 'Monto', true, plata]]} />
      </Card>}
      <Card title={`Órdenes de compra agendadas (${N(d.ordenes.length)})`} hint="Una fila por OC: su primera cita y, si tiene más de una, cuántas.">
        <TablaOrden filas={d.ordenes} inicial={['fecha', 1]} max={100} clave={(x) => x.oc} cols={[
          ['fecha', 'Cita', false, dia], ['oc', 'OC'], ['citas', 'Citas', true, N], ['proveedor', 'Proveedor'], ['flujo', 'Flujo'], ['origen', 'Origen'],
          ['local', 'Local'], ['depto', 'Depto', false, (v) => <span style={{ fontSize: 12.5 }}>{v || '—'}</span>], ['skus', 'SKU', true, N], ['unidades', 'Unidades', true, N], ['monto', 'Monto', true, plata]]} />
      </Card>
    </>
  );
}

function Cumplimiento({ qs }) {
  const [metodo, setMetodo] = useState('');
  const [dias, setDias] = useState(2);
  const [estado, setEstado] = useRecordado('agendamiento:cumplimiento:estado', '');
  const d = useCarga(() => api.get(`/agenda/cumplimiento?${qs}&${new URLSearchParams({ metodo, dias })}`), [qs, metodo, dias]);
  if (!d.data) return <Cargando error={d.error} />;
  const r = d.data;
  if (r.sinAlmacenado) return <p className="empty">No hay almacenados cargados (extracción ALM_USER): sin eso no se puede medir el cumplimiento.</p>;
  const t = r.tot;
  const graf = {
    labels: r.porDia.map((x) => dia(x.fecha)),
    datasets: [{ label: 'Agendado', data: r.porDia.map((x) => x.agendado), backgroundColor: css('--slate'), borderRadius: 3, borderSkipped: false, maxBarThickness: 34 },
      { label: 'Recibido (almacenado)', data: r.porDia.map((x) => x.recibido), backgroundColor: css('--teal'), borderRadius: 3, borderSkipped: false, maxBarThickness: 34 }],
  };
  const ordenes = estado ? r.ordenes.filter((x) => x.estado === estado) : r.ordenes;
  return (
    <>
      <div className="filters" style={{ alignItems: 'flex-end' }}>
        <label className="field" style={{ width: 'auto' }}><span>Cómo se cruza</span>
          <select value={metodo} onChange={(e) => setMetodo(e.target.value)}>
            <option value="">Automático ({r.metodo === 'asn' ? 'por ASN' : 'por SKU'})</option><option value="asn">Por ASN</option><option value="sku">Por SKU</option></select></label>
        {r.metodo === 'sku' && <label className="field" style={{ width: 'auto' }}><span>Días después de la cita</span>
          <input type="number" min="0" max="10" value={dias} onChange={(e) => setDias(e.target.value)} style={{ width: 80 }} /></label>}
        <p className="hint" style={{ margin: 0, flex: 1 }}>{r.metodo === 'asn'
          ? 'Lo recibido de cada OC según el ASN de lo almacenado.'
          : `Lo almacenado de los SKU de cada OC entre la fecha de cita y ${r.dias} días después (tope: lo agendado).`}
          {' '}Se evalúan las citas hasta el {dmy(r.almacenado.hasta)}, último día almacenado cargado.</p>
      </div>
      <Kpis items={[['OC evaluadas', N(t.ocs)], ['Cumplimiento (unid.)', pctf(t.agendado ? t.recibido / t.agendado : null), t.agendado && t.recibido / t.agendado < 0.85 ? 'warn' : ''],
        ['Agendado', N(t.agendado)], ['Recibido', N(t.recibido)], ['Cumplidos', N(t.cumplidos)], ['Parciales', N(t.parciales)], ['Sin recepción', N(t.sin), t.sin ? 'warn' : '']]} />
      <div className="grid" style={{ marginTop: 12 }}>
        <Card className="s8" title="Agendado vs recibido por día de cita">
          {r.porDia.length ? <Grafico alto={280} label="Agendado vs recibido" datos={graf} /> : <p className="empty">Sin citas evaluables con estos filtros.</p>}
        </Card>
        <Card className="s4" title="Por día">
          <div className="tscroll" style={{ maxHeight: 300, overflow: 'auto' }}><table>
            <thead><tr><th>Día</th><th className="num">OC cumplidas</th><th className="num">Cumpl.</th><th className="num">Almacenado del día</th></tr></thead>
            <tbody>{r.porDia.map((x) => <tr key={x.fecha}><td>{dia(x.fecha)}</td><td className="num">{N(x.cumplidos)}/{N(x.ocs)}</td>
              <td className={`num ${x.pct < 0.85 ? 'warn' : ''}`}>{pctf(x.pct)}</td><td className="num" title="Todo lo almacenado ese día, agendado o no">{N(x.almacenadoDia)}</td></tr>)}</tbody>
          </table></div>
        </Card>
      </div>
      <Card title={`Órdenes de compra (${N(ordenes.length)})`} actions={<div className="row" style={{ gap: 6 }}>
        {['', 'Cumplido', 'Parcial', 'Sin recepción'].map((e) => <button key={e} type="button" className={estado === e ? 'btn' : 'ghost'} onClick={() => setEstado(e)}>{e || 'Todos'}</button>)}</div>}>
        <TablaOrden filas={ordenes} inicial={['fecha', 1]} max={100} clave={(x) => x.oc} cols={[
          ['fecha', 'Cita', false, dia], ['oc', 'OC'], ['proveedor', 'Proveedor'], ['flujo', 'Flujo'], ['local', 'Local'],
          ['agendado', 'Agendado', true, N], ['recibido', 'Recibido', true, N], ['pct', '%', true, (v) => pctf(v)], ['dia_rec', 'Almacenado desde', false, (v) => (v ? dmy(v) : '—')],
          ['estado', 'Estado', false, (v) => <span className={`st ${COL_ESTADO[v] || ''}`}>{v}</span>]]} />
      </Card>
    </>
  );
}

function Variacion({ qs, versiones, carga }) {
  const [base, setBase] = useState('');
  const [tipo, setTipo] = useRecordado('agendamiento:variacion:tipo', '');
  const d = useCarga(() => api.get(`/agenda/variacion?${qs}&${new URLSearchParams({ base })}`), [qs, base]);
  if (!d.data) return <Cargando error={d.error} />;
  const r = d.data;
  const ev = r.evolucion;
  const anteriores = versiones.filter((v) => v.id < (r.carga?.id || carga));
  const etiq = (v) => `${fechaHora(new Date(v.corte).getTime())}`;
  const cambios = r.cambios ? (tipo ? r.cambios.filter((x) => x.tipo === tipo) : r.cambios) : [];
  const res = r.resumen || {};
  return (
    <>
      {!r.base ? <p className="empty">Es la primera versión cargada: carga otra para comparar. Abajo, la proyección por día.</p> : <>
        <div className="filters" style={{ alignItems: 'flex-end' }}>
          <label className="field" style={{ width: 'auto' }}><span>Comparar contra</span>
            <select value={base || r.base.id} onChange={(e) => setBase(e.target.value)}>{anteriores.map((v) => <option key={v.id} value={v.id}>{etiq(v)} · {v.archivo}</option>)}</select></label>
          <p className="hint" style={{ margin: 0 }}>Versión elegida ({etiq(r.carga)}) contra la del {etiq(r.base)}.</p>
        </div>
        <Kpis items={[['Unidades', `${N(r.tot.u)}`], ['Variación', `${r.tot.u - r.tot.uBase >= 0 ? '+' : ''}${N(r.tot.u - r.tot.uBase)} (${pctf(r.tot.uBase ? (r.tot.u - r.tot.uBase) / r.tot.uBase : null)})`, r.tot.u < r.tot.uBase ? 'warn' : ''],
          ['OC nuevas', N(res.Nueva?.ocs || 0)], ['Eliminadas', N(res.Eliminada?.ocs || 0), res.Eliminada?.ocs ? 'warn' : ''], ['Reagendadas', N(res.Reagendada?.ocs || 0)],
          ['Cambio de unidades', N(res['Cambio de unidades']?.ocs || 0)], ['Sin cambios', N(r.sinCambio)]]} />
        <div className="grid" style={{ marginTop: 12 }}>
          <Card className="s6" title="Unidades por día: antes y ahora">
            <Grafico alto={260} label="Variación por día" datos={{ labels: r.porDia.map((x) => dia(x.fecha)), datasets: [
              { label: 'Versión anterior', data: r.porDia.map((x) => x.uBase), backgroundColor: css('--slate'), borderRadius: 3, borderSkipped: false, maxBarThickness: 30 },
              { label: 'Versión elegida', data: r.porDia.map((x) => x.u), backgroundColor: css('--blue'), borderRadius: 3, borderSkipped: false, maxBarThickness: 30 }] }} />
          </Card>
          <Card className="s6" title="Por día">
            <div className="tscroll" style={{ maxHeight: 280, overflow: 'auto' }}><table>
              <thead><tr><th>Día</th><th className="num">Antes</th><th className="num">Ahora</th><th className="num">Variación</th><th className="num">OC antes → ahora</th></tr></thead>
              <tbody>{r.porDia.map((x) => <tr key={x.fecha}><td>{dia(x.fecha)}</td><td className="num">{N(x.uBase)}</td><td className="num">{N(x.u)}</td>
                <td className={`num ${x.dif < 0 ? 'warn' : ''}`}>{x.dif ? `${x.dif > 0 ? '+' : ''}${N(x.dif)}` : '—'}</td><td className="num">{N(x.ocsBase)} → {N(x.ocs)}</td></tr>)}</tbody>
            </table></div>
          </Card>
        </div>
        <Card title={`OC que cambiaron (${N(r.nCambios)})`} actions={<div className="row" style={{ gap: 6 }}>
          {['', 'Nueva', 'Eliminada', 'Reagendada', 'Cambio de unidades'].map((e) => <button key={e} type="button" className={tipo === e ? 'btn' : 'ghost'} onClick={() => setTipo(e)}>{e || 'Todos'}</button>)}</div>}>
          <TablaOrden filas={cambios} inicial={['dif', -1]} max={100} clave={(x) => x.tipo + x.oc} cols={[
            ['tipo', 'Cambio', false, (v) => <span style={{ color: css(COL_CAMBIO[v] || '--ink'), fontWeight: 600 }}>{v}</span>], ['oc', 'OC'], ['proveedor', 'Proveedor'],
            ['fechaBase', 'Cita antes', false, dia], ['fecha', 'Cita ahora', false, dia], ['uBase', 'Unid. antes', true, N], ['u', 'Unid. ahora', true, N],
            ['dif', 'Variación', true, (v) => `${v > 0 ? '+' : ''}${N(v)}`], ['flujo', 'Flujo'], ['local', 'Local']]} />
        </Card>
      </>}
      <Card title="Evolución de la proyección por día de cita" hint="Unidades agendadas para cada día en cada versión cargada (las más recientes a la derecha): muestra cómo se fue ajustando la proyección.">
        <div className="tscroll"><table>
          <thead><tr><th>Día de cita</th>{ev.versiones.map((v) => <th key={v.id} className="num" title={v.archivo}>{fechaHora(new Date(v.corte).getTime())}</th>)}<th className="num">Variación total</th></tr></thead>
          <tbody>{ev.filas.map((x) => {
            const vals = ev.versiones.map((v) => x.porVersion[v.id]?.u ?? null);
            const pri = vals.find((v) => v !== null), ult = vals[vals.length - 1];
            return <tr key={x.fecha}><td>{dia(x.fecha)}</td>
              {vals.map((v, i) => { const ant = i ? vals[i - 1] : null; const cambio = i && v !== ant;
                return <td key={i} className="num" style={cambio ? { fontWeight: 700, color: css((v || 0) < (ant || 0) ? '--red' : '--teal') } : undefined}>{v === null ? '—' : N(v)}</td>; })}
              <td className="num">{pri !== undefined && ult !== null ? `${ult - pri >= 0 ? '+' : ''}${N(ult - pri)}` : '—'}</td></tr>;
          })}</tbody>
        </table></div>
      </Card>
    </>
  );
}

export default function Agendamiento() {
  const { puede } = useApp();
  const [vista, setVista] = useRecordado('agendamiento:vista', 'agenda');
  const [f, setF] = useRecordado('agendamiento:filtros', { carga: '', desde: '', hasta: '', flujo: '', origen: '', local: LOCAL_DEF, depto: '', buscar: '' });
  const [busca, setBusca] = useState(() => f.buscar || '');
  const qs = new URLSearchParams(Object.fromEntries(Object.entries(f).filter(([, v]) => v))).toString();
  const d = useCarga(() => api.get(`/agenda?${qs}`), [qs]);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const r = d.data;
  const carga = r?.carga;
  return (
    <>
      <PageHead title="Agendamiento de recepción" sub={carga ? `Versión del ${fechaHora(new Date(carga.corte).getTime())} · ${carga.archivo}. Cada archivo cargado es una versión: se puede comparar con las anteriores.` : 'Carga el archivo de agendamiento en Datos para ver la agenda.'}>
        {puede('op.agendamiento', 'da.cargas') && <Link className="btn" to="/cargas#carga-agenda">Cargar agendamiento (en Datos)</Link>}
      </PageHead>
      {!r ? <Cargando error={d.error} /> : r.sinDatos ? <p className="empty">Aún no hay agendamientos cargados.</p> : <>
        <div className="filters" style={{ alignItems: 'flex-end' }}>
          <label className="field" style={{ width: 'auto' }}><span>Versión</span>
            <select value={f.carga || carga.id} onChange={set('carga')} style={{ maxWidth: 320 }}>{r.versiones.map((v, i) => <option key={v.id} value={v.id}>{fechaHora(new Date(v.corte).getTime())} · {v.archivo}{i === 0 ? ' (última)' : ''}</option>)}</select></label>
          <label className="field" style={{ width: 'auto' }}><span>Cita desde</span><input type="date" value={f.desde} onChange={set('desde')} /></label>
          <label className="field" style={{ width: 'auto' }}><span>Hasta</span><input type="date" value={f.hasta} onChange={set('hasta')} /></label>
          <label className="field" style={{ width: 'auto' }}><span>Tipo de flujo</span><select value={f.flujo} onChange={set('flujo')}><option value="">Todos</option>{r.opciones.flujos.map((x) => <option key={x}>{x}</option>)}</select></label>
          <label className="field" style={{ width: 'auto' }}><span>Origen</span><select value={f.origen} onChange={set('origen')}><option value="">Todos</option>{r.opciones.origenes.map((x) => <option key={x}>{x}</option>)}</select></label>
          <label className="field" style={{ width: 'auto' }}><span>Local</span><select value={f.local} onChange={set('local')}><option value="">Todos</option>{r.opciones.locales.map((x) => <option key={x} value={x}>{x}{x === LOCAL_DEF ? ' (CD)' : ''}</option>)}</select></label>
          <label className="field" style={{ width: 'auto' }}><span>Depto</span><select value={f.depto} onChange={set('depto')} style={{ maxWidth: 200 }}><option value="">Todos</option>{r.opciones.deptos.map((x) => <option key={x}>{x}</option>)}</select></label>
          <label className="field" style={{ width: 'auto' }}><span>Proveedor, OC o SKU</span>
            <input type="search" placeholder="Enter para buscar" value={busca} style={{ width: 190 }} onChange={(e) => { setBusca(e.target.value); if (!e.target.value) setF({ ...f, buscar: '' }); }}
              onKeyDown={(e) => e.key === 'Enter' && setF({ ...f, buscar: busca.trim() })} /></label>
          {(f.desde || f.hasta || f.flujo || f.origen || f.local !== LOCAL_DEF || f.depto || f.buscar) && <button type="button" className="ghost" onClick={() => { setBusca(''); setF({ ...f, desde: '', hasta: '', flujo: '', origen: '', local: LOCAL_DEF, depto: '', buscar: '' }); }}>Quitar filtros</button>}
        </div>
        <div className="row" style={{ gap: 6, margin: '4px 0 12px' }}>{VISTAS.map(([k, t]) => <button key={k} type="button" className={vista === k ? 'btn' : 'ghost'} aria-pressed={vista === k} onClick={() => setVista(k)}>{t}</button>)}</div>
        {vista === 'agenda' && <Agenda d={r} depto={f.depto} setDepto={(v) => setF({ ...f, depto: v })} />}
        {vista === 'cumplimiento' && <Cumplimiento qs={qs || `carga=${carga.id}`} />}
        {vista === 'variacion' && <Variacion qs={qs || `carga=${carga.id}`} versiones={r.versiones} carga={carga.id} />}
      </>}
    </>
  );
}
