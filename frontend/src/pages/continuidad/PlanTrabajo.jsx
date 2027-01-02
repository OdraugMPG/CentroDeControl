// Continuidad → Plan de trabajo: planes de mejora por ejes con su carta Gantt (semanas, barras con avance, hitos y la línea
// de hoy), el avance que actualiza cada responsable y el seguimiento semanal (reuniones, acuerdos y compromisos).
// Quien tiene «editar» crea el plan, sus ejes y actividades; cada responsable actualiza el avance de lo suyo.
import { useEffect, useState } from 'react';
import { useApp, useCarga } from '../../lib/contexto.jsx';
import { api } from '../../lib/api.js';
import { Card, Cargando, Kpis, PageHead } from '../../components/ui.jsx';
import { dmy, fechaHora } from '../../lib/fmt.js';
import { useRecordado } from '../../lib/recordar.js';

const DIA = 864e5;
const t = (iso) => new Date(`${iso}T12:00:00`).getTime();
const dm = (iso) => `${iso.slice(8, 10)}-${iso.slice(5, 7)}`;
const sumar = (iso, n) => new Date(t(iso) + n * DIA).toISOString().slice(0, 10);
export const ESTADO_ACT = {
  completa: ['Completa', '--green'], atrasada: ['Atrasada', '--red'], en_riesgo: ['En riesgo', '--yellow'], en_curso: ['En curso', '--blue'], por_iniciar: ['Por iniciar', '--muted'],
};
const EstadoAct = ({ e }) => { const [n, c] = ESTADO_ACT[e] || [e, '--muted']; return <span className="pill" style={{ background: `color-mix(in srgb,var(${c}) 22%,transparent)` }}>{n}</span>; };
const NOMBRE_COLOR = { '--blue': 'Azul', '--yellow': 'Amarillo', '--green': 'Verde', '--violet': 'Violeta', '--teal': 'Turquesa', '--red': 'Rojo', '--slate': 'Gris' };

