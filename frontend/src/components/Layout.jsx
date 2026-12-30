// Estructura general: inicio de sesión, barra con módulos y vistas según los permisos del rol, estado de datos y cuenta
import { Fragment, useEffect, useRef, useState } from 'react';
import { Navigate, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useHayFiltros, limpiarFiltros } from '../lib/recordar.js';
import { useApp } from '../lib/contexto.jsx';
import { api } from '../lib/api.js';
import { hhmm, fechaHora } from '../lib/fmt.js';
import { MODULOS, GRUPOS, vistaDe, vistasDe, primeraRuta, abreVista } from '../lib/permisos.js';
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

// «Actualizar»: con permiso de Cargas o Administración lee todas las bases desde el servidor (en segundo plano, una tras otra, sin las
// leídas hace menos de 5 min); sin permiso, solo recarga la pantalla con lo último que leyó el servidor (las bases se leen solas cada 30 min)
function BotonActualizar() {
  const { refrescar, cargando, puede, avisar } = useApp();
  const [job, setJob] = useState(null);
  const lee = puede('ad.actualizaciones', 'da.cargas');
  // si ya hay una lectura en curso (pedida por otro usuario o antes de recargar la página), se sigue
  useEffect(() => { if (lee) api.get('/actualizaciones/todas').then((x) => { if (x && !x.fin) setJob(x); }).catch(() => { /* sin estado */ }); }, [lee]);
  useEffect(() => {
    if (!job || job.fin) return undefined;
    const t = setTimeout(async () => {
      try {
        const x = await api.get('/actualizaciones/todas');
        setJob(x);
        if (x?.fin) {
          refrescar();
          const malas = x.resultados.filter((r) => r.ok === false), buenas = x.resultados.filter((r) => r.ok).length, saltadas = x.resultados.filter((r) => r.saltada).length;
          avisar(malas.length ? `Leídas ${buenas} bases; con error: ${malas.map((r) => r.nombre).join(', ')}.` : `Listo: ${buenas} bases leídas${saltadas ? `, ${saltadas} ya estaban al día o leyéndose` : ''}.`, malas.length ? 'err' : 'ok');
        }
      } catch { /* se reintenta */ }
    }, 3000);
    return () => clearTimeout(t);
  }, [job, refrescar, avisar]);
  const enCurso = !!job && !job.fin;
  const clic = async () => {
    if (!lee) { refrescar(); return; }
    try { setJob(await api.post('/actualizaciones/todas')); refrescar(); } catch (e) { avisar(e.message, 'err'); }
  };
  const titulo = lee ? 'Lee ahora todas las bases (pedidos, por almacenar, almacenado, stock, picking, olas, traspasos, inventario y merma) y recarga la pantalla. Las bases también se leen solas cada 30 min.'
    : 'Recarga la pantalla con lo último que leyó el servidor (las bases se leen solas cada 30 min).';
  return <button type="button" className="ghost" onClick={clic} disabled={cargando || enCurso} title={titulo}>
    {enCurso ? `Leyendo ${Math.min(job.hechas + 1, job.total)} de ${job.total}${job.actual ? `: ${job.actual}` : ''}…` : cargando ? 'Actualizando…' : 'Actualizar'}</button>;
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
  // «Limpiar filtros»: borra los filtros recordados de la vista abierta (y los de la URL) y la vuelve a montar con sus valores iniciales
  const hayFiltros = useHayFiltros();
  const [montaje, setMontaje] = useState(0);
  const navegar = useNavigate();
  const limpiar = () => { limpiarFiltros(); navegar(pathname, { replace: true }); setMontaje((n) => n + 1); };
  // grupo desplegado del submenú: al navegar se abre el de la vista actual (y se cierra en una vista sin grupo, como Resumen)
  const [grupoAbierto, setGrupoAbierto] = useState(null);
  useEffect(() => setGrupoAbierto(GRUPOS[vistaDe(pathname)?.vista?.[0]] || null), [pathname]);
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
  // grupos del submenú con las vistas que el usuario puede abrir (en orden); sin grupos, el submenú es la lista simple
  const grupos = [];
  for (const v of sub) { const g = GRUPOS[v[0]]; if (!g) continue; const x = grupos.find(([n]) => n === g); x ? x[1].push(v) : grupos.push([g, [v]]); }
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
              <SelectorTema />
              <BotonActualizar />
            </div>
            <Cuenta onClave={() => setClave(true)} estado={estado} />
          </div>
        </div>
        <nav className="subnav" aria-label="Vistas">
          {grupos.length
            // módulo con grupos (Operaciones): solo los grupos; el elegido despliega sus vistas al lado
            ? grupos.map(([g, vs]) => {
              const abierto = g === grupoAbierto, activo = vs.some(([to]) => to === actual?.vista?.[0]);
              return <span key={g} className={`subnav-g ${abierto ? 'abierto' : ''}`}>
                <button type="button" className={`subnav-gbtn ${activo ? 'activo' : ''}`} aria-expanded={abierto} onClick={() => setGrupoAbierto(abierto ? null : g)}>
                  {g} <span aria-hidden="true">{abierto ? '▴' : '▾'}</span>
                </button>
                {abierto && vs.map(([to, l]) => <NavLink key={to} to={to} end>{l}</NavLink>)}
              </span>;
            })
            : sub.map(([to, l]) => <NavLink key={to} to={to} end>{l}</NavLink>)}
          {hayFiltros && <button type="button" className="subnav-limpiar" onClick={limpiar} title="Los filtros de cada vista se mantienen al cambiar de menú. Esto vuelve los de esta vista a sus valores iniciales.">✕ Limpiar filtros</button>}
        </nav>
      </header>
      <AlarmaCartones />
      <main className="wrap">
        {error &&<p className="msg err" role="alert">No se pudo actualizar ({error}). Se muestran los últimos datos recibidos y se reintentará en el próximo ciclo.</p>}
        {clave ? <CambiarClave onListo={() => setClave(false)} />
          : permitido ? <Fragment key={montaje}><Outlet /></Fragment>
          : destino && destino !== pathname ? <Navigate to={destino} replace />
          : <p className="msg" style={{ marginTop: 24 }}>Tu rol ({usuario.rolAcceso}) no tiene vistas asignadas. Pide al administrador que te dé permisos.</p>}
      </main>
    </>
  );
}
