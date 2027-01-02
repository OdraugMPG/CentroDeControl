// Operación · Traspasos: dashboard del flujo de traspasos a tiendas (foto de TRASPASOS_100, actualizada desde SQL cada hora).
// CD de salida del picking y su participación, etapa del flujo por CD, departamento, tienda solicitante y fecha de compromiso.
import { useState } from 'react';
import { useCarga } from '../../lib/contexto.jsx';
import { api } from '../../lib/api.js';
import { Kpis, Card, Cargando, PageHead, Segmentador } from '../../components/ui.jsx';
import Grafico from '../../components/Grafico.jsx';
import PedidosSql from '../../components/PedidosSql.jsx';
import TraspasosHistorico from './TraspasosHistorico.jsx';
import { TablaOrden } from './Recepcion.jsx';
import { N, css, dmy, fechaHora } from '../../lib/fmt.js';
import { useRecordado } from '../../lib/recordar.js';

const DIMS = [['cd', 'CD de salida'], ['area', 'Etapa'], ['depto', 'Depto'], ['tienda', 'Tienda'], ['compromiso', 'Compromiso'], ['responsable', 'Responsable']];
// el color sigue al CD (no al orden): mismos colores en todos los gráficos aunque cambien los filtros
const ORDEN_CD = ['OSR', 'CD1', 'CD2', 'RCI', 'SHELVING 3'];
const PAL = ['--blue', '--teal', '--violet', '--yellow', '--red'];
const colorCd = (cd) => (cd === 'Sin asignar' ? css('--muted') : css(PAL[ORDEN_CD.indexOf(cd) >= 0 ? ORDEN_CD.indexOf(cd) : (ORDEN_CD.length + cd.length) % PAL.length]));
const etapa = (a) => (a ? a.replace(/^\d+_/, '').replace(/_/g, ' ') : '(sin etapa)');
const pc = (v, t) => (t ? `${((v / t) * 100).toFixed(1).replace('.', ',')} %` : '—');

const SIN_STOCK = 'Sin stock en la Base';

/** Asignación de CD para las líneas «Sin asignar» (sin ola): cada SKU al CD donde tiene stock en la Base de stock vigente. */
function AsignacionSinCd({ a, colorCd }) {
  if (!a) return null;
  const col = (cd) => (cd === SIN_STOCK ? css('--red') : colorCd(cd));
  const t = a.tot, cdsA = a.porCd.map((x) => x.cd);
  const punto = (cd) => <span aria-hidden="true" style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, background: col(cd), marginRight: 6 }} />;
  const graf = { labels: cdsA, datasets: [{ label: 'Unidades', data: a.porCd.map((x) => x.unidades), backgroundColor: cdsA.map(col), borderRadius: 4 }] };
  const colsCd = cdsA.map((cd) => [`cd:${cd}`, cd, true, (v, x) => (x.cd[cd] ? <span title={pc(x.cd[cd], x.unidades)}>{N(x.cd[cd])}</span> : <span className="muted">—</span>)]);
  return (
    <Card className="s12" title="Asignación de CD para lo sin asignar"
      hint={`Las ${N(t.unidades)} u. «Sin asignar» (${N(t.lineas)} líneas, ${N(t.skus)} SKU sin ola) repartidas al CD donde cada SKU tiene stock en la Base de stock del ${a.base ? dmy(a.base) : '—'}: primero el CD con más stock que cubre todo lo pedido, para no partir el SKU; si ninguno alcanza solo, se reparte desde el que más tiene. Es una estimación: la Base es la foto del inicio del día y no descuenta lo ya pickeado. Respeta los filtros de la página, salvo el de CD de salida.`}>
      <div className="grid" style={{ marginBottom: 0 }}>
        <div className="s5" style={{ minWidth: 0 }}>
          <Grafico horizontal leyenda={false} alto={Math.max(150, 38 * cdsA.length)} label="Unidades sin asignar por CD sugerido" datos={graf} />
          <TablaOrden filas={a.porCd.map((x) => ({ ...x, part: t.unidades ? x.unidades / t.unidades : 0 }))} inicial={['unidades', -1]} max={10} clave={(x) => x.cd} cols={[
            ['cd', 'CD sugerido', false, (v) => <span>{punto(v)}{v === SIN_STOCK ? <span className="bad">{v}</span> : v}</span>],
            ['unidades', 'Unidades', true, N], ['part', 'Participación', true, (v) => <b>{pc(v, 1)}</b>], ['skus', 'SKU', true, N], ['lineas', 'Líneas', true, N],
            ['partidos', 'SKU partidos', true, (v) => (v ? <span title="SKU que ningún CD cubre solo: se reparten entre varios CD">{N(v)}</span> : '—')]]} />
        </div>
        <div className="s7" style={{ minWidth: 0 }}>
          <TablaOrden filas={a.porDepto.map((x) => ({ ...x, ...Object.fromEntries(cdsA.map((cd) => [`cd:${cd}`, x.cd[cd] || 0])) }))} inicial={['unidades', -1]} max={12}
            clave={(x) => x.depto} cols={[['depto', 'Depto', false, (v, x) => x.nombre || v], ['unidades', 'Unidades', true, N], ['skus', 'SKU', true, N], ...colsCd]} />
        </div>
      </div>
      <details style={{ marginTop: 8 }}>
        <summary style={{ cursor: 'pointer', fontWeight: 600 }}>SKU con más unidades sin asignar ({N(a.skus.length)}{t.skus > a.skus.length ? ` de ${N(t.skus)}` : ''})</summary>
        <TablaOrden filas={a.skus} inicial={['unidades', -1]} max={50} clave={(x) => x.sku} cols={[
          ['sku', 'SKU'], ['depto', 'Depto'], ['unidades', 'Unidades', true, N], ['lineas', 'Líneas', true, N], ['tiendas', 'Tiendas', true, N],
          ['cdPrincipal', 'CD sugerido', false, (v, x) => <span style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap' }}>{Object.entries(x.asig).map(([cd, u]) => <span key={cd}>{punto(cd)}<b>{cd}</b> {N(u)}</span>)}</span>],
          ['stock', 'Stock en la Base por CD', false, (v) => (Object.keys(v).length ? Object.entries(v).sort((p, q) => q[1] - p[1]).map(([cd, u]) => `${cd} ${N(u)}`).join(' · ') : <span className="bad">sin stock</span>)]]} />
      </details>
    </Card>
  );
}

