// Auditoría · Reclamos de clientes (ruta /auditoria): carga del archivo de reclamos por falta de SKU (despacho incompleto o
// equivocado). Cada carga actualiza los reclamos por su Código. La columna SKU puede traer varios SKU separados por coma: se
// separan uno por fila. Cruces: la última Base de stock (depto, Logística OSR y stock por CD hoy) y el picking por CD del SKU
// en los días previos a la entrega comprometida (CD probable de preparación).
import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useApp, useCarga } from '../../lib/contexto.jsx';
import { api, API_URL, qs as aQs } from '../../lib/api.js';
import { Card, Cargando, PageHead } from '../../components/ui.jsx';
import SelDeptos from '../gestion/SelDeptos.jsx';
import TrazabilidadActive from './TrazabilidadActive.jsx';
import CausasReclamos from './CausasReclamos.jsx';
import AlertasProceso from './AlertasProceso.jsx';
import AlertasMerma from './AlertasMerma.jsx';
import Cobros, { Ficha360 } from './Cobros.jsx';
import ResumenReclamos from './ResumenReclamos.jsx';
import { TablaOrden } from '../control/Recepcion.jsx';
import { N, dmy, fechaHora } from '../../lib/fmt.js';
import { useRecordado } from '../../lib/recordar.js';

// La antigua «Vista 360» quedó dentro del Resumen (gráficos) y la ficha de un SKU se abre desde ahí o desde Cobros.
// Dos menús de Auditoría con los mismos filtros de reclamos: Reclamos de clientes (/auditoria) y Tracking (/auditoria/tracking)
const MENUS = {
  reclamos: { titulo: 'Reclamos de clientes', vistas: [['resumen', 'Resumen'], ['causas', 'Causas'], ['reclamos', 'Reclamos por SKU'], ['skus', 'SKU reclamados'], ['cobros', 'Cobros'], ['cargas', 'Cargas']] },
  tracking: { titulo: 'Tracking', vistas: [['alertas', 'Alertas tempranas'], ['merma', 'Alertas con merma'], ['tracking', 'Tracking'], ['traza', 'Trazabilidad Active']] },
};
const MENU_DE = Object.fromEntries(Object.entries(MENUS).flatMap(([m, x]) => x.vistas.map(([k]) => [k, m])));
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

export default function Auditoria({ menu = 'reclamos' }) {
  const { puede } = useApp();
  const M = MENUS[menu] || MENUS.reclamos;
  const VISTAS = M.vistas;
  const navigate = useNavigate();
  const [sp, setSp] = useSearchParams();
  const [vistaGuardada, setVista] = useRecordado(menu === 'tracking' ? 'auditoria:vistaTracking' : 'auditoria:vista', VISTAS[0][0]);
  // ?vista=… (desde un «Ver detalle» del otro menú) elige la vista al entrar
  useEffect(() => { const v = sp.get('vista'); if (v && VISTAS.some(([k]) => k === v)) { setVista(v); setSp({}, { replace: true }); } }, [sp]);  // eslint-disable-line react-hooks/exhaustive-deps
  const vista = VISTAS.some(([k]) => k === vistaGuardada) ? vistaGuardada : VISTAS[0][0];   // «v360» u otra guardada de antes → la primera
  // ir a una vista: si está en el otro menú, se navega a ese menú
  const irA = (k) => { if (MENU_DE[k] && MENU_DE[k] !== menu) navigate(`${MENU_DE[k] === 'tracking' ? '/auditoria/tracking' : '/auditoria'}?vista=${k}`); else setVista(k); window.scrollTo(0, 0); };
  const [f, setF] = useRecordado('auditoria:filtros', VACIO);
  const [busca, setBusca] = useState(() => f.buscar || '');
  const [sku360, setSku360] = useState('');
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
      <PageHead title={M.titulo} sub={ult ? `Última carga: ${ult.archivo} · ${fechaHora(new Date(ult.cargado_en).getTime())}${ult.cargado_por ? ` · ${ult.cargado_por}` : ''}. Cada carga actualiza los reclamos por su Código.` : 'Carga el archivo de reclamos de clientes (Excel) en Datos para comenzar.'}>
        {puede('au.reclamos.cargar', 'da.cargas') && <Link className="btn" to="/cargas#carga-reclamos">Cargar reclamos (en Datos)</Link>}
        {r && !r.sinDatos && <a className="btn" href={`${API_URL}/auditoria/alertas/reporte${q ? `?rq=${encodeURIComponent(q)}` : ''}`} title="Excel con resumen, gráficos, tablas dinámicas y las bases de reclamos y auditoría. Tarda unos 20 segundos.">Descargar reporte gerencial</a>}
        {r && !r.sinDatos && menu === 'reclamos' && <a className="btn" href={`${API_URL}/auditoria/reclamos/excel?${q}`}>Exportar a Excel</a>}
      </PageHead>
      {!r ? <Cargando error={d.error} /> : r.sinDatos ? <p className="empty">Aún no hay reclamos cargados.</p> : <>
        {vista !== 'alertas' && vista !== 'merma' && <>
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
        </>}
        <div className="row" style={{ gap: 6, margin: '4px 0 12px', flexWrap: 'wrap' }}>{VISTAS.map(([k, t]) => <button key={k} type="button" className={vista === k ? 'btn' : 'ghost'} aria-pressed={vista === k} onClick={() => { setSku360(''); setVista(k); }}>{t}</button>)}</div>
        {vista === 'resumen' && (sku360
          ? <Ficha360 key={sku360} buscar={sku360} setBuscar={(x) => { setSku360(x); window.scrollTo(0, 0); }} />
          : <ResumenReclamos r={r} q={q} ir={irA}
              filtrar={(k, v) => { setF({ ...f, [k]: v }); setVista('reclamos'); }}
              ver360={(x) => { setSku360(x); window.scrollTo(0, 0); }} />)}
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
        {vista === 'alertas' && <AlertasProceso />}
        {vista === 'merma' && <AlertasMerma />}
        {vista === 'cobros' && <Cobros ver360={(x) => { setSku360(x); setVista('resumen'); window.scrollTo(0, 0); }} />}
        {vista === 'causas' && <CausasReclamos q={q} />}
        {vista === 'tracking' && <CausasReclamos q={q} tracking />}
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
