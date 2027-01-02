// Monitoreo de turnos (supervisores Paris): por turno y empresa externa, la asistencia, el estado de cada corte de avance
// (atrasado, reportado, observado, validado), lo reportado contra Active, las actividades y la entrega de turno.
// El supervisor valida u observa cada corte; lo observado vuelve a la empresa para que lo corrija.
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useApp, useCarga } from '../../lib/contexto.jsx';
import { api, qs, API_URL } from '../../lib/api.js';
import { Card, Cargando, Kpis, PageHead } from '../../components/ui.jsx';
import { dmy, fechaHora } from '../../lib/fmt.js';
import { useRecordado } from '../../lib/recordar.js';
import { EstadoCorte } from './Reporte.jsx';

const N = (v) => (v === null || v === undefined ? '—' : Number(v).toLocaleString('es-CL'));
const hh = (t) => `${String(new Date(t).getHours()).padStart(2, '0')}:00`;

/** Detalle de un corte de una empresa: lo reportado contra Active, con validar u observar */
function DetalleCorte({ fecha, turno, emp, k, onRevisado }) {
  const { avisar } = useApp();
  const [obs, setObs] = useState('');
  const revisar = async (accion) => {
    try { await api.post('/continuidad/monitoreo/revisar', { fecha, turno, empresa_id: emp.id, corte_ini: k.ini, accion, observacion: obs }); avisar(accion === 'validar' ? 'Corte validado.' : 'Corte observado: vuelve a la empresa.'); setObs(''); onRevisado(); }
    catch (e) { avisar(e.message, 'err'); }
  };
  if (!k.filas.length) return <p className="muted" style={{ margin: '6px 0' }}>{emp.nombre} no ha reportado el corte {hh(k.ini)}–{hh(k.fin)}. Active registró: {Object.entries(k.active).map(([p, u]) => `${p} ${N(u)}`).join(' · ') || 'nada'}.</p>;
  return (
    <div style={{ margin: '6px 0 4px' }}>
      <div className="tscroll"><table>
        <thead><tr><th>Proceso</th><th className="num">Reportado</th><th className="num" title="Active en la misma ventana, todo el CD">Active (CD)</th><th className="num">Dotación</th><th className="num">u. por persona</th><th>Bloqueo</th><th>Comentario</th><th>Estado</th></tr></thead>
        <tbody>{k.filas.map((f) => (
          <tr key={f.proceso}><td><b>{f.proceso}</b></td><td className="num"><b>{N(f.unidades)}</b></td>
            <td className={`num ${f.active !== null && f.unidades !== null && f.unidades > f.active ? 'warn' : 'muted'}`} title={f.active !== null && f.unidades > f.active ? 'Reporta más de lo que registró Active para todo el CD' : ''}>{N(f.active)}</td>
            <td className="num">{N(f.dotacion)}</td><td className="num">{f.unidades && f.dotacion ? N(Math.round(f.unidades / f.dotacion)) : '—'}</td>
            <td>{f.bloqueos ? <span className="pill bad">{f.bloqueos}</span> : <span className="muted">—</span>}</td><td>{f.comentario || <span className="muted">—</span>}</td>
            <td><EstadoCorte e={f.estado} />{f.revisado_por && <small className="muted" style={{ display: 'block' }}>{f.revisado_por}</small>}</td></tr>))}</tbody>
      </table></div>
      <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
        <span className="muted" style={{ fontSize: 13 }}>Reportó {k.filas[0].reportado_por}, {fechaHora(new Date(k.filas[0].reportado_en).getTime())}.</span>
        <button type="button" className="btn" onClick={() => revisar('validar')}>Validar</button>
        <input type="text" value={obs} onChange={(e) => setObs(e.target.value)} placeholder="Qué debe corregir la empresa" aria-label="Observación" style={{ minWidth: 240 }} />
        <button type="button" className="ghost" disabled={!obs.trim()} onClick={() => revisar('observar')}>Observar</button>
      </div>
    </div>
  );
}

