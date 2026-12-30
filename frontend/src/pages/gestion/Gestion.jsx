// Módulo Gestión Diaria (proyecto GestionOperaciones): plan diario, asignación, tareas, conciliación,
// cierre por tareas, slow moving, ABC/XYZ y optimización. Cada vista exige su permiso (lib/permisos.js).
import { useEffect } from 'react';
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useApp } from '../../lib/contexto.jsx';
import { hoyIso } from './api.js';
import { conectarAvisos } from './ui.jsx';
import Hoy from './Hoy.jsx';
import Tareas from './Tareas.jsx';
import Conciliacion from './Conciliacion.jsx';
import MiTurno from './MiTurno.jsx';
import Cierre from './Cierre.jsx';
import Slow from './Slow.jsx';
import AbcXyz from './AbcXyz.jsx';
import Optimizacion from './Optimizacion.jsx';
import AbastecimientoOsr from './AbastecimientoOsr.jsx';
import ParticipacionCd from './ParticipacionCd.jsx';
import IngresoOsrY from './IngresoOsrY.jsx';
import SimTraspaso from './SimTraspaso.jsx';
import HeadcountOsr from './HeadcountOsr.jsx';
import HistoriaOsr from './HistoriaOsr.jsx';
import Layout from './Layout.jsx';
import StockGeneral from './StockGeneral.jsx';
import LogOsr from './LogOsr.jsx';
import RecorridoPicking from './RecorridoPicking.jsx';
import Config from './Config.jsx';
import './gestion.css';
import { useRecordado } from '../../lib/recordar.js';

// [ruta, componente, permiso]
const VISTAS_GD = [
  ['', Hoy, 'gd.asignacion'], ['tareas', Tareas, 'gd.tareas'], ['conciliacion', Conciliacion, 'gd.conciliacion'],
  ['turno', MiTurno, 'gd.turno'], ['cierre', Cierre, 'gd.cierre'], ['slow', Slow, 'gd.slow'], ['abc', AbcXyz, 'gd.abc'],
  ['stock', StockGeneral, 'gd.abc'], ['optimizacion', Optimizacion, 'gd.optimizacion'], ['osr', AbastecimientoOsr, 'gd.osr'], ['osr-historia', HistoriaOsr, 'gd.osr'], ['log-osr', LogOsr, 'gd.osr'], ['participacion', ParticipacionCd, 'gd.participacion'], ['ingreso-osr', IngresoOsrY, 'gd.participacion'], ['traspaso', SimTraspaso, 'gd.slow'], ['osr-headcount', HeadcountOsr, 'gd.participacion'], ['layout', Layout, 'gd.layout'], ['recorrido', RecorridoPicking, 'gd.recorrido'], ['config', Config, 'gd.config']
];
// Vistas que no usan la jornada (analizan las Bases y la venta cargadas): no muestran su selector
const SIN_JORNADA = new Set(['ingreso-osr', 'traspaso', 'log-osr', 'osr-historia', 'layout', 'stock', 'recorrido']);
// Nombres de las vistas en el proyecto original (para irA)
const ALIAS = { hoy: '', opt: 'optimizacion' };


export default function Gestion() {
  const { usuario, puede, avisar } = useApp();
  const { vista = '' } = useParams();
  const navigate = useNavigate();
  const [sp] = useSearchParams();
  // jornada elegida: se recuerda al cambiar de menú (hasta «Limpiar filtros»); ?fecha= en la URL manda
  const urlF = /^\d{4}-\d{2}-\d{2}$/.test(sp.get('fecha') || '') ? sp.get('fecha') : '';
  const [fecha, setFecha] = useRecordado('gestion:jornada', () => urlF || hoyIso());
  useEffect(() => { if (urlF && urlF !== fecha) setFecha(urlF); }, [urlF]);  // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { conectarAvisos((m, err) => avisar(m, err ? 'err' : 'ok')); }, [avisar]);

  const mias = VISTAS_GD.filter(v => puede(v[2]));
  const v = mias.find(x => x[0] === vista);
  if (!v) return <Navigate to={`/gestion/${mias[0][0]}`} replace />;
  const [, Vista] = v;
  const irA = k => navigate(`/gestion/${ALIAS[k] ?? k}`);

  return (
    <div className="gd">
      {!SIN_JORNADA.has(vista) && <div className="row" style={{ justifyContent: 'flex-end', marginBottom: 8 }}>
        <label className="lbl" htmlFor="gd-fecha" style={{ margin: 0 }}>Jornada</label>
        <input id="gd-fecha" type="date" value={fecha} style={{ width: 'auto' }} onChange={e => setFecha(e.target.value || hoyIso())} />
      </div>}
      <Vista fecha={fecha} rol={usuario.rolAcceso} irA={irA} />
    </div>
  );
}
