import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import './styles.css';
import { AppProvider } from './lib/contexto.jsx';
import { aplicarTema, leerTema } from './lib/tema.js';
import Layout from './components/Layout.jsx';
import Resumen from './pages/control/Resumen.jsx';
import Recepcion from './pages/control/Recepcion.jsx';
import Almacenamiento from './pages/control/Almacenamiento.jsx';
import Pedidos from './pages/control/Pedidos.jsx';
import ControlHora from './pages/control/ControlHora.jsx';
import Cierre from './pages/control/Cierre.jsx';
import Mapa from './pages/control/Mapa.jsx';
import SimuladorOlas from './pages/control/SimuladorOlas.jsx';
import Traspasos from './pages/control/Traspasos.jsx';
import Ctl from './pages/control/Ctl.jsx';
import AvanceAlmacenamiento from './pages/control/AvanceAlmacenamiento.jsx';
import SimuladorEmpaque from './pages/control/SimuladorEmpaque.jsx';
import Agendamiento from './pages/control/Agendamiento.jsx';
import Auditoria from './pages/auditoria/Auditoria.jsx';
import PanelCont from './pages/continuidad/Panel.jsx';
import MiTurno from './pages/continuidad/MiTurno.jsx';
import Calendario from './pages/continuidad/Calendario.jsx';
import Asignar from './pages/continuidad/Asignar.jsx';
import Equipo from './pages/continuidad/Equipo.jsx';
import Dotacion from './pages/continuidad/Dotacion.jsx';
import Inventario from './pages/continuidad/Inventario.jsx';
import InventarioCalendario from './pages/continuidad/InventarioCalendario.jsx';
import InventarioDashboard from './pages/continuidad/InventarioDashboard.jsx';
import InventarioValidacion from './pages/continuidad/InventarioValidacion.jsx';
import InventarioComparacion from './pages/continuidad/InventarioComparacion.jsx';
import InventarioMovimientos from './pages/continuidad/InventarioMovimientos.jsx';
import Indicadores from './pages/continuidad/Indicadores.jsx';
import Reporte from './pages/continuidad/Reporte.jsx';
import Monitoreo from './pages/continuidad/Monitoreo.jsx';
import PlanTrabajo from './pages/continuidad/PlanTrabajo.jsx';
import Contingencia from './pages/continuidad/Contingencia.jsx';
import Gerencial from './pages/gerencial/Gerencial.jsx';
import EventoReporte from './pages/gerencial/EventoReporte.jsx';
import Cargas from './pages/config/Cargas.jsx';
import Configuracion from './pages/config/Configuracion.jsx';
import Gestion from './pages/gestion/Gestion.jsx';
import Usuarios from './pages/admin/Usuarios.jsx';
import Roles from './pages/admin/Roles.jsx';
import Actualizaciones from './pages/admin/Actualizaciones.jsx';
import Robots from './pages/admin/Robots.jsx';

aplicarTema(leerTema());

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <BrowserRouter>
      <AppProvider>
        <Routes>
          <Route element={<Layout />}>
            <Route index element={<Resumen />} />
            <Route path="recepcion" element={<Recepcion />} />
            <Route path="almacenamiento" element={<Almacenamiento />} />
            <Route path="pedidos" element={<Pedidos />} />
            <Route path="control" element={<ControlHora />} />
            <Route path="cierre" element={<Cierre />} />
            <Route path="mapa" element={<Mapa />} />
            <Route path="olas" element={<SimuladorOlas />} />
            <Route path="traspasos" element={<Traspasos />} />
            <Route path="ctl" element={<Ctl />} />
            <Route path="avance-almacenamiento" element={<AvanceAlmacenamiento />} />
            <Route path="empaque" element={<SimuladorEmpaque />} />
            <Route path="agendamiento" element={<Agendamiento />} />
            <Route path="auditoria" element={<Auditoria />} />
            <Route path="auditoria/tracking" element={<Auditoria key="tracking" menu="tracking" />} />
            <Route path="continuidad" element={<PanelCont />} />
            <Route path="continuidad/turno" element={<MiTurno />} />
            <Route path="continuidad/calendario" element={<Calendario />} />
            <Route path="continuidad/asignar" element={<Asignar />} />
            <Route path="continuidad/equipo" element={<Equipo />} />
            <Route path="continuidad/dotacion" element={<Dotacion />} />
            <Route path="inventario" element={<Inventario />} />
            <Route path="inventario/calendario" element={<InventarioCalendario />} />
            <Route path="inventario/dashboard" element={<InventarioDashboard />} />
            <Route path="inventario/validacion" element={<InventarioValidacion />} />
            <Route path="inventario/comparacion" element={<InventarioComparacion />} />
            <Route path="inventario/movimientos" element={<InventarioMovimientos />} />
            <Route path="continuidad/inventario" element={<Navigate to="/inventario" replace />} />
            <Route path="continuidad/indicadores" element={<Indicadores />} />
            <Route path="continuidad/reporte" element={<Reporte />} />
            <Route path="continuidad/monitoreo" element={<Monitoreo />} />
            <Route path="continuidad/plan" element={<PlanTrabajo />} />
            <Route path="continuidad/contingencia" element={<Contingencia />} />
            <Route path="gestion/:vista?" element={<Gestion />} />
            <Route path="gerencial" element={<Gerencial />} />
            <Route path="gerencial/evento" element={<EventoReporte />} />
            <Route path="cargas" element={<Cargas />} />
            <Route path="configuracion" element={<Configuracion />} />
            <Route path="admin/usuarios" element={<Usuarios />} />
            <Route path="admin/roles" element={<Roles />} />
            <Route path="admin/actualizaciones" element={<Actualizaciones />} />
            <Route path="admin/robots" element={<Robots />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </AppProvider>
    </BrowserRouter>
  </React.StrictMode>
);
