// Por almacenar · Control y alertas (vista para jefatura y directorio): ¿lo recibido se almacenó completo y a tiempo?
// Nivel 1: semáforo y KPI del período, qué pasó con lo recibido cada día y la foto actual (flujo, atraso, detenido).
// Nivel 2: alertas accionables (pendiente fuera de plazo, sin almacenamiento final, con menos unidades, sin rastro) y atraso por responsable.
// Nivel 3: cierre por ASN con el detalle de sus iLPN y su recorrido en Active.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useCarga } from '../../lib/contexto.jsx';
import { api, API_URL } from '../../lib/api.js';
import { Kpis, Card, Cargando, Segmentador } from '../../components/ui.jsx';
import Grafico from '../../components/Grafico.jsx';
import { TablaOrden, Barra } from './Recepcion.jsx';
import { GruposFiltro, useSeleccionFija } from '../../components/GruposFiltro.jsx';
import { N, css, dmy } from '../../lib/fmt.js';
import { useRecordado } from '../../lib/recordar.js';

const pc = (v) => (v === null || v === undefined ? '—' : `${(v * 100).toFixed(1).replace('.', ',')} %`);
const $ = (v) => `$${N(v)}`;
const $M = (v) => (v >= 1e6 ? `$${N(v / 1e6)} M` : $(v));
const horasTxt = (h) => (h === null || h === undefined ? '—' : h < 1 ? `${Math.round(h * 60)} min` : h < 48 ? `${N(h)} h` : `${(h / 24).toFixed(1).replace('.', ',')} días`);
const fh = (s) => (s ? `${s.slice(8, 10)}-${s.slice(5, 7)} ${s.slice(11, 16)}` : '—');
// celda de texto largo: baja de línea en vez de ensanchar la tabla
const W = (v) => (v ? <span style={{ whiteSpace: 'normal', display: 'inline-block', minWidth: 120 }}>{v}</span> : '—');
// orden de las opciones de los filtros: numérico, por mes o alfabético (igual que Análisis detallado)
const MESES = ['ENERO', 'FEBRERO', 'MARZO', 'ABRIL', 'MAYO', 'JUNIO', 'JULIO', 'AGOSTO', 'SEPTIEMBRE', 'OCTUBRE', 'NOVIEMBRE', 'DICIEMBRE'];
const ordenar = (vals) => {
  const n = (v) => (/^\d+(\.\d+)?$/.test(v) ? Number(v) : MESES.indexOf(String(v).toUpperCase()) >= 0 ? MESES.indexOf(String(v).toUpperCase()) + 1 : null);
  return vals.every((v) => n(v) !== null) ? vals.slice().sort((a, b) => n(a) - n(b)) : vals.slice().sort((a, b) => a.localeCompare(b));
};
const hoy = () => new Date().toLocaleDateString('sv-SE');
const menos = (f, n) => { const d = new Date(`${f}T12:00:00`); d.setDate(d.getDate() - n); return d.toLocaleDateString('sv-SE'); };

// series del gráfico diario: estados agrupados, con su color
const SERIES = [
  ['Almacenado en plazo', ['alm_ok'], '--green'],
  ['Almacenado fuera de plazo', ['alm_tarde'], '--yellow'],
  ['Pendiente en plazo o por confirmar', ['pend_ok', 'confirmar'], '--blue'],
  ['Pendiente fuera de plazo', ['pend_venc'], '--red'],
  ['Con diferencia (sin final, faltantes, sin rastro)', ['sin_final', 'diferencia', 'sin_rastro'], '--violet'],
  ['Salida directa', ['salida'], '--slate'],
];
const NIVEL = { ok: ['ok', '●', 'En control'], mid: ['mid', '▲', 'Requiere atención'], bad: ['bad', '■', 'Fuera de control'] };
const Grav = ({ g }) => (g === 'critica' ? <span className="pill bad">■ Crítica</span> : g === 'seria' ? <span className="pill mid">▲ Seria</span> : null);
const PILL_ASN = { cerrado: 'ok', abierto: '', vencido: 'mid', diferencia: 'bad' };

