// Continuidad → Contingencia (eje Continuidad operativa del Plan de trabajo): matriz de polivalencia de los roles críticos
// (titular y respaldos capacitados o en formación, con los puntos únicos de falla), fichas de contingencia por escenario y
// simulacros con su tiempo de recuperación. Quien edita el plan mantiene esta información; el resto la consulta.
import { useState } from 'react';
import { useApp, useCarga } from '../../lib/contexto.jsx';
import { api } from '../../lib/api.js';
import { Card, Cargando, Kpis, PageHead } from '../../components/ui.jsx';
import { dmy } from '../../lib/fmt.js';
import { useRecordado } from '../../lib/recordar.js';

const COB = { cubierto: ['Cubierto', 'ok'], parcial: ['Parcial', 'mid'], sin_respaldo: ['Sin respaldo', 'bad'] };
const RES = { exitoso: 'ok', con_observaciones: 'mid', fallido: 'bad' };
const hoy = () => new Date().toISOString().slice(0, 10);

function FormRol({ r, turnos, onListo, onCancelar }) {
  const { avisar } = useApp();
  const [f, setF] = useState({ nombre: r?.nombre || '', proceso: r?.proceso || '', cd: r?.cd || '', turno_id: r?.turno_id || '', criticidad: r?.criticidad || 'alta', minimo_respaldos: r?.minimo_respaldos ?? 1, descripcion: r?.descripcion || '', orden: r?.orden ?? 0 });
  const s = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const guardar = async () => {
    try { if (r) await api.put(`/continuidad/contingencia/roles/${r.id}`, f); else await api.post('/continuidad/contingencia/roles', f); avisar(r ? 'Rol actualizado.' : 'Rol agregado.'); onListo(); }
    catch (e) { avisar(e.message, 'err'); }
  };
  const borrar = async () => { try { await api.del(`/continuidad/contingencia/roles/${r.id}`); avisar('Rol eliminado.'); onListo(); } catch (e) { avisar(e.message, 'err'); } };
  return (
    <div style={{ display: 'grid', gap: 8, padding: '8px 0' }}>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <label className="field" style={{ flex: 2, minWidth: 200 }}><span>Rol crítico</span><input type="text" value={f.nombre} onChange={s('nombre')} placeholder="Ej.: Operador de sorter, Jefe de turno" /></label>
        <label className="field" style={{ width: 160 }}><span>Proceso</span><input type="text" value={f.proceso} onChange={s('proceso')} /></label>
        <label className="field" style={{ width: 120 }}><span>CD</span><input type="text" value={f.cd} onChange={s('cd')} /></label>
        <label className="field" style={{ width: 120 }}><span>Turno</span><select value={f.turno_id} onChange={s('turno_id')}><option value="">Todos</option>{turnos.map((t) => <option key={t}>{t}</option>)}</select></label>
        <label className="field" style={{ width: 120 }}><span>Criticidad</span><select value={f.criticidad} onChange={s('criticidad')}><option value="alta">Alta</option><option value="media">Media</option></select></label>
        <label className="field" style={{ width: 130 }}><span>Respaldos mínimos</span><input type="number" min="0" max="5" value={f.minimo_respaldos} onChange={s('minimo_respaldos')} /></label>
      </div>
      <label className="field"><span>Qué hace / por qué es crítico</span><input type="text" value={f.descripcion} onChange={s('descripcion')} /></label>
      <div className="row" style={{ gap: 8 }}><button type="button" className="btn" disabled={!f.nombre.trim()} onClick={guardar}>{r ? 'Guardar' : 'Agregar rol'}</button>
        <button type="button" className="ghost" onClick={onCancelar}>Cancelar</button>{r && <button type="button" className="link danger" onClick={borrar}>Eliminar rol</button>}</div>
    </div>
  );
}

