// Por almacenar · Tracking: por qué cada iLPN pendiente sigue sin almacenar, según su recorrido en Active (y el de su pallet PINT).
// Causas por el último paso registrado (pick-drop sin almacenamiento final, pallet a medias, almacenado en tránsito, descuadre…),
// vistas por pallet (PINT), ASN, usuario, empresa y turno del último movimiento, y la ficha de un LPI, PINT o ASN.
import { useRef, useState } from 'react';
import { useCarga } from '../../lib/contexto.jsx';
import { api, API_URL, qs } from '../../lib/api.js';
import { Card, Cargando, PageHead } from '../../components/ui.jsx';
import Grafico from '../../components/Grafico.jsx';
import { TablaOrden } from './Recepcion.jsx';
import SelDeptos from '../gestion/SelDeptos.jsx';
import { N, css, fechaHora } from '../../lib/fmt.js';

const COLOR = { pickdrop: '--red', medias: '--yellow', transito: '--violet', descuadre: '--blue', ina: '--slate', mermaina: '--teal', paletizado: '--teal', recibido: '--teal',
  salida: '--green', dividido: '--green', sinmov: '--slate', anterior: '--slate', otro: '--green' };
const chico = (v) => <span style={{ fontSize: 12.5 }}>{v || '—'}</span>;
const mill = (v) => `$${((v || 0) / 1e6).toLocaleString('es-CL', { maximumFractionDigits: 1 })} M`;
const horas = (v) => (v === null || v === undefined ? '—' : v >= 48 ? `${(v / 24).toLocaleString('es-CL', { maximumFractionDigits: 1 })} d` : `${Math.round(v)} h`);
const fh = (f) => (f ? `${f.slice(8, 10)}-${f.slice(5, 7)} ${f.slice(11, 16)}` : '—');
// medida de los gráficos: dinero, unidades, SKU distintos o iLPN
const MEDIDAS = { costo: ['Dinero', mill], u: ['Unidades', (v) => `${N(v)} u.`], skus: ['SKU', (v) => `${N(v)} SKU`], ilpns: ['iLPN', (v) => `${N(v)} iLPN`] };
const valorDe = (x, m) => (m === 'costo' ? x.costo : m === 'u' ? x.u : m === 'skus' ? x.skus : x.ilpns) || 0;

/** Unidades en barras (eje izquierdo) y costo en línea (eje derecho). filas: [{k, u, costo, …}] en el orden a mostrar. */
// colores de los orígenes: siguen al origen (su posición en la lista completa), no al orden de la selección
const COLOR_ORIGEN = ['--blue', '--violet', '--teal', '--yellow', '--green', '--slate'];
// CD fijo por color (sigue al CD); tipos de extracción en orden fijo
const colorCd = (cd) => ({ CD1: '--blue', CD2: '--violet', 'SHELVING 3': '--teal', RCI: '--yellow', OSR: '--green' }[cd] || '--slate');
const COLOR_TIPO = ['--blue', '--violet', '--teal', '--yellow', '--green', '--slate'];
// vínculo de la extracción con un pedido: color fijo por vínculo
const COLOR_PED = { cumplir: '--teal', pickUbic: '--yellow', demanda: '--blue', sin: '--slate', anterior: '--slate' };
const VACIO = { causa: '', zona: '', origen: '', cdOrigen: '', empresa: '', merma: '', pedido: '', buscar: '', desde: '', hasta: '' };

