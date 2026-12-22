// Actualización desde SQL Server de una extracción (Flujo de pedidos: vista CCT_LITE_A; Por almacenar: vista Antiguedad):
// botón «Actualizar», actualización automática cada N minutos y estado de la última lectura.
// «compacto»: botón y una línea de estado (encabezado de la pantalla); completo: además el interruptor y el intervalo (Datos).
import { useEffect, useRef, useState } from 'react';
import { useApp, useCarga } from '../lib/contexto.jsx';
import { api } from '../lib/api.js';
import { N, fechaHora } from '../lib/fmt.js';

const hm = (iso) => (iso ? fechaHora(new Date(iso).getTime()) : '—');

const TIPOS = {
  pedidos: {
    ruta: '/pedidos/sql', permiso: 'op.pedidos', nombre: 'Flujo de pedidos',
    hecho: (k) => `${N(k.filas)} tareas, ${N(k.unidades)} unidades`,
    nota: 'Si la vista no tiene tareas modificadas desde la última extracción, no se carga nada.',
  },
  pendiente: {
    ruta: '/pendiente/sql', permiso: 'op.almacenamiento', nombre: 'Por almacenar',
    hecho: (k) => `${N(k.ilpns)} iLPN, ${N(k.unidades)} unidades`,
    nota: 'Cada lectura reemplaza la foto de lo pendiente por almacenar, como al subir el REC_. Solo iLPN de 2026 en adelante (columna AÑO).',
  },
  almacenado: {
    ruta: '/almacenado/sql', permiso: 'op.recepcion', nombre: 'Almacenado',
    hecho: (k) => `${N(k.lpns)} LPN, ${N(k.unidades)} unidades${k.desde ? ` del ${k.desde.slice(8, 10)}-${k.desde.slice(5, 7)} al ${k.hasta.slice(8, 10)}-${k.hasta.slice(5, 7)}` : ''}`,
    nota: 'La tabla trae unos 3 días (ventana móvil) y su día más antiguo viene cortado: cada día se reemplaza solo desde la primera hora que trae, así no se pierde lo ya cargado.',
  },
  venta: {
    ruta: '/gestion/participacion/venta/sql', permiso: 'gd.participacion', config: 'gd.participacion', nombre: 'Picking por CD',
    hecho: (k) => `${N(k.lineas)} líneas, ${N(k.dias)} días de salida${k.desde ? ` (${k.desde.slice(8, 10)}-${k.desde.slice(5, 7)} al ${k.hasta.slice(8, 10)}-${k.hasta.slice(5, 7)})` : ''}${k.omitidos?.length ? ` · se mantuvo lo ya cargado de ${k.omitidos.map((o) => `${o.fecha.slice(8, 10)}-${o.fecha.slice(5, 7)}`).join(', ')}` : ''}`,
    nota: 'La tabla es una ventana móvil por fecha de salida y su día más antiguo va perdiendo líneas: un día ya pasado que viene con menos unidades que lo ya cargado no se reemplaza.',
  },
  olas: {
    ruta: '/olas/sql', permiso: 'op.olas', nombre: 'Simulador de olas',
    hecho: (k) => `${N(k.filas)} líneas, ${N(k.pedidos)} OD, ${N(k.unidades)} unidades`,
    nota: 'Cada lectura reemplaza la carga del simulador, como al subir el Excel.',
  },
  traspasos: {
    ruta: '/traspasos/sql', permiso: 'op.traspasos', nombre: 'Traspasos',
    hecho: (k) => `${N(k.lineas)} líneas, ${N(k.unidades)} unidades, ${N(k.tiendas)} tiendas`,
    nota: 'Cada lectura reemplaza la foto del flujo de traspasos (la tabla tarda cerca de un minuto y medio en responder).',
  },
  inventario: {
    ruta: '/continuidad/inventario/sql', permiso: 'co.inventario.cargar', config: 'co.inventario.cargar', nombre: 'Resultado de la toma',
    hecho: (k) => (k.sinTomas ? 'sin tomas en los últimos días' : `${N(k.filas)} conteos en ${N(k.ubicaciones)} ubicaciones${k.desde ? ` (${k.desde.slice(8, 10)}-${k.desde.slice(5, 7)} al ${k.hasta.slice(8, 10)}-${k.hasta.slice(5, 7)})` : ''}`),
    nota: 'Cada lectura toma los últimos 45 días de toma (completos) y reemplaza esos días, como al subir el Historico_APP_INVE; lo anterior ya cargado queda como está.',
  },
};

