// Auditoría · Reclamos de clientes (ruta /auditoria): carga del archivo de reclamos por falta de SKU (despacho incompleto o
// equivocado). Cada carga actualiza los reclamos por su Código. La columna SKU puede traer varios SKU separados por coma: se
// separan uno por fila. Cruces: la última Base de stock (depto, Logística OSR y stock por CD hoy) y el picking por CD del SKU
// en los días previos a la entrega comprometida (CD probable de preparación).
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useApp, useCarga } from '../../lib/contexto.jsx';
import { api, API_URL, qs as aQs } from '../../lib/api.js';
import { Kpis, Card, Cargando, PageHead } from '../../components/ui.jsx';
import Grafico from '../../components/Grafico.jsx';
import SelDeptos from '../gestion/SelDeptos.jsx';
import TrazabilidadActive from './TrazabilidadActive.jsx';
import CausasReclamos from './CausasReclamos.jsx';
import { TablaOrden } from '../control/Recepcion.jsx';
import { N, pctf, css, dmy, dm, fechaHora } from '../../lib/fmt.js';
import { useRecordado } from '../../lib/recordar.js';

const VISTAS = [['resumen', 'Resumen'], ['causas', 'Causas'], ['reclamos', 'Reclamos por SKU'], ['traza', 'Trazabilidad Active'], ['skus', 'SKU reclamados'], ['cargas', 'Cargas']];
const VACIO = { desde: '', hasta: '', estado: '', subtipo: '', situacion: '', responsable: '', creador: '', buscar: '', ventana: '' };
const chico = (v) => <span style={{ fontSize: 12.5 }}>{v || '—'}</span>;
const estadoTag = (v, x) => <span className={`st ${x.abierto ? 'abierta' : 'cerrada'}`}>{v || '—'}</span>;
// Texto largo (Descripción del caso): se muestra el inicio y se despliega con «ver más»
function TextoLargo({ v, largo = 110 }) {
  const [ver, setVer] = useState(false);
  if (!v) return '—';
  const corto = v.length > largo;
  return (
    <span style={{ fontSize: 12.5, display: 'inline-block', minWidth: 260, maxWidth: 460, whiteSpace: 'pre-wrap' }}>
      {ver || !corto ? v : `${v.slice(0, largo).trim()}…`}
      {corto && <> <button type="button" className="link" style={{ padding: 0, fontSize: 12 }} onClick={() => setVer(!ver)}>{ver ? 'ver menos' : 'ver más'}</button></>}
    </span>
  );
}
const COL_SKU = { 'Pickeado y con stock hoy': '', 'Pickeado, sin stock hoy': 'warn', 'Pickeado en 2 o más CD': 'warn', 'Sin picking en la ventana y sin stock hoy': 'bad', 'Sin picking en la ventana, con stock hoy': 'bad' };

function Grupo({ titulo, filas, etiqueta, hint, extra, className = 's6' }) {
  const tot = filas.reduce((a, x) => a + x.n, 0);
  return (
    <Card className={className} title={titulo} hint={hint}>
      <TablaOrden filas={filas} inicial={['n', -1]} max={10} clave={(x) => x.k} cols={[
        ['k', etiqueta, false, chico], ['n', 'Cantidad', true, N], ['pct', '%', true, (_, x) => pctf(tot ? x.n / tot : 0)], ['abiertos', 'Abiertos', true, N], ...(extra || [])]} />
    </Card>
  );
}

