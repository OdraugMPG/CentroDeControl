// Estructura general: inicio de sesión, barra con módulos y vistas según los permisos del rol, estado de datos y cuenta
import { useEffect, useRef, useState } from 'react';
import { Navigate, NavLink, Outlet, useLocation } from 'react-router-dom';
import { useApp } from '../lib/contexto.jsx';
import { hhmm, fechaHora } from '../lib/fmt.js';
import { MODULOS, vistaDe, vistasDe, primeraRuta, abreVista } from '../lib/permisos.js';
import { TEMAS, leerTema, aplicarTema } from '../lib/tema.js';
import { Login, CambiarClave } from './Acceso.jsx';
import AlarmaCartones from './AlarmaCartones.jsx';

// Claro / oscuro / automático: se recuerda en este navegador
function SelectorTema() {
  const [tema, setTema] = useState(leerTema);
  const cambiar = t => { setTema(t); aplicarTema(t); };
  return (
    <div className="tema" role="group" aria-label="Tema de la pantalla">
      {TEMAS.map(([k, l]) => <button key={k} type="button" aria-pressed={tema === k} title={`Tema ${l.toLowerCase()}`} onClick={() => cambiar(k)}><span className="tema-i" aria-hidden="true">{{ auto: 'A', claro: '☀', oscuro: '☾' }[k]}</span><span className="tema-t">{{ auto: 'Auto', claro: '☀ Claro', oscuro: '☾ Oscuro' }[k]}</span></button>)}
    </div>
  );
}

function Reloj() {
  const { proxima, pausa, setPausa } = useApp();
  const [, tick] = useState(0);
  useEffect(() => { if (pausa) return; const id = setInterval(() => tick(x => x + 1), 1000); return () => clearInterval(id); }, [pausa]);
  if (pausa) return <button type="button" className="reloj ghost" style={{ padding: '2px 8px' }} onClick={() => setPausa(false)} title="Actualización automática pausada. Clic para reanudarla (cada 5 minutos).">⏸ Pausada</button>;
  const s = Math.max(0, Math.round((proxima - Date.now()) / 1000));
  const t = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  return <button type="button" className="reloj ghost" style={{ padding: '2px 8px' }} onClick={() => setPausa(true)} title={`Se actualiza en ${t}. Clic para pausar la actualización automática.`}><span className="reloj-t">Actualiza en </span><span className="reloj-i" aria-hidden="true">↻ </span>{t}</button>;
}

function Cuenta({ onClave, estado }) {
  const { usuario, salir } = useApp();
  const ref = useRef(null);
  useEffect(() => {
    const f = e => { if (ref.current && !ref.current.contains(e.target)) ref.current.open = false; };
    document.addEventListener('click', f);
    return () => document.removeEventListener('click', f);
  }, []);
  return (
    <details className="who cuenta" ref={ref}>
      <summary title={estado.txt}><span className={`dot ${estado.cls}`} role="img" aria-label={estado.txt} /><b>{usuario.nombre}</b></summary>
      <div className="pop">
        <b className="pop-nombre">{usuario.nombre}</b>
        <dl className="pop-datos">
          <dt>Perfil</dt><dd><span className="pop-perfil">{usuario.rolAcceso}</span></dd>
          <dt>Usuario</dt><dd>{usuario.usuario}</dd>
          {usuario.persona && <><dt>Cargo</dt><dd>{usuario.rol}{usuario.turno ? `, turno ${usuario.turno}` : ''}</dd></>}
        </dl>
        <button type="button" className="link" onClick={() => { ref.current.open = false; onClave(); }}>Cambiar contraseña</button>
        <button type="button" className="btn pop-salir" onClick={salir}>Cerrar sesión</button>
      </div>
    </details>
  );
}

