// Auditoría · Causas de los reclamos: por qué el pedido no llegó completo.
// Por SKU reclamado: la orden completa en Active (todos sus cartones) y las unidades en cada etapa (Pick → Putwall → Salida
// del putwall → Empaque → Carga); la primera etapa donde bajan es donde se perdió. Patrones: los cartones reclamados contra
// todos los cartones de los mismos días (prácticas, personas, estaciones, muros del putwall, horas) para ver qué se repite.
import { useEffect, useRef, useState } from 'react';
import { useApp, useCarga } from '../../lib/contexto.jsx';
import { api, API_URL } from '../../lib/api.js';
import { Kpis, Card, Cargando } from '../../components/ui.jsx';
import Grafico from '../../components/Grafico.jsx';
import { TablaOrden } from '../control/Recepcion.jsx';
import { N, pctf, css, dmy, fechaHora } from '../../lib/fmt.js';
import { useRecordado } from '../../lib/recordar.js';

const chico = (v) => <span style={{ fontSize: 12.5 }}>{v || '—'}</span>;
const COLOR = { Pick: '--red', Putwall: '--red', Empaque: '--red', Despacho: '--red', 'Otro cartón de la orden': '--yellow', 'Completo en el CD': '--teal', 'Sin registro en Active': '--slate' };
const ETAPA_CLS = { Pick: 'bad', Putwall: 'bad', Empaque: 'bad', Despacho: 'bad', 'Otro cartón de la orden': 'warn' };
const pct1 = (v) => (v === null || v === undefined ? '—' : `${(Math.round(v * 1000) / 10).toLocaleString('es-CL')}%`);
const veces = (v) => (v === null || v === undefined ? '—' : `${v.toLocaleString('es-CL', { maximumFractionDigits: v < 10 ? 1 : 0 })}×`);
const DIM_ORDEN = ['putwall', 'salida', 'empacador', 'estacion', 'traspaso', 'picker', 'muro', 'tpick', 'turno', 'tload', 'recorrido', 'hora', 'flujo'];

// «Pick 2 u. (+1 en cero) → Putwall 1 → …» → [{etapa, n}] para dibujar el recorrido del SKU
const pasosDe = (ev) => String(ev || '').split(' → ').map((p) => {
  const m = p.match(/^(.*?)\s(\d+(?:[.,]\d+)?)(?:\su\.)?(.*)$/);
  return m ? { etapa: m[1], n: Number(m[2].replace(',', '.')), extra: m[3].trim() } : { etapa: p, n: null, extra: '' };
});
const dato = (t, v) => (v ? <div><dt>{t}</dt><dd>{v}</dd></div> : null);
// «tote 0012565 · 3 u. · 23-11 02:41 · catverao | tote …» → una línea por tote o celda
const lineas = (v) => (v ? v.split(' | ').map((s, j) => <span key={j} style={{ display: 'block' }}>{s}</span>) : null);