/** Carta Gantt: una fila por actividad agrupada por eje, columnas por semana, barra con su avance, hitos y la línea de hoy */
function Gantt({ p, lista, sel, onSel }) {
  const total = p.semanas * 7;
  const x = (iso) => `${Math.max(0, Math.min(100, ((t(iso) - t(p.inicio)) / DIA / total) * 100))}%`;
  const ancho = (a) => `${Math.max(0.6, ((a.duracion) / total) * 100)}%`;
  const hoyPct = p.semanaHoy ? x(p.hoy) : null;
  const grupos = [...p.ejes.map((e) => ({ e, l: lista.filter((a) => a.eje_id === e.id) })), { e: null, l: lista.filter((a) => !a.eje_id) }].filter((g) => g.l.length);
  const COL = 330, SEM = 62;
  const fila = { display: 'grid', gridTemplateColumns: `${COL}px minmax(${p.semanas * SEM}px, 1fr)`, alignItems: 'center', borderBottom: '1px solid var(--line)' };
  return (
    <div className="tscroll" style={{ overflowX: 'auto' }}>
      <div style={{ minWidth: COL + p.semanas * SEM }}>
        <div style={{ ...fila, position: 'sticky', top: 0, background: 'var(--panel)', zIndex: 2, borderBottom: '2px solid var(--ink)' }}>
          <div style={{ padding: '6px 8px', fontWeight: 700 }}>Actividad</div>
          <div style={{ display: 'grid', gridTemplateColumns: `repeat(${p.semanas}, 1fr)` }}>
            {Array.from({ length: p.semanas }, (_, i) => (
              <div key={i} style={{ textAlign: 'center', padding: '4px 0', borderLeft: '1px solid var(--line)', background: p.semanaHoy === i + 1 ? 'color-mix(in srgb,var(--blue) 12%,transparent)' : undefined }}>
                <b style={{ fontSize: 12 }}>S{i + 1}</b><div className="muted" style={{ fontSize: 11 }}>{dm(sumar(p.inicio, i * 7))}</div></div>))}
          </div>
        </div>
        {grupos.map(({ e, l }) => (
          <div key={e?.id || 'sin'}>
            <div style={{ ...fila, background: e ? `color-mix(in srgb,var(${e.color}) 14%,transparent)` : 'var(--line)' }}>
              <div style={{ padding: '6px 8px', fontWeight: 700 }}>{e ? e.nombre : 'Hitos y actividades generales'}
                {e && e.avance !== null && <small className="muted" style={{ fontWeight: 400 }}> · avance {e.avance}% (esperado {e.esperado}%)</small>}</div>
              <div />
            </div>
            {l.map((a) => {
              const c = e?.color || '--slate', [, cEst] = ESTADO_ACT[a.estado];
              return (
                <div key={a.id} style={{ ...fila, cursor: 'pointer', background: sel === a.id ? 'color-mix(in srgb,var(--blue) 8%,transparent)' : undefined }} onClick={() => onSel(sel === a.id ? null : a.id)}>
                  <div style={{ padding: '6px 8px', minWidth: 0 }}>
                    <div style={{ fontSize: 13, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={a.nombre}>{a.hito ? '◆ ' : ''}{a.nombre}</div>
                    <small className="muted">{a.responsable || 'Sin responsable'} · {a.hito ? dm(a.inicio) : `${dm(a.inicio)} a ${dm(a.fin)}`}</small>
                  </div>
                  <div style={{ position: 'relative', height: 34, backgroundImage: `repeating-linear-gradient(to right, transparent 0, transparent calc(${100 / p.semanas}% - 1px), var(--line) calc(${100 / p.semanas}% - 1px), var(--line) ${100 / p.semanas}%)` }}>
                    {hoyPct && <div style={{ position: 'absolute', left: hoyPct, top: 0, bottom: 0, width: 2, background: 'var(--red)', opacity: 0.7 }} title={`Hoy ${dmy(p.hoy)}`} />}
                    {a.hito
                      ? <div title={`${a.nombre} · ${dmy(a.inicio)} · ${ESTADO_ACT[a.estado][0]}`} style={{ position: 'absolute', left: `calc(${x(a.inicio)} + ${100 / total / 2}%)`, top: 9, width: 16, height: 16, marginLeft: -8, transform: 'rotate(45deg)',
                        background: a.avance >= 100 ? 'var(--green)' : a.estado === 'atrasada' ? 'var(--red)' : 'var(--ink)' }} />
                      : <div title={`${a.nombre} · ${a.avance}% · ${ESTADO_ACT[a.estado][0]}`} style={{ position: 'absolute', left: x(a.inicio), width: ancho(a), top: 7, height: 20, borderRadius: 4, overflow: 'hidden',
                        background: `color-mix(in srgb,var(${c}) 30%,transparent)`, outline: ['atrasada', 'en_riesgo'].includes(a.estado) ? `2px solid var(${cEst})` : 'none' }}>
                        <div style={{ width: `${a.avance}%`, height: '100%', background: `var(${c})` }} />
                        <span style={{ position: 'absolute', left: 6, top: 2, fontSize: 11, fontWeight: 700, color: 'var(--ink)' }}>{a.avance}%</span>
                      </div>}
                  </div>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

/** Formulario de actividad (crear o editar) para quien edita el plan */
function FormActividad({ p, a, personas, onListo, onCancelar }) {
  const { avisar } = useApp();
  const [f, setF] = useState(() => ({ nombre: a?.nombre || '', eje_id: a?.eje_id || p.ejes[0]?.id || '', inicio: a?.inicio || p.hoy, fin: a?.fin || sumar(p.hoy, 6), hito: !!a?.hito,
    responsable_id: a?.responsable_id || '', responsable_txt: a?.responsable_txt || '', entregable: a?.entregable || '', depende_de: a?.depende_de || '', orden: a?.orden ?? p.actividades.length + 1 }));
  const s = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const guardar = async () => {
    try { if (a) await api.put(`/continuidad/planes/actividades/${a.id}`, f); else await api.post(`/continuidad/planes/${p.id}/actividades`, f); avisar(a ? 'Actividad actualizada.' : 'Actividad agregada.'); onListo(); }
    catch (e) { avisar(e.message, 'err'); }
  };
  const borrar = async () => { try { await api.del(`/continuidad/planes/actividades/${a.id}`); avisar('Actividad eliminada.'); onListo(); } catch (e) { avisar(e.message, 'err'); } };
  const [confirmar, setConfirmar] = useState(false);
  return (
    <div style={{ display: 'grid', gap: 10 }}>
      <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <label className="field" style={{ flex: 2, minWidth: 240 }}><span>Actividad</span><input type="text" value={f.nombre} onChange={s('nombre')} /></label>
        <label className="field" style={{ width: 200 }}><span>Eje</span><select value={f.eje_id} onChange={s('eje_id')}><option value="">General (sin eje)</option>{p.ejes.map((e) => <option key={e.id} value={e.id}>{e.nombre}</option>)}</select></label>
        <label className="row" style={{ gap: 6, paddingBottom: 8 }}><input type="checkbox" checked={f.hito} onChange={s('hito')} /> Hito</label>
      </div>
      <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <label className="field" style={{ width: 160 }}><span>{f.hito ? 'Fecha' : 'Inicio'}</span><input type="date" value={f.inicio} onChange={s('inicio')} /></label>
        {!f.hito && <label className="field" style={{ width: 160 }}><span>Fin</span><input type="date" value={f.fin} min={f.inicio} onChange={s('fin')} /></label>}
        <label className="field" style={{ width: 240 }}><span>Responsable (Equipo)</span><select value={f.responsable_id} onChange={s('responsable_id')}>
          <option value="">Otro (escribir)</option>{personas.map((x) => <option key={x.id} value={x.id}>{x.nombre} · {x.rol}{x.empresa ? ` (${x.empresa})` : ''}</option>)}</select></label>
        {!f.responsable_id && <label className="field" style={{ flex: 1, minWidth: 180 }}><span>Responsable</span><input type="text" value={f.responsable_txt} onChange={s('responsable_txt')} placeholder="Ej.: TI, RR.HH., Jefe de Operaciones" /></label>}
      </div>
      <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <label className="field" style={{ flex: 1, minWidth: 240 }}><span>Entregable</span><input type="text" value={f.entregable} onChange={s('entregable')} /></label>
        <label className="field" style={{ width: 260 }}><span>Empieza cuando termina</span><select value={f.depende_de} onChange={s('depende_de')}>
          <option value="">Sin dependencia</option>{p.actividades.filter((x) => x.id !== a?.id).map((x) => <option key={x.id} value={x.id}>{x.nombre}</option>)}</select></label>
        <label className="field" style={{ width: 90 }}><span>Orden</span><input type="number" value={f.orden} onChange={s('orden')} /></label>
      </div>
      <div className="row" style={{ gap: 8 }}>
        <button type="button" className="btn" disabled={!f.nombre.trim()} onClick={guardar}>{a ? 'Guardar cambios' : 'Agregar actividad'}</button>
        <button type="button" className="ghost" onClick={onCancelar}>Cancelar</button>
        {a && (confirmar ? <><span className="muted">¿Eliminar la actividad y su historial?</span><button type="button" className="ghost danger" onClick={borrar}>Sí, eliminar</button><button type="button" className="ghost" onClick={() => setConfirmar(false)}>No</button></>
          : <button type="button" className="link danger" onClick={() => setConfirmar(true)}>Eliminar</button>)}
      </div>
    </div>
  );
}

/** Detalle de una actividad: datos, avance (responsable o editor) e historial */
function Detalle({ p, a, personas, onCambio, onCerrar }) {
  const { avisar } = useApp();
  const puedeAvance = p.editor || (p.personaId && a.responsable_id === p.personaId);
  const [av, setAv] = useState({ avance: a.avance, comentario: '' });
  const [editar, setEditar] = useState(false);
  useEffect(() => { setAv({ avance: a.avance, comentario: '' }); setEditar(false); }, [a.id, a.avance]);
  const h = useCarga(() => api.get(`/continuidad/planes/actividades/${a.id}/avance`), [a.id, a.actualizado_en]);
  const dep = p.actividades.find((x) => x.id === a.depende_de);
  const guardar = async () => {
    try { await api.post(`/continuidad/planes/actividades/${a.id}/avance`, av); avisar('Avance registrado.'); onCambio(); }
    catch (e) { avisar(e.message, 'err'); }
  };
  return (
    <Card title={a.nombre} hint={`${a.hito ? `Hito · ${dmy(a.inicio)}` : `${dmy(a.inicio)} a ${dmy(a.fin)} · S${a.semanaIni}${a.semanaFin !== a.semanaIni ? `–S${a.semanaFin}` : ''} · ${a.duracion} días`} · ${a.responsable || 'sin responsable'}`}
      actions={<div className="row" style={{ gap: 8 }}>{p.editor && !editar && <button type="button" className="ghost" onClick={() => setEditar(true)}>Editar</button>}<button type="button" className="ghost" onClick={onCerrar}>Cerrar</button></div>}>
      {editar ? <FormActividad p={p} a={a} personas={personas} onListo={() => { setEditar(false); onCambio(); }} onCancelar={() => setEditar(false)} /> : <>
        <div className="row" style={{ gap: 14, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10 }}>
          <EstadoAct e={a.estado} /><span>Avance <b>{a.avance}%</b>{!a.hito && a.estado !== 'por_iniciar' && a.avance < 100 ? <span className="muted"> · esperado a hoy {a.esperado}%</span> : null}</span>
          {a.entregable && <span><span className="muted">Entregable:</span> {a.entregable}</span>}
          {dep && <span><span className="muted">Empieza cuando termina:</span> {dep.nombre} ({dep.avance}%)</span>}
        </div>
        {a.comentario && <p style={{ margin: '0 0 10px' }}><span className="muted">Último comentario:</span> {a.comentario} <small className="muted">({a.actualizado_por}{a.actualizado_en ? `, ${fechaHora(new Date(a.actualizado_en).getTime())}` : ''})</small></p>}
        {puedeAvance ? <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <label className="field" style={{ width: 220 }}><span>Avance: {av.avance}%</span><input type="range" min="0" max="100" step="5" value={av.avance} onChange={(e) => setAv({ ...av, avance: +e.target.value })} /></label>
          <label className="field" style={{ flex: 1, minWidth: 220 }}><span>Comentario (qué se hizo, qué falta, bloqueos)</span><input type="text" value={av.comentario} onChange={(e) => setAv({ ...av, comentario: e.target.value })} /></label>
          <button type="button" className="btn" onClick={guardar}>Registrar avance</button>
        </div> : <p className="muted" style={{ margin: 0 }}>Solo el responsable de la actividad o quien edita el plan actualiza su avance.</p>}
        {h.data?.length > 0 && <details style={{ marginTop: 10 }}><summary style={{ cursor: 'pointer' }}>Historial de avance ({h.data.length})</summary>
          <div className="tscroll"><table><tbody>{h.data.map((x, i) => <tr key={i}><td>{fechaHora(new Date(x.en).getTime())}</td><td className="num"><b>{x.avance}%</b></td><td>{x.comentario || <span className="muted">—</span>}</td><td className="muted">{x.por}</td></tr>)}</tbody></table></div></details>}
      </>}
    </Card>
  );
}

function FormPlan({ p, onListo, onCancelar }) {
  const { avisar } = useApp();
  const lunes = (() => { const d = new Date(); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d.toISOString().slice(0, 10); })();
  const [f, setF] = useState({ nombre: p?.nombre || '', objetivo: p?.objetivo || '', inicio: p?.inicio || lunes, semanas: p?.semanas || 12, estado: p?.estado || 'borrador' });
  const s = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const guardar = async () => {
    try { const r = p ? await api.put(`/continuidad/planes/${p.id}`, f) : await api.post('/continuidad/planes', f); avisar(p ? 'Plan actualizado.' : 'Plan creado.'); onListo(r.id); }
    catch (e) { avisar(e.message, 'err'); }
  };
  return (
    <Card title={p ? 'Editar plan' : 'Nuevo plan'}>
      <div style={{ display: 'grid', gap: 10 }}>
        <label className="field"><span>Nombre</span><input type="text" value={f.nombre} onChange={s('nombre')} /></label>
        <label className="field"><span>Objetivo</span><textarea rows={2} value={f.objetivo} onChange={s('objetivo')} /></label>
        <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
          <label className="field" style={{ width: 170 }}><span>Inicio (lunes de la S1)</span><input type="date" value={f.inicio} onChange={s('inicio')} /></label>
          <label className="field" style={{ width: 120 }}><span>Semanas</span><input type="number" min="1" max="104" value={f.semanas} onChange={s('semanas')} /></label>
          <label className="field" style={{ width: 160 }}><span>Estado</span><select value={f.estado} onChange={s('estado')}><option value="borrador">Borrador</option><option value="vigente">Vigente</option><option value="cerrado">Cerrado</option></select></label>
        </div>
        <div className="row" style={{ gap: 8 }}><button type="button" className="btn" disabled={!f.nombre.trim()} onClick={guardar}>{p ? 'Guardar' : 'Crear plan'}</button><button type="button" className="ghost" onClick={onCancelar}>Cancelar</button></div>
      </div>
    </Card>
  );
}

function FormEje({ p, e, onListo, onCancelar }) {
  const { avisar } = useApp();
  const [f, setF] = useState({ nombre: e?.nombre || '', color: e?.color || p.colores[p.ejes.length % p.colores.length], objetivo: e?.objetivo || '', entregable: e?.entregable || '', indicador: e?.indicador || '', meta: e?.meta || '', responsable: e?.responsable || '', orden: e?.orden ?? p.ejes.length + 1 });
  const s = (k) => (ev) => setF({ ...f, [k]: ev.target.value });
  const guardar = async () => {
    try { if (e) await api.put(`/continuidad/planes/ejes/${e.id}`, f); else await api.post(`/continuidad/planes/${p.id}/ejes`, f); avisar(e ? 'Eje actualizado.' : 'Eje agregado.'); onListo(); }
    catch (er) { avisar(er.message, 'err'); }
  };
  return (
    <div style={{ display: 'grid', gap: 8 }}>
      <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
        <label className="field" style={{ flex: 1, minWidth: 200 }}><span>Eje</span><input type="text" value={f.nombre} onChange={s('nombre')} /></label>
        <label className="field" style={{ width: 140 }}><span>Color</span><select value={f.color} onChange={s('color')}>{p.colores.map((c) => <option key={c} value={c}>{NOMBRE_COLOR[c] || c}</option>)}</select></label>
        <label className="field" style={{ width: 90 }}><span>Orden</span><input type="number" value={f.orden} onChange={s('orden')} /></label>
      </div>
      <label className="field"><span>Problema u objetivo</span><input type="text" value={f.objetivo} onChange={s('objetivo')} /></label>
      <label className="field"><span>Entregable</span><input type="text" value={f.entregable} onChange={s('entregable')} /></label>
      <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
        <label className="field" style={{ flex: 2, minWidth: 220 }}><span>Indicador</span><input type="text" value={f.indicador} onChange={s('indicador')} /></label>
        <label className="field" style={{ flex: 1, minWidth: 140 }}><span>Meta</span><input type="text" value={f.meta} onChange={s('meta')} /></label>
      </div>
      <label className="field"><span>Responsable</span><input type="text" value={f.responsable} onChange={s('responsable')} /></label>
      <div className="row" style={{ gap: 8 }}><button type="button" className="btn" disabled={!f.nombre.trim()} onClick={guardar}>{e ? 'Guardar' : 'Agregar eje'}</button><button type="button" className="ghost" onClick={onCancelar}>Cancelar</button></div>
    </div>
  );
}

// ---------- Indicadores por eje ----------
const SEM_IND = { ok: ['Cumple', '--green'], cerca: ['Cerca de la meta', '--yellow'], lejos: ['Lejos de la meta', '--red'] };
const fmtV = (v, u) => (v === null || v === undefined ? '—' : `${Number(v).toLocaleString('es-CL', { maximumFractionDigits: 1 })}${u === '%' ? '%' : ` ${u}`}`);
/** Barras por semana con la línea de la meta */
function Tendencia({ i }) {
  const vals = i.serie.map((s) => s.valor);
  if (!vals.some((v) => v !== null)) return <span className="muted" style={{ fontSize: 12 }}>sin datos por semana</span>;
  const max = Math.max(i.meta || 0, ...vals.filter((v) => v !== null), i.unidad === '%' ? 100 : 1);
  const W = Math.max(60, i.serie.length * 9), H = 26, bw = W / i.serie.length;
  return (
    <svg width={W} height={H} role="img" aria-label={`Tendencia semanal de ${i.nombre}`}>
      {i.serie.map((s, k) => s.valor === null ? null : <rect key={k} x={k * bw + 1} y={H - (s.valor / max) * H} width={bw - 2} height={Math.max(1, (s.valor / max) * H)} rx="1"
        fill={`var(${SEM_IND[(i.sentido === 'menor' ? s.valor <= i.meta : s.valor >= i.meta) || i.meta === null ? 'ok' : 'lejos'][1]})`} opacity="0.75"><title>{`S${s.s}: ${fmtV(s.valor, i.unidad)}`}</title></rect>)}
      {i.meta !== null && <line x1="0" x2={W} y1={H - (i.meta / max) * H} y2={H - (i.meta / max) * H} stroke="var(--ink)" strokeDasharray="3 2" strokeWidth="1" />}
    </svg>
  );
}
function FormIndicador({ p, ind, fuentes, ejeId, onListo, onCancelar }) {
  const { avisar } = useApp();
  const [f, setF] = useState({ nombre: ind?.nombre || '', eje_id: ind?.eje_id || ejeId || '', fuente: ind?.fuente || 'manual', unidad: ind?.unidad || '%', sentido: ind?.sentido || 'mayor', meta: ind?.meta ?? '', orden: ind?.orden ?? 0 });
  const s = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const guardar = async () => {
    try { if (ind) await api.put(`/continuidad/planes/indicadores/${ind.id}`, f); else await api.post(`/continuidad/planes/${p.id}/indicadores`, f); avisar(ind ? 'Indicador actualizado.' : 'Indicador agregado.'); onListo(); }
    catch (e) { avisar(e.message, 'err'); }
  };
  const borrar = async () => { try { await api.del(`/continuidad/planes/indicadores/${ind.id}`); avisar('Indicador eliminado.'); onListo(); } catch (e) { avisar(e.message, 'err'); } };
  return (
    <div style={{ display: 'grid', gap: 8, padding: '8px 0' }}>
      <label className="field"><span>Indicador</span><input type="text" value={f.nombre} onChange={s('nombre')} /></label>
      <label className="field"><span>De dónde sale</span><select value={f.fuente} onChange={s('fuente')}>{Object.entries(fuentes).map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select></label>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        {f.fuente === 'manual' && <label className="field" style={{ width: 90 }}><span>Unidad</span><input type="text" value={f.unidad} onChange={s('unidad')} /></label>}
        <label className="field" style={{ width: 150 }}><span>Mejor si es</span><select value={f.sentido} onChange={s('sentido')}><option value="mayor">Mayor</option><option value="menor">Menor</option></select></label>
        <label className="field" style={{ width: 100 }}><span>Meta</span><input type="number" value={f.meta} onChange={s('meta')} /></label>
        <label className="field" style={{ width: 160 }}><span>Eje</span><select value={f.eje_id} onChange={s('eje_id')}><option value="">General</option>{p.ejes.map((e) => <option key={e.id} value={e.id}>{e.nombre}</option>)}</select></label>
      </div>
      <div className="row" style={{ gap: 8 }}><button type="button" className="btn" disabled={!f.nombre.trim()} onClick={guardar}>{ind ? 'Guardar' : 'Agregar'}</button>
        <button type="button" className="ghost" onClick={onCancelar}>Cancelar</button>{ind && <button type="button" className="link danger" onClick={borrar}>Eliminar</button>}</div>
    </div>
  );
}
/** Lista de indicadores de un eje: valor acumulado del plan contra la meta, semáforo, tendencia semanal y carga manual */
function IndicadoresEje({ p, r, ejeId, onCambio }) {
  const { avisar } = useApp();
  const [form, setForm] = useState(null);   // 'nuevo' | id para editar | `v${id}` para registrar valor
  const [v, setV] = useState({ fecha: p.hoy, valor: '', comentario: '' });
  const lista = r.indicadores.filter((i) => (i.eje_id || null) === (ejeId || null));
  const registrar = async (i) => {
    try { await api.post(`/continuidad/planes/indicadores/${i.id}/valores`, v); avisar('Valor registrado.'); setForm(null); setV({ fecha: p.hoy, valor: '', comentario: '' }); onCambio(); }
    catch (e) { avisar(e.message, 'err'); }
  };
  if (!lista.length && !p.editor) return null;
  return (
    <div style={{ borderTop: '1px solid var(--line)', marginTop: 8, paddingTop: 8 }}>
      <div className="row spread" style={{ alignItems: 'center' }}><b style={{ fontSize: 13 }}>Indicadores</b>
        {p.editor && form !== 'nuevo' && <button type="button" className="link" onClick={() => setForm('nuevo')}>Agregar</button>}</div>
      {form === 'nuevo' && <FormIndicador p={p} fuentes={r.fuentes} ejeId={ejeId} onListo={() => { setForm(null); onCambio(); }} onCancelar={() => setForm(null)} />}
      {lista.map((i) => form === i.id ? <FormIndicador key={i.id} p={p} ind={i} fuentes={r.fuentes} onListo={() => { setForm(null); onCambio(); }} onCancelar={() => setForm(null)} /> : (
        <div key={i.id} style={{ padding: '6px 0', borderBottom: '1px dashed var(--line)' }}>
          <div className="row spread" style={{ gap: 8, alignItems: 'flex-start' }}>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 13 }}>{i.nombre}{p.editor && <button type="button" className="link" style={{ marginLeft: 6, fontSize: 12 }} onClick={() => setForm(i.id)}>editar</button>}</div>
              <small className="muted">{i.fuente === 'manual' ? 'Carga manual' : 'Automático'}{i.meta !== null ? ` · meta ${i.sentido === 'menor' ? '≤' : '≥'} ${fmtV(i.meta, i.unidad)}` : ' · sin meta'}
                {i.actual?.den ? ` · ${i.actual.num} de ${i.actual.den}` : ''}{i.actual?.fecha ? ` · al ${dmy(i.actual.fecha)}` : ''}</small>
            </div>
            <div style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
              <b style={{ fontSize: 16, color: i.estado ? `var(${SEM_IND[i.estado][1]})` : undefined }} title={i.estado ? SEM_IND[i.estado][0] : ''}>{fmtV(i.actual?.valor, i.unidad)}</b>
              <div><Tendencia i={i} /></div>
            </div>
          </div>
          {i.fuente === 'manual' && p.editor && (form === `v${i.id}`
            ? <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
              <input type="date" value={v.fecha} onChange={(e) => setV({ ...v, fecha: e.target.value })} aria-label="Fecha" />
              <input type="number" value={v.valor} onChange={(e) => setV({ ...v, valor: e.target.value })} placeholder={`Valor (${i.unidad})`} aria-label="Valor" style={{ width: 110 }} />
              <input type="text" value={v.comentario} onChange={(e) => setV({ ...v, comentario: e.target.value })} placeholder="Comentario" aria-label="Comentario" style={{ flex: 1, minWidth: 120 }} />
              <button type="button" className="btn" disabled={v.valor === ''} onClick={() => registrar(i)}>Registrar</button><button type="button" className="ghost" onClick={() => setForm(null)}>Cancelar</button></div>
            : <button type="button" className="link" style={{ fontSize: 12 }} onClick={() => setForm(`v${i.id}`)}>Registrar valor</button>)}
        </div>))}
      {!lista.length && <p className="muted" style={{ margin: '4px 0', fontSize: 13 }}>Sin indicadores.</p>}
    </div>
  );
}

/** Seguimiento semanal: reuniones con asistentes, acuerdos y compromisos; los compromisos abiertos se cierran aquí */
function Seguimiento({ p, onCambio }) {
  const { avisar } = useApp();
  const [nueva, setNueva] = useState(null);
  const guardar = async () => {
    try { await api.post(`/continuidad/planes/${p.id}/reuniones`, nueva); avisar('Reunión registrada.'); setNueva(null); onCambio(); }
    catch (e) { avisar(e.message, 'err'); }
  };
  const estado = async (c, e) => { try { await api.patch(`/continuidad/planes/compromisos/${c.id}`, { estado: e }); onCambio(); } catch (er) { avisar(er.message, 'err'); } };
  const abiertos = p.compromisos.filter((c) => c.estado === 'abierto');
  const upd = (i, k, v) => setNueva({ ...nueva, compromisos: nueva.compromisos.map((c, j) => (j === i ? { ...c, [k]: v } : c)) });
  return (
    <Card title="Seguimiento semanal" hint="Reunión de seguimiento (30 min): asistentes, acuerdos y compromisos con responsable y plazo."
      actions={p.editor && !nueva && <button type="button" className="btn" onClick={() => setNueva({ fecha: p.hoy, asistentes: '', acuerdos: '', compromisos: [{ texto: '', responsable: '', plazo: sumar(p.hoy, 7) }] })}>Registrar reunión</button>}>
      {nueva && <div style={{ display: 'grid', gap: 8, marginBottom: 14 }}>
        <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
          <label className="field" style={{ width: 160 }}><span>Fecha</span><input type="date" value={nueva.fecha} onChange={(e) => setNueva({ ...nueva, fecha: e.target.value })} /></label>
          <label className="field" style={{ flex: 1, minWidth: 240 }}><span>Asistentes</span><input type="text" value={nueva.asistentes} onChange={(e) => setNueva({ ...nueva, asistentes: e.target.value })} /></label>
        </div>
        <label className="field"><span>Acuerdos</span><textarea rows={3} value={nueva.acuerdos} onChange={(e) => setNueva({ ...nueva, acuerdos: e.target.value })} /></label>
        <div className="field"><span>Compromisos</span>
          {nueva.compromisos.map((c, i) => <div key={i} className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <input type="text" value={c.texto} onChange={(e) => upd(i, 'texto', e.target.value)} placeholder="Compromiso" aria-label="Compromiso" style={{ flex: 2, minWidth: 200 }} />
            <input type="text" value={c.responsable} onChange={(e) => upd(i, 'responsable', e.target.value)} placeholder="Responsable" aria-label="Responsable" style={{ flex: 1, minWidth: 140 }} />
            <input type="date" value={c.plazo} onChange={(e) => upd(i, 'plazo', e.target.value)} aria-label="Plazo" />
            <button type="button" className="link danger" onClick={() => setNueva({ ...nueva, compromisos: nueva.compromisos.filter((_, j) => j !== i) })}>Quitar</button></div>)}
          <div><button type="button" className="ghost" onClick={() => setNueva({ ...nueva, compromisos: [...nueva.compromisos, { texto: '', responsable: '', plazo: sumar(p.hoy, 7) }] })}>Agregar compromiso</button></div>
        </div>
        <div className="row" style={{ gap: 8 }}><button type="button" className="btn" onClick={guardar}>Guardar reunión</button><button type="button" className="ghost" onClick={() => setNueva(null)}>Cancelar</button></div>
      </div>}
      <h4 className="dash-sub" style={{ margin: '0 0 6px' }}>Compromisos abiertos ({abiertos.length})</h4>
      {!abiertos.length ? <p className="muted">No hay compromisos abiertos.</p> : <div className="tscroll"><table>
        <thead><tr><th>Compromiso</th><th>Responsable</th><th>Plazo</th><th /></tr></thead>
        <tbody>{abiertos.map((c) => <tr key={c.id}><td>{c.texto}</td><td>{c.responsable || '—'}</td>
          <td className={c.plazo && c.plazo < p.hoy ? 'bad' : ''}>{c.plazo ? dmy(c.plazo) : '—'}{c.plazo && c.plazo < p.hoy ? ' · vencido' : ''}</td>
          <td><button type="button" className="ghost" onClick={() => estado(c, 'cerrado')}>Cerrar</button></td></tr>)}</tbody></table></div>}
      {p.reuniones.length > 0 && <details style={{ marginTop: 10 }}><summary style={{ cursor: 'pointer', fontWeight: 600 }}>Reuniones registradas ({p.reuniones.length})</summary>
        {p.reuniones.map((r) => <div key={r.id} style={{ borderTop: '1px solid var(--line)', padding: '8px 0' }}>
          <b>{dmy(r.fecha)}</b> <small className="muted">· registró {r.registrado_por}{r.asistentes ? ` · asistentes: ${r.asistentes}` : ''}</small>
          {r.acuerdos && <p style={{ margin: '4px 0', whiteSpace: 'pre-wrap' }}>{r.acuerdos}</p>}
          {r.compromisos.length > 0 && <ul style={{ margin: 0 }}>{r.compromisos.map((c) => <li key={c.id}>{c.texto}{c.responsable ? ` · ${c.responsable}` : ''}{c.plazo ? ` · ${dmy(c.plazo)}` : ''} <span className={`pill ${c.estado === 'cerrado' ? 'ok' : 'mid'}`}>{c.estado === 'cerrado' ? 'Cerrado' : 'Abierto'}</span></li>)}</ul>}
        </div>)}</details>}
    </Card>
  );
}

export default function PlanTrabajo() {
  const [planId, setPlanId] = useRecordado('plan:id', null);
  const [f, setF] = useRecordado('plan:filtros', { eje: '', responsable: '', estado: '' });
  const [sel, setSel] = useState(null);
  const [modo, setModo] = useState(null);   // 'nuevoPlan' | 'editarPlan' | 'actividad' | {eje}
  const l = useCarga(() => api.get('/continuidad/planes'), []);
  const id = planId && l.data?.some((x) => x.id === planId) ? planId : l.data?.[0]?.id || null;
  const d = useCarga(() => (id ? api.get(`/continuidad/planes/${id}`) : Promise.resolve(null)), [id]);
  const pe = useCarga(() => api.get('/continuidad/personas'), []);
  const ind = useCarga(() => (id ? api.get(`/continuidad/planes/${id}/indicadores`) : Promise.resolve(null)), [id]);
  const p = d.data;
  const recargar = () => { d.recargar(); l.recargar(); };
  if (!l.data) return <><PageHead title="Plan de trabajo" /><Cargando error={l.error} /></>;
  const lista = (p?.actividades || []).filter((a) => (!f.eje || String(a.eje_id || '') === f.eje) && (!f.responsable || a.responsable === f.responsable)
    && (!f.estado || (f.estado === 'alerta' ? ['atrasada', 'en_riesgo'].includes(a.estado) : a.estado === f.estado)));
  const a = p?.actividades.find((x) => x.id === sel);
  const responsables = [...new Set((p?.actividades || []).map((x) => x.responsable).filter(Boolean))].sort();
  const editorGlobal = p?.editor;
  return (
    <>
      <PageHead title="Plan de trabajo" sub={p ? `${p.nombre} · ${dmy(p.inicio)} al ${dmy(p.fin)} (${p.semanas} semanas)${p.semanaHoy ? ` · hoy en la semana ${p.semanaHoy}` : p.hoy < p.inicio ? ' · aún no empieza' : ' · terminado'}` : 'Planes de mejora por ejes con su carta Gantt y seguimiento semanal.'}>
        <div className="row" style={{ gap: 8, alignItems: 'flex-end' }}>
          {l.data.length > 1 && <label className="field" style={{ width: 'auto' }}><span>Plan</span><select value={id || ''} onChange={(e) => { setPlanId(+e.target.value); setSel(null); }}>{l.data.map((x) => <option key={x.id} value={x.id}>{x.nombre}{x.estado !== 'vigente' ? ` (${x.estado})` : ''}</option>)}</select></label>}
          {editorGlobal && p && <button type="button" className="ghost" onClick={() => setModo('editarPlan')}>Editar plan</button>}
          {(editorGlobal || !l.data.length) && <button type="button" className="ghost" onClick={() => setModo('nuevoPlan')}>Nuevo plan</button>}
        </div>
      </PageHead>
      {modo === 'nuevoPlan' && <FormPlan onListo={(nid) => { setModo(null); setPlanId(nid); l.recargar(); }} onCancelar={() => setModo(null)} />}
      {modo === 'editarPlan' && p && <FormPlan p={p} onListo={() => { setModo(null); recargar(); }} onCancelar={() => setModo(null)} />}
      {!l.data.length && modo !== 'nuevoPlan' && <p className="empty">Aún no hay planes. {`Quien tenga permiso de edición puede crear el primero.`}</p>}
      {id && !p && <Cargando error={d.error} />}
      {p && <>
        {p.estado === 'borrador' && <p className="msg">Plan en <b>borrador</b>: valídalo con el equipo y cámbialo a «Vigente» en «Editar plan».</p>}
        {p.objetivo && <p style={{ margin: '0 0 10px' }}><b>Objetivo.</b> {p.objetivo}</p>}
        <Kpis items={[
          ['Avance del plan', p.resumen.avance === null ? '—' : <>{p.resumen.avance}% <small>esperado {p.resumen.esperado}%</small></>, p.resumen.avance !== null && p.resumen.esperado - p.resumen.avance > 15 ? 'warn' : ''],
          ['Actividades', <>{p.resumen.completas}/{p.resumen.total} <small>completas</small></>],
          ['Atrasadas', p.resumen.atrasadas, p.resumen.atrasadas ? 'bad' : 'ok'],
          ['En riesgo', p.resumen.enRiesgo, p.resumen.enRiesgo ? 'warn' : ''],
          ['Próximo hito', p.resumen.proximosHitos[0] ? <>{p.resumen.proximosHitos[0].nombre.replace(/^Hito: /, '')} <small>{dmy(p.resumen.proximosHitos[0].fecha)}</small></> : '—'],
          ['Compromisos abiertos', <>{p.resumen.compromisosAbiertos}{p.resumen.compromisosVencidos ? <small> · {p.resumen.compromisosVencidos} vencidos</small> : null}</>, p.resumen.compromisosVencidos ? 'warn' : ''],
        ]} />
        <Card title="Carta Gantt" hint="Cada barra es una actividad y su parte llena es el avance. ◆ = hito. La línea roja es hoy. Borde rojo: atrasada; borde amarillo: en riesgo (más de 25 puntos bajo el avance esperado). Toca una actividad para ver su detalle y actualizar el avance."
          actions={editorGlobal && <button type="button" className="btn" onClick={() => { setModo('actividad'); setSel(null); }}>Agregar actividad</button>}>
          <div className="row" style={{ gap: 10, flexWrap: 'wrap', marginBottom: 10 }}>
            <div className="chips"><button type="button" className="chip" aria-pressed={!f.eje} onClick={() => setF({ ...f, eje: '' })}>Todos los ejes</button>
              {p.ejes.map((e) => <button key={e.id} type="button" className="chip" aria-pressed={f.eje === String(e.id)} onClick={() => setF({ ...f, eje: f.eje === String(e.id) ? '' : String(e.id) })}>
                <i style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, background: `var(${e.color})`, marginRight: 5 }} />{e.nombre}</button>)}</div>
            <select value={f.responsable} onChange={(e) => setF({ ...f, responsable: e.target.value })} aria-label="Responsable"><option value="">Todos los responsables</option>{responsables.map((r) => <option key={r}>{r}</option>)}</select>
            <select value={f.estado} onChange={(e) => setF({ ...f, estado: e.target.value })} aria-label="Estado"><option value="">Todos los estados</option><option value="alerta">Atrasadas o en riesgo</option>
              {Object.entries(ESTADO_ACT).map(([k, [n]]) => <option key={k} value={k}>{n}</option>)}</select>
          </div>
          {modo === 'actividad' && <div style={{ marginBottom: 14 }}><FormActividad p={p} personas={pe.data || []} onListo={() => { setModo(null); recargar(); }} onCancelar={() => setModo(null)} /></div>}
          {lista.length ? <Gantt p={p} lista={lista} sel={sel} onSel={setSel} /> : <p className="empty">{p.actividades.length ? 'Ninguna actividad con estos filtros.' : 'El plan aún no tiene actividades.'}</p>}
        </Card>
        {a && <Detalle p={p} a={a} personas={pe.data || []} onCambio={recargar} onCerrar={() => setSel(null)} />}
        <div className="grid">
          {p.ejes.map((e) => (
            <Card key={e.id} className="s4" title={<span><i style={{ display: 'inline-block', width: 12, height: 12, borderRadius: 3, background: `var(${e.color})`, marginRight: 6 }} />{e.nombre}</span>}
              actions={editorGlobal && modo?.eje !== e.id && <button type="button" className="link" onClick={() => setModo({ eje: e.id })}>Editar</button>}>
              {modo?.eje === e.id ? <FormEje p={p} e={e} onListo={() => { setModo(null); recargar(); }} onCancelar={() => setModo(null)} /> : <div style={{ display: 'grid', gap: 6, fontSize: 13 }}>
                {e.objetivo && <div className="muted">{e.objetivo}</div>}
                <div><b>Avance</b> {e.avance === null ? '—' : `${e.avance}%`}{e.avance !== null && <span className="muted"> · esperado {e.esperado}%</span>}{e.atrasadas ? <span className="bad"> · {e.atrasadas} atrasadas</span> : null}{e.enRiesgo ? <span className="warn"> · {e.enRiesgo} en riesgo</span> : null}</div>
                {e.entregable && <div><b>Entregable</b> {e.entregable}</div>}
                {e.indicador && <div><b>Indicador</b> {e.indicador}{e.meta ? <span className="muted"> · meta {e.meta}</span> : null}</div>}
                {e.responsable && <div><b>Responsable</b> {e.responsable}</div>}
              </div>}
              {ind.data && <IndicadoresEje p={p} r={ind.data} ejeId={e.id} onCambio={ind.recargar} />}
            </Card>))}
          {ind.data?.indicadores.some((i) => !i.eje_id) && <Card className="s4" title="Indicadores generales"><IndicadoresEje p={p} r={ind.data} ejeId={null} onCambio={ind.recargar} /></Card>}
          {editorGlobal && <Card className="s4" title="Nuevo eje">{modo === 'eje' ? <FormEje p={p} onListo={() => { setModo(null); recargar(); }} onCancelar={() => setModo(null)} />
            : <button type="button" className="ghost" onClick={() => setModo('eje')}>Agregar eje</button>}</Card>}
        </div>
        <Seguimiento p={p} onCambio={recargar} />
      </>}
    </>
  );
}
