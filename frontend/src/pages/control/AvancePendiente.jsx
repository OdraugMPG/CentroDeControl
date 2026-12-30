// Avance por hora · Por almacenar: cómo varía lo pendiente por almacenar hora a hora (pendiente al cierre de cada hora, por zona), por turno
// o día operativo, con el promedio de los 7 días anteriores a la misma hora. Filtros por zona, origen, responsable y CD desde (con detalle
// desde que se guarda el historial de cada lectura; antes solo el total y la zona).
import { useState } from 'react';
import { useCarga } from '../../lib/contexto.jsx';
import { api, qs, API_URL } from '../../lib/api.js';
import { Kpis, Card, Cargando, PageHead, SelectorTurno, useTurnoSel, Segmentador } from '../../components/ui.jsx';
import Grafico from '../../components/Grafico.jsx';
import { N, hh, hhmm, css, dmy, fechaHora } from '../../lib/fmt.js';
import { useRecordado } from '../../lib/recordar.js';

const COLOR_ZONA = { DZI: '--blue', ALM: '--violet', DZD: '--teal', '0INA': '--yellow', Otras: '--slate', Total: '--slate' };
const FILTROS = [['zona', 'Zona'], ['origen', 'Origen'], ['responsable', 'Responsable'], ['cdDesde', 'CD desde']];
const FUENTE = { detalle: 'con detalle', zona: 'total por zona', total: 'solo total' };
const signo = (v) => (v > 0 ? `+${N(v)}` : N(v));

