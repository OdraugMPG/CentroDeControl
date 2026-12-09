// Auditoría · Trazabilidad en Active: carga del CSV del «Seguimiento de la actividad del almacén» tal como lo exporta Active
// (varios a la vez, o los que dejó el robot en su carpeta del servidor) y, para cada SKU reclamado, la historia de su cartón:
// Pick, Pack, LOAD, si el SKU realmente se empacó en ese cartón, mismo día y turno, usuarios entre Pack y LOAD y cancelación.
import { useEffect, useRef, useState } from 'react';
import { useApp, useCarga } from '../../lib/contexto.jsx';
import { api } from '../../lib/api.js';
import { Kpis, Card, Cargando } from '../../components/ui.jsx';
import { TablaOrden } from '../control/Recepcion.jsx';
import { N, dmy, fechaHora } from '../../lib/fmt.js';

const chico = (v) => <span style={{ fontSize: 12.5 }}>{v || '—'}</span>;
const siNo = (v, bueno) => (v === true ? <span className={bueno === true ? '' : 'bad'}>Sí</span> : v === false ? <span className={bueno === false ? '' : 'bad'}>No</span> : '—');
const FILTROS = [['', 'Todas'], ['enc', 'Encontradas en Active'], ['noEmp', 'SKU no empacado en el cartón'], ['cancel', 'Canceladas'], ['alerta', 'Con alertas'], ['sin', 'Sin actividad cargada']];
const pasa = (k) => (x) => !k || (k === 'enc' && x.encontrado) || (k === 'noEmp' && x.skuEmpacado === false) || (k === 'cancel' && x.cancelado) || (k === 'alerta' && x.alertas) || (k === 'sin' && !x.encontrado);

// Carga automática desde la carpeta del robot: interruptor y estado (el servidor revisa la carpeta cada 2 minutos)
function AutoCarga({ alCargar }) {
  const { avisar, puede } = useApp();
  const [e, setE] = useState(null);
  const [ocupado, setOcupado] = useState(false);
  const leer = () => api.get('/auditoria/actividad/auto').then(setE).catch(() => {});
  useEffect(() => { leer(); const t = setInterval(() => { leer(); alCargar(); }, 60000); return () => clearInterval(t); }, []);  // eslint-disable-line react-hooks/exhaustive-deps
  if (!e) return null;
  const cambiar = async () => {
    setOcupado(true);
    try { setE(await api.post('/auditoria/actividad/auto', { activo: !e.activo })); avisar(e.activo ? 'Carga automática apagada.' : 'Carga automática encendida: la carpeta se revisa cada 2 minutos.'); }
    catch (err) { avisar(err.message, 'err'); } finally { setOcupado(false); }
  };
  const U = e.ultimo;
  return (
    <div className="row" style={{ gap: 10, alignItems: 'center', flexWrap: 'wrap', marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--line)' }}>
      <button type="button" className={e.activo ? 'btn' : 'ghost'} aria-pressed={e.activo} disabled={ocupado || !puede('au.reclamos.cargar')} onClick={cambiar}>
        Carga automática: {e.activo ? 'encendida' : 'apagada'}</button>
      <span className="muted" style={{ fontSize: 13 }}>
        {e.activo ? `Revisa ${e.carpeta} cada ${e.cadaMin} min y carga los archivos nuevos ya terminados.` : 'Enciéndela mientras el robot descarga: los archivos se cargan solos a medida que llegan.'}
        {e.ultima_revision && <> Última revisión: {fechaHora(new Date(e.ultima_revision).getTime())}{e.dia ? ` · ${N(e.cargados_hoy)} archivo(s) cargados el ${dmy(e.dia)}` : ''}.</>}
        {U?.conError?.length > 0 && <span className="bad" style={{ display: 'block' }}>Con error: {U.conError.map((x) => `${x.archivo}: ${x.error}`).join(' · ')}</span>}
      </span>
    </div>
  );
}

function CargaActive({ alCargar }) {
  const { avisar, puede } = useApp();
  const [ocupado, setOcupado] = useState(false);
  const [res, setRes] = useState(null);
  const inp = useRef(null);
  const listo = (out) => { setRes(out); avisar(`Active: ${N(out.cargados)} archivo(s) cargados, ${N(out.nuevas)} movimientos nuevos.`); alCargar(); };
  const subir = async (files) => {
    if (!files?.length) return;
    setOcupado(true);
    try { const fd = new FormData(); [...files].forEach((f) => fd.append('archivos', f)); listo(await api.post('/auditoria/actividad/cargar', fd)); }
    catch (e) { avisar(e.message, 'err'); } finally { setOcupado(false); }
  };
  const carpeta = async () => {
    setOcupado(true);
    try { listo(await api.post('/auditoria/actividad/carpeta')); } catch (e) { avisar(e.message, 'err'); } finally { setOcupado(false); }
  };
  if (!puede('au.reclamos.cargar')) return null;
  return (
    <Card title="Cargar el Seguimiento de la actividad del almacén (Active)"
      hint="Se carga el CSV tal como lo exporta Active, sin abrirlo ni guardarlo en Excel. Se pueden elegir varios a la vez (el robot baja 12 por día). Un archivo ya cargado se reconoce por su huella y no se repite; los movimientos repetidos entre tramos se descartan.">
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}
        onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); subir(e.dataTransfer.files); }}>
        <button type="button" className="btn" disabled={ocupado} onClick={() => inp.current.click()}>{ocupado ? 'Cargando…' : 'Elegir archivos CSV'}</button>
        <button type="button" className="ghost" disabled={ocupado} onClick={carpeta} title="Lee en el servidor la carpeta donde el robot guarda las descargas y carga los CSV que aún no estén cargados.">Cargar desde la carpeta del robot</button>
        <span className="muted" style={{ fontSize: 13 }}>o arrastra los archivos aquí</span>
        <input ref={inp} type="file" accept=".csv" multiple hidden onChange={(e) => { subir(e.target.files); e.target.value = ''; }} />
      </div>
      <AutoCarga alCargar={alCargar} />
      {res && <p className="hint" style={{ marginTop: 8 }}>
        {N(res.archivos)} archivo(s): {N(res.cargados)} cargados, {N(res.repetidos)} ya estaban cargados{res.conError.length ? `, ${N(res.conError.length)} con error` : ''}.
        {' '}{N(res.nuevas)} movimientos nuevos{res.repetidas ? ` (${N(res.repetidas)} repetidos descartados)` : ''}.
        {res.conError.map((x) => <span key={x.archivo} className="bad" style={{ display: 'block' }}>{x.error}</span>)}
      </p>}
    </Card>
  );
}