function Resumen({ r }) {
  const t = r.tot;
  const graf = {
    labels: r.porDia.map((x) => dm(x.fecha)),
    datasets: [
      { label: 'Abiertos', data: r.porDia.map((x) => x.abiertos), backgroundColor: css('--red'), borderRadius: 3, borderSkipped: false, maxBarThickness: 32 },
      { label: 'Cerrados', data: r.porDia.map((x) => x.cerrados), backgroundColor: css('--teal'), borderRadius: 3, borderSkipped: false, maxBarThickness: 32 },
    ],
  };
  return (
    <>
      <Kpis items={[['Reclamos', N(t.reclamos)], ['Abiertos', N(t.abiertos), t.abiertos ? 'warn' : ''], ['Abiertos hace más de 7 días', N(t.abiertos7), t.abiertos7 ? 'bad' : ''],
        ['Días promedio al cierre', t.diasCierre === null ? '—' : t.diasCierre.toFixed(1)], ['Líneas SKU (separadas)', N(t.lineas)], ['SKU distintos', N(t.skus)],
        ['Reclamos con varios SKU', N(t.conVariosSku)], ['SKU en 2 o más reclamos', N(t.recurrentes)], ['Con SERNAC', N(t.sernac), t.sernac ? 'bad' : '']]} />
      <div className="grid" style={{ marginTop: 12 }}>
        <Card className="s8" title="Reclamos por fecha de reclamo" hint="Por estado actual del reclamo (el de la última carga).">
          {r.porDia.length ? <Grafico apilado alto={260} label="Reclamos por fecha de reclamo" datos={graf} /> : <p className="empty">Sin reclamos con estos filtros.</p>}
        </Card>
        <Card className="s4" title="CD de picking de los SKU reclamados"
          hint={`CD donde se pickeó el SKU en los ${r.ventana} días previos a la entrega comprometida (o al reclamo, si es anterior). Es el CD probable de preparación: el picking por CD no trae la OC, así que se cruza por SKU y fecha.`}>
          <TablaOrden filas={r.porCd} inicial={['n', -1]} clave={(x) => x.k} cols={[
            ['k', 'CD', false, chico], ['n', 'Líneas SKU', true, N], ['pct', '%', true, (_, x) => pctf(t.lineas - t.noSku ? x.n / (t.lineas - t.noSku) : 0)], ['abiertos', 'Abiertos', true, N],
            ['multi', 'Pickeado en 2+ CD', true, (v) => <span title="En la ventana el SKU se pickeó en más de un CD: el CD mostrado es el de más unidades.">{N(v)}</span>]]} />
        </Card>
        <Grupo titulo="Situación del caso (según la descripción)" filas={r.porSituacion} etiqueta="Situación"
          hint="Se lee la Descripción del caso y el Mensaje del cliente. Si el texto calza con varias situaciones, cuenta la primera de la lista (de la más grave a la más general); las demás se ven en la vista Reclamos por SKU."
          extra={[['sernac', 'SERNAC', true, N]]} />
        <Grupo titulo="Situación del SKU en el sistema" filas={r.porEstadoSku} etiqueta="Situación del SKU"
          hint={`Cada SKU de cada reclamo por separado: si se pickeó en los ${r.ventana} días previos a la entrega (y en cuántos CD) y si hoy tiene stock en la Base. «Sin picking»: no hay registro de picking del SKU en esa ventana (posible quiebre o no salió del CD).`} />
        <Grupo className="s12" titulo="Por departamento del SKU" filas={r.porDepto} etiqueta="Depto" hint="Líneas SKU por el depto de la última Base de stock. «Sin dato»: el SKU no está en la Base (sin stock hoy o no es un SKU)." />
      </div>
    </>
  );
}