/** Agregar titular o respaldo a un rol */
function AgregarPersona({ r, personas, onListo }) {
  const { avisar } = useApp();
  const [f, setF] = useState({ persona_id: '', nombre_txt: '', tipo: r.titulares.length ? 'respaldo' : 'titular', nivel: 'capacitado', capacitado_en: hoy() });
  const s = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const guardar = async () => {
    try { await api.post(`/continuidad/contingencia/roles/${r.id}/personas`, f); avisar('Persona agregada al rol.'); onListo(); }
    catch (e) { avisar(e.message, 'err'); }
  };
  return (
    <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
      <select value={f.persona_id} onChange={s('persona_id')} aria-label="Persona" style={{ maxWidth: 240 }}><option value="">Otra (escribir)</option>
        {personas.map((p) => <option key={p.id} value={p.id}>{p.nombre} · {p.rol}{p.empresa ? ` (${p.empresa})` : ''}</option>)}</select>
      {!f.persona_id && <input type="text" value={f.nombre_txt} onChange={s('nombre_txt')} placeholder="Nombre" aria-label="Nombre" style={{ width: 160 }} />}
      <select value={f.tipo} onChange={s('tipo')} aria-label="Tipo"><option value="titular">Titular</option><option value="respaldo">Respaldo</option></select>
      {f.tipo === 'respaldo' && <select value={f.nivel} onChange={s('nivel')} aria-label="Nivel"><option value="capacitado">Capacitado</option><option value="en_formacion">En formación</option></select>}
      {f.tipo === 'respaldo' && f.nivel === 'capacitado' && <input type="date" value={f.capacitado_en} onChange={s('capacitado_en')} aria-label="Capacitado el" />}
      <button type="button" className="btn" disabled={!f.persona_id && !f.nombre_txt.trim()} onClick={guardar}>Agregar</button>
    </div>
  );
}