export default function PedidosSql({ tipo = 'pedidos', compacto = false, alCargar, sinEstado = false }) {
  const T = TIPOS[tipo];
  const { avisar, puede, refrescar } = useApp();
  const e = useCarga(() => api.get(T.ruta), [T.ruta]);
  const [ocupado, setOcupado] = useState(false);
  const [cada, setCada] = useState('');
  const x = e.data;
  // mientras el servidor está leyendo la vista (lectura automática o de otro usuario) se revisa el estado cada 5 s;
  // al terminar se refresca la pantalla con la foto nueva
  const leyendo = !!x?.leyendo;
  const habiaLectura = useRef(false);
  useEffect(() => {
    if (leyendo) { habiaLectura.current = true; const t = setInterval(() => e.recargar(), 5000); return () => clearInterval(t); }
    if (habiaLectura.current && !ocupado) { habiaLectura.current = false; refrescar?.(); alCargar?.(); }
    return undefined;
  }, [leyendo]);  // eslint-disable-line react-hooks/exhaustive-deps
  if (!x) return compacto ? null : <p className="hint" style={{ marginTop: 10 }}>{e.error ? `Conexión SQL: ${e.error}` : 'Revisando la conexión SQL…'}</p>;
  const c = x.conexion, u = x.ultimo;
  if (compacto && !c.lista) return null;
  const cfg = puede(T.config || 'da.cargas');   // encender/apagar y cambiar el intervalo
  const leer = (!T.config && puede('da.cargas')) || puede(T.permiso);
  const guardar = async (activo, cadaMin) => {
    try { await api.post(T.ruta, { activo, cadaMin }); e.recargar(); avisar(activo ? `Actualización automática encendida: cada ${cadaMin} min.` : 'Actualización automática apagada.'); } catch (er) { avisar(er.message, 'err'); }
  };
  const ahora = async () => {
    setOcupado(true);
    try {
      const r = await api.post(`${T.ruta}/actualizar`, {});
      e.recargar();
      const k = r.resultado;
      if (!k) avisar('Otro proceso estaba leyendo la vista; intenta de nuevo en un momento.', 'err');
      else if (k.sinCambios) avisar(`Sin cambios: la vista no tiene tareas modificadas después de la última extracción (${N(k.leidas)} filas leídas).`);
      else { avisar(`${T.nombre} actualizado: ${T.hecho(k)} en ${k.segundos} s.`); refrescar?.(); alCargar?.(); }
    } catch (er) { e.recargar(); avisar(er.message, 'err'); }
    setOcupado(false);
  };
  const estado = u
    ? (u.ok
      ? <>Última lectura {hm(u.en)}: {u.sinCambios ? 'sin cambios' : T.hecho(u)}{u.segundos ? ` (tardó ${u.segundos} s)` : ''}</>
      : <span style={{ color: 'var(--red)' }}>Última lectura {hm(u.en)} con error: {u.error}</span>)
    : 'Aún no se ha leído la vista.';
  const auto = x.activo ? <> · Automática cada {x.cada_min} min{x.proxima ? `, próxima ${hm(x.proxima)}` : ''}</> : <> · Actualización automática apagada</>;
  const boton = leer && <button type="button" className="btn sm" disabled={ocupado || x.leyendo} onClick={ahora}>{ocupado || x.leyendo ? 'Actualizando…' : 'Actualizar'}</button>;

  if (compacto && sinEstado) return boton || null;
  if (compacto) return (
    <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
      <span className="hint" style={{ margin: 0, textAlign: 'right' }}>{estado}{auto}</span>
      {boton}
    </div>
  );

  const min = Number(cada) || x.cada_min;
  return (
    <div style={{ marginTop: 12, paddingTop: 10, borderTop: '1px solid var(--line)' }}>
      <b>{T.nombre}: actualización automática</b> <span className="hint">{c.server ? `${c.server} · base ${c.database} · ${c.vista}` : 'sin configurar'}</span>
      {!c.lista
        ? <p className="msg err" role="status" style={{ marginTop: 6 }}>Falta configurar en backend/.env: {c.falta.join(', ')}. Luego reinicia el servidor.</p>
        : <>
          <div className="row" style={{ gap: 10, alignItems: 'center', flexWrap: 'wrap', marginTop: 8 }}>
            <label className="inline" style={{ fontSize: 13 }}><input type="checkbox" checked={!!x.activo} disabled={!cfg} onChange={(ev) => guardar(ev.target.checked, min)} /> Actualizar automáticamente cada</label>
            <input type="number" min="5" max="1440" style={{ width: 70 }} value={cada || x.cada_min} disabled={!cfg} onChange={(ev) => setCada(ev.target.value)} onBlur={() => { if (Number(cada) && Number(cada) !== x.cada_min) guardar(!!x.activo, Number(cada)); }} />
            <span style={{ fontSize: 13 }}>min</span>
            {boton}
          </div>
          <p className="hint" style={{ marginTop: 6 }}>Usuario {c.usuario}. {estado}{x.activo && x.proxima ? `. Próxima lectura ${hm(x.proxima)}` : ''}.{x.cambiado_por ? ` Configurada por ${x.cambiado_por}.` : ''} {T.nota}</p>
        </>}
    </div>
  );
}
