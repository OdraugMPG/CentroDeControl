// Auditoría · Tracking · Alertas con merma: las órdenes con desviación de Alertas tempranas que tienen un registro en la base
// de merma (BASE_MERMA), cuánto se puede trazar de cada desviación y qué falta registrar en la merma para trazarlo todo.
import { useState } from 'react';
import { useCarga } from '../../lib/contexto.jsx';
import { api, API_URL, qs as aQs } from '../../lib/api.js';
import { Card, Cargando } from '../../components/ui.jsx';
import Grafico from '../../components/Grafico.jsx';
import { TablaOrden } from '../control/Recepcion.jsx';
import { N, css } from '../../lib/fmt.js';
import { useRecordado } from '../../lib/recordar.js';

const chico = (v) => <span style={{ fontSize: 12.5 }}>{v || '—'}</span>;
const pct = (v) => `${(v * 100).toFixed(1).replace('.', ',')}%`;
const VER = [['con', 'Con merma vinculada'], ['posibles', 'Solo posible (mismo SKU, otra ubicación)'], ['sin', 'Sin merma']];

function Barras({ filas, color, alto }) {
  if (!filas?.length) return <p className="empty">Sin datos.</p>;
  const l = filas.slice(0, 10);
  return <Grafico horizontal leyenda={false} alto={alto || Math.max(150, l.length * 28 + 40)} label="Registros de merma"
    datos={{ labels: l.map((x) => x.k), datasets: [{ label: 'Registros', data: l.map((x) => x.n), backgroundColor: css(color), borderRadius: 3, borderSkipped: false, maxBarThickness: 18 }] }} />;
}