function Matriz({ d, personas, turnos, onCambio }) {
  const { avisar } = useApp();
  const [form, setForm] = useState(null);   // 'nuevo' | id del rol | `p${id}` agregar persona
  const act = async (fn, ok) => { try { await fn(); avisar(ok); onCambio(); } catch (e) { avisar(e.message, 'err'); } };
  const chip = (a) => (
    <span key={a.id} className={`pill ${a.tipo === 'titular' ? '' : a.nivel === 'capacitado' ? 'ok' : 'mid'}`} style={{ marginRight: 4, marginBottom: 2, display: 'inline-flex', gap: 4, alignItems: 'center' }}
      title={a.tipo === 'respaldo' ? (a.nivel === 'capacitado' ? `Capacitado${a.capacitado_en ? ` el ${dmy(a.capacitado_en)}` : ''}` : 'En formación') : 'Titular'}>
      {a.nombre}{a.empresa ? ` (${a.empresa})` : ''}{a.tipo === 'respaldo' && a.nivel === 'en_formacion' ? ' · en formación' : ''}
      {d.editor && a.tipo === 'respaldo' && a.nivel === 'en_formacion' && <button type="button" className="link" style={{ fontSize: 11 }} onClick={() => act(() => api.put(`/continuidad/contingencia/asignaciones/${a.id}`, { nivel: 'capacitado' }), 'Marcado como capacitado.')}>capacitado</button>}
      {d.editor && <button type="button" className="link danger" style={{ fontSize: 11 }} aria-label={`Quitar a ${a.nombre}`} onClick={() => act(() => api.del(`/continuidad/contingencia/asignaciones/${a.id}`), 'Quitado del rol.')}>✕</button>}
    </span>);
  return (
    <>
      <Card title="Matriz de polivalencia" hint="Cada rol crítico con su titular y sus respaldos. Un rol está cubierto cuando tiene al menos su mínimo de respaldos capacitados (1 por defecto). El % de roles de criticidad alta cubiertos alimenta el indicador del Plan de trabajo."
        actions={d.editor && form !== 'nuevo' && <button type="button" className="btn" onClick={() => setForm('nuevo')}>Agregar rol</button>}>
        {form === 'nuevo' && <FormRol turnos={turnos} onListo={() => { setForm(null); onCambio(); }} onCancelar={() => setForm(null)} />}
        {!d.roles.length ? <p className="empty">Aún no hay roles críticos. {d.editor ? 'Agrega los roles sin los cuales el CD se detiene (por ejemplo: jefe de turno, operador de sorter, digitador de Active, operador de OSR) y después sus titulares y respaldos.' : ''}</p>
          : <div className="tscroll"><table>
            <thead><tr><th>Rol</th><th>Titular</th><th>Respaldos</th><th>Cobertura</th>{d.editor && <th />}</tr></thead>
            <tbody>{d.roles.map((r) => form === r.id ? <tr key={r.id}><td colSpan={5}><FormRol r={r} turnos={turnos} onListo={() => { setForm(null); onCambio(); }} onCancelar={() => setForm(null)} /></td></tr> : (
              <tr key={r.id}>
                <td><b>{r.nombre}</b>{r.criticidad === 'alta' ? '' : <span className="muted"> · media</span>}
                  <small className="muted" style={{ display: 'block' }}>{[r.proceso, r.cd, r.turno_id ? `turno ${r.turno_id}` : 'todos los turnos', `mínimo ${r.minimo_respaldos} respaldo${r.minimo_respaldos === 1 ? '' : 's'}`].filter(Boolean).join(' · ')}</small>
                  {r.descripcion && <small className="muted" style={{ display: 'block' }}>{r.descripcion}</small>}</td>
                <td>{r.titulares.length ? r.titulares.map(chip) : <span className="bad">Sin titular</span>}</td>
                <td>{r.respaldos.length ? r.respaldos.map(chip) : <span className="muted">—</span>}
                  {form === `p${r.id}` && <AgregarPersona r={r} personas={personas} onListo={() => { setForm(null); onCambio(); }} />}</td>
                <td><span className={`pill ${COB[r.cobertura][1]}`}>{COB[r.cobertura][0]}</span><small className="muted" style={{ display: 'block' }}>{r.capacitados} capacitado{r.capacitados === 1 ? '' : 's'}{r.enFormacion ? `, ${r.enFormacion} en formación` : ''}</small></td>
                {d.editor && <td><div className="row" style={{ gap: 6 }}>
                  <button type="button" className="link" onClick={() => setForm(form === `p${r.id}` ? null : `p${r.id}`)}>{form === `p${r.id}` ? 'Cerrar' : 'Agregar persona'}</button>
                  <button type="button" className="link" onClick={() => setForm(r.id)}>Editar</button></div></td>}
              </tr>))}</tbody>
          </table></div>}
      </Card>
      {d.puntosUnicos.length > 0 && <Card title={`Puntos únicos de falla (${d.puntosUnicos.length})`} hint="Personas que son el único titular o el único respaldo capacitado de dos o más roles: si faltan, esos roles quedan sin cobertura al mismo tiempo.">
        <ul style={{ margin: 0 }}>{d.puntosUnicos.map((x) => <li key={x.nombre}><b>{x.nombre}</b>: {x.roles.join(', ')}</li>)}</ul>
      </Card>}
    </>
  );
}

