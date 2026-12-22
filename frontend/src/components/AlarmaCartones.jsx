// Banner de alarma (en toda la aplicación, para quien ve Flujo de pedidos): cartones detenidos más del umbral en una etapa.
// Suena solo cuando un cartón nuevo cruza el umbral y recuerda cada 15 min mientras nadie presione «Entendido».
// El título de la pestaña muestra la cantidad, para verlo aunque la ventana esté detrás de otras.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp } from '../lib/contexto.jsx';
import { fmtAge } from '../lib/fmt.js';
import { cartonesDetenidos, pendientesDeAck, reconocer, sinSonar, marcarSonados, sonar, sonidoActivo, activarSonido, audioBloqueado } from '../lib/alarmaCartones.js';

const RECORDAR_MS = 15 * 60e3;

/** Interruptor del sonido (se recuerda en este equipo) */
export function BotonSonido({ claro = false }) {
  const [on, setOn] = useState(sonidoActivo);
  const [, refrescar] = useState(0);
  useEffect(() => { const t = setInterval(() => refrescar((n) => n + 1), 3000); return () => clearInterval(t); }, []);
  const bloqueado = on && audioBloqueado();
  return (
    <button type="button" className={claro ? 'alarma-btn' : 'ghost'} aria-pressed={on}
      title={on ? 'Alarma sonora activada en este equipo. Clic para silenciarla.' : 'Activa la alarma sonora en este equipo (el navegador exige este clic).'}
      onClick={() => { activarSonido(!on); setOn(!on); }}>
      {on ? (bloqueado ? '🔔 Sonido: haz clic para reactivarlo' : '🔔 Sonido activado') : '🔕 Activar sonido'}
    </button>
  );
}

export default function AlarmaCartones() {
  const { snap, meta, puede } = useApp();
  const ir = useNavigate();
  const D = useMemo(() => cartonesDetenidos(snap, meta?.parametros, meta?.etapas), [snap, meta]);
  const [, setAck] = useState(0);
  const ultimoSonido = useRef(0);
  const visible = puede('op.pedidos');
  const sinAck = visible ? pendientesDeAck(D.rojos) : [];

  // sonar cuando aparece un cartón rojo nuevo; si el navegador aún no deja reproducir audio, se reintenta cada 30 s
  useEffect(() => {
    if (!visible) return undefined;
    const intentar = () => {
      if (!sinSonar(D.rojos).length) return;
      if (!sonidoActivo()) { marcarSonados(D.rojos); return; }
      if (sonar(1)) { ultimoSonido.current = Date.now(); marcarSonados(D.rojos); }
    };
    intentar();
    const t = setInterval(intentar, 30e3);
    return () => clearInterval(t);
  }, [D, visible]);
  // recordatorio cada 15 min mientras haya rojos sin «Entendido»
  useEffect(() => {
    if (!visible) return undefined;
    const t = setInterval(() => {
      if (pendientesDeAck(D.rojos).length && Date.now() - ultimoSonido.current >= RECORDAR_MS && sonar(1)) ultimoSonido.current = Date.now();
    }, 30e3);
    return () => clearInterval(t);
  }, [D, visible]);
  // título de la pestaña
  useEffect(() => {
    const base = document.title.replace(/^\(\d+\) ⚠ /, '');
    document.title = visible && D.rojos.length ? `(${D.rojos.length}) ⚠ ${base}` : base;
  }, [D, visible]);

  if (!visible || !sinAck.length) return null;
  const ops = Object.entries(D.porOp).filter(([, x]) => x.rojo).sort((a, b) => b[1].rojo - a[1].rojo);
  const max = D.rojos[0];
  const nombreEtapa = (a) => meta?.etapas?.find((e) => e.area === a)?.nombre || a;
  return (
    <div className="alarma-banner" role="alert">
      <span className="alarma-ico" aria-hidden="true">⚠</span>
      <div className="alarma-txt">
        <b>{D.rojos.length} {D.rojos.length === 1 ? 'cartón detenido' : 'cartones detenidos'} más de {D.rojoMin % 60 === 0 ? `${D.rojoMin / 60} h` : fmtAge(D.rojoMin)} en una etapa</b>
        <span>{ops.slice(0, 4).map(([o, x]) => `${o.trim()} (${x.rojo})`).join(' · ')}{ops.length > 4 ? ` · +${ops.length - 4} operaciones` : ''}
          {max && <> · el más antiguo: {max.id}, {fmtAge(max.min)} en {nombreEtapa(max.area)}</>}</span>
      </div>
      <div className="alarma-acc">
        <button type="button" className="alarma-btn fuerte" onClick={() => ir('/pedidos?detenidos=1')}>Ver cartones</button>
        <button type="button" className="alarma-btn" onClick={() => { reconocer(D.rojos); setAck((n) => n + 1); }} title="Oculta la alarma hasta que se detenga un cartón nuevo">Entendido</button>
        <BotonSonido claro />
      </div>
    </div>
  );
}
