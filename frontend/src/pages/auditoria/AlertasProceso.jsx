// Auditoría · Alertas tempranas: desviaciones del proceso en Active (unidades que se pierden entre una etapa y la siguiente)
// antes de que llegue el reclamo: dónde se generan, cuánto más reclaman esas órdenes y cuáles revisar.
import { useEffect, useState } from 'react';
import { useApp, useCarga } from '../../lib/contexto.jsx';
import { api, API_URL, qs as aQs } from '../../lib/api.js';
import { Kpis, Card, Cargando } from '../../components/ui.jsx';
import Grafico from '../../components/Grafico.jsx';
import { TablaOrden } from '../control/Recepcion.jsx';
import { N, css, dmy, dm, fechaHora } from '../../lib/fmt.js';
import { useRecordado } from '../../lib/recordar.js';

const chico = (v) => <span style={{ fontSize: 12.5 }}>{v || '—'}</span>;
const dec = (v, d = 1) => (v === null || v === undefined ? '—' : v.toLocaleString('es-CL', { maximumFractionDigits: d }));
const pct = (v) => `${dec(v * 100)}%`;
const COLORES = { putwall: '--red', empaque: '--yellow', salida: '--blue', carga: '--teal', cero: '--slate' };

/** Qué empresa participa en las órdenes con desviación, según los usuarios de cada etapa */
function PorEmpresa({ q }) {
  const d = useCarga(() => api.get(`/auditoria/alertas/empresas?${q}`), [q]);
  const r = d.data;
  const hint = 'La empresa sale de la base de usuarios (Datos, Cargas de archivos). Cada % es la parte de las órdenes en que participó la empresa que terminó con desviación, en total y por etapa. Una orden en la que trabajan dos empresas cuenta para las dos. Indica dónde revisar primero; no prueba responsabilidad.';
  const p = (v) => (v === null || v === undefined ? '—' : pct(v));
  return (
    <Card title="Por empresa del usuario" hint={hint}>
      {!r || r.sinDatos ? <Cargando error={d.error} /> : <TablaOrden filas={r.filas} inicial={['desvios', -1]} clave={(x) => x.k} cols={[
        ['k', 'Empresa', false, (v) => <b>{v}</b>], ['personas', 'Personas', true, N], ['ordenes', 'Órdenes en que participa', true, N], ['desvios', 'Con desviación', true, N], ['pct', '%', true, (v) => <b>{p(v)}</b>],
        ...r.roles.map(([k, n]) => [k, `% ${n}`, true, p])]} />}
    </Card>
  );
}

