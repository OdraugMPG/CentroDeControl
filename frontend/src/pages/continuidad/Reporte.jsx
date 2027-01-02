// Reporte del turno (empresas externas): asistencia de la empresa, avance por corte (cada N horas) contrastado con Active,
// actividades del turno (hecha / no se pudo, con motivo) y la entrega de turno. El supervisor Paris lo revisa en Monitoreo.
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useApp, useCarga } from '../../lib/contexto.jsx';
import { api, qs } from '../../lib/api.js';
import { Card, Cargando, PageHead, SelectorTurno, useTurnoSel } from '../../components/ui.jsx';
import { dmy, fechaHora } from '../../lib/fmt.js';
import { quienSoy } from '../../lib/permisos.js';
import { useRecordado } from '../../lib/recordar.js';

const N = (v) => (v === null || v === undefined ? '—' : Number(v).toLocaleString('es-CL'));
const hh = (t) => `${String(new Date(t).getHours()).padStart(2, '0')}:00`;
// estado de un corte: [texto, color]
export const ESTADO_CORTE = {
  futuro: ['Aún no empieza', '--muted'], en_curso: ['En curso', '--blue'], por_reportar: ['Por reportar', '--yellow'], atrasado: ['Atrasado', '--red'],
  reportado: ['Reportado', '--teal'], observado: ['Observado', '--violet'], validado: ['Validado', '--green'],
};
export function EstadoCorte({ e }) {
  const [t, c] = ESTADO_CORTE[e] || [e, '--muted'];
  return <span className="pill" style={{ background: `color-mix(in srgb,var(${c}) 22%,transparent)`, borderLeft: `3px solid var(${c})` }}>{t}</span>;
}

function Asistencia({ r, onGuardada }) {
  const { avisar } = useApp();
  const a = r.asistencia;
  const [f, setF] = useState({ comprometida: '', presentes: '', comentario: '' });
  useEffect(() => { setF({ comprometida: a?.comprometida ?? '', presentes: a?.presentes ?? '', comentario: a?.comentario || '' }); }, [a?.confirmado_en]);
  const guardar = async () => {
    try { await api.put('/continuidad/reporte/asistencia', { fecha: r.fecha, turno: r.turno, empresa_id: r.empresa.id, ...f }); avisar('Asistencia de la empresa confirmada.'); onGuardada(); }
    catch (e) { avisar(e.message, 'err'); }
  };
  const dif = f.presentes !== '' && f.comprometida !== '' ? +f.presentes - +f.comprometida : null;
  return (
    <div style={{ display: 'grid', gap: 10 }}>
      <div className="row" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <label className="field" style={{ width: 150 }}><span>Comprometidas</span><input type="number" min="0" value={f.comprometida} disabled={!r.puedeRegistrar} onChange={(e) => setF({ ...f, comprometida: e.target.value })} /></label>
        <label className="field" style={{ width: 150 }}><span>Presentes</span><input type="number" min="0" value={f.presentes} disabled={!r.puedeRegistrar} onChange={(e) => setF({ ...f, presentes: e.target.value })} /></label>
        {dif !== null && <b className={dif < 0 ? 'warn' : 'ok'} style={{ paddingBottom: 8 }}>{dif > 0 ? '+' : ''}{dif} personas</b>}
        <label className="field" style={{ flex: 1, minWidth: 200 }}><span>Comentario (ausencias, reemplazos)</span><input type="text" value={f.comentario} disabled={!r.puedeRegistrar} onChange={(e) => setF({ ...f, comentario: e.target.value })} /></label>
      </div>
      <div className="row">
        {r.puedeRegistrar && <button type="button" className="btn" disabled={f.presentes === ''} onClick={guardar}>{a ? 'Actualizar asistencia' : 'Confirmar asistencia'}</button>}
        {a && <span className="muted" style={{ fontSize: 13 }}>Confirmada por {a.confirmado_por}, {fechaHora(new Date(a.confirmado_en).getTime())}.</span>}
      </div>
    </div>
  );
}