/** Ficha de un SKU reclamado: el caso completo sin scroll horizontal; ← → pasa al anterior / siguiente de la lista */
function Ficha({ lista, i, mover, cerrar }) {
  const ref = useRef(null);
  const x = lista[i];
  useEffect(() => { const d = ref.current; if (d && !d.open) d.showModal(); }, []);
  useEffect(() => {
    const k = (e) => { if (e.key === 'ArrowRight' && i < lista.length - 1) mover(i + 1); if (e.key === 'ArrowLeft' && i > 0) mover(i - 1); };
    window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k);
  }, [i, lista.length, mover]);
  if (!x) return null;
  const pasos = pasosDe(x.evidencia);
  // primera etapa donde bajan las unidades (sin contar «En otro cartón», que es un reparto)
  const caida = pasos.findIndex((p, j) => j > 0 && p.n !== null && pasos[j - 1].n !== null && p.n < pasos[j - 1].n && !/otro cart/i.test(p.etapa));
  const cls = ETAPA_CLS[x.etapa] || '';
  const otros = x.otrosCartones ? x.otrosCartones.split(' · ') : [];
  return (
    <dialog ref={ref} className="ficha" onClose={cerrar} onClick={(e) => { if (e.target === ref.current) ref.current.close(); }} aria-labelledby="ficha-t">
      <div className="ficha-h">
        <div>
          <h3 id="ficha-t">SKU {x.sku}{x.desc ? ` · ${x.desc}` : ''}</h3>
          <div className="muted" style={{ fontSize: 13 }}>Reclamo {x.codigo} · {dmy(x.fecha_reclamo)} · <span className={`st ${x.abierto ? 'abierta' : 'cerrada'}`}>{x.estado || '—'}</span>{x.depto ? ` · ${x.depto}` : ''}</div>
          <div className="muted" style={{ fontSize: 13 }}>Situación del caso: {x.situacion}</div>
        </div>
        <div className="row" style={{ gap: 6, flex: '0 0 auto' }}>
          <button type="button" className="ghost" disabled={i === 0} onClick={() => mover(i - 1)} aria-label="Caso anterior">←</button>
          <span className="muted" style={{ fontSize: 13, alignSelf: 'center' }}>{N(i + 1)} de {N(lista.length)}</span>
          <button type="button" className="ghost" disabled={i >= lista.length - 1} onClick={() => mover(i + 1)} aria-label="Caso siguiente">→</button>
          <button type="button" className="btn" autoFocus onClick={() => ref.current.close()}>Cerrar</button>
        </div>
      </div>
      <div className="ficha-b">
        <div className={`ficha-causa ${cls ? `b-${cls}` : ''}`}>
          <div style={{ fontSize: 12, color: 'var(--muted)' }}>Etapa: <b className={cls}>{x.etapa}</b>{x.faltan ? <> · faltan <b className="bad">{N(x.faltan)} u.</b></> : ''}</div>
          <div style={{ fontSize: 15, fontWeight: 600, marginTop: 2 }}>{x.causa}</div>
        </div>

        <h4>Recorrido del SKU · {x.flujo}</h4>
        <div className="ficha-pasos">{pasos.map((p, j) => <span key={j} style={{ display: 'contents' }}>
          {j > 0 && <span className="muted" aria-hidden="true">→</span>}
          <span className={`ficha-paso ${j === caida ? 'bad' : ''}`}><b>{p.n ?? '—'}</b><span>{p.etapa}{p.extra ? ` ${p.extra}` : ''}</span></span></span>)}</div>
        {caida > 0 && <p className="bad" style={{ fontSize: 13, margin: '6px 0 0' }}>Bajan las unidades entre {pasos[caida - 1].etapa} y {pasos[caida].etapa}.</p>}
        {x.reproceso && <div className="ficha-causa b-warn" style={{ padding: '8px 12px', marginTop: 8, fontSize: 13.5 }}>⚠ {x.reproceso}</div>}

        <h4>Quién y dónde</h4>
        <dl className="ficha-g" style={{ margin: 0 }}>
          {dato('Pick', [x.pickers, x.ubicPick && `ubicación ${x.ubicPick}`, x.fPick].filter(Boolean).join(' · '))}
          {dato('Tote que entra al putwall (del pick)', lineas(x.toteEntrada))}
          {dato('Ubicación en el putwall', lineas(x.ubicacionPutwall) || [x.ubicaPutwall, x.celdas && `celda ${x.celdas}`].filter(Boolean).join(' · '))}
          {dato('Tote que sale del putwall', lineas(x.toteSalida) || x.salidaPutwall)}
          {dato('Empaque', [x.empacadores, x.estaciones && `estación ${x.estaciones}`, x.fPack].filter(Boolean).join(' · '))}
          {dato('Carga del cartón', x.carga)}
        </dl>

        {x.turnos && <><h4>Turno de cada etapa</h4>
          <div className="ficha-chips">{x.turnos.split(' → ').map((t2, j) => <span key={j} className="ficha-chip">{t2}</span>)}</div>
          {x.cambioTurno && <p className="warn" style={{ fontSize: 13, margin: '6px 0 0' }}><b>Cambia de turno:</b> {x.cambioTurno}</p>}</>}

        <h4>Orden y cartones</h4>
        <dl className="ficha-g" style={{ margin: 0 }}>
          {dato('Orden', x.ordenes)}
          {dato('Cartón reclamado', x.cartones)}
          {dato('Cartones de la orden', x.nCartones ? N(x.nCartones) : null)}
        </dl>
        {x.armado?.length ? <>
          <h4>Cómo se armaron los cartones de la orden{x.finPickOrden ? ` · último pick de la orden ${x.finPickOrden}` : ''}</h4>
          <div style={{ display: 'grid', gap: 8 }}>{x.armado.map((o) => (
            <div key={o.carton} className={`ficha-causa ${o.notas.length ? 'b-warn' : ''}`} style={{ padding: '8px 12px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
                <div style={{ fontWeight: 600, minWidth: 0 }}>{o.carton}{o.reclamado ? <span className="ficha-chip" style={{ marginLeft: 8, fontWeight: 400 }}>Cartón reclamado</span> : ''}
                  <span className="muted" style={{ fontWeight: 400, fontSize: 13 }}>{o.u ? ` · ${N(o.u)} u. empacadas` : ''}{o.skus ? ` · SKU ${o.skus}` : ''}</span></div>
                {o.cd && <span className="ficha-chip" style={{ flexShrink: 0, whiteSpace: 'nowrap', fontSize: 12.5 }}
                  title={o.cdDe ? `Sin SKU propio en Active: toma el CD del cartón ${o.cdDe}, del que se dividió` : 'CD donde se pickearon las unidades empacadas en este cartón (según la ubicación del pick)'}>
                  CD pick: <b>{o.cd}</b>{o.cdDe ? <span className="muted"> · de {o.cdDe}</span> : ''}</span>}
              </div>
              <ul style={{ margin: '4px 0 0', paddingLeft: 18, fontSize: 13.5 }}>
                {o.asignado && <li>Asignado por el sistema: {o.asignado}</li>}
                {o.tramos.map((t2, j) => <li key={j}>{j === 0 ? 'Abre y empaca' : 'Sigue empacando'}: {t2}</li>)}
                {o.salida && <li>Sale de la estación: {o.salida}</li>}
                {o.load ? <li>Carga (LOAD): {o.load}</li> : !o.cancelado && <li className="bad">Sin carga (LOAD) registrada</li>}
              </ul>
              {o.notas.map((n) => <p key={n} className="warn" style={{ fontSize: 13, margin: '4px 0 0' }}>⚠ {n}</p>)}
            </div>))}</div>
        </> : otros.length > 0 && <ul style={{ margin: '2px 0 0', paddingLeft: 18, fontSize: 13.5 }}>{otros.map((o) => <li key={o}>{o}</li>)}</ul>}

        {x.factores && <><h4>Prácticas de riesgo en el cartón</h4>
          <div className="ficha-chips">{x.factores.split(' · ').map((f) => <span key={f} className="ficha-chip warn">{f}</span>)}</div></>}

        {x.descripcion && <><h4>Descripción del caso</h4><p className="ficha-txt">{x.descripcion}</p></>}
      </div>
    </dialog>
  );
}

/** Una estación de empaque (EMO08 por defecto): cartones generados ahí, los que llegan iniciados desde otra estación,
 *  por turno y por día, quién empaca y cuántos fueron reclamados contra lo esperado */
function Estacion({ E, cambiar }) {
  const [txt, setTxt] = useState(E.estacion);
  useEffect(() => setTxt(E.estacion), [E.estacion]);
  const T = E.tot, R = E.reclamados;
  const graf = {
    labels: E.porDia.map((x) => `${x.fecha.slice(8, 10)}-${x.fecha.slice(5, 7)}`),
    datasets: [
      { label: `Generados en ${E.estacion}`, data: E.porDia.map((x) => x.generados), backgroundColor: css('--blue'), borderRadius: 3, borderSkipped: false, maxBarThickness: 22 },
      { label: 'Iniciados en otra estación y terminados ahí', data: E.porDia.map((x) => x.terminados), backgroundColor: css('--yellow'), borderRadius: 3, borderSkipped: false, maxBarThickness: 22 },
    ],
  };
  const lista = (l, vacio) => (l.length ? <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>{l.map((x) => <li key={x.k}>{x.k} <span className="muted">· {N(x.n)}</span></li>)}</ul> : <p className="muted" style={{ fontSize: 13 }}>{vacio}</p>);
  return (
    <Card title={`Estación de empaque ${E.estacion}`}
      hint={`Cartones empacados del ${dmy(E.desde)} al ${dmy(E.hasta)} que pasan por la estación. «Generados»: el empaque del cartón empezó ahí (ahí se abrió e imprimió). «Terminados ahí»: el cartón se empezó en otra estación y se cerró en ${E.estacion}. Reclamados esperados: con la tasa de reclamos de cada día.`}
      actions={<form className="row" style={{ gap: 6 }} onSubmit={(e) => { e.preventDefault(); cambiar(txt.trim().toUpperCase()); }}>
        <input value={txt} onChange={(e) => setTxt(e.target.value)} style={{ width: 90 }} aria-label="Estación" /><button className="ghost" type="submit">Ver</button></form>}>
      <Kpis items={[['Cartones que pasan por la estación', N(T.total)], [`Generados en ${E.estacion}`, N(T.generados)], ['Empacados solo ahí', N(T.solo)],
        ['Iniciados en otra y terminados ahí', N(T.terminados), T.terminados ? 'warn' : ''], ['Iniciados ahí y terminados en otra', N(T.derivados)],
        ['Empaque que pasó de un turno a otro', N(T.cruzaTurno), T.cruzaTurno ? 'warn' : ''],
        [`Cartones reclamados (esperados ${E.esperados.toLocaleString('es-CL', { maximumFractionDigits: 1 })})`, N(R.total), E.veces >= 2 ? 'bad' : ''],
        ['…de los terminados ahí desde otra', N(R.terminados), R.terminados ? 'bad' : '']]} />
      <div className="grid" style={{ marginTop: 10 }}>
        <div className="s7"><Grafico apilado alto={220} label={`Cartones por día en ${E.estacion}`} datos={graf} /></div>
        <div className="s5">
          <TablaOrden filas={E.porTurno} inicial={['total', -1]} clave={(x) => x.k} cols={[['k', 'Turno'], ['total', 'Cartones', true, N],
            ['terminados', 'Desde otra', true, N], ['cruzaTurno', 'Cruzan turno', true, N], ['reclamados', 'Reclamados', true, N]]} />
        </div>
        <div className="s4"><h4 style={{ margin: '0 0 6px' }}>Quién empaca</h4>{lista(E.empacadores, '—')}</div>
        <div className="s4"><h4 style={{ margin: '0 0 6px' }}>De qué estación llegan (terminados ahí)</h4>{lista(E.desdeOtra, 'Ninguno.')}</div>
        <div className="s4"><h4 style={{ margin: '0 0 6px' }}>A qué estación se derivan</h4>{lista(E.haciaOtra, 'Ninguno.')}</div>
      </div>
    </Card>
  );
}

/** Base de comparación (resumen por cartón): fecha y botón para reconstruirla */
function BaseComparacion({ R, alTerminar }) {
  const { puede, avisar } = useApp();
  const [e, setE] = useState(R);
  useEffect(() => setE(R), [R]);
  useEffect(() => {
    if (!e?.construyendo) return undefined;
    const t = setInterval(async () => {
      try { const x = await api.get('/auditoria/actividad/resumen'); setE(x); if (!x.construyendo) { clearInterval(t); alTerminar(); } } catch { /* reintenta */ }
    }, 15000);
    return () => clearInterval(t);
  }, [e?.construyendo]);  // eslint-disable-line react-hooks/exhaustive-deps
  const actualizar = async () => {
    try { setE(await api.post('/auditoria/actividad/resumen')); avisar('Actualizando la base de comparación: toma alrededor de un minuto.'); } catch (err) { avisar(err.message, 'err'); }
  };
  if (!e) return null;
  return (
    <p className="hint" style={{ margin: '0 0 10px' }}>
      Base de comparación: {e.construido ? <>{N(e.cartones)} cartones de Active empacados del {dmy(String(e.desde).slice(0, 10))} al {dmy(String(e.hasta).slice(0, 10))} (armada el {fechaHora(new Date(e.construido).getTime())}).</> : 'aún no se ha armado.'}
      {e.construyendo ? <b> Actualizando… (alrededor de un minuto)</b>
        : e.desactualizado ? <span className="warn"> Hay actividad de Active cargada después: se está actualizando sola.</span> : null}
      {puede('au.reclamos.cargar') && !e.construyendo && <> <button type="button" className="link" style={{ padding: 0 }} onClick={actualizar}>Actualizar ahora</button></>}
    </p>
  );
}

// tracking: pestaña «Tracking», solo el diagnóstico por SKU reclamado; sin él, la pestaña «Causas» (análisis y patrones)
export default function CausasReclamos({ q, tracking = false }) {
  const [todas, setTodas] = useRecordado('auditoria:causas:todas', false);
  const [etapa, setEtapa] = useRecordado('auditoria:causas:etapa', '');
  const [dim, setDim] = useRecordado('auditoria:causas:dim', 'putwall');
  const [soloDest, setSoloDest] = useRecordado('auditoria:causas:soloDest', true);
  const [est, setEst] = useRecordado('auditoria:causas:estacion', 'EMO08');
  const [fichaK, setFichaK] = useState(null);   // línea abierta en la ficha (código-SKU)
  const url = `/auditoria/reclamos/diagnostico?${q}${todas ? '&todas=1' : ''}&estacion=${encodeURIComponent(est || 'EMO08')}`;
  const d = useCarga(() => api.get(url), [url]);
  const r = d.data;
  if (!r) return <Cargando error={d.error} />;
  if (r.sinDatos) return <p className="empty">Aún no hay reclamos cargados.</p>;
  if (r.sinActividad) return <p className="empty">Carga la actividad de Active (pestaña Trazabilidad Active) para analizar las causas.</p>;
  const t = r.tot, P = r.patrones;
  const graf = {
    labels: r.porEtapa.map((x) => x.k),
    datasets: [{ label: 'SKU reclamados', data: r.porEtapa.map((x) => x.n), backgroundColor: r.porEtapa.map((x) => css(COLOR[x.k] || '--slate')), borderRadius: 4, borderSkipped: false, maxBarThickness: 26 }],
  };
  const D = P?.dims?.[dim];
  const filasDim = D ? D.filas.filter((x) => (soloDest ? x.destaca : x.reclamos > 0)) : [];
  const filas = r.filas.filter((x) => !etapa || x.etapa === etapa);
  // la ficha recorre la lista filtrada en el orden inicial de la tabla (reclamo más reciente primero)
  const claveF = (x) => `${x.codigo}-${x.sku}`;
  const lista = [...filas].sort((a, b) => String(b.fecha_reclamo || '').localeCompare(String(a.fecha_reclamo || '')));
  const iFicha = fichaK ? lista.findIndex((x) => claveF(x) === fichaK) : -1;
  const situTxt = r.situaciones ? 'reclamos por producto faltante (situación del caso: caja vacía, entrega cruzada, producto equivocado, falta un bulto, faltan unidades, multicartón, sobrantes o faltante informado)' : 'las situaciones elegidas en el filtro (o todas)';

  return (
    <>
      <div className="row" style={{ gap: 10, alignItems: 'center', flexWrap: 'wrap', margin: '0 0 6px' }}>
        <span className="muted" style={{ fontSize: 13, flex: '1 1 420px' }}>Se analizan los SKU de {situTxt}, con los filtros de arriba.</span>
        <label className="row" style={{ gap: 6, alignItems: 'center', fontSize: 13 }}><input type="checkbox" checked={todas} onChange={(e) => setTodas(e.target.checked)} /> Incluir todas las situaciones</label>
        <a className="btn" href={`${API_URL}${url.replace('/diagnostico?', '/diagnostico/excel?')}${etapa ? `&etapa=${encodeURIComponent(etapa)}` : ''}`}>Exportar a Excel</a>
      </div>
      {!tracking && <>
      <BaseComparacion R={r.resumen} alTerminar={d.recargar} />

      <Kpis items={[['SKU reclamados analizados', N(t.lineas)], ['Con registro en Active', N(t.conRegistro)],
        ['Faltó dentro del CD', N(t.faltaCd), t.faltaCd ? 'bad' : ''], ['Unidades faltantes en el CD', N(t.unidadesFaltaCd), t.unidadesFaltaCd ? 'bad' : ''],
        ['En otro cartón de la orden', N(t.otroCarton), t.otroCarton ? 'warn' : ''], ['Salieron completos del CD', N(t.completos)],
        ['…de ellos, orden en varios cartones y momentos', N(t.variosMomentos), t.variosMomentos ? 'warn' : ''], ['Sin registro en Active', N(t.sinRegistro)]]} />

      <div className="grid" style={{ marginTop: 12 }}>
        <Card className="s5" title="¿Dónde se perdió?" hint="Para cada SKU reclamado se sigue su orden completa en Active y se cuentan sus unidades en cada etapa. La primera etapa donde bajan es donde se perdió. «Completo en el CD»: Pick, putwall, empaque y carga cuadran.">
          <Grafico horizontal leyenda={false} alto={250} label="SKU reclamados por etapa donde se perdió" datos={graf} />
        </Card>
        <Card className="s7" title="Causa probable">
          <TablaOrden filas={r.porCausa} inicial={['n', -1]} max={12} clave={(x) => x.k} cols={[
            ['etapa', 'Etapa', false, (v) => <span className={ETAPA_CLS[v] || ''} style={{ fontSize: 12.5 }}>{v}</span>], ['k', 'Causa probable', false, chico],
            ['n', 'SKU', true, N], ['pct', '%', true, (_, x) => pctf(t.lineas ? x.n / t.lineas : 0)], ['faltan', 'Unid. faltantes', true, (v) => (v ? N(v) : '—')]]} />
        </Card>
      </div>

      {P ? <>
        <Card title="Prácticas que se repiten en los cartones reclamados"
          hint={`${N(P.reclamados)} cartones reclamados contra ${N(P.base)} cartones empacados del ${dmy(P.desde)} al ${dmy(P.hasta)}. «Esperado»: el % que tendrían si se comportaran como el resto de los cartones de los mismos días (los reclamos se concentran en algunos días). «Veces»: cuánto más frecuente es la práctica en los reclamados.`}>
          <TablaOrden filas={P.factores} inicial={['veces', -1]} clave={(x) => x.k} cols={[
            ['nombre', 'Práctica en el cartón', false, (v, x) => <span className={x.veces >= 2 && x.reclamados >= 5 ? 'bad' : ''}>{v}</span>],
            ['reclamados', 'Cartones reclamados', true, N], ['pctReclamados', '% de los reclamados', true, pct1], ['pctEsperado', '% esperado', true, pct1],
            ['veces', 'Veces lo esperado', true, (v, x) => <b className={v >= 2 && x.reclamados >= 5 ? 'bad' : ''}>{veces(v)}</b>], ['pctBase', '% en todos los cartones', true, pct1]]} />
        </Card>

        <Card title="¿Dónde se concentran los reclamos?"
          hint="Para cada persona, estación, muro del putwall u hora: cuántos de sus cartones fueron reclamados contra los que se esperarían por su volumen en los días que trabajó. «Destaca»: 4 o más cartones reclamados, 3 o más veces lo esperado y una diferencia que no se explica por azar. No prueba responsabilidad: indica dónde revisar primero (proceso, capacitación, layout).">
          <div className="row" style={{ gap: 6, flexWrap: 'wrap', margin: '0 0 8px', alignItems: 'center' }}>
            {DIM_ORDEN.filter((k) => P.dims[k]).map((k) => <button key={k} type="button" className={dim === k ? 'btn' : 'ghost'} aria-pressed={dim === k} onClick={() => setDim(k)}>
              {P.dims[k].nombre}{P.dims[k].destacan ? ` (${P.dims[k].destacan})` : ''}</button>)}
            <label className="row" style={{ gap: 6, alignItems: 'center', fontSize: 13, marginLeft: 8 }}><input type="checkbox" checked={soloDest} onChange={(e) => setSoloDest(e.target.checked)} /> Solo los que destacan</label>
          </div>
          {filasDim.length ? <TablaOrden filas={filasDim} inicial={['exceso', -1]} max={30} clave={(x) => x.k} cols={[
            ['k', D.nombre], ...(filasDim[0]?.empresa ? [['empresa', 'Empresa', false, chico]] : []), ['dias', 'Días', true, N], ['cartones', 'Cartones', true, N], ['reclamos', 'Cartones reclamados', true, N],
            ['porMil', 'Por 1.000 cartones', true, (v) => v.toLocaleString('es-CL', { maximumFractionDigits: 1 })],
            ['esperados', 'Esperados', true, (v) => v.toLocaleString('es-CL', { maximumFractionDigits: 1 })],
            ['veces', 'Veces lo esperado', true, (v, x) => <b className={x.destaca ? 'bad' : ''}>{veces(v)}</b>]]} />
            : <p className="empty">{soloDest ? 'Nadie destaca en esta vista.' : 'Sin cartones reclamados en esta vista.'}</p>}
          {dim === 'recorrido' && <p className="hint" style={{ marginTop: 6 }}>Turno del pick, del empaque y de la carga. «=»: la etapa siguiente fue en el mismo turno (y día operativo); «→»: pasó a otro turno.</p>}
        </Card>
        {P.estacion && <Estacion E={P.estacion} cambiar={setEst} />}
      </> : <p className="hint">{r.resumen?.construyendo ? 'La base de comparación se está armando: los patrones aparecen al terminar (alrededor de un minuto).' : 'Sin base de comparación todavía.'}</p>}

      {r.personas.some((p) => p.lista.length) && <Card title="Personas en los faltantes dentro del CD" hint="Quién intervino en los SKU con faltante en Pick, Putwall, Empaque o Despacho (cantidad de SKU reclamados). Úsalo junto con la tabla de concentración, que considera el volumen de cada uno.">
        <div className="grid">{r.personas.map((p) => <div key={p.k} className="s3">
          <h4 style={{ margin: '0 0 6px' }}>{p.nombre}</h4>
          {p.lista.length ? <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>{p.lista.map((x) => <li key={x.u}>{x.u} <span className="muted">· {N(x.n)}</span></li>)}</ul> : <p className="muted" style={{ fontSize: 13 }}>—</p>}
        </div>)}</div>
      </Card>}
      </>}

      {tracking && <Card title={`Diagnóstico por SKU reclamado (${N(r.n)})`}
        hint={`Haz clic en una línea para ver el caso completo en una ficha (con ← → pasas al anterior o siguiente). Unidades del SKU en cada etapa de su orden y la carga del cartón reclamado. «Factores»: prácticas de riesgo en ese cartón.${r.n > r.limite ? ` Se muestran ${N(r.limite)}: el Excel trae todos.` : ''}`}>
        <div className="row" style={{ gap: 6, flexWrap: 'wrap', margin: '0 0 8px' }}>
          {[['', 'Todas'], ...r.porEtapa.filter((x) => x.n).map((x) => [x.k, `${x.k} (${N(x.n)})`])].map(([k, l]) =>
            <button key={k} type="button" className={etapa === k ? 'btn' : 'ghost'} aria-pressed={etapa === k} onClick={() => setEtapa(k)}>{l}</button>)}
        </div>
        {iFicha >= 0 && <Ficha lista={lista} i={iFicha} mover={(j) => setFichaK(claveF(lista[j]))} cerrar={() => setFichaK(null)} />}
        <TablaOrden filas={filas} inicial={['fecha_reclamo', -1]} max={100} clave={claveF} alClic={(x) => setFichaK(claveF(x))} cols={[
          ['codigo', 'Código', false, chico], ['fecha_reclamo', 'Reclamo', false, dmy], ['sku', 'SKU'], ['desc', 'Producto', false, chico],
          ['etapa', 'Etapa', false, (v) => <span className={ETAPA_CLS[v] || ''} style={{ fontSize: 12.5 }}>{v}</span>],
          ['causa', 'Causa probable', false, (v) => <span style={{ fontSize: 12.5, display: 'inline-block', minWidth: 220 }}>{v}</span>],
          ['faltan', 'Faltan', true, (v) => (v ? <b className="bad">{N(v)}</b> : '—')],
          ['evidencia', 'Unidades por etapa', false, (v) => <span style={{ fontSize: 12.5, display: 'inline-block', minWidth: 240 }}>{v}</span>],
          ['turnos', 'Turno de cada etapa', false, (v, x) => <span style={{ fontSize: 12.5, display: 'inline-block', minWidth: 260 }}>{v || '—'}{x.cambioTurno ? <b className="warn" style={{ display: 'block' }}>Cambia de turno: {x.cambioTurno}</b> : ''}</span>],
          ['carga', 'Carga del cartón', false, chico], ['otrosCartones', 'Otros cartones de la orden', false, chico], ['factores', 'Factores', false, (v) => (v ? <span className="warn" style={{ fontSize: 12.5 }}>{v}</span> : '—')],
          ['flujo', 'Tipo de pick', false, chico], ['pickers', 'Picker', false, (v, x) => <span style={{ fontSize: 12.5 }} title={x.ubicPick ? `Ubicación: ${x.ubicPick} · ${x.fPick}` : ''}>{v || '—'}</span>],
          ['ubicaPutwall', 'Ubica en putwall', false, (v, x) => <span style={{ fontSize: 12.5 }} title={[x.toteEntrada && `Entra: ${x.toteEntrada}`, x.toteSalida && `Sale: ${x.toteSalida}`].filter(Boolean).join('\n')}>{v || '—'}{x.celdas ? <span className="muted"> · {x.celdas}</span> : ''}{x.fUbic ? <span className="muted"> · {x.fUbic}</span> : ''}</span>],
          ['salidaPutwall', 'Saca del putwall', false, chico],
          ['empacadores', 'Empacador', false, (v, x) => <span style={{ fontSize: 12.5 }} title={x.fPack ? `Empaque: ${x.fPack}` : ''}>{v || '—'}{x.estaciones ? <span className="muted"> · {x.estaciones}</span> : ''}</span>],
          ['situacion', 'Situación del caso', false, chico], ['cartones', 'Cartón', false, chico], ['ordenes', 'Orden', false, chico]]} />
      </Card>}
    </>
  );
}