function FormFicha({ f0, cats, onListo, onCancelar }) {
  const { avisar } = useApp();
  const [f, setF] = useState({ escenario: f0?.escenario || '', categoria: f0?.categoria || 'sistema', disparador: f0?.disparador || '', impacto: f0?.impacto || '', pasos: f0?.pasos || '',
    responsable: f0?.responsable || '', contacto: f0?.contacto || '', objetivo_min: f0?.objetivo_min ?? '', activa: f0?.activa !== false });
  const s = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const guardar = async () => {
    try { if (f0) await api.put(`/continuidad/contingencia/fichas/${f0.id}`, f); else await api.post('/continuidad/contingencia/fichas', f); avisar(f0 ? 'Ficha actualizada.' : 'Ficha agregada.'); onListo(); }
    catch (e) { avisar(e.message, 'err'); }
  };
  const borrar = async () => { try { await api.del(`/continuidad/contingencia/fichas/${f0.id}`); avisar('Ficha eliminada.'); onListo(); } catch (e) { avisar(e.message, 'err'); } };
  return (
    <div style={{ display: 'grid', gap: 8 }}>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <label className="field" style={{ flex: 2, minWidth: 220 }}><span>Escenario</span><input type="text" value={f.escenario} onChange={s('escenario')} /></label>
        <label className="field" style={{ width: 190 }}><span>Categoría</span><select value={f.categoria} onChange={s('categoria')}>{Object.entries(cats).map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select></label>
        <label className="field" style={{ width: 150 }}><span>Recuperación objetivo (min)</span><input type="number" min="0" value={f.objetivo_min} onChange={s('objetivo_min')} /></label>
      </div>
      <label className="field"><span>Cómo se detecta (cuándo se activa la ficha)</span><input type="text" value={f.disparador} onChange={s('disparador')} /></label>
      <label className="field"><span>Impacto en la operación</span><input type="text" value={f.impacto} onChange={s('impacto')} /></label>
      <label className="field"><span>Pasos (uno por línea, en orden)</span><textarea rows={6} value={f.pasos} onChange={s('pasos')} placeholder={'1. Avisar al jefe de turno y a TI\n2. …'} /></label>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <label className="field" style={{ flex: 1, minWidth: 200 }}><span>Responsable de activarla</span><input type="text" value={f.responsable} onChange={s('responsable')} /></label>
        <label className="field" style={{ flex: 1, minWidth: 200 }}><span>Contactos (TI, proveedor, mesa de ayuda)</span><input type="text" value={f.contacto} onChange={s('contacto')} /></label>
        <label className="row" style={{ gap: 6, paddingTop: 20 }}><input type="checkbox" checked={f.activa} onChange={s('activa')} /> Vigente</label>
      </div>
      <div className="row" style={{ gap: 8 }}><button type="button" className="btn" disabled={!f.escenario.trim()} onClick={guardar}>{f0 ? 'Guardar' : 'Agregar ficha'}</button>
        <button type="button" className="ghost" onClick={onCancelar}>Cancelar</button>{f0 && <button type="button" className="link danger" onClick={borrar}>Eliminar</button>}</div>
    </div>
  );
}

function Fichas({ d, onCambio }) {
  const [form, setForm] = useState(null);
  const pasos = (t) => String(t || '').split('\n').map((x) => x.replace(/^\s*\d+[.)-]?\s*/, '').trim()).filter(Boolean);
  return (
    <Card title="Fichas de contingencia" hint="Qué hacer en cada escenario: cómo se detecta, los pasos en orden, quién la activa, a quién llamar y en cuánto tiempo se debe recuperar la operación. Una ficha sin pasos o sin responsable queda como borrador."
      actions={d.editor && form !== 'nuevo' && <button type="button" className="btn" onClick={() => setForm('nuevo')}>Agregar ficha</button>}>
      {form === 'nuevo' && <div style={{ marginBottom: 12 }}><FormFicha cats={d.categorias} onListo={() => { setForm(null); onCambio(); }} onCancelar={() => setForm(null)} /></div>}
      <div className="grid" style={{ marginBottom: 0 }}>{d.fichas.map((f) => (
        <div key={f.id} className="s6" style={{ border: '1px solid var(--line)', borderRadius: 8, padding: 12, opacity: f.activa ? 1 : 0.6 }}>
          {form === f.id ? <FormFicha f0={f} cats={d.categorias} onListo={() => { setForm(null); onCambio(); }} onCancelar={() => setForm(null)} /> : <>
            <div className="row spread" style={{ alignItems: 'flex-start', gap: 8 }}>
              <div><b>{f.escenario}</b><small className="muted" style={{ display: 'block' }}>{d.categorias[f.categoria]}{f.objetivo_min ? ` · recuperar en ${f.objetivo_min} min` : ''}{!f.activa ? ' · no vigente' : ''}</small></div>
              <div className="row" style={{ gap: 6 }}>{!f.completa && <span className="pill mid" title="Faltan los pasos o el responsable">Borrador</span>}
                {d.editor && <button type="button" className="link" onClick={() => setForm(f.id)}>Editar</button>}</div>
            </div>
            {f.disparador && <p style={{ margin: '6px 0 0', fontSize: 13 }}><span className="muted">Se activa:</span> {f.disparador}</p>}
            {f.impacto && <p style={{ margin: '4px 0 0', fontSize: 13 }}><span className="muted">Impacto:</span> {f.impacto}</p>}
            {pasos(f.pasos).length > 0 ? <ol style={{ margin: '6px 0 0', paddingLeft: 20, fontSize: 13 }}>{pasos(f.pasos).map((x, i) => <li key={i}>{x}</li>)}</ol>
              : <p className="muted" style={{ margin: '6px 0 0', fontSize: 13 }}>Sin pasos definidos.</p>}
            <p style={{ margin: '6px 0 0', fontSize: 13 }}><span className="muted">Responsable:</span> {f.responsable || '—'}{f.contacto ? <><span className="muted"> · Contactos:</span> {f.contacto}</> : null}</p>
            <small className="muted">{f.simulacros ? `${f.simulacros} simulacro${f.simulacros === 1 ? '' : 's'}, el último el ${dmy(f.ultimo_simulacro)}` : 'Sin simulacros'} · actualizada por {f.actualizado_por}</small>
          </>}
        </div>))}</div>
    </Card>
  );
}

