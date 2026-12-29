// Administración · Robots: lanzar desde el portal los robots de descarga que trabajan con el navegador (hoy el de Active). Corren en el
// equipo del servidor; los archivos que bajan los carga sola la actualización automática de la actividad de Active.
import { useEffect, useRef, useState } from 'react';
import { useApp, useCarga } from '../../lib/contexto.jsx';
import { api } from '../../lib/api.js';
import { Card, Cargando, PageHead } from '../../components/ui.jsx';
import { fechaHora } from '../../lib/fmt.js';

const fh = (v) => (v ? fechaHora(new Date(v).getTime()) : '—');
const DIAS = [[1, 'Lu'], [2, 'Ma'], [3, 'Mi'], [4, 'Ju'], [5, 'Vi'], [6, 'Sá'], [0, 'Do']];
const MODOS = { pasada: 'pasada', rango: 'rango de fechas', probar: 'prueba de inicio de sesión' };
const hoy = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const duracion = (a, b) => { const s = Math.max(0, Math.round(((b ? Date.parse(b) : Date.now()) - Date.parse(a)) / 1000)); return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`; };

// Credencial propia del usuario conectado para un robot: cifrada en el servidor y de uso exclusivo; la clave nunca vuelve al navegador
function MiCredencial({ r, alCambiar, avisar, abierta, setAbierta }) {
  const [login, setLogin] = useState(r.miCredencial?.login || '');
  const [clave, setClave] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const c = r.miCredencial;
  const guardar = async (ev) => {
    ev.preventDefault(); setOcupado(true);
    try { await api.put(`/robots/${r.k}/credencial`, { login, clave }); setClave(''); setAbierta(false); avisar(`Tu credencial de ${r.sistema} quedó guardada (cifrada, solo para tu uso).`); alCambiar(); }
    catch (x) { avisar(x.message, 'err'); }
    setOcupado(false);
  };
  const borrar = async () => {
    if (!window.confirm(`¿Borrar tu credencial de ${r.sistema}?${r.auto.soyResponsable ? ' Eres el responsable del automático: se apagará.' : ''}`)) return;
    try { await api.del(`/robots/${r.k}/credencial`); avisar(`Tu credencial de ${r.sistema} fue borrada.`); alCambiar(); } catch (x) { avisar(x.message, 'err'); }
  };
  return (
    <div className="rb-cred">
      <span><b>Tu credencial de {r.sistema}:</b> {c ? <>«{c.login}» · guardada {fh(c.guardado)}{c.usado ? ` · usada ${fh(c.usado)}` : ''}</> : <span className="warn">no registrada: regístrala para ejecutar el robot</span>}</span>
      {!abierta && <button type="button" className="ghost sm" onClick={() => setAbierta(true)}>{c ? 'Cambiar' : 'Registrar'}</button>}
      {!abierta && c && <button type="button" className="ghost sm" onClick={borrar}>Borrar</button>}
      {abierta && <form className="rb-cred-form" onSubmit={guardar}>
        <p className="hint" style={{ margin: 0, flexBasis: '100%' }}>{r.ayudaLogin} Se guarda cifrada y solo la usan los robots que ejecutes tú (o el automático, si eres su responsable). Nadie más puede verla ni usarla.</p>
        <label className="field"><span>Usuario</span><input type="text" autoComplete="off" value={login} onChange={(x) => setLogin(x.target.value)} required /></label>
        <label className="field"><span>Clave</span><input type="password" autoComplete="new-password" value={clave} onChange={(x) => setClave(x.target.value)} required /></label>
        <button type="submit" className="btn" disabled={ocupado || !login.trim() || !clave}>Guardar</button>
        <button type="button" className="ghost" onClick={() => { setAbierta(false); setClave(''); }}>Cancelar</button>
      </form>}
    </div>
  );
}

function Robot({ r, puede, alCambiar, avisar }) {
  const [credAbierta, setCredAbierta] = useState(false);
  const [desde, setDesde] = useState(hoy());
  const [hasta, setHasta] = useState(hoy());
  const [cfg, setCfg] = useState(r.auto);
  useEffect(() => setCfg(r.auto), [r.auto]);
  const reg = useRef(null);
  const e = r.ejecucion, trabaja = !!e?.trabajando;
  useEffect(() => { if (reg.current) reg.current.scrollTop = reg.current.scrollHeight; }, [e?.lineas?.length]);
  const pedir = async (url, cuerpo, ok) => {
    try { await api.post(url, cuerpo); if (ok) avisar(ok); }
    catch (x) { avisar(x.message, 'err'); if (x.status === 428) setCredAbierta(true); }   // falta la credencial: se abre el formulario
    alCambiar();
  };
  const ejecutar = (modo) => pedir(`/robots/${r.k}/ejecutar`, { modo, desde, hasta }, `${r.nombre}: ${MODOS[modo]} iniciada.`);
  const guardar = (c) => pedir(`/robots/${r.k}/config`, { activo: c.activo, horaIni: c.horaIni, horaFin: c.horaFin, dias: c.dias }, `${r.nombre}: horario guardado.`);
  const u = r.ultimo;
  return (
    <Card title={r.nombre} hint={`${r.detalle}. Corre en el equipo del servidor y guarda en ${r.destino}; el sistema carga esos archivos solo.`}>
      {puede && <MiCredencial r={r} alCambiar={alCambiar} avisar={avisar} abierta={credAbierta} setAbierta={setCredAbierta} />}
      <div className="rb-estado">
        <span className={`pill ${trabaja ? 'mid' : u ? (u.ok ? 'ok' : 'bad') : ''}`}>{trabaja ? `Trabajando · ${MODOS[e.modo] || e.modo}` : u ? (u.ok ? 'Última ejecución correcta' : 'Última ejecución con error') : 'Sin ejecuciones'}</span>
        {trabaja && <span className="muted">desde las {fh(e.inicio)} ({duracion(e.inicio)}) · {e.usuario}{e.credencial && e.credencial !== e.usuario ? ` · credencial de ${e.credencial}` : ''}</span>}
        {!trabaja && u && <span className="muted">{fh(u.en)} · {MODOS[u.modo] || u.modo} · {u.usuario}{u.credencial && u.credencial !== u.usuario ? ` (credencial de ${u.credencial})` : ''}{u.resumen ? ` · ${u.resumen.replace(/^\S+\s+(a\.|p\.)\s*m\.\s*/, '')}` : ''}</span>}
      </div>
      {puede && <div className="rb-acciones">
        <button type="button" className="btn" disabled={trabaja} onClick={() => ejecutar('pasada')} title={r.rango ? 'Baja hoy hasta la hora en punto (lo ya descargado se salta). Para otros días usa «Descargar rango».' : 'Descarga ahora los reportes y los carga en el sistema'}>Ejecutar ahora</button>
        {r.rango && <span className="rb-rango">
          <label className="field"><span>Desde</span><input type="date" value={desde} max={hoy()} onChange={(x) => { setDesde(x.target.value); if (x.target.value > hasta) setHasta(x.target.value); }} /></label>
          <label className="field"><span>Hasta</span><input type="date" value={hasta} min={desde} max={hoy()} onChange={(x) => setHasta(x.target.value)} /></label>
          <button type="button" className="ghost" disabled={trabaja} onClick={() => ejecutar('rango')}>Descargar rango</button>
        </span>}
        <button type="button" className="ghost" disabled={trabaja} onClick={() => ejecutar('probar')} title={r.k === 'kisoft' ? 'Revisa la sesión de KiSoft y las pestañas abiertas (no descarga nada)' : 'Solo inicia sesión en Active y cierra (no descarga nada)'}>{r.k === 'kisoft' ? 'Probar sesión y pestañas' : 'Probar inicio de sesión'}</button>
        {trabaja && <button type="button" className="ghost warn" onClick={() => { if (window.confirm('¿Detener el robot y cerrar su navegador?')) pedir(`/robots/${r.k}/detener`, {}, `${r.nombre}: detenido.`); }}>Detener</button>}
      </div>}
      <div className="rb-auto">
        <label className="row" style={{ gap: 6, alignItems: 'center' }}>
          <input type="checkbox" checked={cfg.activo} disabled={!puede} onChange={(x) => { const c = { ...cfg, activo: x.target.checked }; setCfg(c); guardar(c); }} />
          <b>Automático</b>: una pasada por hora (a las :05{r.rango ? '; la primera del día completa también el día laboral anterior' : ''})
        </label>
        <span className="row" style={{ gap: 4, alignItems: 'center' }}>de
          <input type="number" min="0" max="23" value={cfg.horaIni} disabled={!puede} onChange={(x) => setCfg({ ...cfg, horaIni: +x.target.value })} onBlur={() => guardar(cfg)} style={{ width: 60 }} aria-label="Hora de inicio" /> a
          <input type="number" min="0" max="23" value={cfg.horaFin} disabled={!puede} onChange={(x) => setCfg({ ...cfg, horaFin: +x.target.value })} onBlur={() => guardar(cfg)} style={{ width: 60 }} aria-label="Hora de término" /> h
        </span>
        <span className="seg-inv" role="group" aria-label="Días">
          {DIAS.map(([d, l]) => <button key={d} type="button" disabled={!puede} aria-pressed={cfg.dias.includes(d)}
            onClick={() => { const c = { ...cfg, dias: cfg.dias.includes(d) ? cfg.dias.filter((x) => x !== d) : [...cfg.dias, d] }; setCfg(c); guardar(c); }}>{l}</button>)}
        </span>
        <span className="muted">{cfg.activo ? (r.auto.proxima ? `Próxima: ${fh(r.auto.proxima)}` : 'Sin próxima pasada en el horario') : 'Apagado'}{r.auto.cambiadoPor ? ` · cambiado por ${r.auto.cambiadoPor}` : ''}</span>
        <span className="muted" style={{ flexBasis: '100%' }}>{r.auto.responsable
          ? <>Responsable del automático: <b>{r.auto.responsable}</b>{r.auto.soyResponsable ? ' (tú)' : ''}: las pasadas automáticas usan su credencial. Al encenderlo, quien lo enciende pasa a ser el responsable.</>
          : 'Sin responsable: al encender el automático, quien lo encienda queda como responsable y las pasadas usan su credencial.'}</span>
      </div>
      {e && <pre className="rb-log" ref={reg} aria-label="Registro del robot">{e.lineas.length ? e.lineas.join('\n') : 'Iniciando…'}</pre>}
      {r.usos?.length > 0 && <details className="rb-usos"><summary>Últimas ejecuciones</summary>
        <table><thead><tr><th>Inicio</th><th>Lanzó</th><th>Credencial de</th><th>Modo</th><th>Duración</th><th>Resultado</th></tr></thead>
          <tbody>{r.usos.map((x, i) => <tr key={i}><td>{fh(x.inicio)}</td><td>{x.usuario}</td><td>{x.credencial || '—'}</td><td>{MODOS[x.modo] || x.modo}</td>
            <td>{x.fin ? duracion(x.inicio, x.fin) : 'en curso'}</td><td className={x.codigo === 0 ? '' : x.codigo === 2 ? 'warn' : x.fin ? 'warn' : ''}>{x.codigo === 0 ? 'Correcta' : x.codigo === 2 ? 'Parcial' : x.fin ? 'Con error' : '…'}{x.resumen ? ` · ${x.resumen.replace(/^\S+\s+(a\.|p\.)\s*m\.\s*/, '').slice(0, 90)}` : ''}</td></tr>)}</tbody></table>
      </details>}
    </Card>
  );
}

export default function Robots() {
  const { puede, avisar } = useApp();
  const d = useCarga(() => api.get('/robots'), []);
  // mientras un robot trabaja, el estado y el registro se refrescan cada 3 s
  const trabajando = (d.data || []).some((r) => r.ejecucion?.trabajando);
  useEffect(() => { const t = setInterval(() => d.recargar(), trabajando ? 3000 : 30000); return () => clearInterval(t); }, [trabajando, d.recargar]);
  if (!d.data) return <><PageHead title="Robots" /><Cargando error={d.error} /></>;
  return (
    <>
      <PageHead title="Robots" />
      {d.data.map((r) => <Robot key={r.k} r={r} puede={puede('ad.robots')} alCambiar={d.recargar} avisar={avisar} />)}
    </>
  );
}