function Corte({ r, k, onGuardado }) {
  const { avisar } = useApp();
  const inicial = () => Object.fromEntries(r.procesos.map((p) => { const x = k.filas.find((f) => f.proceso === p); return [p, { unidades: x?.unidades ?? '', dotacion: x?.dotacion ?? '', bloqueos: x?.bloqueos || '', comentario: x?.comentario || '' }]; }));
  const [v, setV] = useState(inicial);
  useEffect(() => setV(inicial()), [k.ini, k.filas.map((f) => f.reportado_en + f.estado).join()]);
  const validado = (p) => k.filas.find((f) => f.proceso === p)?.estado === 'validado';
  const set = (p, c) => (e) => setV({ ...v, [p]: { ...v[p], [c]: e.target.value } });
  const editable = r.puedeRegistrar && k.estado !== 'futuro';
  const guardar = async () => {
    try {
      const x = await api.post('/continuidad/reporte/corte', { fecha: r.fecha, turno: r.turno, empresa_id: r.empresa.id, corte_ini: k.ini, filas: r.procesos.map((p) => ({ proceso: p, ...v[p] })) });
      avisar(`Corte ${hh(k.ini)}–${hh(k.fin)} reportado (${x.guardadas} procesos).`); onGuardado();
    } catch (e) { avisar(e.message, 'err'); }
  };
  const obs = k.filas.filter((f) => f.estado === 'observado' && f.observacion);
  return (
    <>
      {obs.length > 0 && <p className="msg err">Observado por {obs[0].revisado_por}: {[...new Set(obs.map((f) => f.observacion))].join(' · ')}. Corrige y vuelve a reportar.</p>}
      <div className="tscroll"><table>
        <thead><tr><th>Proceso</th><th className="num">Unidades</th><th className="num" title="Lo que registró Active en esta misma ventana, para todo el CD (no solo tu empresa)">Active (CD)</th>
          <th className="num">Dotación</th><th>Bloqueo</th><th>Comentario</th></tr></thead>
        <tbody>{r.procesos.map((p) => {
          const bloq = !editable || validado(p);
          return (
            <tr key={p}><td><b>{p}</b>{validado(p) && <small className="ok" style={{ display: 'block' }}>validado</small>}</td>
              <td className="num"><input type="number" min="0" style={{ width: 90 }} value={v[p].unidades} disabled={bloq} onChange={set(p, 'unidades')} aria-label={`Unidades ${p}`} /></td>
              <td className="num muted">{N(k.active[p])}</td>
              <td className="num"><input type="number" min="0" style={{ width: 70 }} value={v[p].dotacion} disabled={bloq} onChange={set(p, 'dotacion')} aria-label={`Dotación ${p}`} /></td>
              <td><select value={v[p].bloqueos} disabled={bloq} onChange={set(p, 'bloqueos')} aria-label={`Bloqueo ${p}`} style={{ maxWidth: 220 }}><option value="">Sin bloqueo</option>{r.causas.map((c) => <option key={c}>{c}</option>)}</select></td>
              <td><input type="text" value={v[p].comentario} disabled={bloq} onChange={set(p, 'comentario')} aria-label={`Comentario ${p}`} style={{ minWidth: 160 }} /></td></tr>);
        })}</tbody>
      </table></div>
      <div className="row" style={{ marginTop: 10 }}>
        {editable && <button type="button" className="btn" onClick={guardar}>{k.filas.length ? 'Corregir reporte del corte' : 'Reportar corte'}</button>}
        {k.estado === 'futuro' && <span className="muted">Este corte aún no empieza.</span>}
        {k.filas[0] && <span className="muted" style={{ fontSize: 13 }}>Reportado por {k.filas[0].reportado_por}, {fechaHora(new Date(k.filas[0].reportado_en).getTime())}.</span>}
      </div>
    </>
  );
}

function Actividades({ r, onCambio }) {
  const { avisar } = useApp();
  const [motivo, setMotivo] = useState({});
  const act = async (id, body, ok) => { try { await api.patch(`/continuidad/tareas/${id}`, body); avisar(ok); onCambio(); } catch (e) { avisar(e.message, 'err'); } };
  if (!r.tareas.length) return <p className="empty">No hay actividades asignadas a este turno.</p>;
  return (
    <div className="tscroll"><table>
      <thead><tr><th>Actividad</th><th>Categoría</th><th>Estado</th><th /></tr></thead>
      <tbody>{r.tareas.map((t) => (
        <tr key={t.id}>
          <td>{t.titulo}{t.heredada_de && <small className="warn" style={{ display: 'block' }}>Pendiente del turno {t.heredada_de_turno}</small>}
            {t.revision === 'observada' && <small className="bad" style={{ display: 'block' }}>Observada por {t.revisado_por}: {t.observacion_rev}</small>}
            {t.revision === 'validada' && <small className="ok" style={{ display: 'block' }}>Validada por {t.revisado_por}</small>}</td>
          <td>{t.categoria}</td>
          <td>{t.estado === 'cerrada' ? <span className="pill ok">Hecha</span> : t.resultado === 'no_ejecutada' ? <span className="pill bad" title={t.motivo}>No se pudo: {t.motivo}</span> : <span className="pill mid">Abierta</span>}</td>
          <td>{r.puedeRegistrar && <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            {t.estado !== 'cerrada' && <button type="button" className="ghost" onClick={() => act(t.id, { estado: 'cerrada' }, 'Actividad marcada como hecha.')}>Hecha</button>}
            {t.estado === 'cerrada' && <button type="button" className="ghost" onClick={() => act(t.id, { estado: 'abierta' }, 'Actividad reabierta.')}>Reabrir</button>}
            {t.estado !== 'cerrada' && <>
              <select value={motivo[t.id] || ''} onChange={(e) => setMotivo({ ...motivo, [t.id]: e.target.value })} aria-label="Motivo" style={{ maxWidth: 200 }}>
                <option value="">Motivo si no se pudo…</option>{r.causas.map((c) => <option key={c}>{c}</option>)}</select>
              <button type="button" className="ghost" disabled={!motivo[t.id]} onClick={() => act(t.id, { resultado: 'no_ejecutada', motivo: motivo[t.id] }, 'Registrado: pasa al turno siguiente con su motivo.')}>No se pudo</button>
            </>}
          </div>}</td>
        </tr>))}</tbody>
    </table></div>
  );
}

