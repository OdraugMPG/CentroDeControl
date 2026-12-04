// Dashboard gerencial → Evento OSR (ruta /gerencial/evento): reporte del evento del calendario en el OSR por depto y SKU, en
// unidades: ingreso vs proyección, slow moving, quebrado y pickeado en otro CD, riesgo de quiebre y más vendidos. Mismas
// cifras que el bloque del evento del Dashboard gerencial; el Excel trae todo el detalle con gráficos por depto.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useCarga } from '../../lib/contexto.jsx';
import { api, API_URL } from '../../lib/api.js';
import { Card, Cargando, PageHead } from '../../components/ui.jsx';
import Grafico from '../../components/Grafico.jsx';
import { TablaOrden } from '../control/Recepcion.jsx';
import { N, dm, dmy, css } from '../../lib/fmt.js';
import { useRecordado } from '../../lib/recordar.js';

const COLOR = { ingreso: '--blue', slow: '--yellow', quiebre: '--red', riesgo: '--violet', vendidos: '--green' };
const pct1 = (v) => (v === null || v === undefined ? '—' : `${(v * 100).toLocaleString('es-CL', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`);
const D1 = (v) => (v === null || v === undefined ? '—' : v.toLocaleString('es-CL', { maximumFractionDigits: 1 }));
const hora = (t) => { if (!t) return ''; const d = new Date(t); return `${String(d.getDate()).padStart(2, '0')}-${String(d.getMonth() + 1).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const baseTxt = (b) => (b ? `Base del ${dmy(b.fecha)} (${b.archivo}, cargada el ${hora(b.cargada)})` : 'sin Base');
const sinCod = (d) => String(d || '').replace(/^\d+\s*/, '') || d;
const n0 = (v) => (v ? N(v) : '—');
// lo que muestra cada tarjeta: [unidades, etiqueta de unidades, texto chico]
const TARJ = {
  ingreso: (s) => [s.kpis[3][1], 'u. ingresadas', `${N(s.kpis[5][1])} SKU · meta cubierta al inicio ${pct1(s.kpis[6][1])}`],
  slow: (s) => [s.kpis[1][1], 'u. sin venta', `${N(s.kpis[0][1])} SKU · ${N(s.kpis[6][1])} u. entraron después del inicio (${N(s.kpis[5][1])} SKU)`],
  quiebre: (s) => [s.kpis[1][1], 'u. pickeadas en otro CD', `${N(s.kpis[0][1])} SKU de ${N(s.kpis[2][1])} agotados · ${N(s.kpis[3][1])} sin cubrir`],
  riesgo: (s) => [s.kpis[1][1], 'u. que faltarían', `${N(s.kpis[0][1])} SKU · stock ${N(s.kpis[2][1])} u.`],
  vendidos: (s) => [s.kpis[1][1], 'u. vendidas desde el OSR', `${N(s.kpis[0][1])} SKU · ${pct1(s.kpis[4][1])} desde el OSR · ${N(s.kpis[2][1])} u. desde otros CD`],
};

// columnas por sección: depto [clave, título, numérica] y SKU [clave, título, numérica, formato]
const COLS = (osr, ini, act) => ({
  ingreso: {
    serie: [['proy', 'Stock de la proyección', '--teal'], ['uIni', ini, '--blue'], ['uAct', act, '--violet']],
    depto: [['depto', 'Departamento'], ['skus', 'SKU', 1, N], ['proy', 'Stock proyección', 1, n0], ['uIni', ini, 1, N], ['uAct', act, 1, N], ['ingresadas', 'Ingresado', 1, N]],
    sku: [['sku', 'SKU'], ['desc', 'Descripción'], ['depto', 'Depto', 0, sinCod], ['estado', 'Estado'], ['proy', 'Stock proyección', 1, n0], ['uIni', ini, 1, N], ['uAct', act, 1, N],
      ['ingresadas', 'Ingresado', 1, N], ['difIni', 'Inicial − proyección', 1, N], ['cobIni', '% meta cubierto', 1, pct1]] },
  slow: {
    serie: [['uHoy', `Unidades en el ${osr}`, '--yellow']],
    depto: [['depto', 'Departamento'], ['skus', 'SKU', 1, N], ['uHoy', `Unidades en el ${osr}`, 1, N], ['ingresadas', 'Ingresado', 1, N]],
    sku: [['sku', 'SKU'], ['desc', 'Descripción'], ['depto', 'Depto', 0, sinCod], ['meta', 'Stock proyección', 1, n0], ['ingresadas', 'Ingresado', 1, N],
      ['uIni', ini, 1, N], ['uHoy', act, 1, N], ['ingDurante', 'Ingresó después del inicio', 1, n0], ['fechasIng', 'Fechas'], ['bajaDurante', 'Bajó sin venta', 1, n0]] },
  quiebre: {
    serie: [['uOtroCd', 'Pickeado en otro CD', '--red'], ['ventaOsr', `Vendido desde ${osr}`, '--muted']],
    depto: [['depto', 'Departamento'], ['skus', 'SKU', 1, N], ['uOtroCd', 'Pickeado en otro CD', 1, N], ['ventaOsr', `Vendido desde ${osr}`, 1, N]],
    sku: [['sku', 'SKU'], ['desc', 'Descripción'], ['depto', 'Depto', 0, sinCod], ['log', 'Log. OSR'], ['uIni', ini, 1, N], ['uAct', act, 1, N], ['antes', 'Antes de agotarse', 1, N], ['agotado', 'Se agotó', 0, dm],
      ['ventaOsr', `Vendido ${osr}`, 1, N], ['uOtroCd', 'Pickeado en otro CD', 1, N], ['fuera', `Fuera del ${osr}`, 1, N], ['reabastecido', 'Repuesto', 0, (v) => (v ? 'Sí' : 'No')]] },
  riesgo: {
    serie: [['falta', 'Unidades que faltarían', '--violet'], ['stock', `Stock ${osr}`, '--muted']],
    depto: [['depto', 'Departamento'], ['skus', 'SKU', 1, N], ['falta', 'Unidades que faltarían', 1, N], ['stock', `Stock ${osr}`, 1, N]],
    sku: [['sku', 'SKU'], ['desc', 'Descripción'], ['depto', 'Depto', 0, sinCod], ['log', 'Log. OSR'], ['uAct', act, 1, N], ['fuera', `Fuera del ${osr}`, 1, N], ['cdsFuera', 'Fuera por CD'], ['ritmoOsr', 'Venta diaria OSR', 1, D1], ['cobertura', 'Días de cobertura', 1, D1],
      ['quiebre', 'Se quiebra', 0, dm], ['falta', 'Faltarían', 1, N]] },
  vendidos: {
    serie: [['ventaOsr', `Vendido desde ${osr}`, '--green'], ['ventaOtros', 'Vendido desde otros CD', '--muted']],
    depto: [['depto', 'Departamento'], ['skus', 'SKU', 1, N], ['ventaOsr', `Vendido desde ${osr}`, 1, N], ['ventaOtros', 'Vendido desde otros CD', 1, N], ['pctOsr', `% desde ${osr}`, 1, pct1], ['ingresadas', 'Ingresado', 1, N]],
    sku: [['sku', 'SKU'], ['desc', 'Descripción'], ['depto', 'Depto', 0, sinCod], ['ventaOsr', `Vendido ${osr}`, 1, N], ['ventaOtros', 'Vendido otros CD', 1, N], ['pctOsr', `% ${osr}`, 1, pct1], ['pctOtros', '% otros CD', 1, pct1], ['uIni', ini, 1, N],
      ['ingDurante', 'Ingresó en el evento', 1, n0], ['uHoy', act, 1, N], ['sellThrough', 'Sell-through OSR', 1, pct1], ['agotado', 'Se agotó', 0, (v) => (v ? dm(v) : '—')]] },
});

function Seccion({ s, osr, ini, act }) {
  const c = COLS(osr, ini, act)[s.k];
  const top = s.porDepto.slice(0, 12);
  const datos = { labels: top.map((x) => sinCod(x.depto)), datasets: c.serie.map(([k, label, color]) => ({ label, data: top.map((x) => x[k]), backgroundColor: css(color), borderRadius: 4, barPercentage: 0.8, categoryPercentage: 0.75 })) };
  const tot = (k) => s.porDepto.reduce((a, x) => a + (x[k] || 0), 0);
  return (<>
    <p className="muted" style={{ margin: '4px 0 0', fontSize: 13.5, maxWidth: 1100 }}>{s.que}</p>
    <div className="grid" style={{ marginTop: 10 }}>
      <Card className="s6" title={`Por departamento · top ${top.length} (unidades)`}>
        {top.length ? <Grafico horizontal alto={Math.max(240, top.length * (c.serie.length > 1 ? 34 : 26) + 60)} leyenda={c.serie.length > 1} datos={datos}
          label={`${s.corto} por departamento`} /> : <p className="empty">Sin SKU en esta sección.</p>}
      </Card>
      <Card className="s6" title={`Departamentos (${N(s.porDepto.length)})`}>
        <TablaOrden filas={s.porDepto} cols={c.depto} inicial={[c.depto[2][0], -1]} max={14} clave={(x) => x.depto} />
        <p className="hint" style={{ marginTop: 6 }}>Total: {c.depto.slice(1).map(([k, t]) => `${t} ${N(tot(k))}`).join(' · ')}</p>
      </Card>
      <Card className="s12" title={`Detalle por SKU (${N(s.nSkus)})`} hint={s.nSkus > s.skus.length ? `Se muestran los primeros ${N(s.skus.length)}; el Excel trae los ${N(s.nSkus)}.` : undefined}>
        <TablaOrden filas={s.skus} cols={c.sku} inicial={[s.unidad === 'ingresadas' ? 'ingresadas' : s.unidad, -1]} max={25} clave={(x) => x.sku} />
      </Card>
    </div>
  </>);
}

export default function EventoReporte() {
  const [clave, setClave] = useRecordado('eventoReporte:evento', '');
  const [sec, setSec] = useRecordado('eventoReporte:seccion', 'ingreso');
  const d = useCarga(() => api.get(`/gestion/osr/evento-reporte${clave ? `?clave=${encodeURIComponent(clave)}` : ''}`), [clave]);
  const r = d.data;
  const excel = `${API_URL}/gestion/osr/evento-reporte/excel${clave || r?.clave ? `?clave=${encodeURIComponent(clave || r.clave)}` : ''}`;
  const s = r?.secciones?.find((x) => x.k === sec);
  const ini = r?.bases ? `Stock ${r.osr} inicial (${dm(r.bases.inicio)})` : '', act = r?.bases ? `Stock ${r.osr} actual (${dm(r.bases.actual)})` : '';
  const B = r?.bases?.det, ST = r?.stocks;
  return (<>
    <PageHead title="Reporte del evento en el OSR"
      sub={r && !r.sinDatos ? `${r.evento} · del ${dmy(r.inicio)} al ${dmy(r.fin)}${r.enCurso ? ' (en curso)' : ''} · venta hasta el ${dmy(r.finVenta)}. Por depto y SKU, en unidades.`
        : 'Ingreso vs proyección, slow moving, quebrados, riesgo de quiebre y más vendidos del evento, por depto y SKU.'}>
      {r?.eventos?.length > 0 && <select value={clave || r.clave || ''} onChange={(e) => setClave(e.target.value)} aria-label="Evento">
        {r.eventos.map((e) => <option key={e.clave} value={e.clave}>{e.evento} · {dm(e.inicio)} al {dm(e.fin)}</option>)}</select>}
      {r && !r.sinDatos && <a className="btn" href={excel}>Descargar reporte (Excel)</a>}
      <Link className="ghost" to="/gerencial">Volver al dashboard</Link>
    </PageHead>
    {!r ? <Cargando error={d.error} /> : r.sinDatos ? <p className="empty">{r.motivo}</p> : <>
      {ST && <div className="ger-kpis" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', marginTop: 0 }}>
        {[
          ['Unidades proyectadas del evento', ST.fuente ? ST.uProy : null, ST.fuente ? `Pro_Evt · ${ST.fuente.archivo}` : ST.motivo,
            ST.fuente ? `Deptos OSR ${N(ST.uProyOsr)} u. (${N(ST.deptos)} deptos) · otros CD ${N(ST.uProyOtros)} u. (${N(ST.deptosOtros)} deptos) · meta OSR ${N(ST.proy)} u. (${pct1(ST.fuente.pct)} de deptos OSR)` : '', '--teal', ['/gestion/osr', 'Ver en Reabasto por proyección']],
          ['Stock inicial en el OSR', ST.iniTotal, B ? baseTxt(B.inicio) : '', `${N(ST.skuIni)} SKU en el OSR · de los deptos OSR de la proyección ${N(ST.ini)} u. (cubre el ${pct1(ST.cobIni)} de la meta)`, '--blue', ['/gestion/osr-historia', 'Ver en Evolución OSR']],
          ['Stock actual en el OSR', ST.actTotal, B ? baseTxt(B.actual) : '', `${N(ST.skuAct)} SKU en el OSR · de los deptos OSR de la proyección ${N(ST.act)} u. (cubre el ${pct1(ST.cobAct)} de la meta)`, '--violet', ['/gestion/osr-historia', 'Ver en Evolución OSR']],
        ].map(([t, v, l1, l2, c, [to, txt]]) => (
          <div key={t} className="ger-kpi" style={{ borderTopColor: css(c) }}>
            <span className="ger-kpi-h"><span>{t}</span></span>
            <span className="ger-kpi-v" style={{ fontSize: 30 }}>{v === null ? '—' : <>{N(v)} <small>u.</small></>}</span>
            <span className="ger-kpi-s">{l1}</span>
            <span className="ger-kpi-s" style={{ marginTop: 'auto' }}>{l2}</span>
            <Link className="ger-kpi-l" to={to}>{txt}</Link>
          </div>))}
      </div>}
      <p className="hint" style={{ margin: '6px 0 0' }}>Unidades proyectadas y meta OSR: las mismas de Abastecimiento OSR → Reabasto por proyección. Stock inicial y actual: el OSR completo, las mismas de Evolución OSR (última Base de cada día).
        {' '}<Link to="/cargas#carga-inicio">Cargar una Base (en Datos)</Link></p>
      <div className="ger-kpis" role="tablist" aria-label="Secciones del reporte" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
        {r.secciones.map((x) => {
          const [u, etq, txt] = TARJ[x.k](x);
          return (
            <button key={x.k} type="button" role="tab" aria-selected={sec === x.k} className="ger-kpi rep-tarj" onClick={() => setSec(x.k)}
              style={{ borderTopColor: css(COLOR[x.k]), outline: sec === x.k ? `2px solid ${css(COLOR[x.k])}` : 'none', outlineOffset: -1, textAlign: 'left', cursor: 'pointer', font: 'inherit', color: 'inherit' }}>
              <span className="ger-kpi-h"><span>{x.corto}</span></span>
              <span className="ger-kpi-v" style={{ fontSize: 30 }}>{N(u)}</span>
              <span className="ger-kpi-s">{etq}</span>
              <span className="ger-kpi-s" style={{ marginTop: 'auto' }}>{txt}</span>
            </button>);
        })}
      </div>
      {s && <section style={{ marginTop: 16 }} aria-label={s.titulo}>
        <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}><i aria-hidden="true" style={{ width: 10, height: 10, borderRadius: 3, background: css(COLOR[s.k]), display: 'inline-block' }} />{s.titulo}</h3>
        <Seccion s={s} osr={r.osr} ini={ini} act={act} />
      </section>}
      <div className="grid" style={{ marginTop: 12 }}>
        <Card className="s12" title="Resumen por departamento (unidades)" hint="La cifra principal de cada sección por depto: lo mismo que la hoja «Resumen» del Excel.">
          <TablaOrden filas={r.matriz} clave={(x) => x.depto} inicial={['proy', -1]} max={15} cols={[['depto', 'Departamento'], ['proy', 'Stock proyección', 1, n0], ['uIni', ini, 1, N], ['uAct', act, 1, N],
            ['ingresadas', 'Ingresado', 1, N], ['ventaOsr', `Vendido ${r.osr}`, 1, N], ['slow', 'Slow moving', 1, n0], ['quiebre', 'Quebrado → otro CD', 1, n0], ['riesgo', 'Riesgo de quiebre', 1, n0]]} />
        </Card>
      </div>
      {!r.proyeccion && <p className="hint">Riesgo de quiebre: sin proyección para este evento (ya terminó o aún no tiene un día completo de venta).</p>}
    </>}
  </>);
}