function Simulacros({ d, turnos, onCambio }) {
  const { avisar } = useApp();
  const vacio = { ficha_id: d.fichas[0]?.id || '', fecha: hoy(), turno_id: '', participantes: '', recuperacion_min: '', resultado: 'exitoso', hallazgos: '', acciones: '' };
  const [f, setF] = useState(null);
  const s = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const guardar = async () => { try { await api.post('/continuidad/contingencia/simulacros', f); avisar('Simulacro registrado.'); setF(null); onCambio(); } catch (e) { avisar(e.message, 'err'); } };
  const borrar = async (id) => { try { await api.del(`/continuidad/contingencia/simulacros/${id}`); onCambio(); } catch (e) { avisar(e.message, 'err'); } };
  return (
    <Card title="Simulacros" hint="Cada prueba de una ficha: cuánto se demoró en recuperar la operación contra su objetivo, el resultado, lo que se encontró y qué se va a corregir. El promedio alimenta el indicador del Plan de trabajo."
      actions={d.editor && !f && <button type="button" className="btn" onClick={() => setF(vacio)}>Registrar simulacro</button>}>
      {f && <div style={{ display: 'grid', gap: 8, marginBottom: 12 }}>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <label className="field" style={{ flex: 2, minWidth: 220 }}><span>Ficha</span><select value={f.ficha_id} onChange={s('ficha_id')}>{d.fichas.map((x) => <option key={x.id} value={x.id}>{x.escenario}</option>)}</select></label>
          <label className="field" style={{ width: 150 }}><span>Fecha</span><input type="date" value={f.fecha} onChange={s('fecha')} /></label>
          <label className="field" style={{ width: 110 }}><span>Turno</span><select value={f.turno_id} onChange={s('turno_id')}><option value="">—</option>{turnos.map((t) => <option key={t}>{t}</option>)}</select></label>
          <label className="field" style={{ width: 140 }}><span>Recuperación (min)</span><input type="number" min="0" value={f.recuperacion_min} onChange={s('recuperacion_min')} /></label>
          <label className="field" style={{ width: 170 }}><span>Resultado</span><select value={f.resultado} onChange={s('resultado')}>{Object.entries(d.resultados).map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select></label>
        </div>
        <label className="field"><span>Participantes</span><input type="text" value={f.participantes} onChange={s('participantes')} /></label>
        <label className="field"><span>Hallazgos</span><textarea rows={2} value={f.hallazgos} onChange={s('hallazgos')} /></label>
        <label className="field"><span>Acciones de mejora</span><textarea rows={2} value={f.acciones} onChange={s('acciones')} /></label>
        <div className="row" style={{ gap: 8 }}><button type="button" className="btn" onClick={guardar}>Guardar simulacro</button><button type="button" className="ghost" onClick={() => setF(null)}>Cancelar</button></div>
      </div>}
      {!d.simulacros.length ? <p className="empty">Aún no hay simulacros registrados.</p> : <div className="tscroll"><table>
        <thead><tr><th>Fecha</th><th>Escenario</th><th>Turno</th><th className="num">Recuperación</th><th className="num">Objetivo</th><th>Resultado</th><th>Hallazgos y acciones</th>{d.editor && <th />}</tr></thead>
        <tbody>{d.simulacros.map((x) => <tr key={x.id}><td>{dmy(x.fecha)}</td><td>{x.escenario}<small className="muted" style={{ display: 'block' }}>{x.participantes}</small></td><td>{x.turno_id || '—'}</td>
          <td className={`num ${x.objetivo_min && x.recuperacion_min > x.objetivo_min ? 'bad' : ''}`}>{x.recuperacion_min ?? '—'}{x.recuperacion_min !== null ? ' min' : ''}</td><td className="num">{x.objetivo_min ? `${x.objetivo_min} min` : '—'}</td>
          <td><span className={`pill ${RES[x.resultado]}`}>{d.resultados[x.resultado]}</span></td>
          <td style={{ fontSize: 13 }}>{x.hallazgos}{x.acciones && <div className="muted">Acciones: {x.acciones}</div>}</td>
          {d.editor && <td><button type="button" className="link danger" onClick={() => borrar(x.id)}>Eliminar</button></td>}</tr>)}</tbody>
      </table></div>}
    </Card>
  );
}

export default function Contingencia() {
  const { meta } = useApp();
  const [vista, setVista] = useRecordado('contingencia:vista', 'matriz');
  const d = useCarga(() => api.get('/continuidad/contingencia'), []);
  const pe = useCarga(() => api.get('/continuidad/personas'), []);
  const r = d.data;
  const turnos = (meta?.turnos || []).map((t) => t.id || t);
  return (
    <>
      <PageHead title="Contingencia" sub="Matriz de polivalencia, fichas por escenario y simulacros: que una falla o una ausencia no detenga el CD." />
      {!r ? <Cargando error={d.error} /> : <>
        <Kpis items={[
          ['Roles críticos cubiertos', r.resumen.criticos ? <>{r.resumen.criticosCubiertos}/{r.resumen.criticos} <small>{Math.round((r.resumen.criticosCubiertos / r.resumen.criticos) * 100)}%</small></> : '—', r.resumen.criticos && r.resumen.criticosCubiertos < r.resumen.criticos ? 'warn' : ''],
          ['Roles sin respaldo', r.resumen.sinRespaldo, r.resumen.sinRespaldo ? 'bad' : 'ok'],
          ['Puntos únicos de falla', r.puntosUnicos.length, r.puntosUnicos.length ? 'warn' : 'ok'],
          ['Fichas completas', `${r.fichas.filter((f) => f.completa && f.activa).length}/${r.fichas.filter((f) => f.activa).length}`, r.fichas.some((f) => f.activa && !f.completa) ? 'warn' : 'ok'],
          ['Simulacros', r.simulacros.length, ''],
        ]} />
        <div className="chips" role="tablist" style={{ marginBottom: 10 }}>
          {[['matriz', 'Matriz de polivalencia'], ['fichas', 'Fichas de contingencia'], ['simulacros', 'Simulacros']].map(([k, n]) => <button key={k} type="button" role="tab" className="chip" aria-pressed={vista === k} onClick={() => setVista(k)}>{n}</button>)}
        </div>
        {vista === 'matriz' && <Matriz d={r} personas={pe.data || []} turnos={turnos} onCambio={d.recargar} />}
        {vista === 'fichas' && <Fichas d={r} onCambio={d.recargar} />}
        {vista === 'simulacros' && <Simulacros d={r} turnos={turnos} onCambio={d.recargar} />}
      </>}
    </>
  );
}
