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

function Robot({ r, puede, alCambiar, avisar }) {
  const [desde, setDesde] = useState(hoy());
  const [hasta, setHasta] = useState(hoy());
  const [cfg, setCfg] = useState(r.auto);
  useEffect(() => setCfg(r.auto), [r.auto]);
  const reg = useRef(null);
  const e = r.ejecucion, trabaja = !!e?.trabajando;
  useEffect(() => { if (reg.current) reg.current.scrollTop = reg.current.scrollHeight; }, [e?.lineas?.length]);
  const pedir = async (url, cuerpo, ok) => {
    try { await api.post(url, cuerpo); if (ok) avisar(ok); } catch (x) { avisar(x.message, 'err'); }
    alCambiar();
  };
  const ejecutar = (modo) => pedir(`/robots/${r.k}/ejecutar`, { modo, desde, hasta }, `${r.nombre}: ${MODOS[modo]} iniciada.`);
  const guardar = (c) => pedir(`/robots/${r.k}/config`, { activo: c.activo, horaIni: c.horaIni, horaFin: c.horaFin, dias: c.dias }, `${r.nombre}: horario guardado.`);
  const u = r.ultimo;
  return (
    <Card title={r.nombre} hint={`${r.detalle}. Corre en el equipo del servidor (Edge se abre ahí) y guarda en ${r.destino}; la actualización automática de Active carga esos archivos.`}>
      {!r.credenciales && <p className="msg err">Faltan {r.falta} en backend/.env: el robot no puede iniciar sesión solo.</p>}
      <div className="rb-estado">
        <span className={`pill ${trabaja ? 'mid' : u ? (u.ok ? 'ok' : 'bad') : ''}`}>{trabaja ? `Trabajando · ${MODOS[e.modo] || e.modo}` : u ? (u.ok ? 'Última ejecución correcta' : 'Última ejecución con error') : 'Sin ejecuciones'}</span>
        {trabaja && <span className="muted">desde las {fh(e.inicio)} ({duracion(e.inicio)}) · {e.usuario}</span>}
        {!trabaja && u && <span className="muted">{fh(u.en)} · {MODOS[u.modo] || u.modo} · {u.usuario}{u.resumen ? ` · ${u.resumen.replace(/^\S+\s+(a\.|p\.)\s*m\.\s*/, '')}` : ''}</span>}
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
      </div>
      {e && <pre className="rb-log" ref={reg} aria-label="Registro del robot">{e.lineas.length ? e.lineas.join('\n') : 'Iniciando…'}</pre>}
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