/** Actividades con resultado (hecha o no se pudo) que el supervisor valida u observa; observarla la reabre para la empresa */
function ActividadesPorValidar({ t, onRevisado }) {
  const { avisar } = useApp();
  const [obs, setObs] = useState({});
  const [verTodas, setVerTodas] = useState(false);
  const lista = t.tareas.lista.filter((x) => x.resultado && (verTodas || !x.revision));
  const revisar = async (id, accion) => {
    try { await api.post(`/continuidad/tareas/${id}/revisar`, { accion, observacion: obs[id] || '' }); avisar(accion === 'validar' ? 'Actividad validada.' : 'Actividad observada: vuelve a la empresa.'); onRevisado(); }
    catch (e) { avisar(e.message, 'err'); }
  };
  if (!t.tareas.lista.some((x) => x.resultado)) return null;
  return (
    <div style={{ borderTop: '1px solid var(--line)', paddingTop: 10 }}>
      <div className="row spread" style={{ alignItems: 'center' }}>
        <b>Actividades por validar ({t.tareas.porValidar})</b>
        <button type="button" className="link" onClick={() => setVerTodas(!verTodas)}>{verTodas ? 'Solo por validar' : 'Ver también las revisadas'}</button>
      </div>
      {!lista.length ? <p className="muted" style={{ margin: '6px 0' }}>Todo lo marcado ya está revisado.</p> : <div className="tscroll"><table>
        <thead><tr><th>Actividad</th><th>Resultado</th><th>Marcó</th><th>Revisión</th><th /></tr></thead>
        <tbody>{lista.map((x) => (
          <tr key={x.id}><td>{x.titulo}<small className="muted" style={{ display: 'block' }}>{x.categoria}</small></td>
            <td>{x.resultado === 'ejecutada' ? <span className="pill ok">Hecha</span> : <span className="pill bad" title={x.motivo}>No se pudo: {x.motivo}</span>}</td>
            <td>{x.cerrado_por || '—'}{x.empresa && <small className="muted" style={{ display: 'block' }}>{x.empresa}</small>}</td>
            <td>{x.revision ? <span className={`pill ${x.revision === 'validada' ? 'ok' : 'mid'}`} title={x.observacion_rev || ''}>{x.revision === 'validada' ? 'Validada' : 'Observada'}</span> : <span className="muted">Por validar</span>}</td>
            <td>{!x.revision && <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              <button type="button" className="btn" onClick={() => revisar(x.id, 'validar')}>Validar</button>
              <input type="text" value={obs[x.id] || ''} onChange={(e) => setObs({ ...obs, [x.id]: e.target.value })} placeholder="Qué corregir" aria-label="Observación" style={{ width: 170 }} />
              <button type="button" className="ghost" disabled={!(obs[x.id] || '').trim()} onClick={() => revisar(x.id, 'observar')}>Observar</button></div>}</td></tr>))}</tbody>
      </table></div>}
    </div>
  );
}

const pc = (v) => (v === null || v === undefined ? '—' : `${(v * 100).toFixed(0)}%`);
const tono = (v, bien, regular) => (v === null || v === undefined ? '' : v >= bien ? 'ok' : v >= regular ? 'mid' : 'bad');
/** Indicadores por empresa externa en los últimos días (también en Continuidad → Indicadores) */
export function IndicadoresEmpresas() {
  const [dias, setDias] = useRecordado('monitoreo:indicadores:dias', 30);
  const d = useCarga(() => api.get('/continuidad/indicadores/empresas?' + qs({ dias })), [dias]);
  const r = d.data;
  return (
    <Card title="Indicadores por empresa externa" hint={r ? `Del ${dmy(r.desde)} al ${dmy(r.hasta)}. Se mide desde que empezó el reporte por cortes. Un corte es «a tiempo» si se reportó hasta 20 min después de su cierre. Las actividades se atribuyen a la empresa de quien las marcó.` : ''}
      actions={<div className="row" style={{ gap: 8 }}>
        <select value={dias} onChange={(e) => setDias(+e.target.value)} aria-label="Período">{[7, 14, 30, 60, 90].map((n) => <option key={n} value={n}>Últimos {n} días</option>)}</select>
        <a className="ghost" href={`${API_URL}/continuidad/indicadores/empresas/excel?${qs({ dias })}`}>Descargar Excel</a></div>}>
      {!r ? <Cargando error={d.error} /> : !r.empresas.length ? <p className="empty">Aún no hay cortes vencidos en el período.</p> : <div className="tscroll"><table>
        <thead><tr><th>Empresa</th><th className="num">Turnos</th><th className="num">Cortes</th><th className="num">A tiempo</th><th className="num">Sin reporte</th><th className="num">Validados</th><th className="num">Observados</th>
          <th className="num">Asistencia</th><th className="num">Turnos con asistencia</th><th className="num">Actividades hechas</th><th className="num">No se pudieron</th><th>Bloqueos más frecuentes</th></tr></thead>
        <tbody>{r.empresas.map((e) => (
          <tr key={e.id}><td><b>{e.empresa}</b></td><td className="num">{e.turnos}</td><td className="num">{e.esperados}</td>
            <td className="num"><span className={`pill ${tono(e.pctATiempo, 0.95, 0.8)}`}>{pc(e.pctATiempo)}</span></td>
            <td className="num">{e.sinReporte ? <span className="bad">{e.sinReporte}</span> : '0'}</td>
            <td className="num">{pc(e.pctValidados)}</td><td className="num">{e.observados}</td>
            <td className="num"><span className={`pill ${tono(e.pctAsistencia, 0.98, 0.9)}`} title={`${e.presentes} de ${e.comprometida} comprometidas`}>{pc(e.pctAsistencia)}</span></td>
            <td className="num">{pc(e.pctConAsistencia)}</td><td className="num">{e.hechas}</td>
            <td className="num" title={e.motivos.map((x) => `${x.k} (${x.n})`).join('\n')}>{e.noEjecutadas}</td>
            <td>{e.bloqueos.map((x) => `${x.k} (${x.n})`).join(' · ') || <span className="muted">—</span>}</td></tr>))}</tbody>
      </table></div>}
    </Card>
  );
}