export default function AlertasMerma() {
  const [f, setF] = useRecordado('auditoria:merma:filtros', { desde: '', hasta: '', tipo: '', ver: 'con' });
  const q = aQs(f);
  const d = useCarga(() => api.get(`/auditoria/alertas/merma?${q}`), [q]);
  const r = d.data;
  if (!r) return <Cargando error={d.error} />;
  if (r.sinDatos) return <p className="empty">Las alertas tempranas aún se están calculando. Vuelve en unos minutos.</p>;
  const t = r.tot;
  // columnas de la tabla: cada dato de la merma en su propio campo (la tabla ordena por campo)
  const filas = r.filas.map((x) => ({ ...x, mFecha: x.merma?.fecha || '', mTxt: x.merma ? `${x.merma.motivo || '—'} · ${[x.merma.zona, x.merma.area].filter(Boolean).join(' · ')} · ${x.merma.cantidad ?? '—'} u.` : '',
    mReg: x.merma ? [x.merma.ingresador, x.merma.supervisor && `sup. ${x.merma.supervisor}`, x.merma.acta && `acta ${x.merma.acta}`].filter(Boolean).join(' · ') : '',
    mLpi: x.merma ? `${x.merma.lpn} · ${x.merma.destino}` : '' }));
  const cero = r.porTipo.find((x) => x.k === 'cero');
  const proceso = r.porTipo.filter((x) => ['putwall', 'salida', 'empaque', 'estaciones', 'reubica', 'carga'].includes(x.k));
  const pOrd = proceso.reduce((a, x) => a + x.ordenes, 0), pCon = proceso.reduce((a, x) => a + x.conMerma, 0);
  const grafTipo = {
    labels: r.porTipo.map((x) => x.nombre),
    datasets: [{ label: '% trazable', data: r.porTipo.map((x) => x.pct * 100), backgroundColor: r.porTipo.map((x) => css(x.pct >= 0.5 ? '--green' : x.pct >= 0.1 ? '--yellow' : '--red')), borderRadius: 3, borderSkipped: false, maxBarThickness: 18 }],
  };
  return (
    <>
      <div className="filters" style={{ alignItems: 'flex-end', marginTop: 8 }}>
        <label className="field" style={{ width: 'auto' }}><span>Pick desde</span><input type="date" value={f.desde || r.desde} onChange={(e) => setF({ ...f, desde: e.target.value })} /></label>
        <label className="field" style={{ width: 'auto' }}><span>Hasta</span><input type="date" value={f.hasta || r.hasta} onChange={(e) => setF({ ...f, hasta: e.target.value })} /></label>
        <label className="field" style={{ width: 'auto' }}><span>Desviación</span>
          <select value={f.tipo} onChange={(e) => setF({ ...f, tipo: e.target.value })}><option value="">Todas</option>{r.tipos.map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select></label>
        {d.cargando && <span className="muted" style={{ alignSelf: 'center' }}>Calculando… (un período largo puede tardar cerca de un minuto)</span>}
        <a className="btn" style={{ marginLeft: 'auto' }} href={`${API_URL}/auditoria/alertas/merma/excel?${q}`}>Exportar a Excel</a>
      </div>

      <div className="alert info" style={{ color: 'var(--ink)', marginTop: 8 }}>
        <b>¿Se puede trazar con la base de merma?</b> En parte. La merma no registra la orden ni el cartón: se vincula por <b>SKU + ubicación del pick + fecha</b>.
        {' '}Del {r.desde.slice(8, 10)}-{r.desde.slice(5, 7)} al {r.hasta.slice(8, 10)}-{r.hasta.slice(5, 7)}, <b>{N(t.conMerma)} de {N(t.ordenes)} órdenes</b> con desviación ({pct(t.ordenes ? t.conMerma / t.ordenes : 0)}) tienen una merma vinculada.
        {cero && <> Funciona bien en las pérdidas en la ubicación: <b>«{cero.nombre}» se traza en el {pct(cero.pct)}</b>.</>}
        {pOrd > 0 && <> Las pérdidas dentro del proceso (putwall, empaque, cartón, carga) solo se trazan en el <b>{pct(pOrd ? pCon / pOrd : 0)}</b>: ahí la unidad se pierde lejos de la ubicación y la merma no dice de qué orden, tote o cartón salió.</>}
      </div>

      <dl className="kpis" style={{ marginTop: 10 }}>
        <div className="kpi"><dt>Órdenes con desviación</dt><dd>{N(t.ordenes)}</dd><div className="muted" style={{ fontSize: 12.5 }}>{N(t.lineas)} líneas de SKU</div></div>
        <div className="kpi"><dt>Con merma vinculada</dt><dd className="ok">{N(t.conMerma)}</dd><div className="muted" style={{ fontSize: 12.5 }}>{pct(t.ordenes ? t.conMerma / t.ordenes : 0)} de las órdenes</div></div>
        <div className="kpi"><dt>Confianza alta</dt><dd>{N(t.alta)}</dd><div className="muted" style={{ fontSize: 12.5 }}>merma hasta 1 día después del pick</div></div>
        <div className="kpi"><dt>Confianza media</dt><dd>{N(t.media)}</dd><div className="muted" style={{ fontSize: 12.5 }}>merma de 1 a 3 días después</div></div>
        <div className="kpi"><dt>Solo posible</dt><dd className="warn">{N(t.posibles)}</dd><div className="muted" style={{ fontSize: 12.5 }}>mismo SKU en esas fechas, otra ubicación</div></div>
      </dl>

      <div className="grid" style={{ marginTop: 12 }}>
        <Card className="s6" title="Qué tanto se puede trazar cada desviación" hint="% de las órdenes de cada desviación con una merma vinculada (SKU + ubicación del pick + fecha). Verde: 50% o más; amarillo: 10% a 50%; rojo: menos de 10%.">
          <Grafico horizontal leyenda={false} alto={Math.max(170, r.porTipo.length * 30 + 40)} label="Porcentaje trazable por desviación" datos={grafTipo}
            opciones={{ scales: { x: { max: 100, ticks: { callback: (v) => `${v}%` } } }, plugins: { tooltip: { callbacks: { label: (c) => { const x = r.porTipo[c.dataIndex]; return `${pct(x.pct)} · ${N(x.conMerma)} de ${N(x.ordenes)} órdenes`; } } } } }} />
        </Card>
        <Card className="s3" title="Motivo de la merma" hint="De las mermas vinculadas."><Barras filas={r.porMotivo} color="--teal" /></Card>
        <Card className="s3" title="Zona y área de la merma" hint="Donde se registró la pérdida, según la base de merma."><Barras filas={r.porZona} color="--violet" /></Card>
        <Card className="s5" title="A dónde fue el LPI de la merma en Active" hint="Último movimiento en Active del LPN de la merma (la unidad extraída). Casi siempre va a almacenamiento, sin orden: por eso no sirve para llegar a la orden.">
          <Barras filas={r.porDestino} color="--blue" /></Card>
        <Card className="s7" title="Cómo completar la trazabilidad" hint="Campos que tendría que registrar la base de merma (o el formulario con que se ingresa) para unir cada pérdida con su orden.">
          <ol style={{ margin: 0, paddingLeft: 20, fontSize: 13.5 }}>{r.campos.map(([c, para]) => <li key={c} style={{ marginBottom: 5 }}><b>{c}.</b> {para}</li>)}</ol>
          <p className="hint" style={{ margin: '8px 0 0' }}>Con la orden o el cartón en la merma, el vínculo deja de depender de la ubicación y se puede trazar cualquier desviación, incluidas las del putwall y el empaque, hasta quién la registró y su acta.</p>
        </Card>
      </div>

      <div className="row" style={{ gap: 6, margin: '12px 0 8px', flexWrap: 'wrap' }}>
        {VER.map(([k, n]) => <button key={k} type="button" className={(f.ver || 'con') === k ? 'btn' : 'ghost'} aria-pressed={(f.ver || 'con') === k} onClick={() => setF({ ...f, ver: k })}>{n}</button>)}
      </div>
      <Card title={`${VER.find(([k]) => k === (f.ver || 'con'))[1]} · ${N(r.nFilas)} líneas`} hint={`Una línea por orden y SKU con desviación.${r.nFilas > r.limite ? ` Se muestran ${N(r.limite)}: el Excel trae todas.` : ''} Para ver el recorrido de una orden, búscala en Trazabilidad Active.`}>
        <TablaOrden filas={filas} inicial={['fpick', -1]} max={100} clave={(x) => `${x.orden}-${x.sku}`} cols={[
          ['fpick', 'Pick', false, chico], ['orden', 'Orden'], ['sku', 'SKU'], ['desvio', 'Desviación', false, chico], ['ubic', 'Ubicación del pick', false, chico],
          ['picker', 'Picker', false, (v, x) => chico(v ? `${v} · ${x.empPicker}` : '')],
          ...((f.ver || 'con') === 'con' ? [
            ['conf', 'Vínculo', false, (v) => <b className={v === 'Alta' ? 'ok' : 'warn'} style={{ fontSize: 12.5 }}>{v}</b>],
            ['mFecha', 'Fecha merma', false, chico], ['mTxt', 'Merma (motivo · zona · área)', false, chico],
            ['mReg', 'Registró', false, chico], ['mLpi', 'LPI de la merma → Active', false, chico]]
            : [['posibles', 'Mermas del SKU en otra ubicación', true, (v) => (v ? N(v) : '—')]])]} />
      </Card>
    </>
  );
}