// series (opcional): [{k, color}] → una barra por serie con las unidades de x.porOrigen[k]; sin series, una barra con el total
function Combo({ filas, series, alto = 260, corto = 18, alClic, label }) {
  const etq = (s) => (s && s.length > corto ? `${s.slice(0, corto - 1)}…` : s);
  const barras = series?.length
    ? series.map((s) => ({ type: 'bar', label: s.k, serie: s.k, data: filas.map((x) => x.porOrigen?.[s.k]?.u || 0), yAxisID: 'y', backgroundColor: css(s.color), borderRadius: 4, borderSkipped: false, maxBarThickness: 28, order: 1 }))
    : [{ type: 'bar', label: 'Unidades', data: filas.map((x) => x.u), yAxisID: 'y', backgroundColor: css('--blue'), borderRadius: 4, borderSkipped: false, maxBarThickness: 34, order: 1 }];
  const datos = {
    labels: filas.map((x) => x.k),
    datasets: [
      { type: 'line', label: 'Costo total', data: filas.map((x) => x.costo), yAxisID: 'y1', borderColor: css('--red'), backgroundColor: css('--red'), borderWidth: 2, pointRadius: 3, tension: 0.25, order: 0 },
      ...barras,
    ],
  };
  const opciones = {
    interaction: { mode: 'index', intersect: false },
    scales: {
      x: { ticks: { callback(v) { return etq(this.getLabelForValue(v)); }, maxRotation: 45, autoSkip: true } },
      y: { title: { display: true, text: 'Unidades' }, ticks: { callback: (v) => N(v) } },
      y1: { position: 'right', beginAtZero: true, title: { display: true, text: 'Costo' }, grid: { drawOnChartArea: false }, border: { display: false }, ticks: { callback: (v) => mill(v) } },
    },
    plugins: { tooltip: { callbacks: {
      title: (cs) => filas[cs[0].dataIndex]?.k,
      label: (c) => {
        if (c.dataset.yAxisID === 'y1') return `Costo total: ${mill(c.parsed.y)}`;
        if (!c.dataset.serie) return `Unidades: ${N(c.parsed.y)}`;
        const g = filas[c.dataIndex]?.porOrigen?.[c.dataset.serie];
        return `${c.dataset.serie}: ${N(g?.u || 0)} u. · ${mill(g?.costo || 0)}`;
      },
      footer: (cs) => { const x = filas[cs[0].dataIndex]; return x ? `${N(x.skus)} SKU · ${N(x.ilpns)} iLPN` : ''; },
    } } },
    ...(alClic && { onClick: (_, els) => els[0] && alClic(filas[els[0].index]), onHover: (e, els) => { e.native.target.style.cursor = els.length ? 'pointer' : 'default'; } }),
  };
  return <Grafico alto={alto} label={label} datos={datos} opciones={opciones} />;
}

/** Barras horizontales ordenadas por la medida; alClic recibe la fila; ayuda (opcional) va al pie del tooltip */
function Barras({ filas, medida = 'ilpns', etiqueta = 'k', colorDe, alClic, max = 10, alto, ayuda }) {
  const [nom, fmt] = MEDIDAS[medida];
  const vis = filas.slice().sort((a, b) => valorDe(b, medida) - valorDe(a, medida)).slice(0, max);
  const datos = { labels: vis.map((x) => x[etiqueta]), datasets: [{ label: nom, data: vis.map((x) => valorDe(x, medida)), backgroundColor: vis.map((x) => css(colorDe ? colorDe(x) : '--blue')), borderRadius: 4, borderSkipped: false, maxBarThickness: 22 }] };
  const opciones = {
    scales: {
      y: { ticks: { callback(v) { const s = this.getLabelForValue(v); return s.length > 34 ? `${s.slice(0, 33)}…` : s; } } },
      x: { ticks: { callback: (v) => (medida === 'costo' ? mill(v) : N(v)) } },
    },
    plugins: { tooltip: { callbacks: {
      label: (c) => { const x = vis[c.dataIndex]; return [`${mill(x.costo)} · ${N(x.u)} u. · ${N(x.skus)} SKU · ${N(x.ilpns)} iLPN`]; },
      ...(ayuda && { footer: (cs) => { const a = ayuda(vis[cs[0].dataIndex]); return a ? a.match(/.{1,70}(\s|$)/g) : ''; } }),
    } } },
    ...(alClic && { onClick: (_, els) => els[0] && alClic(vis[els[0].index]), onHover: (e, els) => { e.native.target.style.cursor = els.length ? 'pointer' : 'default'; } }),
  };
  const label = nom;
  return <Grafico horizontal leyenda={false} alto={alto || Math.max(140, vis.length * 30 + 30)} label={label} datos={datos} opciones={opciones} />;
}