export default function Reporte() {
  const { meta, usuario } = useApp();
  const { fecha, turno, set } = useTurnoSel();
  const [empresa, setEmpresa] = useRecordado('reporte:empresa', '');
  const d = useCarga(() => (fecha ? api.get('/continuidad/reporte?' + qs({ fecha, turno, empresa })) : Promise.resolve(null)), [fecha, turno, empresa]);
  const r = d.data;
  const [sel, setSel] = useState(null);
  // corte elegido: el que se pidió, o el primero que falta reportar, o el último que ya empezó
  const cortes = r?.cortes || [];
  const pendiente = cortes.find((k) => ['atrasado', 'por_reportar', 'observado'].includes(k.estado)) || [...cortes].reverse().find((k) => k.estado !== 'futuro') || cortes[0];
  const k = cortes.find((x) => x.ini === sel) || pendiente;
  if (!meta || !fecha) return <Cargando />;
  return (
    <>
      <PageHead title="Reporte del turno" sub={r?.empresa ? `${r.empresa.nombre} · turno ${turno} del ${dmy(fecha)} · reporta ${quienSoy(usuario)}` : `Turno ${turno} del ${dmy(fecha)}`}>
        {r && !r.alcance && r.empresas.length > 0 && <label className="field" style={{ width: 'auto' }}><span>Empresa</span>
          <select value={r.empresa?.id || ''} onChange={(e) => setEmpresa(e.target.value)}>{r.empresas.map((e) => <option key={e.id} value={e.id}>{e.nombre}</option>)}</select></label>}
      </PageHead>
      <SelectorTurno fecha={fecha} turno={turno} onChange={set} />
      {!r ? <Cargando error={d.error} /> : !r.empresa ? <p className="empty">Ninguna empresa opera el turno {turno} según la Configuración.</p> : <>
        {!r.puedeRegistrar && <p className="msg err">{r.alcance ? `Tu usuario reporta el turno ${r.alcance.turnos.join(', ') || '(sin turno asignado esta semana)'}: este turno lo ves sin poder modificarlo.` : 'Puedes ver este reporte sin modificarlo.'}</p>}
        {r.inst && !r.inst.programado && <p className="msg err">El turno {turno} no opera ese día según el calendario.</p>}
        <Card title={<><span className="step">1</span>Asistencia de {r.empresa.nombre}</>} hint="Personas comprometidas por contrato para el turno y cuántas se presentaron.">
          <Asistencia r={r} onGuardada={d.recargar} />
        </Card>
        <Card title={<><span className="step">2</span>Avance por corte (cada {r.horasCorte} h)</>}
          hint="Reporta al cierre de cada corte lo que hizo tu empresa por proceso. «Active (CD)» es lo que registró el sistema en esa ventana para todo el CD, como referencia. Un corte sin reporte 20 min después de su cierre queda atrasado.">
          <div className="chips" style={{ marginBottom: 10 }}>{cortes.map((x) => (
            <button key={x.ini} type="button" className="chip" aria-pressed={k?.ini === x.ini} onClick={() => setSel(x.ini)}>
              {hh(x.ini)}–{hh(x.fin)} <EstadoCorte e={x.estado} /></button>))}</div>
          {k && <Corte r={r} k={k} onGuardado={d.recargar} />}
        </Card>
        <Card title={<><span className="step">3</span>Actividades del turno</>} hint="Marca lo hecho. Lo que no se pudo queda abierto con su motivo y pasa al turno siguiente con la entrega.">
          <Actividades r={r} onCambio={d.recargar} />
        </Card>
        <Card title={<><span className="step">4</span>Entrega de turno</>}>
          <p className="muted" style={{ margin: 0 }}>Al terminar, entrega el turno en <Link className="link" to={`/continuidad/turno?fecha=${fecha}&turno=${turno}`}>Mi turno</Link> (situación, riesgos y pendientes)
            {' '}y revisa las tareas de inventario y consolidación en <Link className="link" to={`/gestion/turno?fecha=${fecha}`}>Gestión diaria → Mi turno</Link>.</p>
        </Card>
      </>}
    </>
  );
}