/** Cartones cancelados y descargados del período; las órdenes canceladas que no salieron en otro cartón quedan para revisar */
function Cancelaciones({ q }) {
  const d = useCarga(() => api.get(`/auditoria/alertas/cancelaciones?${q}`), [q]);
  const r = d.data;
  if (!r || r.sinDatos) return <Card title="Cancelaciones"><Cargando error={d.error} /></Card>;
  const t = r.tot;
  const graf = {
    labels: r.dias.map((x) => dm(x.d)),
    datasets: [
      { label: 'Cartones cancelados', data: r.dias.map((x) => x.cancelados), backgroundColor: css('--red'), borderRadius: 3, borderSkipped: false, maxBarThickness: 18 },
      { label: 'Cartones descargados (UNLOAD)', data: r.dias.map((x) => x.descargados), backgroundColor: css('--slate'), borderRadius: 3, borderSkipped: false, maxBarThickness: 18 },
    ],
  };
  return (
    <>
      <h3 style={{ margin: '18px 0 8px' }}>Cancelaciones</h3>
      <Kpis items={[['Cartones cancelados', N(t.cartones), 'bad'], ['Órdenes con cartón cancelado', N(t.ordenes)], ['Unidades canceladas', N(t.unidades)],
        ['Salieron en otro cartón', N(t.salieron)], ['Sin otro cartón cargado (revisar)', N(t.sinSalir), t.sinSalir ? 'warn' : ''], ['Cartones descargados (UNLOAD)', N(t.descargados)]]} />
      <Card title="Cancelaciones por tipo de orden" hint="Mono: orden de un solo producto. Multi: orden de varios, que pasa por el putwall. El tipo sale de las transacciones de la orden en Active. «Sin picking registrado»: Active no muestra el picking de la orden (en general, solo la cancelación).">
        <TablaOrden filas={r.porTipo} inicial={['cartones', -1]} clave={(x) => x.k} cols={[
          ['k', 'Tipo de orden'], ['cartones', 'Cartones cancelados', true, N], ['pct', '% de los cancelados', true, (v) => pct(v)], ['ordenes', 'Órdenes', true, N], ['unidades', 'Unidades', true, N],
          ['salieron', 'Salieron en otro cartón', true, N], ['sinSalir', 'Órdenes a revisar', true, (v) => (v ? <b className="warn">{N(v)}</b> : '—')], ['descargados', 'Cartones descargados', true, N]]} />
      </Card>
      <div className="grid" style={{ marginTop: 12 }}>
        <Card className="s8" title="Cancelaciones y descargas por día" hint="Por la fecha en que se canceló o descargó el cartón.">
          <Grafico alto={240} label="Cartones cancelados y descargados por día" datos={graf} />
        </Card>
        <Card className="s4" title="Quién cancela" hint="Los 10 usuarios con más cartones cancelados. Puede ser su tarea asignada.">
          <TablaOrden filas={r.usuarios} inicial={['cartones', -1]} clave={(x) => x.k} cols={[
            ['k', 'Usuario'], ['empresa', 'Empresa', false, chico], ['cartones', 'Cartones', true, N], ['pct', '%', true, (v) => pct(v)], ['unidades', 'Unid.', true, N]]} />
        </Card>
      </div>
      <Card title={`Órdenes canceladas sin otro cartón cargado (${N(t.sinSalir)})`} hint="Tienen un cartón cancelado y Active no muestra otro cartón de la orden con carga. Puede ser una anulación del cliente o un pedido que nunca salió. El Excel (botón de arriba) las trae todas en la hoja «Canceladas a revisar».">
        {r.revisar.length ? <TablaOrden filas={r.revisar} inicial={['fecha', -1]} max={50} clave={(x) => x.orden} cols={[
          ['fecha', 'Cancelado', false, chico], ['orden', 'Orden'], ['tipo', 'Tipo', false, chico], ['cartones', 'Cartones', false, chico], ['unidades', 'Unid.', true, N], ['skus', 'SKU', false, chico],
          ['usuario', 'Usuario', false, chico], ['ubicacion', 'Ubicación', false, chico], ['reclamo', 'Reclamo', false, (v) => (v ? <b className="bad">Sí</b> : '—')]]} />
          : <p className="empty">Sin órdenes por revisar en el período.</p>}
      </Card>
    </>
  );
}

