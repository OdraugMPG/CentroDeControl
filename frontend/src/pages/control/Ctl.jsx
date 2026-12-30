// Operación · CTL: CTL pendientes de todas las bodegas (tabla 100.dbo.CTL_PENDIENTES_TODES) y la situación de cada ASN en Active
// (almacenado, por almacenar o sin recepción), para cerrar los CTL que siguen abiertos aunque la mercadería ya se recibió.
import { useState } from 'react';
import { useCarga } from '../../lib/contexto.jsx';
import { api } from '../../lib/api.js';
import { Kpis, Card, Cargando, Segmentador } from '../../components/ui.jsx';
import { TablaOrden } from './Recepcion.jsx';
import { N, hhmm } from '../../lib/fmt.js';
import { useRecordado } from '../../lib/recordar.js';

const fh = (s) => (s ? `${s.slice(8, 10)}-${s.slice(5, 7)} ${s.slice(11, 16)}` : '—');
const horasTxt = (h) => (h === null || h === undefined ? '—' : h < 1 ? `${Math.round(h * 60)} min` : h < 48 ? `${Math.round(h)} h` : `${(h / 24).toFixed(1).replace('.', ',')} días`);
const PILL = { almacenado: 'ok', parcial: 'mid', por_almacenar: '', sin_recepcion: 'bad' };
const SIN = '(sin dato)';

// totales de los ASN filtrados (los del servidor son de toda la tabla)
function totales(filas, situaciones) {
  return {
    asn: filas.length, ctl: new Set(filas.map((x) => x.ctl)).size, u: filas.reduce((s, x) => s + x.u, 0),
    horasMax: filas.length ? Math.max(...filas.map((x) => x.horas || 0)) : null,
    sit: Object.fromEntries(situaciones.map(({ k }) => { const l = filas.filter((x) => x.sit === k); return [k, { asn: l.length, u: l.reduce((s, x) => s + x.u, 0) }]; })),
  };
}
// resumen por local o bodega de los ASN filtrados
function agrupar(filas, k) {
  const m = new Map();
  for (const x of filas) {
    const v = x[k] || SIN;
    const o = m.get(v) || m.set(v, { k: v, asn: 0, u: 0, ctl: new Set(), horasMax: 0 }).get(v);
    o.asn++; o.u += x.u; o.ctl.add(x.ctl); o.horasMax = Math.max(o.horasMax, x.horas || 0);
  }
  return [...m.values()].map((o) => ({ ...o, ctl: o.ctl.size }));
}

// Por almacenar = unidades del CTL / ASN − almacenado; debajo, cuánto está en la foto de pendientes y cuánto no aparece en Active
function PorAlmacenar({ x }) {
  if (!x.faltaU) return '0';
  const det = [x.enPendU ? `${N(x.enPendU)} en pendientes${x.penZonas ? ` (${x.penZonas})` : ''}` : '', x.sinRastroU ? `${N(x.sinRastroU)} sin rastro en Active` : ''].filter(Boolean);
  return <span className="ctl-falta" title={x.sinRastroU ? 'Sin rastro en Active: no está almacenado con este ASN ni en la foto de pendientes. Puede no haberse recibido, haberse almacenado sin el ASN o estar en merma / extracción.' : ''}>
    <b>{N(x.faltaU)}</b><small>{det.join(' · ')}</small></span>;
}