export default function Traspasos() {
  const [filtros, setFiltros] = useRecordado('traspasos:curso:filtros', {});
  const [rango, setRango] = useRecordado('traspasos:curso:rango', { fecha: 'compromiso', desde: '', hasta: '' });
  const qs = new URLSearchParams([
    ...Object.entries(filtros).filter(([, s]) => s.size).map(([k, s]) => [k, [...s].join(',')]),
    ...(rango.desde || rango.hasta ? [['fecha', rango.fecha], ...(rango.desde ? [['desde', rango.desde]] : []), ...(rango.hasta ? [['hasta', rango.hasta]] : [])] : []),
  ]).toString();
  const d = useCarga(() => api.get(`/traspasos${qs ? `?${qs}` : ''}`), [qs]);
  const r = d.data;
  const [verHist, setVerHist] = useState(() => { try { return localStorage.getItem('traspasos:vista') === 'hist'; } catch { return false; } });
  const elegir = (h) => { setVerHist(h); try { localStorage.setItem('traspasos:vista', h ? 'hist' : 'curso'); } catch { /* sin almacenamiento */ } };
  const [ver, setVer] = useState(0);
  // asignación de CD para lo sin asignar (con los mismos filtros, salvo el de CD de salida)
  const asig = useCarga(() => (verHist ? Promise.resolve(null) : api.get(`/traspasos/asignacion${qs ? `?${qs}` : ''}`)), [qs, ver, verHist]);
  const sql = <PedidosSql tipo="traspasos" compacto alCargar={() => { d.recargar(); setVer((x) => x + 1); }} />;
  const pestañas = (
    <div className="row" role="tablist" aria-label="Vistas de traspasos" style={{ gap: 6, margin: '0 0 10px' }}>
      <button type="button" role="tab" aria-selected={!verHist} className={!verHist ? 'btn' : 'ghost'} onClick={() => elegir(false)}>En curso</button>
      <button type="button" role="tab" aria-selected={verHist} className={verHist ? 'btn' : 'ghost'} onClick={() => elegir(true)}>Histórico del período</button>
    </div>
  );
  if (verHist) return (
    <>
      <PageHead title="Traspasos" sub="Histórico del período: lo pedido y lo pickeado de los traspasos a tiendas, por CD de salida, depto y tienda.">{sql}</PageHead>
      <TraspasosHistorico key={ver} colorCd={colorCd} pestañas={pestañas} />
    </>
  );
  if (!r) return <><PageHead title="Traspasos">{sql}</PageHead>{pestañas}<Cargando error={d.error} /></>;
  if (!r.cargado) return (
    <>
      <PageHead title="Traspasos" sub="Flujo de traspasos a tiendas">{sql}</PageHead>
      {pestañas}
      <p className="empty">Aún no hay una foto de los traspasos. Presiona «Actualizar» para leerla (tarda cerca de un minuto y medio).</p>
    </>
  );

  const t = r.tot, n = Object.values(filtros).filter((s) => s.size).length + (rango.desde || rango.hasta ? 1 : 0);
  const alternar = (k, v) => { const s = new Set(filtros[k] || []); s.has(v) ? s.delete(v) : s.add(v); setFiltros({ ...filtros, [k]: s }); };
  const cds = r.cds;
  const etiquetaFiltro = (k) => (v) => {
    if (k === 'area') return etapa(v);
    if (k === 'compromiso') return v.startsWith('(') ? v : dmy(v);
    const o = r.opciones[k]?.find((x) => x.v === v);
    return o?.det ? `${v} · ${o.det}` : v;
  };
  // etapa del flujo (eje) × CD (series)
  const etapas = r.porEtapa.map((x) => x.area);
  const flujo = {
    labels: r.porEtapa.map((x) => x.nombre),
    datasets: cds.map((cd) => ({ label: cd, data: etapas.map((a) => r.porCdEtapa.find((x) => x.cd === cd && x.area === a)?.unidades || 0), backgroundColor: colorCd(cd), borderRadius: 2 })),
  };
  const part = {
    labels: r.porCd.map((x) => x.cd),
    datasets: [{ label: 'Unidades', data: r.porCd.map((x) => x.unidades), backgroundColor: r.porCd.map((x) => colorCd(x.cd)), borderRadius: 4 }],
  };
  const comp = {
    labels: r.porCompromiso.map((x) => (x.compromiso.startsWith('(') ? 'Sin fecha' : dmy(x.compromiso).slice(0, 5))),
    datasets: [
      { label: 'Cargado en camión', data: r.porCompromiso.map((x) => x.cargadas), backgroundColor: css('--teal'), borderRadius: 2 },
      { label: 'Aún en el CD', data: r.porCompromiso.map((x) => x.unidades - x.cargadas), backgroundColor: css('--yellow'), borderRadius: 2 },
    ],
  };
  const colsCd = cds.map((cd) => [`cd:${cd}`, cd, true, (v, x) => (x.cd[cd] ? <span title={pc(x.cd[cd], x.unidades)}>{N(x.cd[cd])}</span> : <span className="muted">—</span>)]);
  const conCd = (l) => l.map((x) => ({ ...x, ...Object.fromEntries(cds.map((cd) => [`cd:${cd}`, x.cd[cd] || 0])) }));

  return (
    <>
      <PageHead title="Traspasos" sub={`Flujo de traspasos a tiendas · foto de ${r.info?.cargado_en ? fechaHora(new Date(r.info.cargado_en).getTime()) : '—'}${t.ultimo_mov ? `, último movimiento ${fechaHora(new Date(t.ultimo_mov.replace(' ', 'T')).getTime())}` : ''}. Toca una fila de las tablas para filtrar.`}>{sql}</PageHead>
      {pestañas}
      <div className="filters" aria-label="Filtros de traspasos" style={{ alignItems: 'flex-end' }}>
        <label className="field" style={{ width: 'auto' }}><span>Rango sobre</span>
          <select value={rango.fecha} onChange={(e) => setRango({ ...rango, fecha: e.target.value })}>
            {(r.fechas || []).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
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
        {n > 0 && <button type="button" className="ghost" onClick={() => { setFiltros({}); setRango({ ...rango, desde: '', hasta: '' }); }}>Limpiar filtros ({n})</button>}
      </div>
      <Kpis items={[
        ['Unidades en traspaso', <>{N(t.unidades)} <small>{N(t.lineas)} líneas</small></>],
        ['Tiendas solicitantes', N(t.tiendas)],
        ['Órdenes', <>{N(t.ordenes)} <small>{N(t.cartones)} cartones</small></>],
        ['SKU', N(t.skus)],
        ['Cargado en camión', <>{pc(t.cargadas, t.unidades)} <small>{N(t.cargadas)} un.</small></>],
        ['Sin picking aún', <>{N(t.sin_pick)} <small>un. (sin ola o pendiente)</small></>, t.sin_pick ? 'warn' : ''],
        ['Compromiso vencido sin cargar', <>{N(t.atrasadas)} <small>un.</small></>, t.atrasadas ? 'bad' : ''],
      ]} />
      <div className="grid">
        <Card className="s5" title="Participación por CD de salida" hint="Unidades de traspaso según el CD desde donde se pickean. «Sin asignar»: líneas que aún no tienen ola, por eso todavía no tienen CD.">
          <Grafico horizontal leyenda={false} alto={Math.max(160, 40 * r.porCd.length)} label="Unidades por CD de salida" datos={part} />
          <TablaOrden filas={r.porCd.map((x) => ({ ...x, part: t.unidades ? x.unidades / t.unidades : 0, pcar: x.unidades ? x.cargadas / x.unidades : 0 }))} inicial={['unidades', -1]} max={10} clave={(x) => x.cd}
            alClic={(x) => alternar('cd', x.cd)} cols={[
              ['cd', 'CD', false, (v) => <span><span aria-hidden="true" style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, background: colorCd(v), marginRight: 6 }} />{v}</span>],
              ['unidades', 'Unidades', true, N], ['part', 'Participación', true, (v) => <b>{pc(v, 1)}</b>], ['lineas', 'Líneas', true, N],
              ['ordenes', 'Órdenes', true, N], ['tiendas', 'Tiendas', true, N], ['pcar', 'Cargado', true, (v) => pc(v, 1)]]} />
        </Card>
        <Card className="s7" title="Etapa del flujo por CD de salida" hint="Unidades en cada etapa del traspaso, desde «Sin ola» hasta «Cargado en camión», separadas por el CD que pickea.">
          {/* alto igual al de la tarjeta de participación (gráfico + tabla por CD), para que no quede espacio vacío abajo */}
          <Grafico apilado alto={Math.max(330, Math.max(160, 40 * r.porCd.length) + 44 * (Math.min(10, r.porCd.length) + 1) - 10)} label="Unidades por etapa y CD de salida" datos={flujo} />
        </Card>
      </div>
      {asig.data?.hay && <div className="grid"><AsignacionSinCd a={asig.data} colorCd={colorCd} /></div>}
      <div className="grid">
        <Card className="s12" title={`Tienda solicitante (${N(r.porTienda.length)})`} hint="Cada tienda con lo que pidió, cuánto ya se cargó en camión, lo que aún no se pickea y lo vencido (compromiso anterior a hoy sin cargar). Las columnas por CD muestran desde dónde sale.">
          <TablaOrden filas={conCd(r.porTienda.map((x) => ({ ...x, part: t.unidades ? x.unidades / t.unidades : 0, pcar: x.unidades ? x.cargadas / x.unidades : 0 })))} inicial={['unidades', -1]} max={15}
            clave={(x) => x.tienda} alClic={(x) => alternar('tienda', x.tienda)} cols={[
              ['tienda', 'Tienda', false, (v, x) => <span>{v}<small className="muted" style={{ display: 'block' }}>{x.direccion || ''}</small></span>],
              ['unidades', 'Unidades', true, N], ['part', '% del total', true, (v) => pc(v, 1)], ['ordenes', 'Órdenes', true, N],
              ['pcar', 'Cargado', true, (v) => pc(v, 1)], ['sin_pick', 'Sin picking', true, (v) => (v ? <span className="warn">{N(v)}</span> : '—')],
              ['atrasadas', 'Vencido', true, (v) => (v ? <span className="bad">{N(v)}</span> : '—')],
              ['compromiso', 'Compromiso', false, (v) => (v ? dmy(v) : '—')], ...colsCd]} />
        </Card>
      </div>
      <div className="grid">
        <Card className="s7" title={`Departamento (${N(r.porDepto.length)})`} hint="Unidades de traspaso por departamento y desde qué CD salen. Pasa el mouse sobre una cifra para ver su %.">
          <TablaOrden filas={conCd(r.porDepto.map((x) => ({ ...x, part: t.unidades ? x.unidades / t.unidades : 0 })))} inicial={['unidades', -1]} max={15}
            clave={(x) => x.depto} alClic={(x) => alternar('depto', x.depto)} cols={[
              ['depto', 'Depto', false, (v, x) => (x.nombre ? x.nombre : v)], ['unidades', 'Unidades', true, N], ['part', '% del total', true, (v) => pc(v, 1)],
              ['skus', 'SKU', true, N], ['tiendas', 'Tiendas', true, N], ...colsCd]} />
        </Card>
        <Card className="s5" title="Fecha de compromiso" hint="Unidades por fecha de compromiso con la tienda: lo ya cargado en camión y lo que sigue en el CD.">
          <Grafico apilado alto={300} label="Unidades por fecha de compromiso" datos={comp} />
        </Card>
      </div>
    </>
  );
}