export default function ControlAlmacenamiento({ pestañas, accion }) {
  const [rango, setRango] = useRecordado('porAlmacenar:control:rango', () => ({ desde: menos(hoy(), 13), hasta: hoy() }));
  // filtros iguales a Análisis detallado (selección múltiple)
  // el filtro Responsable se recuerda al recargar (y tiene grupos guardados, compartidos con Análisis detallado)
  const [resp, setResp] = useSeleccionFija('porAlmacenar:responsable');
  const [otros, setOtros] = useRecordado('porAlmacenar:control:filtros', {});
  const filtros = { ...otros, responsable: resp };
  const setFiltros = ({ responsable, ...o }) => { setOtros(o); setResp(responsable || new Set()); };
  const fSel = Object.fromEntries(Object.entries(filtros).filter(([, s]) => s.size).map(([kk, s]) => [kk, [...s]]));
  const fj = JSON.stringify(fSel);
  const qs = new URLSearchParams({ ...rango, ...(fj !== '{}' ? { f: fj } : {}) }).toString();
  // filtros de las tarjetas Alertas y Cierre por ASN: viven aquí para que el Excel salga con lo mismo que se ve
  const [tipos, setTipos] = useRecordado('porAlmacenar:control:alertas:tipo', () => new Set());
  const [respAl, setRespAl] = useRecordado('porAlmacenar:control:alertas:resp', () => new Set());
  const [zonaAl, setZonaAl] = useRecordado('porAlmacenar:control:alertas:zona', () => new Set());
  const [est, setEst] = useRecordado('porAlmacenar:control:asn:estado', () => new Set(['diferencia', 'vencido']));
  const tarjetas = { alTipo: tipos, alResp: respAl, alZona: zonaAl, asnEst: est };
  const qsExcel = new URLSearchParams([...new URLSearchParams(qs), ...Object.entries(tarjetas).filter(([, s]) => s.size).map(([k, s]) => [k, [...s].join('|')])]).toString();
  const d = useCarga(() => api.get(`/almacenamiento/control?${qs}`), [qs]);
  const [sel, setSel] = useState(null);
  const [buscar, setBuscar] = useState('');
  // total por almacenar con o sin la zona 0INA (queda recordado en este equipo)
  const [con0ina, setCon0ina] = useState(() => { try { return localStorage.getItem('porAlmacenar:con0INA') !== 'no'; } catch { return true; } });
  const elegir0ina = (v) => { setCon0ina(v); try { localStorage.setItem('porAlmacenar:con0INA', v ? 'si' : 'no'); } catch { /* sin almacenamiento */ } };
  const ficha = useRef(null);
  const ver = (k) => { setSel(k); setBuscar(k); };
  useEffect(() => { if (sel) ficha.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, [sel]);
  const r = d.data;
  // barra superior: pestañas a la izquierda; Actualizar y Exportar a la derecha
  const head = () => (
    <div className="ctl-top">
      {pestañas || <span />}
      <div className="row" style={{ gap: 8, alignItems: 'center' }}>
        {accion}
        {r?.cargado && <a className="ghost ctl-btn" href={`${API_URL}/almacenamiento/control/excel?${qsExcel}`} title="Alertas, cierre por ASN, iLPN recibidos, atraso por responsable y stock detenido">⭳ Exportar a Excel</a>}
      </div>
    </div>
  );
  const rapido = [[6, '7 días'], [13, '14 días'], [29, '30 días']];
  if (!r) return <>{head()}<Cargando error={d.error} /></>;
  if (!r.cargado) return <>{head()}<p className="empty">Aún no hay una foto de lo pendiente por almacenar.</p></>;

  const k = r.kpi, f = r.foto.clases, totF = f.flujo.u + f.atraso.u + f.detenido.u + f.acta.u + f.liquidacion.u;
  const cerr = { u: f.acta.u + f.liquidacion.u, costo: f.acta.costo + f.liquidacion.costo };
  const zPA = (r.zonasPorAlmacenar || []).filter((z) => con0ina || z !== '0INA');
  const pa = zPA.reduce((o, z) => { const x = r.porAlmacenar?.[z] || {}; return { u: o.u + (x.u || 0), ilpn: o.ilpn + (x.ilpn || 0), costo: o.costo + (x.costo || 0) }; }, { u: 0, ilpn: 0, costo: 0 });
  const nv = NIVEL[k.nivel] || ['', '—', 'Sin datos'];
  const nombreTipo = (t) => r.tipos[t]?.nombre || t;
  return (
    <>
      {head()}
      <div className="card ctl-barra" aria-label="Período de recepción">
        <div className="ctl-fechas">
          <label className="field" style={{ width: 'auto' }}><span>Recibido desde</span>
            <input type="date" value={rango.desde} max={rango.hasta} onChange={(e) => e.target.value && setRango({ ...rango, desde: e.target.value })} /></label>
          <label className="field" style={{ width: 'auto' }}><span>Hasta</span>
            <input type="date" value={rango.hasta} min={rango.desde} onChange={(e) => e.target.value && setRango({ ...rango, hasta: e.target.value })} /></label>
          <div className="field" style={{ width: 'auto' }}><span>Período</span>
            <div className="seg" role="group" aria-label="Período rápido">
              {rapido.map(([n, l]) => <button key={n} type="button" aria-pressed={rango.hasta === hoy() && rango.desde === menos(hoy(), n)}
                onClick={() => setRango({ desde: menos(hoy(), n), hasta: hoy() })}>{l}</button>)}
            </div></div>
        </div>
        <form className="field ctl-buscar" style={{ width: 'auto' }} onSubmit={(e) => { e.preventDefault(); setSel(buscar.trim().toUpperCase() || null); }}>
          <span>Historia de un ASN, iLPN o pallet</span>
          <div className="row" style={{ gap: 6 }}>
            <input type="text" value={buscar} onChange={(e) => setBuscar(e.target.value)} placeholder="ASN, iLPN o PINT" aria-label="ASN, iLPN o PINT" />
            <button type="submit" className="btn">Buscar</button>
          </div>
        </form>
        <dl className="ctl-plazos">
          <dt>Plazo para almacenar</dt>
          <dd>{Object.values(r.tipos).map((t) => <span key={t.nombre}>{t.nombre} <b>{t.plazo} h</b></span>)}</dd>
          <dt>Meta</dt><dd><span><b>{pc(r.meta.verde)}</b> almacenado en plazo</span></dd>
        </dl>
        <div className="ctl-filtros filtros-compactos" aria-label="Filtros">
          {r.dims.map(([kk, l]) => {
            const ops = r.opciones[kk] || [];
            const seg = <Segmentador key={kk} label={l} valores={ordenar(ops.map((o) => o.v))} sel={filtros[kk] || new Set()}
              etiqueta={(v) => (v === r.vacio ? 'Sin dato' : v)} conDatos={new Set(ops.filter((o) => o.unidades > 0).map((o) => o.v))}
              onChange={(s) => setFiltros({ ...filtros, [kk]: s })} />;
            return kk === 'responsable' ? <span key={kk} className="row" style={{ gap: 6, alignItems: 'center' }}>{seg}<GruposFiltro clave="porAlmacenar:responsable" sel={resp} onChange={setResp} /></span> : seg;
          })}
          {Object.keys(fSel).length > 0 && <button type="button" className="ghost" onClick={() => setFiltros({})}>Limpiar filtros ({Object.keys(fSel).length})</button>}
          {Object.keys(fSel).some((kk) => !r.enRecibido.includes(kk)) && (
            <p className="hint" style={{ margin: 0, flexBasis: '100%' }}>Zona, Responsable, Año, Mes y Día filtran todo. Los demás filtros solo se aplican a lo pendiente
              (foto actual, fuera de plazo, stock detenido y sus alertas): lo ya almacenado no trae esos datos.</p>)}
        </div>
      </div>
      {sel && (
        <div ref={ficha} style={{ scrollMarginTop: 12 }}>
          <Card title={`Historia de ${sel}`} actions={<button type="button" className="ghost" onClick={() => { setSel(null); setBuscar(''); }}>Cerrar</button>}
            hint="Todo su recorrido en Active (SEG_ALM_ACTIVE), sin límite de período: recepción, paletizado, pick-drop, almacenamiento, divisiones, salidas, merma y dónde está según la foto de pendientes.">
            <Historia clave={sel} ir={ver} nombreTipo={nombreTipo} />
          </Card>
        </div>
      )}

      {/* Nivel 1: dirección */}
      <section className={`card ctl-sem ${nv[0]}`} aria-label="Estado general">
        <div className="ctl-sem-h"><span className={`pill ${nv[0]}`} style={{ fontSize: 15 }}>{nv[1]} {nv[2]}</span>
          <b>{pc(k.cumpl)}</b> <span className="muted">de lo recibido se almacenó dentro de plazo</span></div>
        <p style={{ margin: '6px 0 0' }}>
          Del {dmy(r.rango.desde)} al {dmy(r.rango.hasta)} se recibieron <b>{N(k.recibido.u)} u.</b> en {N(k.recibido.ilpn)} iLPN.
          {' '}Hoy hay <b>{N(f.atraso.u)} u. fuera de plazo</b> ({$M(f.atraso.costo)}) y <b>{N(k.conDif.ilpn)} iLPN con diferencia</b> ({N(k.conDif.u)} u.).
          {' '}{N(k.asnVencidos)} de {N(k.asns)} ASN siguen abiertos fuera de plazo o con diferencia.
          {' '}Se muestran aparte el stock detenido ({N(f.detenido.u)} u., {$M(f.detenido.costo)}) y las extracciones ya cerradas, pendientes de acta de cobro o en liquidación ({N(cerr.u)} u., {$M(cerr.costo)}).
        </p>
      </section>
      <Kpis items={[
        [<span className="pa-tit">Por almacenar
          <span className="seg-inv pa-0ina" role="group" aria-label="Incluir la zona 0INA">
            <button type="button" aria-pressed={con0ina} onClick={() => elegir0ina(true)}>con 0INA</button>
            <button type="button" aria-pressed={!con0ina} onClick={() => elegir0ina(false)}>sin 0INA</button>
          </span></span>,
          <span title={zPA.map((z) => `${z}: ${N(r.porAlmacenar?.[z]?.u || 0)} u. en ${N(r.porAlmacenar?.[z]?.ilpn || 0)} iLPN`).join('\n')}>{N(pa.u)} <small>{N(pa.ilpn)} iLPN · {$M(pa.costo)}</small>
            <small className="pa-zonas">{zPA.map((z) => `${z} ${N(r.porAlmacenar?.[z]?.u || 0)}`).join(' · ')}</small></span>],
        ['Almacenado en plazo', <>{pc(k.cumpl)} <small>{N(k.porE.alm_ok.u)} de {N(k.base.u)} u.</small></>, k.nivel === 'ok' ? 'ok' : 'warn'],
        ['Fuera de plazo hoy', <>{N(f.atraso.u)} <small>{N(f.atraso.ilpn)} iLPN · {$M(f.atraso.costo)}</small></>, f.atraso.u ? 'warn' : 'ok'],
        ['iLPN con diferencia', <>{N(k.conDif.ilpn)} <small>{N(k.conDif.u)} u.</small></>, k.conDif.ilpn ? 'warn' : 'ok'],
        ['ASN abiertos vencidos', <>{N(k.asnVencidos)} <small>de {N(k.asns)} ASN</small></>, k.asnVencidos ? 'warn' : 'ok'],
        ['Recepción → almacenado', <>{horasTxt(k.p50)} <small>mediana · 90 %: {horasTxt(k.p90)}</small></>],
        ['Stock detenido', <>{N(f.detenido.u)} <small>{$M(f.detenido.costo)}</small></>],
      ]} />
      <div className="grid">
        <Card className="s8" title="Qué pasó con lo recibido cada día" hint="Unidades recibidas cada día según su estado actual. El % de cada día se calcula sobre lo que ya debía estar almacenado.">
          <Grafico apilado alto={300} label="Unidades recibidas por día según su estado" datos={{
            labels: r.porDia.map((x) => dmy(x.dia).slice(0, 5)),
            datasets: SERIES.map(([l, ks, c]) => ({ label: l, data: r.porDia.map((x) => ks.reduce((s, kk) => s + (x[kk] || 0), 0)), backgroundColor: css(c), borderRadius: 2, borderColor: css('--panel'), borderWidth: 1 })),
          }} opciones={{ plugins: { tooltip: { callbacks: { footer: (it) => { const x = r.porDia[it[0].dataIndex]; return `Recibido ${N(x.u)} u. · en plazo ${pc(x.cumpl)}`; } } } } }} />
        </Card>
        <Card className="s4" title="Lo pendiente ahora" hint="Foto actual de lo pendiente por almacenar, separada según si es flujo normal, atraso o stock que no es flujo de recepción.">
          <ul className="ctl-pend">
            {[['flujo', 'Flujo en plazo', '--blue', 'Recibido hace poco, dentro de plazo.'], ['atraso', 'Fuera de plazo', '--red', 'Ya debió almacenarse: es lo que hay que mover.'],
              ['detenido', 'Stock detenido', '--slate', `Zonas ${r.zonasDetenido.join(', ')} y extracciones en otras zonas: se gestiona como inventario.`],
              ['acta', 'Cerrado · pendiente de acta de cobro', '--violet', `Extracciones en ${r.zonasActa.join(', ')}.`],
              ['liquidacion', 'Cerrado · liquidación', '--yellow', `Extracciones en ${r.zonaLiquidacion}.`]].map(([c, l, col, a]) => {
              const p = totF ? f[c].u / totF : 0;
              return (
                <li key={c}>
                  <div className="ctl-pend-h">
                    <b><span aria-hidden="true" className="ctl-dot" style={{ background: css(col) }} />{l}</b>
                    <span><b>{N(f[c].u)} u.</b> <span className="muted">· {pc(p)}</span></span>
                  </div>
                  <div className="ctl-pend-bar" aria-hidden="true"><span style={{ width: `${Math.min(100, p * 100)}%`, background: css(col) }} /></div>
                  <small className="muted">{N(f[c].ilpn)} iLPN · {$M(f[c].costo)} · {a}</small>
                </li>);
            })}
          </ul>
        </Card>
      </div>
      <div className="grid">
        <Card className="s12" title="Cumplimiento por tipo de recepción" hint="Tiempo de la recepción al almacenamiento final (mediana y el 90 % de los casos) frente al plazo de cada tipo.">
          <TablaOrden filas={r.porTipo} inicial={['u', -1]} clave={(x) => x.tipo} cols={[
            ['nombre', 'Tipo'], ['plazo', 'Plazo', true, (v) => `${v} h`], ['ilpn', 'iLPN recibidos', true, N], ['u', 'Unidades', true, N],
            ['cumpl', 'En plazo', true, (v) => <b className={v === null ? '' : v >= r.meta.verde ? 'ok' : v < r.meta.amarillo ? 'warn' : ''}>{pc(v)}</b>],
            ['p50', 'Mediana', true, horasTxt], ['p90', '90 % de los casos', true, (v, x) => <span className={v > x.plazo ? 'warn' : ''}>{horasTxt(v)}</span>],
            ['pend_venc', 'Pendientes vencidos', true, N], ['dif', 'Con diferencia', true, (v) => (v ? <b className="warn">{N(v)}</b> : '0')]]} />
        </Card>
      </div>

      {/* Nivel 2: jefatura */}
      <Alertas r={r} ver={ver} tipos={tipos} setTipos={setTipos} resp={respAl} setResp={setRespAl} zona={zonaAl} setZona={setZonaAl} />
      <div className="grid">
        <Card className="s6" title="Fuera de plazo por responsable" hint="Lo pendiente que ya pasó su plazo, por el responsable que indica la foto de pendientes.">
          <TablaOrden filas={r.foto.atrasoPorResp} inicial={['u', -1]} max={10} clave={(x) => x.k} cols={[
            ['k', 'Responsable', false, W], ['ilpn', 'iLPN', true, N], ['u', 'Unidades', true, N], ['costo', 'Costo', true, $M], ['horas_max', 'Más antiguo', true, horasTxt], ['zonas', 'Zonas', false, W]]} />
        </Card>
        <Card className="s6" title="Stock detenido por zona" hint="No es flujo de recepción: merma, perdidos, RCI, TRT, 0INA y extracciones que no están cerradas. Se gestiona como inventario.">
          <TablaOrden filas={r.foto.detenidoPorZona} inicial={['u', -1]} max={10} clave={(x) => x.k} cols={[
            ['k', 'Zona'], ['ilpn', 'iLPN', true, N], ['u', 'Unidades', true, N], ['costo', 'Costo', true, $M], ['mas30', 'Más de 30 días', true, N], ['horas_max', 'Más antiguo', true, horasTxt]]} />
        </Card>
      </div>
      <div className="grid">
        <Card className="s12" title="Extracciones cerradas: actas de cobro y liquidación" hint={`Stock de origen EXTRACCIÓN que ya no es pendiente operativo: en ${r.zonasActa.join(', ')} queda pendiente del acta de cobro; en ${r.zonaLiquidacion} va a liquidación.`}>
          {r.foto.cerradoPorZona.length ? <TablaOrden filas={r.foto.cerradoPorZona} inicial={['u', -1]} max={12} clave={(x) => x.k} cols={[
            ['k', 'Zona'], ['situacion', 'Situación', false, (v) => <span className={`pill ${v === 'Liquidación' ? 'mid' : ''}`}>{v}</span>], ['ilpn', 'iLPN', true, N], ['u', 'Unidades', true, N],
            ['costo', 'Costo', true, $M], ['mas30', 'Más de 30 días', true, N], ['horas_max', 'Más antiguo', true, horasTxt]]} /> : <p className="empty">No hay extracciones cerradas con estos filtros.</p>}
        </Card>
      </div>

      {/* Nivel 3: cierre por ASN e iLPN */}
      <Asns r={r} ver={ver} nombreTipo={nombreTipo} est={est} setEst={setEst} />
    </>
  );
}

function Alertas({ r, ver, tipos, setTipos, resp, setResp, zona, setZona }) {
  const base = r.alertas;
  const filas = useMemo(() => base.filter((a) => (!tipos.size || tipos.has(a.e)) && (!resp.size || resp.has(a.responsable || 'Sin dato')) && (!zona.size || zona.has(a.zona || 'Sin dato'))), [base, tipos, resp, zona]);
  const ops = (campo) => [...new Set(base.map((a) => a[campo] || 'Sin dato'))].sort();
  const alt = (kk) => { const s = new Set(tipos); s.has(kk) ? s.delete(kk) : s.add(kk); setTipos(s); };
  const desc = Object.fromEntries(r.estados.map((e) => [e.k, e]));
  return (
    <div className="grid">
      <Card className="s12" title={`Alertas (${N(r.totalAlertas)})`} hint="Críticas primero y luego las más antiguas. Clic en una fila para ver el iLPN y su recorrido.">
        <div className="chips" role="group" aria-label="Tipo de alerta" style={{ marginBottom: 8 }}>
          {r.alertasPorTipo.map((t) => (
            <button key={t.k} type="button" className="chip" aria-pressed={tipos.has(t.k)} onClick={() => alt(t.k)} title={desc[t.k]?.a}>
              {t.g === 'critica' ? '■' : '▲'} {t.n}<small>{N(t.ilpn)} iLPN · {N(t.u)} u.</small></button>))}
        </div>
        <div className="filters" style={{ marginTop: 0 }}>
          <Segmentador label="Responsable" valores={ops('responsable')} sel={resp} onChange={setResp} />
          <Segmentador label="Zona" valores={ops('zona')} sel={zona} onChange={setZona} />
          {(tipos.size || resp.size || zona.size) ? <button type="button" className="ghost" onClick={() => { setTipos(new Set()); setResp(new Set()); setZona(new Set()); }}>Limpiar</button> : null}
        </div>
        {filas.length ? <TablaOrden filas={filas} inicial={['horas', -1]} max={20} clave={(a) => a.k} alClic={(a) => ver(a.ilpn)} cols={[
          ['grav', 'Gravedad', false, (v) => <Grav g={v} />], ['e', 'Alerta', false, (v) => desc[v]?.n || v], ['ilpn', 'iLPN'], ['asn', 'ASN'],
          ['u', 'Unid.', true, N], ['desde', 'Recibido', false, fh], ['horas', 'Antigüedad', true, (v, a) => <span className={v > a.plazo * 2 ? 'warn' : ''}>{horasTxt(v)}</span>],
          ['zona', 'Zona'], ['responsable', 'Responsable', false, W], ['detalle', 'Detalle', false, W]]} />
          : <p className="empty">Sin alertas con estos filtros.</p>}
        {r.totalAlertas > base.length && <p className="hint">Se muestran las {N(base.length)} primeras; el Excel trae todas las que cumplen los filtros.</p>}
      </Card>
    </div>
  );
}

function Asns({ r, ver, nombreTipo, est, setEst }) {
  const filas = r.porAsn.filter((x) => !est.size || est.has(x.estado));
  const alt = (kk) => { const s = new Set(est); s.has(kk) ? s.delete(kk) : s.add(kk); setEst(s); };
  const nom = Object.fromEntries(r.estadosAsn.map((e) => [e.k, e]));
  return (
    <div className="grid">
      <Card className="s12" title={`Cierre por ASN (${N(r.porAsn.length)})`}
        hint={`ASN de lo recibido en el período, comparando lo recibido con lo almacenado. ${N(r.kpi.sinAsn.ilpn)} iLPN (${N(r.kpi.sinAsn.u)} u.) no tienen ASN en las fuentes (pendientes y almacenado). Clic en un ASN para ver sus iLPN.`}>
        <div className="chips" role="group" aria-label="Estado del ASN" style={{ marginBottom: 8 }}>
          {r.estadosAsn.map((e) => (
            <button key={e.k} type="button" className="chip" aria-pressed={est.has(e.k)} onClick={() => alt(e.k)} title={e.a}>{e.n}<small>{N(r.asnEst[e.k])}</small></button>))}
        </div>
        {filas.length ? <TablaOrden filas={filas} inicial={['horas', -1]} max={15} clave={(x) => x.asn} alClic={(x) => ver(x.asn)} cols={[
          ['estado', 'Estado', false, (v) => <span className={`pill ${PILL_ASN[v]}`}>{nom[v]?.n}</span>], ['asn', 'ASN'], ['tipo', 'Tipo', false, nombreTipo],
          ['ilpn', 'iLPN', true, N], ['u', 'Recibido', true, N], ['u_alm', 'Almacenado', true, N], ['u_pend', 'Pendiente', true, N],
          ['u_dif', 'Diferencia', true, (v) => (v ? <b className="warn">{N(v)}</b> : '0')], ['pct', '% almacenado', true, (v) => <Barra v={v || 0} color={v >= 1 ? '--green' : '--yellow'} />],
          ['primera', 'Primera recepción', false, fh], ['horas', 'Horas abierto', true, horasTxt]]} />
          : <p className="empty">Sin ASN con estos estados.</p>}
      </Card>
    </div>
  );
}

// Historia de un ASN, iLPN o pallet: resumen, sus iLPN (con origen, hijos y pallet) y la línea de tiempo con las esperas entre pasos
const ETAPA_COLOR = { 'Recepción': '--blue', 'Creación': '--blue', 'Extracción': '--slate', 'Paletizado': '--teal', 'Pick-drop': '--yellow', 'Movimiento': '--teal', 'Almacenado': '--green',
  'División': '--violet', 'Salida': '--slate', 'Merma': '--red', 'Pendiente': '--red', 'Conteo': '--muted', 'Ajuste': '--muted', 'Otro': '--muted' };
const esperaTxt = (h) => (h < 1 ? `${Math.max(1, Math.round(h * 60))} min` : h < 48 ? `${(Math.round(h * 10) / 10).toString().replace('.', ',')} h` : `${(h / 24).toFixed(1).replace('.', ',')} días`);
const hMs = (s) => new Date(String(s).replace(' ', 'T')).getTime();

function Historia({ clave, ir, nombreTipo }) {
  const d = useCarga(() => api.get(`/almacenamiento/control/historia?q=${encodeURIComponent(clave)}`), [clave]);
  const [solo, setSolo] = useState(null);
  const [todos, setTodos] = useState(false);
  useEffect(() => { setSolo(null); setTodos(false); }, [clave]);
  const x = d.data;
  if (!x) return <Cargando error={d.error} />;
  if (x.demasiados) return <p className="empty">«{clave}» agrupa {N(x.demasiados)} iLPN; busca un iLPN puntual.</p>;
  if (!x.eventos.length && !x.ilpns.some((i) => i.movs)) return <p className="empty">«{clave}» no tiene movimientos en Active ni está en la foto de pendientes o en lo almacenado.</p>;
  const ilpnLink = (v) => (v ? <button type="button" className="link" onClick={() => ir(v)}>{v}</button> : '—');
  const ppal = x.ilpns.find((i) => i.buscado) || x.ilpns[0];
  // espera desde el evento anterior del mismo iLPN
  const ult = {};
  const evs = x.eventos.filter((e) => !solo || e.ilpn === solo).map((e) => {
    const prev = ult[e.ilpn]; ult[e.ilpn] = e.f;
    return { ...e, espera: prev ? (hMs(e.f) - hMs(prev)) / 3600e3 : null };
  });
  const vista = todos ? evs : evs.slice(0, 80);
  const relacion = (i) => (i.buscado ? (x.tipo === 'asn' ? 'Del ASN' : x.tipo === 'pallet' ? 'Del pallet' : 'Buscado') : i.hijos.length && !i.padre ? 'Origen' : i.padre ? `Hijo de ${i.padre}` : 'Relacionado');
  return (
    <div style={{ marginTop: 12 }}>
      {x.tipo === 'asn' ? (
        <Kpis items={[['ASN', x.asn], ['iLPN', N(x.totales.ilpn)], ['Unidades', N(x.totales.u)],
          ['Almacenados', N(x.totales.almacenados), x.totales.almacenados === x.totales.ilpn ? 'ok' : ''], ['Pendientes', N(x.totales.pendientes), x.totales.pendientes ? 'warn' : ''],
          ['Otros estados', N(x.totales.otros), x.totales.otros ? 'warn' : '']]} />
      ) : (
        <div className="hist-res">
          <span className={`pill ${ppal.clase || ''}`} style={{ fontSize: 14 }}>{ppal.estado}</span>
          <dl>
            <div><dt>{x.tipo === 'pallet' ? 'Pallet' : 'iLPN'}</dt><dd>{x.buscar}</dd></div>
            {ppal.sku && <div><dt>SKU</dt><dd>{ppal.sku}{ppal.descripcion ? ` · ${ppal.descripcion}` : ''}</dd></div>}
            {ppal.u !== null && <div><dt>Unidades</dt><dd>{N(ppal.u)}</dd></div>}
            {!ppal.recibido && ppal.creado && <div><dt>Creado</dt><dd>{fh(ppal.creado)}</dd></div>}
            {ppal.recibido && <div><dt>Recibido</dt><dd>{fh(ppal.recibido)} · {nombreTipo(ppal.tipo)} (plazo {ppal.plazo} h)</dd></div>}
            {ppal.origen && <div><dt>Origen</dt><dd>{ppal.origen}</dd></div>}
            {ppal.asn && <div><dt>ASN</dt><dd>{ilpnLink(ppal.asn)}</dd></div>}
            {ppal.almacenado && <div><dt>Almacenado</dt><dd>{fh(ppal.almacenado)}</dd></div>}
            {ppal.horas !== null && <div><dt>{ppal.almacenado ? 'Tardó' : 'Lleva'}</dt><dd className={ppal.plazo && ppal.horas > ppal.plazo ? 'warn' : ''}>{horasTxt(ppal.horas)}</dd></div>}
            {ppal.padre && <div><dt>Viene de</dt><dd>{ilpnLink(ppal.padre)}</dd></div>}
            {ppal.pallet && <div><dt>Pallet</dt><dd>{ilpnLink(ppal.pallet)}</dd></div>}
            {ppal.responsable && <div><dt>Responsable</dt><dd>{ppal.responsable}</dd></div>}
          </dl>
          {ppal.usosPrevios > 0 && <p className="hint" style={{ margin: 0 }}>Este código de iLPN tuvo {ppal.usosPrevios} uso{ppal.usosPrevios > 1 ? 's' : ''} anterior{ppal.usosPrevios > 1 ? 'es' : ''} en Active (otro SKU u otro ASN): se muestra solo el actual.</p>}
          {ppal.sinRecepcion && <p className="hint" style={{ margin: 0 }}>{ppal.creado && x.activeHasta && ppal.creado > x.activeHasta
            ? <>La recepción de este iLPN aún no llega en los archivos de Active (cargados hasta {fh(x.activeHasta)}); la antigüedad se mide desde su creación.</>
            : <>No tiene recepción en Active para este uso del código; la antigüedad se mide desde su creación (FECHA_CREAC).</>}</p>}
        </div>
      )}
      {x.ilpns.length > 1 && (
        <>
          <h4 className="dash-sub" style={{ marginTop: 12 }}>iLPN relacionados ({N(x.ilpns.length)}) <small>clic para ver solo su historia</small></h4>
          <TablaOrden filas={x.ilpns} inicial={['recibido', 1]} max={12} clave={(i) => i.ilpn} alClic={(i) => setSolo(solo === i.ilpn ? null : i.ilpn)} cols={[
            ['estado', 'Estado', false, (v, i) => <span className={`pill ${i.clase || ''}`}>{v}</span>], ['ilpn', 'iLPN', false, (v) => (solo === v ? <b>▸ {v}</b> : v)],
            ['relacion', 'Relación', false, (v, i) => relacion(i)], ['u', 'Unid.', true, N], ['recibido', 'Recibido', false, fh], ['almacenado', 'Almacenado', false, fh],
            ['horas', 'Tiempo', true, (v, i) => <span className={i.plazo && v > i.plazo ? 'warn' : ''}>{horasTxt(v)}</span>], ['pallet', 'Pallet'], ['movs', 'Movimientos', true, N]]} />
        </>
      )}
      <h4 className="dash-sub" style={{ marginTop: 12 }}>
        Línea de tiempo {solo ? <>de {solo} <button type="button" className="link" onClick={() => setSolo(null)}>(ver todos)</button></> : ''} <small>{N(evs.length)} eventos · la espera se mide desde el paso anterior del mismo iLPN</small>
      </h4>
      <ol className="hist">
        {vista.map((e, i) => (
          <li key={i} className={e.ahora ? 'ahora' : ''}>
            <span className="hist-dot" style={{ background: css(ETAPA_COLOR[e.etapa] || '--muted') }} aria-hidden="true" />
            <div className="hist-f">{fh(e.f)}{e.espera !== null && <small className={e.espera > 24 ? 'warn' : 'muted'}>+{esperaTxt(e.espera)}</small>}</div>
            <div className="hist-c">
              <b>{e.etapa}</b> · {e.txt}
              <small className="muted">{x.ilpns.length > 1 && <>{e.ilpn} · </>}{e.usuario || '—'}{e.empresa ? ` (${e.empresa})` : ''} · {e.fuente}</small>
            </div>
          </li>))}
      </ol>
      {evs.length > vista.length && <button type="button" className="link" onClick={() => setTodos(true)}>Ver los {N(evs.length)} eventos</button>}
    </div>
  );
}