export default function Ctl() {
  const [fresco, setFresco] = useState(0);
  const d = useCarga(() => api.get(`/ctl${fresco ? '?fresco=1' : ''}`), [fresco]);
  const [sits, setSits] = useRecordado('ctl:situacion', () => new Set());
  const [ctlSel, setCtlSel] = useRecordado('ctl:ctl', null);
  const [fBod, setFBod] = useRecordado('ctl:bodega', () => new Set());
  const [fTipo, setFTipo] = useRecordado('ctl:tipo', () => new Set());
  const r = d.data;
  // sin título: el botón Actualizar va al final de la línea de filtros (la hora de lectura queda al pasar el mouse)
  const actualizar = (
    <button type="button" className="btn" style={{ marginLeft: 'auto' }} disabled={d.cargando} title={r ? `Leída a las ${hhmm(r.leido)}` : ''}
      onClick={() => setFresco((n) => n + 1)}>{d.cargando ? 'Actualizando…' : 'Actualizar'}</button>
  );
  if (!r) return <><div className="filters">{actualizar}</div><Cargando error={d.error} /></>;
  const nom = Object.fromEntries(r.situaciones.map((s) => [s.k, s]));
  const alt = (k) => { const s = new Set(sits); s.has(k) ? s.delete(k) : s.add(k); setSits(s); };
  // filtros Bodega y Tipo: se aplican a todo (indicadores, situaciones y tablas)
  const pasa = (x) => (!fBod.size || fBod.has(x.bodega || SIN)) && (!fTipo.size || fTipo.has(x.tipo || SIN));
  const base = r.filas.filter(pasa);
  const t = totales(base, r.situaciones);
  const filas = base.filter((x) => (!sits.size || sits.has(x.sit)) && (!ctlSel || x.ctl === ctlSel));
  const ctls = r.porCtl.filter((c) => pasa(c) && (!sits.size || Object.keys(c.sit).some((k) => sits.has(k))));
  const ops = (k) => [...new Set(r.filas.map((x) => x[k] || SIN))].sort((a, b) => a.localeCompare(b, 'es', { numeric: true }));
  const conDatos = (k, otro) => new Set(r.filas.filter((x) => otro(x)).map((x) => x[k] || SIN));
  const nFil = fBod.size + fTipo.size + sits.size + (ctlSel ? 1 : 0);
  const situ = (o) => <span className="ctl-sits">{r.situaciones.filter((s) => o[s.k]).map((s) => <span key={s.k} className={`pill ${PILL[s.k]}`} title={s.a}>{s.n}{o[s.k] > 1 ? ` (${o[s.k]})` : ''}</span>)}</span>;
  return (
    <>
      <div className="filters" aria-label="Filtros de CTL">
        <Segmentador label="Bodega" valores={ops('bodega')} sel={fBod} onChange={(s) => { setFBod(s); setCtlSel(null); }}
          conDatos={conDatos('bodega', (x) => !fTipo.size || fTipo.has(x.tipo || SIN))} />
        <Segmentador label="Tipo" valores={ops('tipo')} sel={fTipo} onChange={(s) => { setFTipo(s); setCtlSel(null); }}
          conDatos={conDatos('tipo', (x) => !fBod.size || fBod.has(x.bodega || SIN))} />
        {r.situaciones.map((s) => <button key={s.k} type="button" className="chip" aria-pressed={sits.has(s.k)} title={s.a} onClick={() => alt(s.k)}>{s.n}<small>{N(t.sit[s.k].asn)} ASN · {N(t.sit[s.k].u)} u.</small></button>)}
        {nFil > 0 && <button type="button" className="ghost" onClick={() => { setFBod(new Set()); setFTipo(new Set()); setSits(new Set()); setCtlSel(null); }}>Limpiar filtros ({nFil})</button>}
        {actualizar}
      </div>
      <Kpis items={[
        ['CTL abiertos', <>{N(t.ctl)} <small>{N(t.asn)} ASN</small></>],
        ['Unidades', N(t.u)],
        ['Más antiguo', horasTxt(t.horasMax), t.horasMax > 72 ? 'warn' : ''],
        ['Ya almacenados en Active', <>{N(t.sit.almacenado.asn + t.sit.parcial.asn)} <small>ASN · {N(t.sit.almacenado.u + t.sit.parcial.u)} u.</small></>, t.sit.almacenado.asn ? 'warn' : ''],
        ['Recibidos, por almacenar', <>{N(t.sit.por_almacenar.asn)} <small>ASN · {N(t.sit.por_almacenar.u)} u.</small></>],
        ['Sin recepción registrada', <>{N(t.sit.sin_recepcion.asn)} <small>ASN · {N(t.sit.sin_recepcion.u)} u.</small></>]]} />
      <Card title={`Por CTL (${N(ctls.length)})`} hint="Cada CTL agrupa uno o más ASN. «Almacenado» viene de Active (almacenado SQL), por ASN. «Por almacenar» es lo que falta (unidades − almacenado): debajo, cuánto está en la foto de pendientes y cuánto no aparece en Active. Clic en un CTL para ver sus ASN.">
        <TablaOrden filas={ctls} inicial={['horas', -1]} max={20} clave={(c) => c.ctl} alClic={(c) => setCtlSel(ctlSel === c.ctl ? null : c.ctl)} cols={[
          ['ctl', 'CTL', false, (v) => (ctlSel === v ? <b>▸ {v}</b> : v)], ['tipo', 'Tipo'], ['bodega', 'Bodega'], ['locales', 'Local origen'], ['asn', 'ASN', true, N], ['u', 'Unidades', true, N],
          ['almU', 'Almacenado', true, (v, c) => (v ? <b className={v >= c.u ? 'ok' : ''}>{N(v)}</b> : '0')], ['faltaU', 'Por almacenar', true, (v, c) => <PorAlmacenar x={c} />],
          ['fecha', 'Fecha CTL', false, fh], ['horas', 'Antigüedad', true, (v) => <span className={v > 72 ? 'warn' : ''}>{horasTxt(v)}</span>],
          ['usuarios', 'Usuario'], ['sit', 'Situación en Active', false, (v) => situ(v)]]} />
      </Card>
      <Card title={`Detalle por ASN (${N(filas.length)})${ctlSel ? ` · CTL ${ctlSel}` : ''}`} actions={ctlSel && <button type="button" className="ghost" onClick={() => setCtlSel(null)}>Ver todos los CTL</button>}>
        <TablaOrden filas={filas} inicial={['horas', -1]} max={30} clave={(x) => x.asn + x.ctl} cols={[
          ['asn', 'ASN'], ['ctl', 'CTL'], ['solicitud', 'Solicitud'], ['tipo', 'Tipo'], ['bodega', 'Bodega'], ['localOrigen', 'Local origen'], ['u', 'Unidades', true, N],
          ['almU', 'Almacenado', true, (v, x) => (v ? <span title={`${N(x.almLpn)} LPN, último ${x.almUlt || '—'}`}>{N(v)}</span> : '0')],
          ['faltaU', 'Por almacenar', true, (v, x) => <PorAlmacenar x={x} />],
          ['fecha', 'Fecha CTL', false, fh], ['horas', 'Antigüedad', true, (v) => <span className={v > 72 ? 'warn' : ''}>{horasTxt(v)}</span>], ['usuario', 'Usuario'],
          ['sit', 'Situación', false, (v) => <span className={`pill ${PILL[v]}`} title={nom[v]?.a}>{nom[v]?.n}</span>]]} />
      </Card>
      <div className="grid">
        <Card className="s6" title="Por local de procedencia">
          <TablaOrden filas={agrupar(base, 'localOrigen')} inicial={['u', -1]} max={10} clave={(x) => x.k} cols={[['k', 'Local'], ['ctl', 'CTL', true, N], ['asn', 'ASN', true, N], ['u', 'Unidades', true, N], ['horasMax', 'Más antiguo', true, horasTxt]]} />
        </Card>
        <Card className="s6" title="Por bodega">
          <TablaOrden filas={agrupar(base, 'bodega')} inicial={['u', -1]} max={10} clave={(x) => x.k} cols={[['k', 'Bodega'], ['ctl', 'CTL', true, N], ['asn', 'ASN', true, N], ['u', 'Unidades', true, N], ['horasMax', 'Más antiguo', true, horasTxt]]} />
        </Card>
      </div>
    </>
  );
}