/** Trazabilidad de cualquier cartón (u orden) de Active, tenga o no un reclamo asociado. */
function BuscarCarton() {
  const [txt, setTxt] = useState('');
  const [r, setR] = useState(null);
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState(null);
  const buscar = async (v = txt) => {
    if (!v.trim()) return;
    setTxt(v); setCargando(true); setError(null);
    try { setR(await api.get(`/auditoria/actividad/carton?q=${encodeURIComponent(v)}`)); } catch (e) { setError(e.message); } finally { setCargando(false); }
  };
  const fila = (k, v) => <div style={{ display: 'grid', gridTemplateColumns: '150px 1fr', gap: 8, fontSize: 13.5, padding: '2px 0' }}><span className="muted">{k}</span><span>{v || '—'}</span></div>;
  return (
    <Card title="Buscar un cartón u orden en Active" hint="La trazabilidad de cualquier cartón, tenga o no un reclamo: escribe uno o varios cartones (o una orden de Active, para ver todos sus cartones) separados por espacio o coma.">
      <form className="row" style={{ gap: 8, flexWrap: 'wrap' }} onSubmit={(e) => { e.preventDefault(); buscar(); }}>
        <input type="search" value={txt} onChange={(e) => setTxt(e.target.value)} placeholder="Ej.: DDA10817155 o 199401439" style={{ width: 320 }} aria-label="Cartón u orden de Active" />
        <button type="submit" className="btn" disabled={cargando || !txt.trim()}>{cargando ? 'Buscando…' : 'Buscar'}</button>
        {r && <button type="button" className="ghost" onClick={() => { setR(null); setTxt(''); }}>Limpiar</button>}
      </form>
      {error && <p className="msg err" role="alert">{error}</p>}
      {r && <>
        {r.noEncontrados?.length > 0 && <p className="hint" style={{ marginTop: 8 }}>Sin movimientos en los archivos de Active cargados: {r.noEncontrados.join(', ')}.</p>}
        {r.cartones.map((c) => (
          <div key={c.carton} style={{ borderTop: '1px solid var(--line)', marginTop: 12, paddingTop: 10 }}>
            <h4 style={{ margin: '0 0 6px' }}>Cartón <span className="mono">{c.carton}</span>{c.cancelado && <span className="bad" style={{ marginLeft: 8 }}>Cancelado</span>}</h4>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '0 24px' }}>
              <div>
                {fila('Orden', c.orden)}
                {fila('SKU empacados', c.skusEmpacados)}
                {fila('Pick', c.pick || (c.otros.length ? 'en otro contenedor de la orden (tote de picking)' : null))}
                {fila('Pack', c.pack)}
                {fila('LOAD', c.load)}
              </div>
              <div>
                {fila('Turno Pick → LOAD', c.turnoPick ? `${c.turnoPick} → ${c.turnoLoad || '—'}${c.mismoDiaTurno === true ? ' (mismo día y turno)' : c.mismoDiaTurno === false ? ' (pasó a otro turno)' : ''}` : null)}
                {fila('Personas Pack → LOAD', c.usuariosEntre != null ? `${c.usuariosEntre} · ${c.listaUsuarios || '—'}` : null)}
                {fila('Cancelación', c.cancelado ? c.detalleCancel : 'No')}
                {fila('Alertas', c.alertas ? <span className="warn">{c.alertas}</span> : 'Sin alertas')}
                {fila('Otros contenedores de la orden', c.otros.length ? <span>{c.otros.map((o) => <button key={o} type="button" className="link mono" style={{ padding: '0 6px 0 0' }} onClick={() => buscar(o)} title="Ver su trazabilidad">{o}</button>)}</span> : null)}
              </div>
            </div>
            <div className="tscroll" style={{ marginTop: 8, maxHeight: 340 }}><table>
              <thead><tr><th>Fecha y hora</th><th>Transacción</th><th>Tipo</th><th>Usuario</th><th>SKU</th><th className="num">Cant.</th><th>Desde</th><th>Hacia</th><th>Pallet</th><th>Excepción</th></tr></thead>
              <tbody>{c.movimientos.map((m, i) => <tr key={i}><td className="mono" style={{ whiteSpace: 'nowrap' }}>{m.f}</td><td>{m.trx || '—'}</td><td className="muted">{m.tipo_trx || '—'}</td><td className="mono">{m.usuario || '—'}</td>
                <td className="mono">{m.sku || '—'}</td><td className="num">{m.cantidad ?? '—'}</td><td className="mono">{m.ubic_ant || '—'}</td><td className="mono">{m.ubic_obj || '—'}</td><td className="mono">{m.pale || '—'}</td><td>{m.excepcion || '—'}</td></tr>)}</tbody>
            </table></div>
          </div>
        ))}
      </>}
    </Card>
  );
}