export default function AlertasProceso() {
  const { puede, avisar } = useApp();
  const [f, setF] = useRecordado('auditoria:alertas:filtros', { desde: '', hasta: '', tipo: '', dim: 'muro', flujo: '' });
  // la vista completa no depende de la dimensión de «Dónde se concentra»: esa tarjeta se pide aparte al cambiar el botón
  const q = aQs({ ...f, dim: '' });
  const qc = aQs(f);
  const d = useCarga(() => api.get(`/auditoria/alertas?${q}`), [q]);
  const cc = useCarga(() => api.get(`/auditoria/alertas/concentracion?${qc}`), [qc]);
  const r = d.data;
  const construyendo = r?.info?.construyendo;
  useEffect(() => {
    if (!construyendo) return undefined;
    const t = setInterval(() => d.recargar(), 20000);
    return () => clearInterval(t);
  }, [construyendo]);  // eslint-disable-line react-hooks/exhaustive-deps

  if (!r) return <Cargando error={d.error} />;
  if (r.sinDatos) return <p className="empty">{r.info?.error ? `No se pudo calcular: ${r.info.error}` : 'Calculando las desviaciones del proceso: la primera vez toma unos 6 minutos. La pantalla se actualiza sola.'}</p>;
  const t = r.tot;
  const actualizar = async () => {
    try { await api.post('/auditoria/alertas/actualizar'); avisar('Actualizando las alertas: toma unos minutos.'); d.recargar(); } catch (e) { avisar(e.message, 'err'); }
  };
  const sem = r.semanas.slice(-2);
  const alza = sem.length === 2 && sem[0].n ? sem[1].n / sem[0].n - 1 : null;
  const principal = r.tipos[0];
  const peorTurno = [...r.turnos].sort((a, b) => b.pct - a.pct)[0];
  const mejorTurno = [...r.turnos].sort((a, b) => a.pct - b.pct)[0];
  const masRiesgo = r.tipos.filter((x) => x.veces > 1 && x.casos >= 30).sort((a, b) => (b.veces || 0) - (a.veces || 0)).slice(0, 2);
  const tipoSel = r.tipos.find((x) => x.k === r.tipo);
  const C = cc.data && !cc.data.sinDatos ? cc.data : r;   // mientras llega la primera, la que trae la vista
  const calcDim = cc.cargando || C.dim !== (f.dim || 'muro');
  const visibles = r.tipo ? r.tipos.filter((x) => x.k === r.tipo) : r.tipos;
  const grafDias = {
    labels: r.dias.map((x) => dm(x.d)),
    datasets: visibles.map((x) => ({ label: x.nombre, data: r.dias.map((y) => y[x.k]), backgroundColor: css(COLORES[x.k]), borderRadius: 3, borderSkipped: false, maxBarThickness: 30 })),
  };
  const grafSem = {
    labels: r.semanas.map((x) => dm(x.semana)),
    datasets: [{ label: 'Despacho incompleto', data: r.semanas.map((x) => x.n), backgroundColor: css('--red'), borderRadius: 3, borderSkipped: false, maxBarThickness: 30 }],
  };

  return (
    <>
      <div className="row" style={{ gap: 10, alignItems: 'flex-end', flexWrap: 'wrap', marginBottom: 8 }}>
        <label className="field" style={{ width: 'auto' }}><span>Pick desde</span><input type="date" value={f.desde || r.desde} onChange={(e) => setF({ ...f, desde: e.target.value })} /></label>
        <label className="field" style={{ width: 'auto' }}><span>Hasta</span><input type="date" value={f.hasta || r.hasta} onChange={(e) => setF({ ...f, hasta: e.target.value })} /></label>
        <span className="muted" style={{ fontSize: 13, flex: '1 1 300px' }}>
          Active hasta el {r.info.hasta ? dmy(String(r.info.hasta).slice(0, 10)) : '—'} (calculado el {fechaHora(new Date(r.info.construido).getTime())}). Se incluyen todas las órdenes ya cargadas; solo quedan fuera las que aún no se cargan y se pickearon en las últimas 36 horas, porque siguen en proceso. Los filtros de reclamos de arriba no se aplican aquí.
          {construyendo ? <b> Actualizando…</b> : puede('au.reclamos.cargar') && <> <button type="button" className="link" style={{ padding: 0 }} onClick={actualizar}>Actualizar ahora</button></>}
        </span>
        <a className="btn" href={`${API_URL}/auditoria/alertas/reporte?${aQs({ desde: f.desde, hasta: f.hasta })}`} title="Resumen, gráficos, tablas dinámicas y bases, con el período elegido. Tarda unos 20 segundos.">Reporte gerencial</a>
        <a className="btn" href={`${API_URL}/auditoria/alertas/excel?${qc}`}>Exportar a Excel</a>
      </div>

      <div className="row" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10 }}>
        <span style={{ fontWeight: 600, marginRight: 4 }}>Tipo de orden:</span>
        {['', ...r.flujos].map((x) => <button key={x} type="button" className={f.flujo === x ? 'btn' : 'ghost'} aria-pressed={f.flujo === x} onClick={() => setF({ ...f, flujo: x, tipo: '' })}>{x || 'Todas'}</button>)}
        {r.flujo && <span className="muted" style={{ fontSize: 13 }}>Toda la pantalla muestra solo órdenes {r.flujo} (menos la tabla por tipo y el gráfico de reclamos por semana).</span>}
      </div>

      <Kpis items={[['Órdenes pickeadas', N(t.ordenes)], ['Órdenes con desviación', `${N(t.con_desvio)} · ${pct(t.ordenes ? t.con_desvio / t.ordenes : 0)}`, 'bad'],
        ['Unidades con diferencia', N(t.faltan), 'bad'], ['Aún sin reclamo (se pueden revisar)', N(t.sin_reclamo), 'warn'],
        ['Reclamos «incompleto», última semana', sem.length ? `${N(sem[sem.length - 1].n)}${alza === null ? '' : ` (${alza >= 0 ? '+' : ''}${Math.round(alza * 100)}%)`}` : '—', alza > 0 ? 'bad' : '']]} />

      <Card title="Apertura por tipo de orden" hint="Mono: orden de un solo producto. Multi: orden de varios, que pasa por el putwall (por eso las diferencias de putwall son solo de Multi). Haz clic en una línea para filtrar toda la pantalla.">
        <TablaOrden filas={r.porFlujo} inicial={['ordenes', -1]} clave={(x) => x.k} alClic={(x) => r.flujos.includes(x.k) && setF({ ...f, flujo: f.flujo === x.k ? '' : x.k, tipo: '' })} cols={[
          ['k', 'Tipo de orden', false, (v) => <b className={r.flujo === v ? 'bad' : ''}>{r.flujo === v ? '▸ ' : ''}{v}</b>], ['ordenes', 'Órdenes', true, N], ['con_desvio', 'Con desviación', true, N], ['pct', '%', true, (v) => <b>{pct(v)}</b>],
          ...r.tipos.map((x) => [x.k, x.nombre, true, (v) => (v ? N(v) : '—')]), ['faltan', 'Unidades', true, N], ['sin_reclamo', 'Sin reclamo', true, N]]} />
      </Card>

      <PorEmpresa q={aQs({ desde: f.desde, hasta: f.hasta, flujo: f.flujo, tipo: f.tipo })} />

      <Card title="Lo principal del período">
        <ul style={{ margin: 0, paddingLeft: 18, lineHeight: 1.7 }}>
          <li><b>Donde más se generan errores: {principal.etapa}.</b> «{principal.nombre}» son {N(principal.ordenes)} órdenes, {pct(t.con_desvio ? principal.ordenes / t.con_desvio : 0)} de las que tienen desviación.</li>
          {masRiesgo.length > 0 && <li><b>Lo que más termina en reclamo:</b> {masRiesgo.map((x) => `«${x.nombre}» (${dec(x.veces)} veces más que una orden normal)`).join(' y ')}.</li>}
          {peorTurno && mejorTurno && peorTurno !== mejorTurno && <li><b>Turno {peorTurno.k}:</b> {pct(peorTurno.pct)} de sus órdenes con desviación, contra {pct(mejorTurno.pct)} del turno {mejorTurno.k}.</li>}
          {r.variosVeces > 1 && <li><b>Órdenes repartidas en 2 o más cartones:</b> reclaman {dec(r.variosVeces)} veces más. En el período fueron {N(t.varios)}.</li>}
        </ul>
      </Card>

      <Card title="Dónde se generan los errores" hint="Cada desviación es una diferencia de unidades entre dos etapas registradas en Active. «Veces más reclamos»: reclamos de despacho incompleto o equivocado de esas órdenes contra las órdenes sin desviación, en todo el historial cargado. Es una señal para revisar, no prueba que falte el producto. Haz clic en una línea para filtrar todo lo de abajo.">
        <TablaOrden filas={r.tipos} inicial={['ordenes', -1]} clave={(x) => x.k} alClic={(x) => setF({ ...f, tipo: f.tipo === x.k ? '' : x.k })} cols={[
          ['nombre', 'Desviación', false, (v, x) => <b className={r.tipo === x.k ? 'bad' : ''}>{r.tipo === x.k ? '▸ ' : ''}{v}</b>],
          ['etapa', 'Etapa', false, chico], ['ordenes', 'Órdenes', true, N], ['porMil', 'Por cada 1.000', true, (v) => dec(v)],
          ['veces', 'Veces más reclamos', true, (v, x) => (v === null || x.casos < 30 ? <span title="Muy pocos casos para comparar">—</span> : <b className={v >= 5 ? 'bad' : 'warn'} title={`${N(x.reclamados)} reclamos en ${N(x.casos)} órdenes`}>{dec(v)}×</b>)],
          ['accion', 'Acción sugerida', false, (v) => <span style={{ fontSize: 12.5, display: 'inline-block', minWidth: 280 }}>{v}</span>]]} />
        {tipoSel && <button type="button" className="ghost" style={{ marginTop: 8 }} onClick={() => setF({ ...f, tipo: '' })}>Ver todas las desviaciones</button>}
      </Card>

      <div className="grid" style={{ marginTop: 12 }}>
        <Card className="s8" title="Desviaciones por día de pick">
          <Grafico apilado alto={250} label="Órdenes con desviación por día" datos={grafDias} />
        </Card>
        <Card className="s4" title="Por turno de pick">
          <TablaOrden filas={r.turnos} inicial={['pct', -1]} clave={(x) => x.k} cols={[
            ['k', 'Turno'], ['ordenes', 'Órdenes', true, N], ['desvios', 'Con desviación', true, N], ['pct', '%', true, (v) => pct(v)]]} />
        </Card>
        <Card className="s5" title="Reclamos «Despacho incompleto» por semana" hint={`Reclamos cargados hasta el ${sem.length ? dmy(sem[sem.length - 1].ultima) : '—'}. El cliente reclama en general 6 días después del despacho.`}>
          <Grafico leyenda={false} alto={230} label="Reclamos por despacho incompleto por semana" datos={grafSem} />
        </Card>
        <Card className="s7" title={`Dónde se concentra${tipoSel ? ` · ${tipoSel.nombre}` : ''}`} hint={`% de las órdenes de cada uno que tienen desviación. Promedio de esta vista: ${pct(C.mediaDim)}. Indica dónde revisar el proceso primero; no prueba responsabilidad.${C.dim === 'picker' ? ' CD de origen: de dónde salieron las unidades que pickeó en el período (si son varios, con su %).' : ''}`}>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
            {(C.dims || r.dims).map(([k, n]) => <button key={k} type="button" className={(f.dim || 'muro') === k ? 'btn' : 'ghost'} aria-pressed={(f.dim || 'muro') === k} onClick={() => setF({ ...f, dim: k })}>{n}</button>)}
            {calcDim && <span className="muted" style={{ fontSize: 13, alignSelf: 'center' }}>Calculando…{f.dim === 'picker' ? ' (Picker tarda unos segundos la primera vez: calcula el CD de origen)' : ''}</span>}
          </div>
          <div style={{ opacity: calcDim ? 0.45 : 1, transition: 'opacity .15s' }}>
          {C.concentracion.length ? <TablaOrden key={C.dim} filas={C.concentracion} inicial={['exceso', -1]} clave={(x) => x.k} cols={[
            ['k', C.dimNombre], ...(C.concentracion[0]?.empresa ? [['empresa', 'Empresa', false, chico]] : []), ...(C.dim === 'picker' ? [['cd', 'CD de origen', false, chico]] : []), ['ordenes', 'Órdenes', true, N], ['desvios', 'Con desviación', true, N], ['pct', '%', true, (v) => pct(v)],
            ['veces', 'Veces el promedio', true, (v) => <b className={v >= 2 ? 'bad' : v >= 1.2 ? 'warn' : ''}>{dec(v)}×</b>]]} />
            : <p className="empty">Sin datos en esta vista.</p>}
          </div>
        </Card>
      </div>

      <Cancelaciones q={aQs({ desde: f.desde, hasta: f.hasta, flujo: f.flujo })} />

      <Card title={`Órdenes a revisar antes de que reclamen (${N(r.totalLista)})`} hint={`Órdenes con desviación que todavía no tienen reclamo, las más recientes primero. Se muestran ${N(r.lista.length)}: el Excel trae todas.`}>
        <TablaOrden filas={r.lista} inicial={['fecha', -1]} max={50} clave={(x) => x.orden} cols={[
          ['fecha', 'Pick', false, chico], ['orden', 'Orden'], ['flujo', 'Tipo', false, chico], ['desvio', 'Desviación', false, chico], ['faltan', 'Unid.', true, (v) => (v ? <b className="bad">{N(v)}</b> : '—')],
          ['skus', 'SKU', false, chico], ['cartones', 'Cartones', false, chico], ['turno', 'Turno'], ['muros', 'Muro', false, chico], ['estaciones', 'Estación', false, chico], ['ubica', 'Ubica en putwall', false, chico],
          ...(r.lista.some((x) => x.primeraUbica) ? [['primeraUbica', 'Primera ubicación (re-ubicado)', false, (v) => (v ? <b className="warn" style={{ fontSize: 12.5 }}>{v}</b> : '—')]] : [])]} />
      </Card>
    </>
  );
}