export default function AvancePendiente({ pestañas }) {
  const { fecha, turno, set } = useTurnoSel({ permitirDia: true });
  const [sel, setSel] = useRecordado('avancePendiente:filtros', {});
  const f = Object.fromEntries(Object.entries(sel).filter(([, s]) => s.size).map(([k, s]) => [k, [...s]]));
  const fj = JSON.stringify(f);
  const consulta = qs({ fecha, turno, ...(fj !== '{}' ? { f: fj } : {}) });
  const d = useCarga(() => (fecha ? api.get(`/almacenamiento/avance-pendiente?${consulta}`) : null), [consulta]);
  const r = d.data;
  const nF = Object.keys(f).length;

  const cuerpo = () => {
    if (!r) return <Cargando error={d.error} />;
    if (!r.inst) return <Card><p className="empty">No hay turnos programados ese día.</p></Card>;
    const k = r.kpi;
    const vis = r.horas.filter((x) => x.estado !== 'fut');
    const zonas = r.zonas.filter((z) => vis.some((x) => x.porZona?.[z])).concat(vis.some((x) => x.porZona?.Total) ? ['Total'] : []);
    const cambio = vis.map((x, i) => { const a = vis.slice(0, i).reverse().find((y) => y.total !== null); return x.total !== null && a ? x.total - a.total : null; });
    const sinDetalle = nF > 0 && !!r.detalleDesde && r.inst.start < new Date(r.detalleDesde).getTime();
    return <>
      {sinDetalle && <p className="msg">Con filtros, solo hay datos desde el {fechaHora(new Date(r.detalleDesde).getTime())}: las lecturas anteriores guardaron solo el total y la zona.</p>}
      <Kpis items={[
        ['Pendiente actual', k.actual ? <>{N(k.actual.total)} <small>u{k.actual.ilpns ? ` · ${N(k.actual.ilpns)} iLPN` : ''} · {hhmm(k.actual.t)}</small></> : '—'],
        [turno === 'dia' ? 'Al inicio del día' : 'Al inicio del turno', k.inicio ? <>{N(k.inicio.total)} <small>u · {hhmm(k.inicio.t)}</small></> : '—'],
        ['Variación', k.variacion === null ? '—' : <>{signo(k.variacion)} <small>u</small></>, k.variacion > 0 ? 'warn' : k.variacion < 0 ? 'ok' : ''],
        ['Máximo', k.max ? <>{N(k.max.total)} <small>u · {hhmm(k.max.t)}</small></> : '—'],
        ['24 h o más', k.actual?.u24 !== null && k.actual?.u24 !== undefined ? <>{N(k.actual.u24)} <small>u · {k.actual.total ? Math.round(k.actual.u24 / k.actual.total * 100) : 0}%</small></> : '—', k.actual?.u24 ? 'warn' : ''],
        ['Lecturas', <>{N(r.lecturas)} <small>en el período</small></>]]} />
      <Card title={`Pendiente por almacenar al cierre de cada hora, ${turno === 'dia' ? 'día operativo' : 'turno ' + turno} del ${dmy(fecha)}`}
        hint="Barras: unidades pendientes por zona según la última lectura de cada hora. Línea punteada: promedio a esa misma hora en los 7 días anteriores.">
        <Grafico apilado alto={280} label="Pendiente por almacenar por hora y zona" datos={{
          labels: vis.map((x) => hh(x.t) + (x.estado === 'cur' ? ' (en curso)' : '')),
          datasets: [
            { type: 'line', label: 'Promedio 7 días', data: vis.map((x) => x.prom7), borderColor: css('--muted'), backgroundColor: css('--muted'), borderDash: [5, 4], borderWidth: 2, pointRadius: 2, stack: 'prom' },
            ...zonas.map((z) => ({ label: z, data: vis.map((x) => x.porZona?.[z] ?? (x.total === null ? null : 0)), backgroundColor: css(COLOR_ZONA[z] || '--slate'), borderColor: css('--panel'), borderWidth: 1, borderRadius: 2, stack: 'pend' })),
          ] }} />
      </Card>
      <Card title="Por hora y zona" hint="Cada tarjeta: unidades pendientes al cierre de la hora. «Cambio»: cuánto subió (rojo) o bajó (verde) frente a la hora anterior."
        actions={<a className="ghost ctl-btn" href={`${API_URL}/almacenamiento/avance-pendiente/excel?${consulta}`}>⭳ Exportar a Excel</a>}>
        <div className="tscroll"><table className="ctl av-ctl">
          <thead><tr><th className="st">Zona</th>{vis.map((x) => <th key={x.t}>{hh(x.t)}</th>)}</tr></thead>
          <tbody>
            {zonas.map((z) => <tr key={z}><td className="st"><span className="av-zona" style={{ '--c': `var(${COLOR_ZONA[z] || '--slate'})` }}>{z}</span></td>
              {vis.map((x) => <td key={x.t}>{x.total === null ? <div className="hc fut"><small>—</small></div> : <div className="hc"><b>{N(x.porZona?.[z] || 0)}</b></div>}</td>)}</tr>)}
            <tr className="av-total"><td className="st"><span className="ent-nom">Total</span></td>
              {vis.map((x) => <td key={x.t} className="tt" title={x.lectura ? `Lectura de las ${hhmm(x.lectura)} (${FUENTE[x.fuente] || ''})` : 'Sin lectura en esta hora'}>{x.total === null ? '—' : N(x.total)}</td>)}</tr>
            <tr className="av-pend"><td className="st"><span className="ent-nom">Cambio</span></td>
              {cambio.map((c, i) => <td key={vis[i].t} className="tt">{c === null ? '' : <span className={c > 0 ? 'av-down' : c < 0 ? 'av-up' : ''}>{signo(c)}</span>}</td>)}</tr>
            <tr className="av-pend"><td className="st"><span className="ent-nom">Promedio 7 días</span></td>
              {vis.map((x) => <td key={x.t} className="tt muted">{x.prom7 === null ? '' : N(x.prom7)}</td>)}</tr>
          </tbody>
        </table></div>
      </Card>
    </>;
  };

  return (
    <>
      <PageHead title="Avance por hora">
        {pestañas}
        <button type="button" className="btn" onClick={() => d.recargar()} disabled={d.cargando}>{d.cargando ? 'Actualizando…' : 'Actualizar'}</button>
      </PageHead>
      <SelectorTurno fecha={fecha} turno={turno} permitirDia onChange={(fe, t) => set(fe, t)} />
      <div className="filters filtros-compactos" aria-label="Filtros de por almacenar">
        {FILTROS.map(([kk, l]) => <Segmentador key={kk} label={l} valores={r?.opciones?.[kk] || []} sel={sel[kk] || new Set()}
          etiqueta={(v) => (v === '(vacío)' ? 'Sin dato' : v)} onChange={(s) => setSel({ ...sel, [kk]: s })} />)}
        {nF > 0 && <button type="button" className="ghost" onClick={() => setSel({})}>Limpiar filtros ({nF})</button>}
      </div>
      {cuerpo()}
    </>
  );
}