function Turno({ t, fecha, onRevisado }) {
  const [abierto, setAbierto] = useState(null);   // `${empresa}|${corte}`
  const entrega = t.entregas.at(-1);
  return (
    <Card title={`Turno ${t.turno}`} hint={`${hh(t.inst.start)}–${hh(t.inst.end)} · cortes cada ${t.horasCorte} h · actividades ${t.tareas.cerradas}/${t.tareas.total} hechas${t.tareas.noEjecutadas ? `, ${t.tareas.noEjecutadas} no se pudieron` : ''}${t.tareas.vencidas ? `, ${t.tareas.vencidas} vencidas` : ''}`}
      actions={<div className="row" style={{ gap: 8 }}>
        {entrega ? <span className={`pill ${entrega.estado === 'confirmado' ? 'ok' : 'mid'}`} title={`Entregó ${entrega.jefe}${entrega.empresa ? ` (${entrega.empresa})` : ''}`}>Entrega {entrega.estado === 'confirmado' ? 'confirmada' : 'por confirmar'}</span>
          : <span className="pill">Sin entrega</span>}
        <Link className="link" to={`/continuidad/turno?fecha=${fecha}&turno=${t.turno}`}>Mi turno</Link></div>}>
      {!t.porEmpresa.length && <p className="empty">Ninguna empresa opera este turno según la Configuración.</p>}
      {t.porEmpresa.map((e) => {
        const a = e.asistencia;
        return (
          <div key={e.empresa.id} style={{ borderTop: '1px solid var(--line)', padding: '10px 0' }}>
            <div className="row" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
              <b style={{ minWidth: 110 }}>{e.empresa.nombre}</b>
              <span title={a ? `Confirmó ${a.confirmado_por}${a.comentario ? ` · ${a.comentario}` : ''}` : ''}>
                {a ? <span className={`pill ${a.presentes >= a.comprometida ? 'ok' : a.presentes >= a.comprometida * 0.9 ? 'mid' : 'bad'}`}>{a.presentes}/{a.comprometida} personas</span> : <span className="pill bad">Asistencia sin confirmar</span>}</span>
              <div className="chips">{e.cortes.map((k) => {
                const id = `${e.empresa.id}|${k.ini}`;
                return <button key={k.ini} type="button" className="chip" aria-pressed={abierto === id} disabled={k.estado === 'futuro'} onClick={() => setAbierto(abierto === id ? null : id)}>
                  {hh(k.ini)} <EstadoCorte e={k.estado} /></button>;
              })}</div>
            </div>
            {e.cortes.filter((k) => abierto === `${e.empresa.id}|${k.ini}`).map((k) => <DetalleCorte key={k.ini} fecha={fecha} turno={t.turno} emp={e.empresa} k={k} onRevisado={onRevisado} />)}
          </div>
        );
      })}
      <ActividadesPorValidar t={t} onRevisado={onRevisado} />
    </Card>
  );
}

export default function Monitoreo() {
  const { meta } = useApp();
  const [fecha, setFecha] = useRecordado('monitoreo:fecha', '');
  const f = fecha || meta?.fechaOperativa;
  const d = useCarga(() => (f ? api.get('/continuidad/monitoreo?' + qs({ fecha: f })) : Promise.resolve(null)), [f]);
  // se actualiza solo cada 2 minutos mientras la página está abierta
  useEffect(() => { const id = setInterval(() => d.recargar(), 120000); return () => clearInterval(id); }, [d.recargar]);
  if (!meta) return <Cargando />;
  const r = d.data;
  const todos = (r?.turnos || []).flatMap((t) => t.porEmpresa);
  const cortes = todos.flatMap((e) => e.cortes);
  const cuenta = (est) => cortes.filter((k) => k.estado === est).length;
  return (
    <>
      <PageHead title="Monitoreo de turnos" sub={`Lo que reportan las empresas externas en cada turno del ${dmy(f)}, contra lo que registra Active. Valida u observa cada corte.`}>
        <label className="field" style={{ width: 'auto' }}><span>Fecha</span><input type="date" value={f || ''} onChange={(e) => setFecha(e.target.value)} /></label>
      </PageHead>
      {!r ? <Cargando error={d.error} /> : <>
        <Kpis items={[
          ['Cortes atrasados', cuenta('atrasado'), cuenta('atrasado') ? 'bad' : 'ok'],
          ['Por validar', cuenta('reportado'), cuenta('reportado') ? 'warn' : ''],
          ['Observados (en corrección)', cuenta('observado'), cuenta('observado') ? 'warn' : ''],
          ['Validados', cuenta('validado')],
          ['Asistencia confirmada', `${todos.filter((e) => e.asistencia).length}/${todos.length}`, todos.some((e) => !e.asistencia) ? 'warn' : 'ok'],
          ['Actividades por validar', r.turnos.reduce((s, t) => s + t.tareas.porValidar, 0), r.turnos.some((t) => t.tareas.porValidar) ? 'warn' : ''],
        ]} />
        {!r.turnos.length && <p className="empty">No hay turnos programados ese día.</p>}
        {r.turnos.map((t) => <Turno key={t.turno} t={t} fecha={f} onRevisado={d.recargar} />)}
        <IndicadoresEmpresas />
      </>}
    </>
  );
}
