// Administración · Actualizaciones automáticas: cada base que se lee sola (SQL Server, archivo de merma y carpeta de Active),
// con encendido, cada cuántos minutos (con mínimo por fuente), última y próxima lectura, quién la cambió y «Actualizar ahora».
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useApp, useCarga } from '../../lib/contexto.jsx';
import { api } from '../../lib/api.js';
import { Card, Cargando, PageHead } from '../../components/ui.jsx';
import { fechaHora } from '../../lib/fmt.js';

const fh = (v) => (v ? fechaHora(new Date(v).getTime()) : '—');
const seg = (s) => (s === null || s === undefined ? '' : s < 60 ? `${Math.round(s)} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`);

function Fila({ f, editar, leer, alCambiar, avisar }) {
  const [cada, setCada] = useState(f.cadaMin ?? '');
  const [ocupado, setOcupado] = useState(false);
  useEffect(() => setCada(f.cadaMin ?? ''), [f.cadaMin]);
  const guardar = async (cambios) => {
    try { await api.post(`/actualizaciones/${f.k}`, cambios); avisar(`${f.nombre}: guardado.`); alCambiar(); }
    catch (e) { avisar(e.message, 'err'); setCada(f.cadaMin ?? ''); }
  };
  const ahora = async () => {
    setOcupado(true);
    try { await api.post(`/actualizaciones/${f.k}/actualizar`, {}); avisar(`${f.nombre}: lectura terminada.`); }
    catch (e) { avisar(e.message, 'err'); }
    setOcupado(false); alCambiar();
  };
  if (f.error) return <tr><td><b>{f.nombre}</b></td><td colSpan={6} className="warn">No se pudo leer el estado: {f.error}</td></tr>;
  const u = f.ultimo;
  const cambioMin = Number(cada) !== f.cadaMin;
  return (
    <tr>
      <td className="act-fuente"><b>{f.nombre}</b><small>{f.usa}</small><small className="muted act-origen" title={f.origen}>{f.origen}</small>
        {!f.lista && <small className="warn">{f.falta?.length ? `Falta configurar: ${f.falta.join(', ')}` : 'Sin configurar'}</small>}</td>
      <td>
        <label className="act-switch">
          <input type="checkbox" checked={f.activo} disabled={!editar || !f.lista} onChange={(e) => guardar({ activo: e.target.checked, cadaMin: f.cadaMin })} />
          <span>{f.activo ? 'Encendida' : 'Apagada'}</span>
        </label>
      </td>
      <td>
        {f.fijo ? <span>Cada {f.cadaMin} min <small className="muted" style={{ display: 'block' }}>fijo (revisa la carpeta)</small></span> : (
          <div className="act-cada">
            <span>Cada</span>
            <input type="number" min={f.min} max={1440} step={5} value={cada} disabled={!editar} aria-label={`Minutos entre lecturas de ${f.nombre}`}
              onChange={(e) => setCada(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && cambioMin) guardar({ cadaMin: Number(cada) }); }} />
            <span>min</span>
            {editar && cambioMin && <button type="button" className="btn sm" onClick={() => guardar({ cadaMin: Number(cada) })}>Guardar</button>}
            <small className="muted" style={{ flexBasis: '100%' }}>mínimo {f.min} min</small>
          </div>)}
      </td>
      <td>{u ? <>{fh(u.en)}{u.ok ? <small className="muted" style={{ display: 'block' }}>{u.segundos !== null ? `tardó ${seg(u.segundos)}` : 'correcta'}</small>
        : <small className="warn" style={{ display: 'block' }} title={u.error || ''}>Con error: {(u.error || '').slice(0, 80)}</small>}</> : <span className="muted">Aún no se ha leído</span>}</td>
      <td>{f.leyendo || ocupado ? <b>Leyendo ahora…</b> : f.activo ? fh(f.proxima) : <span className="muted">—</span>}</td>
      <td>{f.cambiadoPor ? <>{f.cambiadoPor}<small className="muted" style={{ display: 'block' }}>{fh(f.cambiadoEn)}</small></> : <span className="muted">—</span>}</td>
      <td className="act-acc">
        {f.manual && leer && <button type="button" className="ghost" disabled={ocupado || f.leyendo || !f.lista} onClick={ahora}>{ocupado || f.leyendo ? 'Actualizando…' : 'Actualizar ahora'}</button>}
        {f.ver && <Link className="link" to={f.ver}>Ver pantalla</Link>}
      </td>
    </tr>
  );
}

export default function Actualizaciones() {
  const { puede, avisar } = useApp();
  const d = useCarga(() => api.get('/actualizaciones'), []);
  const x = d.data;
  // mientras alguna fuente está leyendo, se revisa cada 5 s; si no, cada 60 s
  const leyendo = x?.fuentes?.some((f) => f.leyendo);
  useEffect(() => { const t = setInterval(() => d.recargar(), leyendo ? 5000 : 60000); return () => clearInterval(t); }, [leyendo]); // eslint-disable-line react-hooks/exhaustive-deps
  const editar = puede('ad.actualizaciones'), leer = editar || puede('da.cargas');
  return (
    <>
      <PageHead title="Actualizaciones automáticas" sub="Cada cuánto se lee cada base. Los cambios quedan registrados con el usuario y la hora." />
      {!x ? <Cargando error={d.error} /> : (
        <Card hint={editar ? 'Enciende o apaga cada lectura y ajusta cada cuántos minutos se hace. Las lecturas pesadas tienen un mínimo mayor para no sobrecargar el servidor de reportes.'
          : 'Solo lectura: para cambiar los tiempos se necesita el permiso «Actualizaciones automáticas».'}>
          <div className="tscroll"><table className="act-tabla">
            <thead><tr><th>Base</th><th>Estado</th><th>Frecuencia</th><th>Última lectura</th><th>Próxima</th><th>Último cambio</th><th /></tr></thead>
            <tbody>{x.fuentes.map((f) => <Fila key={f.k} f={f} editar={editar} leer={leer} alCambiar={d.recargar} avisar={avisar} />)}</tbody>
          </table></div>
        </Card>)}
    </>
  );
}
