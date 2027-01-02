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

// CD al que corresponde lo pendiente: donde el SKU ya tiene stock; si es SKU nuevo, el CD asignado a su depto
const FUENTE_CD = { stock: 'el SKU ya tiene stock en ese CD', depto: 'SKU nuevo: CD asignado a su depto', active: 'CD informado por Active', sin: 'sin stock ni depto con CD' };
function CdPend({ l, sinRastro }) {
  if (!l.length && !sinRastro) return <span className="muted">—</span>;
  return <span style={{ display: 'inline-flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
    {l.map((c) => <span key={c.cd} className={`pill ${c.cd === 'Sin CD' ? 'bad' : ''}`}
      title={Object.entries(c.fuentes || {}).map(([f, u]) => `${N(u)} u.: ${FUENTE_CD[f] || f}`).join(String.fromCharCode(10))}>
      {c.cd} {N(c.u)}{c.fuentes?.depto ? <small style={{ fontWeight: 400 }}> · {N(c.fuentes.depto)} nuevos</small> : null}</span>)}
    {sinRastro > 0 && <small className="muted" title="No está en la foto de pendientes: sin SKU para saber su CD">{N(sinRastro)} sin rastro</small>}
  </span>;
}
// por almacenar por CD de los ASN filtrados (lo sin rastro en Active no tiene SKU: queda aparte)
function porCdDestino(filas) {
  const m = new Map();
  const add = (k, u, x) => { const o = m.get(k) || m.set(k, { k, u: 0, asn: new Set(), ctl: new Set(), horasMax: 0 }).get(k); o.u += u; o.asn.add(x.asn); o.ctl.add(x.ctl); o.horasMax = Math.max(o.horasMax, x.horas || 0); };
  for (const x of filas) { for (const c of x.pendCd || []) add(c.cd, c.u, x); if (x.sinRastroU) add('Sin rastro en Active', x.sinRastroU, x); }
  return [...m.values()].map((o) => ({ ...o, asn: o.asn.size, ctl: o.ctl.size }));
}

export default function Ctl() {
  const [fresco, setFresco] = useState(0);
  const d = useCarga(() => api.get(`/ctl${fresco ? '?fresco=1' : ''}`), [fresco]);
  const [sits, setSits] = useRecordado('ctl:situacion', () => new Set());
  const [ctlSel, setCtlSel] = useRecordado('ctl:ctl', null);
  const [fBod, setFBod] = useRecordado('ctl:bodega', () => new Set());
  const [fTipo, setFTipo] = useRecordado('ctl:tipo', () => new Set());
  const [fCd, setFCd] = useRecordado('ctl:cd', () => new Set());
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
  const pasaCd = (x) => !fCd.size || (x.pendCd || []).some((c) => fCd.has(c.cd));
  const pasa = (x) => (!fBod.size || fBod.has(x.bodega || SIN)) && (!fTipo.size || fTipo.has(x.tipo || SIN)) && pasaCd(x);
  const cdsOps = [...new Set(r.filas.flatMap((x) => (x.pendCd || []).map((c) => c.cd)))].sort((a, b) => a.localeCompare(b, 'es', { numeric: true }));
  const base = r.filas.filter(pasa);
  const t = totales(base, r.situaciones);
  const filas = base.filter((x) => (!sits.size || sits.has(x.sit)) && (!ctlSel || x.ctl === ctlSel));
  const ctls = r.porCtl.filter((c) => pasa(c) && (!sits.size || Object.keys(c.sit).some((k) => sits.has(k))));
  const ops = (k) => [...new Set(r.filas.map((x) => x[k] || SIN))].sort((a, b) => a.localeCompare(b, 'es', { numeric: true }));
  const conDatos = (k, otro) => new Set(r.filas.filter((x) => otro(x)).map((x) => x[k] || SIN));
  const nFil = fBod.size + fTipo.size + fCd.size + sits.size + (ctlSel ? 1 : 0);
  const situ = (o) => <span className="ctl-sits">{r.situaciones.filter((s) => o[s.k]).map((s) => <span key={s.k} className={`pill ${PILL[s.k]}`} title={s.a}>{s.n}{o[s.k] > 1 ? ` (${o[s.k]})` : ''}</span>)}</span>;
  return (
    <>
      <div className="filters" aria-label="Filtros de CTL">
        <Segmentador label="Bodega" valores={ops('bodega')} sel={fBod} onChange={(s) => { setFBod(s); setCtlSel(null); }}
          conDatos={conDatos('bodega', (x) => !fTipo.size || fTipo.has(x.tipo || SIN))} />
        <Segmentador label="Tipo" valores={ops('tipo')} sel={fTipo} onChange={(s) => { setFTipo(s); setCtlSel(null); }}
          conDatos={conDatos('tipo', (x) => !fBod.size || fBod.has(x.bodega || SIN))} />
        {cdsOps.length > 0 && <Segmentador label="CD destino" valores={cdsOps} sel={fCd} onChange={(s) => { setFCd(s); setCtlSel(null); }}
          conDatos={new Set(cdsOps)} />}
        {r.situaciones.map((s) => <button key={s.k} type="button" className="chip" aria-pressed={sits.has(s.k)} title={s.a} onClick={() => alt(s.k)}>{s.n}<small>{N(t.sit[s.k].asn)} ASN · {N(t.sit[s.k].u)} u.</small></button>)}
        {nFil > 0 && <button type="button" className="ghost" onClick={() => { setFBod(new Set()); setFTipo(new Set()); setFCd(new Set()); setSits(new Set()); setCtlSel(null); }}>Limpiar filtros ({nFil})</button>}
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
          ['pendCd', 'CD destino', false, (v, c) => <CdPend l={v || []} sinRastro={c.sinRastroU} />],
          ['fecha', 'Fecha CTL', false, fh], ['horas', 'Antigüedad', true, (v) => <span className={v > 72 ? 'warn' : ''}>{horasTxt(v)}</span>],
          ['usuarios', 'Usuario'], ['sit', 'Situación en Active', false, (v) => situ(v)]]} />
      </Card>
      <Card title={`Detalle por ASN (${N(filas.length)})${ctlSel ? ` · CTL ${ctlSel}` : ''}`} actions={ctlSel && <button type="button" className="ghost" onClick={() => setCtlSel(null)}>Ver todos los CTL</button>}>
        <TablaOrden filas={filas} inicial={['horas', -1]} max={30} clave={(x) => x.asn + x.ctl} cols={[
          ['asn', 'ASN'], ['ctl', 'CTL'], ['solicitud', 'Solicitud'], ['tipo', 'Tipo'], ['bodega', 'Bodega'], ['localOrigen', 'Local origen'], ['u', 'Unidades', true, N],
          ['almU', 'Almacenado', true, (v, x) => (v ? <span title={`${N(x.almLpn)} LPN, último ${x.almUlt || '—'}`}>{N(v)}</span> : '0')],
          ['faltaU', 'Por almacenar', true, (v, x) => <PorAlmacenar x={x} />],
          ['pendCd', 'CD destino', false, (v, x) => <CdPend l={v || []} sinRastro={x.sinRastroU} />],
          ['fecha', 'Fecha CTL', false, fh], ['horas', 'Antigüedad', true, (v) => <span className={v > 72 ? 'warn' : ''}>{horasTxt(v)}</span>], ['usuario', 'Usuario'],
          ['sit', 'Situación', false, (v) => <span className={`pill ${PILL[v]}`} title={nom[v]?.a}>{nom[v]?.n}</span>]]} />
      </Card>
      <p className="hint" style={{ margin: '-6px 0 10px' }}>CD destino: se almacena donde el SKU ya tiene stock (el CD con más unidades del SKU en la Base de stock vigente); si es un <b>SKU nuevo</b>, en el CD asignado a su depto (el CD con más unidades del depto, sin contar el OSR). Pasa el mouse por cada CD para ver cuántas unidades van por cada criterio. Lo «sin rastro» no está en la foto de pendientes y no se sabe qué SKU es, así que no tiene CD.</p>
      <div className="grid">
        <Card className="s12" title="Por almacenar por CD destino" hint="Unidades en la foto de pendientes de los ASN filtrados, por el CD al que corresponden.">
          <TablaOrden filas={porCdDestino(base)} inicial={['u', -1]} max={12} clave={(x) => x.k} cols={[['k', 'CD destino', false, (v) => (v === 'Sin rastro en Active' ? <span className="muted">{v}</span> : <b>{v}</b>)],
            ['ctl', 'CTL', true, N], ['asn', 'ASN', true, N], ['u', 'Unidades por almacenar', true, N], ['horasMax', 'Más antiguo', true, horasTxt]]} />
        </Card>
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