function Ficha({ q: buscar, cerrar }) {
  const d = useCarga(() => api.get(`/almacenamiento/tracking/ficha?q=${encodeURIComponent(buscar)}`), [buscar]);
  const r = d.data;
  return (
    <Card title={`Ficha de ${buscar}`} actions={<button type="button" className="ghost" onClick={cerrar}>Cerrar</button>}>
      {!r ? <Cargando error={d.error} /> : <>
        {r.pendientes.length > 0 && <>
          <p className="hint" style={{ margin: '0 0 6px' }}>{N(r.pendientes.length)} iLPN pendientes en la extracción de pendientes por almacenar.</p>
          <TablaOrden filas={r.pendientes} inicial={['edad', -1]} max={20} clave={(x) => x.ilpn} cols={[
            ['ilpn', 'iLPN'], ['sku', 'SKU'], ['descripcion', 'Producto', false, chico], ['qty', 'Unid.', true, N], ['zona', 'Zona'], ['ubicacion', 'Ubicación pendiente', false, chico],
            ['causaTxt', 'Causa', false, (v, x) => <b style={{ color: css(COLOR[x.causa]) }}>{v}</b>], ['ultTrx', 'Último movimiento', false, chico], ['ultUbic', 'Hacia', false, chico],
            ['detenido', 'Detenido', true, horas], ['usuario', 'Usuario', false, (v, x) => chico(v ? `${v} · ${x.empresa}` : '')],
            ['dzi', 'Asignó la DZI', false, (v) => (v ? <span title={`${v.trx || ''} · ${v.fuente || ''}`}>{chico(`${v.usuario || '—'} · ${v.empresa}`)}<br />{chico(`${v.ubic || ''} · ${v.f ? v.f.slice(5, 16) : ''}`)}</span> : chico('—'))],
            ['dziSale', 'Salió de DZI', false, (v, x) => (v ? <span title={v.trx || ''}>{chico(`${v.usuario || '—'} · ${v.empresa}`)}<br />{chico(`a ${v.ubic || ''} · ${v.f ? v.f.slice(5, 16) : ''}`)}</span> : chico(x.dzi ? 'sigue en DZI' : '—'))]]} />
        </>}
        {r.lpis.length > 1 && <>
          <h4 style={{ margin: '12px 0 4px' }}>LPI del pallet ({N(r.lpis.length)}: {N(r.lpis.filter((x) => !x.pendiente).length)} ya no están pendientes)</h4>
          <TablaOrden filas={r.lpis} inicial={['pendiente', -1]} max={50} clave={(x) => x.lpi} cols={[
            ['lpi', 'LPI'], ['pendiente', 'Estado', false, (v) => (v ? <b className="bad">Pendiente</b> : <span className="muted">Almacenado</span>)], ['ultTrx', 'Último movimiento', false, chico],
            ['ultUbic', 'Ubicación', false, chico], ['ultF', 'Fecha', false, fh], ['usuario', 'Usuario', false, chico]]} />
        </>}
        {r.merma?.length > 0 && <>
          <h4 style={{ margin: '12px 0 4px' }}>Registros en la base de merma ({N(r.merma.length)})</h4>
          <TablaOrden filas={r.merma.map((x, i) => ({ ...x, i }))} inicial={['f', -1]} max={20} clave={(x) => x.i} cols={[
            ['f', 'Fecha', false, fh], ['lpn', 'LPN', false, chico], ['sku', 'SKU', false, chico], ['descripcion', 'Producto', false, chico], ['motivo', 'Motivo', false, (v) => <b>{v || '—'}</b>],
            ['zona', 'Zona del proceso', false, chico], ['area', 'Área', false, chico], ['ubicacion', 'Ubicación', false, chico], ['cantidad', 'Cant.', true, N], ['empresa', 'Empresa', false, chico], ['generador', 'Generador', false, chico]]} />
        </>}
        <h4 style={{ margin: '12px 0 4px' }}>Movimientos en Active ({N(r.movimientos.length)})</h4>
        {r.movimientos.length ? <TablaOrden filas={r.movimientos.map((x, i) => ({ ...x, i }))} inicial={['f', 1]} max={60} clave={(x) => x.i} cols={[
          ['f', 'Fecha', false, fh], ['trx', 'Movimiento', false, chico], ['contenedor', 'Contenedor', false, chico], ['pale', 'Pallet', false, chico], ['ubic_ant', 'Desde', false, chico],
          ['ubic_obj', 'Hacia', false, chico], ['usuario', 'Usuario', false, (v, x) => chico(v ? `${v}${x.empresa ? ` · ${x.empresa}` : ''}` : '')], ['sku', 'SKU', false, chico], ['c', 'Cant.', true, (v) => (v === null ? '—' : N(v))]]} />
          : <p className="empty">Sin movimientos en los archivos de Active cargados.</p>}
      </>}
    </Card>
  );
}