export default function TrazabilidadActive({ q }) {
  const [fil, setFil] = useState('');
  const est = useCarga(() => api.get('/auditoria/actividad'), []);
  const d = useCarga(() => api.get(`/auditoria/reclamos/trazabilidad?${q}`), [q]);
  const recargar = () => { est.recargar(); d.recargar(); };
  const e = est.data, r = d.data;
  return (
    <>
      <BuscarCarton />
      <CargaActive alCargar={recargar} />
      {e && <p className="hint" style={{ margin: '8px 0' }}>
        {e.archivos ? <>Cargado de Active: {N(e.archivos)} archivo(s), {N(e.movimientos)} movimientos, del {fechaHora(new Date(e.desde.replace(' ', 'T')).getTime())} al {fechaHora(new Date(e.hasta.replace(' ', 'T')).getTime())}.</> : 'Aún no se ha cargado ningún archivo de Active.'}
        {e.archivos > 0 && !e.tieneOrden && <span className="bad" style={{ display: 'block' }}>Los archivos no traen «ID de la órden»: agrégala en Active (Exportar → pasar «ID de la órden» a Seleccionado → Guardar diseño) para ver la orden de cada cartón.</span>}
      </p>}
      {!r ? <Cargando error={d.error} /> : r.sinDatos ? <p className="empty">Aún no hay reclamos cargados.</p> : !r.cargado ? <p className="empty">Carga los archivos de Active para ver la trazabilidad de los cartones reclamados.</p> : <>
        <Kpis items={[['Líneas SKU con cartón', N(r.tot.lineas)], ['Encontradas en Active', N(r.tot.encontradas)], ['SKU NO empacado en su cartón', N(r.tot.noEmpacado), r.tot.noEmpacado ? 'bad' : ''],
          ['SKU empacado (salió del CD)', N(r.tot.empacado)], ['Canceladas', N(r.tot.cancelados), r.tot.cancelados ? 'warn' : ''], ['Pick y LOAD el mismo día y turno', N(r.tot.mismoTurno)],
          ['Con alertas', N(r.tot.conAlertas), r.tot.conAlertas ? 'warn' : ''], ['Personas promedio entre Pack y LOAD', r.tot.usuariosProm === null ? '—' : r.tot.usuariosProm.toFixed(1)]]} />
        <div className="row" style={{ gap: 6, margin: '12px 0 8px', flexWrap: 'wrap' }}>
          {FILTROS.map(([k, t]) => <button key={k} type="button" className={fil === k ? 'btn' : 'ghost'} aria-pressed={fil === k} onClick={() => setFil(k)}>{t}</button>)}
        </div>
        <Card title={`Trazabilidad de los cartones reclamados (${N(r.n)} líneas)`}
          hint={`Una línea por SKU reclamado y su cartón. «SKU empacado»: si el SKU reclamado tiene un Pack en ese cartón en Active (No = no salió del CD en ese cartón). Mismo día y turno: del primer Pick al LOAD, con los turnos configurados. Personas entre Pack y LOAD: usuarios distintos, sin contar los de sistema (parimheuser, system…).${r.n > r.limite ? ` Se muestran ${N(r.limite)}: el Excel trae todas.` : ''}`}>
          <TablaOrden filas={r.filas.filter(pasa(fil))} inicial={['fecha_reclamo', -1]} max={100} clave={(x) => `${x.codigo}-${x.sku}`} cols={[
            ['codigo', 'Código', false, chico], ['fecha_reclamo', 'Reclamo', false, dmy], ['sku', 'SKU'], ['cartones', 'Cartón', false, chico],
            ['encontrado', 'En Active', false, (v) => (v ? 'Sí' : <span className="muted">No</span>)], ['orden', 'Orden', false, chico],
            ['skuEmpacado', 'SKU empacado', false, (v) => siNo(v, true)], ['skusEmpacados', 'SKU empacados en el cartón', false, chico],
            ['pick', 'Pick', false, chico], ['pack', 'Pack', false, chico], ['load', 'LOAD', false, chico],
            ['mismoDiaTurno', 'Mismo día y turno', false, (v, x) => <span title={x.turnoPick ? `Pick: ${x.turnoPick} · LOAD: ${x.turnoLoad || '—'}` : ''}>{v === true ? 'Sí' : v === false ? 'No' : '—'}</span>],
            ['usuariosEntre', 'Personas Pack→LOAD', true, (v, x) => <span title={x.listaUsuarios || ''}>{v ?? '—'}</span>],
            ['cancelado', 'Cancelado', false, (v, x) => (v ? <span className="bad" title={x.detalleCancel}>Sí</span> : x.encontrado ? 'No' : '—')],
            ['alertas', 'Alertas', false, (v) => (v ? <span className="warn" style={{ fontSize: 12.5 }}>{v}</span> : '—')], ['situacion', 'Situación del caso', false, chico]]} />
        </Card>
      </>}
      {e?.dias?.length > 0 && <Card title="Días cargados de Active" hint="Movimientos y contenedores por día de actividad: sirve para ver qué días faltan por descargar.">
        <TablaOrden filas={e.dias} inicial={['dia', -1]} max={31} clave={(x) => x.dia} cols={[['dia', 'Día', false, dmy], ['movimientos', 'Movimientos', true, N], ['contenedores', 'Contenedores', true, N]]} />
      </Card>}
    </>
  );
}