export default function Layout() {
  const { cuenta, usuario, snap, error, cargando, refrescar } = useApp();
  const { pathname } = useLocation();
  const [clave, setClave] = useState(false);
  useEffect(() => setClave(false), [pathname]);
  // alto de la barra superior en --appbar-h: los encabezados fijos de las vistas quedan justo debajo
  const barra = useRef(null);
  const hayBarra = !!cuenta && !cuenta.cambiarClave;
  useEffect(() => {
    const el = barra.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(() => document.documentElement.style.setProperty('--appbar-h', `${el.offsetHeight}px`));
    ro.observe(el);
    return () => ro.disconnect();
  }, [hayBarra]);

  if (cuenta === undefined) return <div className="wrap"><p className="msg">Cargando…</p></div>;
  if (!cuenta) return <Login />;
  if (cuenta.cambiarClave) return <CambiarClave forzado />;

  const actual = vistaDe(pathname);
  const modulo = actual?.modulo || 'ctl';
  const inicio = primeraRuta(usuario);
  const modulos = MODULOS.map(([k, l]) => [k, l, vistasDe(usuario, k)]).filter(m => m[2].length);
  const sub = modulos.find(m => m[0] === modulo)?.[2] || [];
  const permitido = actual && abreVista(usuario, actual.vista);
  // Sin permiso para esta vista: la primera permitida del mismo módulo o, si no hay, la primera de todas
  const destino = sub[0]?.[0] || inicio;
  const edad = snap?.corte ? (Date.now() - snap.corte) / 60000 : null;
  // semáforo: verde = conectado y con datos al día; amarillo = datos de hace más de 20 min o sin extracciones; rojo = sin conexión
  const estado = error ? { cls: 'err', txt: 'Sin conexión con el servidor' }
    : edad === null || edad > 20 ? { cls: 'old', txt: snap?.corte ? `Activo · datos al ${hhmm(snap.corte)} (más de 20 min)` : 'Activo · sin extracciones cargadas' }
    : { cls: '', txt: `Activo · datos al ${hhmm(snap.corte)}` };

  return (
    <>
      <header className="appbar" ref={barra}>
        <div className="in">
          <div className="brand">
            <h1><NavLink to={inicio || '/'}>Centro de Control</NavLink></h1>
            <nav className="modnav" aria-label="Módulos">
              {modulos.map(([k, l, vs]) => <NavLink key={k} to={vs[0][0]} className={() => modulo === k ? 'active' : ''}>{l}</NavLink>)}
            </nav>
          </div>
          {/* a la vista solo el usuario con su semáforo; el estado de los datos, la actualización y el tema aparecen al pasar el cursor */}
          <div className="live live-min">
            <div className="live-mas">
              <span title={snap?.corte ? `Última extracción de pedidos: ${fechaHora(snap.corte)}` : ''}>
                {error ? 'Sin conexión con el servidor' : snap?.corte ? `Datos al ${hhmm(snap.corte)}` : 'Sin extracciones cargadas'}
              </span>
              <Reloj />
              <SelectorTema />
              <button type="button" className="ghost" onClick={refrescar} disabled={cargando}>{cargando ? 'Actualizando…' : 'Actualizar'}</button>
            </div>
            <Cuenta onClave={() => setClave(true)} estado={estado} />
          </div>
        </div>
        <nav className="subnav" aria-label="Vistas">
          {sub.map(([to, l]) => <NavLink key={to} to={to} end>{l}</NavLink>)}
        </nav>
      </header>
      <AlarmaCartones />
      <main className="wrap">
        {error &&<p className="msg err" role="alert">No se pudo actualizar ({error}). Se muestran los últimos datos recibidos y se reintentará en el próximo ciclo.</p>}
        {clave ? <CambiarClave onListo={() => setClave(false)} />
          : permitido ? <Outlet />
          : destino && destino !== pathname ? <Navigate to={destino} replace />
          : <p className="msg" style={{ marginTop: 24 }}>Tu rol ({usuario.rolAcceso}) no tiene vistas asignadas. Pide al administrador que te dé permisos.</p>}
      </main>
    </>
  );
}