export default function Auditoria() {
  const { puede } = useApp();
  const [vista, setVista] = useRecordado('auditoria:vista', 'resumen');
  const [f, setF] = useRecordado('auditoria:filtros', VACIO);
  const [busca, setBusca] = useState(() => f.buscar || '');
  const q = aQs(f);
  const d = useCarga(() => api.get(`/auditoria/reclamos?${q}`), [q]);
  const r = d.data;
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const ult = r?.cargas?.[0];
  // Subtipo: varios a la vez, separados por | en la consulta
  const subSel = f.subtipo ? f.subtipo.split('|') : [];
  const togSub = (v) => { const n = subSel.includes(v) ? subSel.filter((x) => x !== v) : [...subSel, v]; setF({ ...f, subtipo: n.join('|') }); };
  const sitSel = f.situacion ? f.situacion.split('|') : [];
  const togSit = (v) => { const n = sitSel.includes(v) ? sitSel.filter((x) => x !== v) : [...sitSel, v]; setF({ ...f, situacion: n.join('|') }); };
  const filtrado = Object.entries(f).some(([k, v]) => v && k !== 'ventana');
  return (
    <>
      <PageHead title="Reclamos de clientes" sub={ult ? `Última carga: ${ult.archivo} · ${fechaHora(new Date(ult.cargado_en).getTime())}${ult.cargado_por ? ` · ${ult.cargado_por}` : ''}. Cada carga actualiza los reclamos por su Código.` : 'Carga el archivo de reclamos de clientes (Excel) en Datos para comenzar.'}>
        {puede('au.reclamos.cargar', 'da.cargas') && <Link className="btn" to="/cargas#carga-reclamos">Cargar reclamos (en Datos)</Link>}
        {r && !r.sinDatos && <a className="btn" href={`${API_URL}/auditoria/reclamos/excel?${q}`}>Exportar a Excel</a>}
      </PageHead>
      {!r ? <Cargando error={d.error} /> : r.sinDatos ? <p className="empty">Aún no hay reclamos cargados.</p> : <>
        <div className="filters" style={{ alignItems: 'flex-end', marginTop: 12 }}>
          <label className="field" style={{ width: 'auto' }}><span>Reclamo desde</span><input type="date" value={f.desde} onChange={set('desde')} /></label>
          <label className="field" style={{ width: 'auto' }}><span>Hasta</span><input type="date" value={f.hasta} onChange={set('hasta')} /></label>
          <label className="field" style={{ width: 'auto' }}><span>Estado</span><select value={f.estado} onChange={set('estado')}><option value="">Todos</option><option>Abierto</option><option>Cerrado</option></select></label>
          <div className="field" style={{ width: 'auto' }}><span>Subtipo</span>
            <SelDeptos opciones={r.opciones.subtipos.map((x) => ({ depto: x }))} sel={subSel} onToggle={togSub} onLimpiar={() => setF({ ...f, subtipo: '' })} etiqueta="Subtipo" buscarTexto="Buscar subtipo" vacio="Ningún subtipo coincide." /></div>
          <div className="field" style={{ width: 'auto' }}><span>Situación del caso</span>
            <SelDeptos opciones={r.opciones.situaciones.map((x) => ({ depto: x }))} sel={sitSel} onToggle={togSit} onLimpiar={() => setF({ ...f, situacion: '' })} etiqueta="Situación" buscarTexto="Buscar situación" vacio="Ninguna situación coincide." /></div>
          <label className="field" style={{ width: 'auto' }}><span>Responsable</span><select value={f.responsable} onChange={set('responsable')} style={{ maxWidth: 190 }}><option value="">Todos</option>{r.opciones.responsables.map((x) => <option key={x}>{x}</option>)}</select></label>
          <label className="field" style={{ width: 'auto' }}><span>Creado por</span><select value={f.creador} onChange={set('creador')} style={{ maxWidth: 200 }}><option value="">Todos</option>{r.opciones.creadores.map((x) => <option key={x}>{x}</option>)}</select></label>
          <label className="field" style={{ width: 'auto' }}><span>Código, OC, guía, cartón, orden Active, SKU o texto</span>
            <input type="search" placeholder="Enter para buscar" value={busca} style={{ width: 200 }} onChange={(e) => { setBusca(e.target.value); if (!e.target.value) setF({ ...f, buscar: '' }); }}
              onKeyDown={(e) => e.key === 'Enter' && setF({ ...f, buscar: busca.trim() })} /></label>
          <label className="field" style={{ width: 'auto' }} title="Días de picking antes de la entrega comprometida que se miran para encontrar el CD donde se preparó el SKU."><span>Días de picking</span>
            <select value={f.ventana || r.ventana} onChange={set('ventana')}>{[3, 5, 7, 10, 14, 21].map((x) => <option key={x} value={x}>{x}</option>)}</select></label>
          {filtrado && <button type="button" className="ghost" onClick={() => { setBusca(''); setF({ ...VACIO, ventana: f.ventana }); }}>Quitar filtros</button>}
        </div>
        <p className="hint" style={{ margin: '2px 0 8px' }}>
          Cruces: stock por CD de la Base del {r.base ? dmy(r.base.fecha) : '—'} y picking por CD cargado del {r.cobertura?.desde ? `${dmy(r.cobertura.desde)} al ${dmy(r.cobertura.hasta)}` : '—'}
          {r.cobertura?.desde ? '. Los reclamos de antes de esa fecha quedan «Sin picking».' : '.'}
        </p>
        <div className="row" style={{ gap: 6, margin: '4px 0 12px', flexWrap: 'wrap' }}>{VISTAS.map(([k, t]) => <button key={k} type="button" className={vista === k ? 'btn' : 'ghost'} aria-pressed={vista === k} onClick={() => setVista(k)}>{t}</button>)}</div>
        {vista === 'resumen' && <Resumen r={r} />}
        {vista === 'reclamos' && <Card title={`Reclamos por SKU (${N(r.nDetalle)} líneas de ${N(r.nReclamos)} reclamos)`}
          hint={`Una línea por cada SKU del reclamo (la celda SKU separada por coma), porque cada SKU puede tener una situación distinta en el sistema. CD de picking: el CD con más unidades pickeadas del SKU en los ${r.ventana} días previos a la entrega.${r.nDetalle > r.limite ? ` Se muestran ${N(r.limite)} líneas: el Excel trae todas.` : ''}`}>
          <TablaOrden filas={r.detalle} inicial={['fecha_reclamo', -1]} max={100} clave={(x) => `${x.codigo}-${x.sku}`} cols={[
            ['codigo', 'Código', false, (v, x) => <span style={{ fontSize: 12.5 }}>{v}{x.nSkus > 1 ? <span className="muted"> · {x.nSkus} SKU</span> : ''}</span>],
            ['estado', 'Estado', false, estadoTag], ['fecha_reclamo', 'Reclamo', false, dmy],
            ['antiguedad', 'Días abierto', true, (v) => (v === null || v === undefined ? '—' : <span className={v > 7 ? 'bad' : ''}>{N(v)}</span>)],
            ['sku', 'SKU', false, (v, x) => <span title={x.clase !== 'SKU' ? x.clase : ''}>{v}{x.veces > 1 ? ` ×${x.veces}` : ''}{x.uTexto ? <span className="muted" title="Unidades faltantes según la descripción"> · {x.uTexto} u.</span> : ''}</span>],
            ['desc', 'Producto', false, chico],
            ['estadoSku', 'Situación del SKU', false, (v) => <span className={COL_SKU[v] || ''} style={{ fontSize: 12.5 }}>{v || '—'}</span>],
            ['cdPick', 'CD de picking', false, (v, x) => <span title={x.cdsPick ? `Picking en la ventana: ${x.cdsPick}` : ''}>{v}{x.nCdsPick > 1 ? ' *' : ''}</span>],
            ['stockHoy', 'Stock hoy', true, N], ['stockCds', 'Stock por CD hoy', false, chico],
            ['situacion', 'Situación del caso', false, (v, x) => <span style={{ fontSize: 12.5 }} title={x.etiquetas ? `Detectado en el texto: ${x.etiquetas}` : ''}>{v}{x.sernac ? <b className="bad"> · SERNAC</b> : ''}</span>],
            ['descripcion', 'Descripción del caso', false, (v) => <TextoLargo v={v} />],
            ['oc', 'OC', false, chico], ['cartones', 'Cartones', false, chico], ['depto', 'Depto', false, chico], ['subtipo', 'Subtipo', false, chico], ['responsable', 'Responsable', false, chico]]} />
          <p className="hint" style={{ marginTop: 6 }}>* El SKU se pickeó en más de un CD en la ventana: pasa el mouse para ver el reparto. Pasa el mouse sobre la situación del caso para ver todas las situaciones que se detectaron en el texto.</p>
        </Card>}
        {vista === 'traza' && <TrazabilidadActive q={q} />}
        {vista === 'causas' && <CausasReclamos q={q} />}
        {vista === 'skus' && <Card title={`SKU reclamados (${N(r.tot.skus)})`} hint="Cuántos reclamos tiene cada SKU y en qué CD se pickeó en cada caso. Los SKU con varios reclamos son los primeros a auditar (ubicación, inventario y etiquetado).">
          <TablaOrden filas={r.topSkus} inicial={['reclamos', -1]} max={100} clave={(x) => x.sku} cols={[
            ['sku', 'SKU'], ['desc', 'Descripción', false, chico], ['depto', 'Depto', false, chico], ['log', 'Log. OSR'], ['reclamos', 'Reclamos', true, N], ['unidades', 'Unidades reclamadas', true, N],
            ['abiertos', 'Abiertos', true, N], ['cdPick', 'CD de picking (reclamos)', false, chico], ['stockHoy', 'Stock hoy', true, N], ['stockCds', 'Stock por CD hoy', false, chico]]} />
        </Card>}
        {vista === 'cargas' && <Card title="Cargas del archivo de reclamos">
          <TablaOrden filas={r.cargas} inicial={['id', -1]} clave={(x) => x.id} cols={[
            ['cargado_en', 'Fecha', false, (v) => fechaHora(new Date(v).getTime())], ['archivo', 'Archivo', false, chico], ['cargado_por', 'Cargado por', false, chico],
            ['filas', 'Filas', true, N], ['nuevos', 'Nuevos', true, N], ['actualizados', 'Actualizados', true, N],
            ['resumen', 'Líneas SKU', true, (v) => N(v?.lineasSku)], ['id', 'Fechas de reclamo', false, (_, x) => (x.resumen?.desde ? `${dmy(x.resumen.desde)} al ${dmy(x.resumen.hasta)}` : '—')]]} />
        </Card>}
      </>}
    </>
  );
}
