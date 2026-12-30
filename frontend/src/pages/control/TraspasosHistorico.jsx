// Operación · Traspasos, histórico del período: lo pedido y lo pickeado de los traspasos a tiendas en un rango de fechas
// (vista REPORTE_PKT_TRASPASOS_PICKING). Lo pedido se cuenta una vez por línea (la vista repite el QTY en cada pick).
import { useState } from 'react';
import { useCarga } from '../../lib/contexto.jsx';
import { api } from '../../lib/api.js';
import { Kpis, Card, Cargando, Segmentador } from '../../components/ui.jsx';
import Grafico from '../../components/Grafico.jsx';
import { TablaOrden } from './Recepcion.jsx';
import { N, css, dmy, fechaHora } from '../../lib/fmt.js';
import { useRecordado } from '../../lib/recordar.js';

const DIMS = [['cd', 'CD de salida'], ['depto', 'Depto'], ['tienda', 'Tienda'], ['estado', 'Estado']];
const pc = (v, t) => (t ? `${((v / t) * 100).toFixed(1).replace('.', ',')} %` : '—');
const hoy = () => new Date().toLocaleDateString('sv-SE');

export default function TraspasosHistorico({ colorCd, pestañas }) {
  const [filtros, setFiltros] = useRecordado('traspasos:hist:filtros', {});
  const [rango, setRango] = useRecordado('traspasos:hist:rango', () => ({ fecha: 'salida', desde: `${hoy().slice(0, 8)}01`, hasta: hoy() }));
  const qs = new URLSearchParams([
    ...Object.entries(filtros).filter(([, s]) => s.size).map(([k, s]) => [k, [...s].join(',')]),
    ['fecha', rango.fecha], ...(rango.desde ? [['desde', rango.desde]] : []), ...(rango.hasta ? [['hasta', rango.hasta]] : []),
    ...(!rango.desde && !rango.hasta ? [['todo', '1']] : []),
  ]).toString();
  const d = useCarga(() => api.get(`/traspasos/historico?${qs}`), [qs]);
  const r = d.data;
  if (!r) return <>{pestañas}<Cargando error={d.error} /></>;
  if (!r.cargado) return <>{pestañas}<p className="empty">Aún no hay histórico de picking de traspasos. Presiona «Actualizar» arriba para leerlo.</p></>;

  const t = r.tot, n = Object.values(filtros).filter((s) => s.size).length;
  const alternar = (k, v) => { const s = new Set(filtros[k] || []); s.has(v) ? s.delete(v) : s.add(v); setFiltros({ ...filtros, [k]: s }); };
  const etiquetaFiltro = (k) => (v) => { const o = r.opciones[k]?.find((x) => x.v === v); return o?.det ? `${v} · ${o.det}` : v; };
  const cds = r.cds;
  const dias = [...new Set(r.porDia.map((x) => x.dia))].sort();
  const diario = {
    labels: dias.map((x) => (x ? dmy(x).slice(0, 5) : 'Sin fecha')),
    datasets: cds.map((cd) => ({ label: cd, data: dias.map((di) => r.porDia.find((x) => x.dia === di && x.cd === cd)?.pickeadas || 0), backgroundColor: colorCd(cd), borderRadius: 2 })),
  };
  const part = { labels: r.porCd.map((x) => x.cd), datasets: [{ label: 'Pickeadas', data: r.porCd.map((x) => x.pickeadas), backgroundColor: r.porCd.map((x) => colorCd(x.cd)), borderRadius: 4 }] };
  const colsCd = cds.map((cd) => [`cd:${cd}`, cd, true, (v, x) => (x.cd[cd] ? <span title={pc(x.cd[cd], x.pickeadas)}>{N(x.cd[cd])}</span> : <span className="muted">—</span>)]);
  const conCd = (l) => l.map((x) => ({ ...x, cumpl: x.pedidas ? x.pickeadas / x.pedidas : 0, ...Object.fromEntries(cds.map((cd) => [`cd:${cd}`, x.cd[cd] || 0])) }));
  const nomFecha = (r.fechas.find(([k]) => k === rango.fecha) || [])[1] || '';

  return (
    <>
      {pestañas}
      <p className="hint" style={{ margin: '0 0 8px' }}>
        Picking de traspasos del {r.rango.desde ? dmy(r.rango.desde) : 'inicio'} al {r.rango.hasta ? dmy(r.rango.hasta) : 'último día'} por {nomFecha.toLowerCase()}.
        {' '}Hay datos del {dmy(r.disponible.desde)} al {dmy(r.disponible.hasta)} (fecha de salida){r.info?.pick_cargado_en ? `; leído ${fechaHora(new Date(r.info.pick_cargado_en).getTime())}` : ''}.
        {' '}Lo pedido se cuenta una vez por línea: sumar el QTY de la vista tal cual daría {N(t.qty_repetido)} u., porque se repite en cada uno de los {N(t.picks)} picks.
      </p>
      <div className="filters" aria-label="Filtros del histórico de traspasos" style={{ alignItems: 'flex-end' }}>
        <label className="field" style={{ width: 'auto' }}><span>Rango sobre</span>
          <select value={rango.fecha} onChange={(e) => setRango({ ...rango, fecha: e.target.value })}>
            {r.fechas.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select></label>
        <label className="field" style={{ width: 'auto' }}><span>Desde</span>
          <input type="date" value={rango.desde} max={rango.hasta || undefined} onChange={(e) => setRango({ ...rango, desde: e.target.value })} /></label>
        <label className="field" style={{ width: 'auto' }}><span>Hasta</span>
          <input type="date" value={rango.hasta} min={rango.desde || undefined} onChange={(e) => setRango({ ...rango, hasta: e.target.value })} /></label>
        {DIMS.map(([k, l]) => {
          const ops = r.opciones[k] || [];
          return <Segmentador key={k} label={l} valores={ops.map((o) => o.v)} sel={filtros[k] || new Set()} etiqueta={etiquetaFiltro(k)}
            conDatos={new Set(ops.filter((o) => o.unidades > 0).map((o) => o.v))} onChange={(s) => setFiltros({ ...filtros, [k]: s })} />;
        })}
        {n > 0 && <button type="button" className="ghost" onClick={() => setFiltros({})}>Limpiar filtros ({n})</button>}
      </div>
      <Kpis items={[
        ['Unidades pedidas', <>{N(t.pedidas)} <small>{N(t.lineas)} líneas</small></>],
        ['Unidades pickeadas', N(t.pickeadas)],
        ['Pickeado / pedido', pc(t.pickeadas, t.pedidas)],
        ['Tiendas solicitantes', N(t.tiendas)],
        ['Órdenes', N(t.ordenes)],
        ['SKU', N(t.skus)],
      ]} />
      <div className="grid">
        <Card className="s5" title="Participación por CD de salida" hint="Unidades pickeadas por el CD donde se hizo el picking (QTY_PICKING).">
          <Grafico horizontal leyenda={false} alto={Math.max(160, 40 * r.porCd.length)} label="Unidades pickeadas por CD de salida" datos={part} />
          <TablaOrden filas={r.porCd.map((x) => ({ ...x, part: t.pickeadas ? x.pickeadas / t.pickeadas : 0 }))} inicial={['pickeadas', -1]} max={10} clave={(x) => x.cd}
            alClic={(x) => alternar('cd', x.cd)} cols={[
              ['cd', 'CD', false, (v) => <span><span aria-hidden="true" style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, background: colorCd(v), marginRight: 6 }} />{v}</span>],
              ['pickeadas', 'Pickeadas', true, N], ['part', 'Participación', true, (v) => <b>{pc(v, 1)}</b>], ['lineas', 'Líneas', true, N], ['tiendas', 'Tiendas', true, N], ['skus', 'SKU', true, N]]} />
        </Card>
        <Card className="s7" title={`Picking por día (${nomFecha.toLowerCase()})`} hint="Unidades pickeadas cada día, separadas por el CD de salida.">
          <Grafico apilado alto={330} label="Unidades pickeadas por día y CD de salida" datos={diario} />
        </Card>
      </div>
      <div className="grid">
        <Card className="s12" title={`Tienda solicitante (${N(r.porTienda.length)})`} hint="Lo que pidió cada tienda en el período, lo pickeado y desde qué CD salió. Un % sobre 100 indica que el mismo SKU va en más de una línea de la orden con distinta cantidad (la vista no permite separarlas).">
          <TablaOrden filas={conCd(r.porTienda)} inicial={['pickeadas', -1]} max={15} clave={(x) => x.tienda} alClic={(x) => alternar('tienda', x.tienda)} cols={[
            ['tienda', 'Tienda', false, (v, x) => <span>{v}<small className="muted" style={{ display: 'block' }}>{x.direccion || ''}</small></span>],
            ['pedidas', 'Pedidas', true, N], ['pickeadas', 'Pickeadas', true, N], ['cumpl', 'Pickeado / pedido', true, (v) => pc(v, 1)],
            ['ordenes', 'Órdenes', true, N], ['lineas', 'Líneas', true, N], ...colsCd]} />
        </Card>
      </div>
      <div className="grid">
        <Card className="s8" title={`Departamento (${N(r.porDepto.length)})`} hint="Lo pedido y lo pickeado por departamento, y desde qué CD salió. Pasa el mouse sobre una cifra para ver su %.">
          <TablaOrden filas={conCd(r.porDepto)} inicial={['pickeadas', -1]} max={15} clave={(x) => x.depto} alClic={(x) => alternar('depto', x.depto)} cols={[
            ['depto', 'Depto', false, (v, x) => x.nombre || v], ['pedidas', 'Pedidas', true, N], ['pickeadas', 'Pickeadas', true, N],
            ['cumpl', 'Pickeado / pedido', true, (v) => pc(v, 1)], ['tiendas', 'Tiendas', true, N], ...colsCd]} />
        </Card>
        <Card className="s4" title="Estado de las líneas" hint="Estado de cada línea del período en Active (SHIPPED = despachada).">
          <TablaOrden filas={r.porEstado} inicial={['pedidas', -1]} max={10} clave={(x) => x.estado} alClic={(x) => alternar('estado', x.estado)} cols={[
            ['estado', 'Estado'], ['lineas', 'Líneas', true, N], ['pedidas', 'Pedidas', true, N], ['pickeadas', 'Pickeadas', true, N]]} />
        </Card>
      </div>
    </>
  );
}