export default function TrackingAlmacenar({ extra }) {
  const [f, setF] = useState(VACIO);
  const [busca, setBusca] = useState('');
  const [medida, setMedida] = useState(() => { try { return localStorage.getItem('tracking:medida') || 'costo'; } catch { return 'costo'; } });
  const [ficha, setFicha] = useState('');
  const refFicha = useRef(null);
  const consulta = qs(f);
  const d = useCarga(() => api.get(`/almacenamiento/tracking?${consulta}`), [consulta]);
  const r = d.data;
  const abrir = (k) => { setFicha(k); setTimeout(() => refFicha.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50); };
  const elegirMedida = (m) => { setMedida(m); try { localStorage.setItem('tracking:medida', m); } catch { /* sin almacenamiento */ } };
  const head = (sub) => <PageHead title="Por almacenar · Tracking" sub={sub}>{extra}{r?.cargado && <a className="btn" href={`${API_URL}/almacenamiento/tracking/excel?${consulta}`} title="Detalle por iLPN, pallet (PINT), ASN, usuario y merma">Exportar a Excel</a>}</PageHead>;
  if (!r) return <>{head('Por qué cada iLPN pendiente sigue sin almacenar, según su recorrido en Active')}<Cargando error={d.error} /></>;
  if (!r.cargado) return <>{head('')}<p className="empty">Aún no hay una foto de lo pendiente por almacenar. Súbela en Datos, Cargas.</p></>;
  const t = r.tot;
  const filtrado = f.causa || f.zona || f.origen || f.cdOrigen || f.empresa || f.merma || f.pedido || f.buscar || f.desde || f.hasta;
  const [rMin, rMax] = r.rangoCreado || ['', ''];
  const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '—');
  const set = (k, v) => setF({ ...f, [k]: f[k] === v ? '' : v });
  const zonaSel = f.zona ? f.zona.split('|') : [];
  const togZona = (v) => setF({ ...f, zona: (zonaSel.includes(v) ? zonaSel.filter((x) => x !== v) : [...zonaSel, v]).join('|') });
  const origenSel = f.origen ? f.origen.split('|') : [];
  const togOrigen = (v) => setF({ ...f, origen: (origenSel.includes(v) ? origenSel.filter((x) => x !== v) : [...origenSel, v]).join('|') });
  const cdSel = f.cdOrigen ? f.cdOrigen.split('|') : [];
  const togCd = (v) => setF({ ...f, cdOrigen: (cdSel.includes(v) ? cdSel.filter((x) => x !== v) : [...cdSel, v]).join('|') });
  const empSel = f.empresa ? f.empresa.split('|') : [];
  const togEmp = (v) => setF({ ...f, empresa: (empSel.includes(v) ? empSel.filter((x) => x !== v) : [...empSel, v]).join('|') });
  // origen de las extracciones: CD × tipo apilado en la medida elegida (los SKU no se suman entre tipos: se muestra el total del CD)
  const X = r.ext;
  const DZ = r.dzi;
  const tiposExt = X ? X.porTipo.map((x) => x.k) : [];
  const cdsExt = X ? X.porCd.slice().sort((a, b) => valorDe(b, medida) - valorDe(a, medida)) : [];
  const celda = (cd, tipo) => X?.porCdTipo.find((x) => x.k === `${cd}|${tipo}`);
  const cdTipo = X && {
    labels: cdsExt.map((x) => x.k),
    datasets: medida === 'skus'
      ? [{ label: 'SKU', data: cdsExt.map((x) => x.skus), backgroundColor: cdsExt.map((x) => css(colorCd(x.k))), borderRadius: 4, borderSkipped: false, maxBarThickness: 26 }]
      : tiposExt.map((t, i) => ({ label: t, data: cdsExt.map((c) => valorDe(celda(c.k, t) || {}, medida)), backgroundColor: css(COLOR_TIPO[i % COLOR_TIPO.length]), borderRadius: 3, borderSkipped: false, maxBarThickness: 26 })),
  };
  const zonas =r.porZona.map((x) => ({ ...x, principal: Object.entries(x.porCausa).sort((a, b) => b[1] - a[1])[0][0] }));
  const causas = r.porCausa.map((x) => ({ ...x, k2: x.k, k: x.nombre }));
  const [nomMed, fmtMed] = MEDIDAS[medida];
  // zonas: con y sin registro de merma, en la medida elegida
  const ZM = r.porZonaConMerma.slice().sort((a, b) => valorDe(b, medida) - valorDe(a, medida)).slice(0, 12);
  const zonasMerma = {
    labels: ZM.map((x) => x.k),
    datasets: [
      { label: 'Con registro de merma', data: ZM.map((x) => valorDe(x.merma, medida)), backgroundColor: css('--teal'), borderRadius: 3, borderSkipped: false, maxBarThickness: 22 },
      { label: 'Sin registro de merma', data: ZM.map((x) => valorDe(x, medida) - valorDe(x.merma, medida)), backgroundColor: css('--slate'), borderRadius: 3, borderSkipped: false, maxBarThickness: 22 },
    ],
  };
  const tipZM = { scales: { x: { ticks: { callback: (v) => (medida === 'costo' ? mill(v) : N(v)) } } }, plugins: { tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${fmtMed(c.parsed.x)}` } } } };
  // indicadores: cada uno en dinero, unidades y SKU
  const tile = (titulo, costo, u, skus, extraTxt, cls) => (
    <div className={`kpi ${cls || ''}`} style={{ minWidth: 0 }}>
      <dt>{titulo}</dt>
      <dd className={cls || ''}>{mill(costo)}</dd>
      <div className="muted" style={{ fontSize: 12.5 }}>{N(u)} u. · {N(skus)} SKU{extraTxt ? ` · ${extraTxt}` : ''}</div>
    </div>
  );
  const pd = r.porCausa.find((x) => x.k === 'pickdrop') || { costo: 0, u: 0, skus: 0, ilpns: 0 };
  const sinMer = { costo: t.costo - t.costoMerma, u: t.u - t.uMerma };
  return (
    <>
      {head(`Extracción de pendientes ${r.carga.archivo} (cargada ${fechaHora(new Date(r.carga.cargado_en).getTime())}) cruzada con el seguimiento de actividad de Active${r.mermaCarga ? ' y la base de merma' : ''}.`)}
      <div className="filters" style={{ alignItems: 'flex-end', marginTop: 8 }}>
        <label className="field" style={{ width: 'auto' }} title="Fecha de las columnas AÑO, MES y DIA de la base (fecha de FECHA_MOD)"><span>Desde</span>
          <input type="date" value={f.desde || ''} min={rMin} max={f.hasta || rMax} onChange={(e) => setF({ ...f, desde: e.target.value })} /></label>
        <label className="field" style={{ width: 'auto' }} title="Fecha de las columnas AÑO, MES y DIA de la base (fecha de FECHA_MOD)"><span>Hasta</span>
          <input type="date" value={f.hasta || ''} min={f.desde || rMin} max={rMax} onChange={(e) => setF({ ...f, hasta: e.target.value })} /></label>
        <label className="field" style={{ width: 'auto' }}><span>Causa</span>
          <select value={f.causa} onChange={(e) => setF({ ...f, causa: e.target.value })}><option value="">Todas</option>{r.causas.map((x) => <option key={x.k} value={x.k}>{x.nombre}</option>)}</select></label>
        <div className="field" style={{ width: 'auto' }}><span>Zona</span>
          <SelDeptos opciones={r.zonas.map((x) => ({ depto: x }))} sel={zonaSel} onToggle={togZona} onLimpiar={() => setF({ ...f, zona: '' })} etiqueta="Zona" buscarTexto="Buscar zona" vacio="Ninguna zona coincide." /></div>
        <div className="field" style={{ width: 'auto' }}><span>Origen</span>
          <SelDeptos opciones={(r.origenes || []).map((x) => ({ depto: x }))} sel={origenSel} onToggle={togOrigen} onLimpiar={() => setF({ ...f, origen: '' })} etiqueta="Origen" buscarTexto="Buscar origen" vacio="Ningún origen coincide." /></div>
        <div className="field" style={{ width: 'auto' }} title="CD de la ubicación de donde salió la extracción"><span>CD de origen</span>
          <SelDeptos opciones={(r.cdsOrigen || []).map((x) => ({ depto: x }))} sel={cdSel} onToggle={togCd} onLimpiar={() => setF({ ...f, cdOrigen: '' })} etiqueta="CD origen" buscarTexto="Buscar CD" vacio="Ningún CD coincide." /></div>
        <div className="field" style={{ width: 'auto' }} title="Empresa del usuario que hizo la extracción o el último movimiento del iLPN"><span>Empresa</span>
          <SelDeptos opciones={(r.empresas || []).map((x) => ({ depto: x }))} sel={empSel} onToggle={togEmp} onLimpiar={() => setF({ ...f, empresa: '' })} etiqueta="Empresa" buscarTexto="Buscar empresa" vacio="Ninguna empresa coincide." /></div>
        <label className="field" style={{ width: 'auto' }}><span>Merma</span>
          <select value={f.merma} onChange={(e) => setF({ ...f, merma: e.target.value })}>
            <option value="">Todos</option><option value="con">Con registro de merma</option><option value="sin">Sin registro de merma</option>
            {r.motivosMerma.map((m) => <option key={m} value={m}>Motivo: {m}</option>)}
          </select></label>
        <label className="field" style={{ width: 'auto' }} title="¿La extracción fue para cumplir un pedido? Según la base de merma y los picks de pedido del SKU en Active"><span>Extracción para pedido</span>
          <select value={f.pedido} onChange={(e) => setF({ ...f, pedido: e.target.value })}>
            <option value="">Todas</option>{(r.vinculos || []).map((x) => <option key={x.k} value={x.k}>{x.nombre}</option>)}
          </select></label>
        <label className="field" style={{ width: 'auto' }}><span>Ficha de un iLPN, PINT o ASN</span>
          <input type="search" placeholder="Enter para ver la ficha" value={busca} style={{ width: 200 }} onChange={(e) => setBusca(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && busca.trim() && abrir(busca.trim().toUpperCase())} /></label>
        {filtrado && <button type="button" className="ghost" onClick={() => { setBusca(''); setF(VACIO); }}>Quitar filtros</button>}
        <div className="field" style={{ width: 'auto', marginLeft: 'auto' }}><span>Ver los gráficos en</span>
          <div className="seg-inv" role="tablist" aria-label="Medida de los gráficos">
            {Object.entries(MEDIDAS).map(([k, [l]]) => <button key={k} type="button" role="tab" aria-pressed={medida === k} aria-selected={medida === k} onClick={() => elegirMedida(k)}>{l}</button>)}
          </div></div>
      </div>

      <dl className="kpis">
        {tile('Pendiente por almacenar', t.costo, t.u, t.skus, `${N(t.ilpns)} iLPN`)}
        {tile('En pick-drop sin almacenamiento final', pd.costo, pd.u, pd.skus, pct(pd.costo, t.costo) + ' del dinero', pd.costo ? 'bad' : '')}
        {r.mermaCarga && tile('Extraído por merma', t.costoMerma, t.uMerma, t.skusMerma, `${N(t.conMerma)} iLPN`, 'warn')}
        {r.mermaCarga && tile('Sin registro de merma', sinMer.costo, sinMer.u, t.skusSinMerma, 'falla de proceso o registro')}
      </dl>

      {ficha && <div ref={refFicha} style={{ marginTop: 12 }}><Ficha q={ficha} cerrar={() => setFicha('')} /></div>}

      <div className="grid" style={{ marginTop: 12 }}>
        <Card className="s12" title="Unidades y costo por día (AÑO, MES y DIA de la base)"
          hint={`Barras: unidades (eje izquierdo)${origenSel.length ? ', una por cada origen elegido' : '; elige orígenes en el filtro para ver una barra por origen'}. Línea: costo total (eje derecho). Clic en un día para filtrar ese día.`}>
          {r.porDia?.length ? <Combo filas={r.porDia.map((x) => ({ ...x, k: `${x.k.slice(8, 10)}-${x.k.slice(5, 7)}`, dia: x.k }))} label="Unidades y costo pendientes por día"
            series={origenSel.map((o) => ({ k: o, color: COLOR_ORIGEN[Math.max(0, (r.origenes || []).indexOf(o)) % COLOR_ORIGEN.length] }))}
            alClic={(x) => setF({ ...f, desde: f.desde === x.dia && f.hasta === x.dia ? '' : x.dia, hasta: f.desde === x.dia && f.hasta === x.dia ? '' : x.dia })} />
            : <p className="empty">Sin iLPN con fecha.</p>}
        </Card>
      </div>

      <div className="grid" style={{ marginTop: 12 }}>
        <Card className="s7" title={`Por qué sigue sin almacenar · ${nomMed}`} hint="Último paso registrado en Active del iLPN o de su pallet. Pasa el mouse para ver qué significa; clic para filtrar.">
          {causas.length ? <Barras filas={causas} medida={medida} max={12} colorDe={(x) => COLOR[x.k2]} alClic={(x) => set('causa', x.k2)} ayuda={(x) => x.ayuda} />
            : <p className="empty">Sin iLPN con estos filtros.</p>}
        </Card>
        <Card className="s5" title={`Zona donde está pendiente · ${nomMed}`} hint="Color: la causa principal de la zona. Clic para agregar o quitar la zona del filtro.">
          <Barras filas={zonas} medida={medida} max={12} colorDe={(x) => COLOR[x.principal]} alClic={(x) => togZona(x.k)} />
        </Card>
        {r.mermaCarga && <>
          <Card className="s5" title={`Zonas: con y sin registro de merma · ${nomMed}`} hint="Lo verde es stock extraído por merma; lo gris, pendientes sin registro de merma (fallas de almacenamiento o de registro).">
            {ZM.length ? <Grafico horizontal apilado alto={Math.max(160, ZM.length * 28 + 50)} label="Pendientes por zona con y sin registro de merma" datos={zonasMerma} opciones={tipZM} /> : <p className="empty">Sin datos.</p>}
          </Card>
          <Card className="s4" title={`Motivo de la merma · ${nomMed}`} hint="Clic para filtrar.">
            {r.porMotivoMerma.length ? <Barras filas={r.porMotivoMerma} medida={medida} colorDe={() => '--teal'} alClic={(x) => setF({ ...f, merma: f.merma === x.k ? '' : x.k })} />
              : <p className="empty">Ningún pendiente con estos filtros tiene registro de merma.</p>}
          </Card>
          <Card className="s3" title="Dónde se detectó la pérdida" hint="Zona del proceso según la base de merma.">
            {r.porZonaMerma.length ? <Barras filas={r.porZonaMerma} medida={medida} colorDe={() => '--violet'} /> : <p className="empty">Sin datos.</p>}
          </Card>
        </>}
        <Card className="s4" title={`Empresa del último movimiento · ${nomMed}`} hint="Según la base de usuarios por empresa.">
          {r.porEmpresa.length ? <Barras filas={r.porEmpresa} medida={medida} colorDe={(x) => (x.k === 'Sin empresa' ? '--slate' : '--blue')} /> : <p className="empty">Sin movimientos.</p>}
        </Card>
        <Card className="s4" title={`Turno del último movimiento · ${nomMed}`} hint="Turno de la última persona que tocó el iLPN o su pallet.">
          {r.porTurno.length ? <Barras filas={r.porTurno} medida={medida} colorDe={() => '--violet'} /> : <p className="empty">Sin movimientos.</p>}
        </Card>
        <Card className="s4" title={`Usuarios con más pendiente · ${nomMed}`} hint="Último usuario que tocó el iLPN (en pick-drop, quien dejó el pallet). No considera su volumen de trabajo.">
          {r.porUsuario.length ? <Barras filas={r.porUsuario.map((x) => ({ ...x, k: `${x.k} · ${x.empresa}` }))} medida={medida} colorDe={() => '--red'} /> : <p className="empty">Sin movimientos.</p>}
        </Card>
      </div>

      {DZ?.tot.ilpns > 0 && <>
        <div className="row spread" style={{ alignItems: 'baseline', gap: 8, flexWrap: 'wrap', margin: '18px 0 4px' }}>
          <h3 style={{ margin: 0 }}>Paso por DZI: quién asignó la ubicación y quién la pasó a ALM</h3>
          <span className="hint">{N(DZ.tot.ilpns)} iLPN pendientes pasaron por DZI · {N(DZ.aAlm.ilpns)} se pasaron a ALM · {N(DZ.salen.ilpns - DZ.aAlm.ilpns)} salieron a otro destino · <b>{N(DZ.siguen.ilpns)} siguen en DZI</b> ({mill(DZ.siguen.costo)} · {N(DZ.siguen.u)} u.).</span>
        </div>
        <div className="grid">
          <Card className="s5" title={`Quién asignó la ubicación DZI · ${nomMed}`} hint="Movimiento hacia DZI en Active; si no lo hay, quien hizo la recepción (queda en la DZI del andén) o quien creó el iLPN (CREATED_BY). Pasa el mouse para ver la empresa.">
            <Barras filas={DZ.asigna.map((x) => ({ ...x, k: `${x.k} · ${x.empresa}` }))} medida={medida} max={12} colorDe={() => '--blue'} />
          </Card>
          <Card className="s4" title={`Quién la pasó de DZI a ALM · ${nomMed}`} hint="Movimiento en Active desde DZI hacia ALM (ALM_PICKDROP o ALM_USER).">
            {DZ.pasaAlm.length ? <Barras filas={DZ.pasaAlm.map((x) => ({ ...x, k: `${x.k} · ${x.empresa}` }))} medida={medida} max={12} colorDe={() => '--teal'} /> : <p className="empty">Ningún iLPN de este filtro pasó de DZI a ALM.</p>}
          </Card>
          <Card className="s3" title="De dónde sale el dato" hint="Fuente de «quién asignó la DZI».">
            <Barras filas={DZ.fuente} medida={medida} colorDe={(x) => (x.k === 'Movimiento a DZI' ? '--teal' : x.k === 'Recepción en Active' ? '--blue' : '--slate')} />
          </Card>
        </div>
      </>}

      {X?.tot.ilpns > 0 && <>
        <div className="row spread" style={{ alignItems: 'baseline', gap: 8, flexWrap: 'wrap', margin: '18px 0 4px' }}>
          <h3 style={{ margin: 0 }}>Origen de las extracciones</h3>
          <span className="hint">{N(X.tot.ilpns)} iLPN extraídos pendientes · {mill(X.tot.costo)} · {N(X.tot.u)} u. · {N(X.tot.skus)} SKU. Ubicación de origen identificada en {pct(X.tot.conUbic, X.tot.ilpns)} (columna DESDE o primer movimiento en Active).</span>
        </div>
        <div className="grid">
          <Card className="s6" title={`En qué CD se concentran · ${nomMed}`} hint={medida === 'skus' ? 'SKU distintos por CD de origen. Clic para filtrar el CD.' : 'Apilado por tipo de extracción. Clic para filtrar el CD.'}>
            <Grafico horizontal apilado={medida !== 'skus'} alto={Math.max(170, cdsExt.length * 34 + 60)} label="Extracciones pendientes por CD de origen y tipo" datos={cdTipo} opciones={{
              scales: { x: { ticks: { callback: (v) => (medida === 'costo' ? mill(v) : N(v)) } } },
              plugins: { tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${fmtMed(c.parsed.x)}` } } },
              onClick: (_, els) => els[0] && togCd(cdsExt[els[0].index].k), onHover: (e, els) => { e.native.target.style.cursor = els.length ? 'pointer' : 'default'; },
            }} />
          </Card>
          <Card className="s6" title={`Zona (pasillo) de origen · ${nomMed}`} hint="Las 12 zonas con más extracciones; color: su CD.">
            <Barras filas={X.porZona} medida={medida} max={12} colorDe={(x) => colorCd(x.k.split(' · ')[0])} />
          </Card>
          <Card className="s4" title={`Piso de origen · ${nomMed}`} hint="Según la operación del maestro de ubicaciones.">
            <Barras filas={X.porPiso} medida={medida} max={10} colorDe={(x) => colorCd(x.k.split(' · ')[0])} />
          </Card>
          <Card className="s4" title={`Tipo de extracción · ${nomMed}`} hint="Transacción con que se generó (columna PROCESS).">
            <Barras filas={X.porTipo} medida={medida} colorDe={(x) => COLOR_TIPO[Math.max(0, tiposExt.indexOf(x.k)) % COLOR_TIPO.length]} />
          </Card>
          <Card className="s4" title={`Quién extrajo (empresa) · ${nomMed}`} hint="Empresa del usuario que creó la extracción (CREATED_BY).">
            <Barras filas={X.porEmpresa} medida={medida} colorDe={(x) => (/^(Sin|Sistema)/.test(x.k) ? '--slate' : '--blue')} />
          </Card>
          {X.porPedido?.length > 0 && <>
            <Card className="s5" title={`¿Para cumplir un pedido? · ${nomMed}`}
              hint="La extracción no trae la orden: se deduce de la base de merma (motivo «Ext para cumplir») y de los picks de pedido del mismo SKU en Active (6 h antes en la misma ubicación o 6 h después). Pasa el mouse para ver cómo se deduce cada uno; clic para filtrar.">
              <Barras filas={X.porPedido} medida={medida} colorDe={(x) => COLOR_PED[x.clave]} ayuda={(x) => x.ayuda} alClic={(x) => set('pedido', x.clave)} />
              <p className="hint" style={{ margin: '6px 0 0' }}>Las extracciones «para cumplir» suelen quedar en PER (pick-drop); en 0INA queda sobre todo stock regularizado después de un pick o por ajuste de la ubicación.</p>
            </Card>
            <Card className="s7" title={`Extracciones con un pedido cerca · ${N(X.nConPedido)} iLPN`}
              hint={`El pedido que pickeó el mismo SKU: antes en la misma ubicación (la ubicación se regularizó tras el pick) o después (posible abastecimiento).${X.nConPedido > X.conPedido.length ? ` Se muestran las ${N(X.conPedido.length)} más recientes: el Excel trae todas.` : ''} Para ver el recorrido del pedido, búscalo en Auditoría, Tracking, Trazabilidad Active.`}>
              <TablaOrden filas={X.conPedido} inicial={['creado', -1]} max={10} clave={(x) => x.ilpn} cols={[
                ['creado', 'Extraído', false, (v) => chico(fh(v))], ['ilpn', 'iLPN', false, chico], ['sku', 'SKU', false, (v, x) => <span style={{ fontSize: 12.5 }} title={x.descripcion}>{v}</span>],
                ['desde', 'Desde', false, chico], ['extrae', 'Extrajo', false, (v, x) => chico(v ? `${v} · ${x.empExtrae}` : '')],
                ['vinculo', 'Vínculo', false, chico], ['orden', 'Pedido', false, chico],
                ['picker', 'Picker', false, (v, x) => chico(v ? `${v} · ${x.empPicker}${x.mismoUsuario ? ' (el mismo que extrajo)' : ''}` : '')],
                ['fPick', 'Pick', false, (v, x) => chico(v ? `${fh(v)}${x.ubicPick && x.ubicPick !== x.desde ? ` · ${x.ubicPick}` : ''}` : '')],
                ['zona', 'Zona hoy', false, chico]]} />
            </Card>
          </>}
        </div>
      </>}
      <p className="hint" style={{ marginTop: 8 }}>El detalle por iLPN, pallet (PINT), ASN, usuario, merma y origen de la extracción está en «Exportar a Excel». Para ver el recorrido de uno, escribe su iLPN, PINT o ASN en «Ficha».</p>
    </>
  );
}
