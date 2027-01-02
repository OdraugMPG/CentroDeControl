// Catálogo de permisos (uno por vista, más algunas acciones), roles iniciales y reglas de la API.
// El frontend usa las mismas claves para mostrar u ocultar vistas; aquí se aplican en el servidor.

export const PERMISOS = [
  ['Dashboard gerencial', [['ge.dashboard', 'Dashboard gerencial: indicadores de producción, almacenamiento, inventario y stock']]],
  ['Operaciones', [
    ['op.resumen', 'Resumen'], ['op.almacenamiento', 'Por almacenar'], ['op.recepcion', 'Almacenado'], ['op.avanceAlm', 'Avance de almacenamiento por hora'],
    ['op.pedidos', 'Flujo de pedidos'], ['op.control', 'Control por hora'], ['op.cierre', 'Cierre de turno (ver)'],
    ['op.cierre.registrar', 'Cierre de turno: registrar causas y cerrar'], ['op.cierre.reabrir', 'Cierre de turno: reabrir un turno cerrado'], ['op.mapa', 'Pedidos por región'], ['op.olas', 'Simulador de olas'], ['op.empaque', 'Simulador de empaque: estaciones, tiempos muertos y productividad (Active)'], ['op.agendamiento', 'Agendamiento de recepción: ver y cargar la agenda'], ['op.traspasos', 'Traspasos: flujo de traspasos a tiendas (CD de salida, depto, tienda)'], ['op.ctl', 'CTL: CTL pendientes de todas las bodegas y su situación en Active']]],
  ['Gestión diaria', [
    ['gd.asignacion', 'Asignación del día (ver)'], ['gd.asignacion.config', 'Asignación del día: ver configuración (CD activos y reservadas)'],
    ['gd.asignacion.base', 'Asignación del día: cargar Base del inicio de la jornada'], ['gd.asignacion.generar', 'Asignación del día: generar y regenerar la asignación'], ['gd.tareas', 'Tareas'], ['gd.conciliacion', 'Conciliación'],
    ['gd.turno', 'Mi turno'], ['gd.cierre', 'Cierre por tareas'], ['gd.slow', 'Slow moving'], ['gd.abc', 'ABC / XYZ'],
    ['gd.optimizacion', 'Optimización ABC'], ['gd.layout', 'Layout: simulación de almacenamiento en SHELVING 3'], ['gd.recorrido', 'Recorrido de picking: cómo se mueve cada picker en CD1, CD2 y SHELVING 3 (Active)'], ['gd.osr', 'Abastecimiento OSR'], ['gd.participacion', 'Participación por CD']]],
  ['Continuidad', [
    ['co.panel', 'Panel'], ['co.turno', 'Mi turno'], ['co.calendario', 'Calendario'], ['co.asignar', 'Asignar y gestionar tareas'],
    ['co.equipo', 'Equipo'], ['co.dotacion', 'Dotación'], ['co.indicadores', 'Indicadores'],
    ['co.reportar', 'Reportar el turno: asistencia, avance, cierre de actividades y entrega de turno (empresas externas)'],
    ['co.monitorear', 'Monitorear y validar lo que reportan los turnos (supervisores Paris)'],
    ['co.plan', 'Plan de trabajo: ver la carta Gantt y actualizar el avance de las actividades propias'],
    ['co.plan.editar', 'Plan de trabajo: crear y editar planes, ejes, actividades y registrar el seguimiento semanal']]],
  ['Gestión de inventario', [
    ['co.inventario', 'Inventario CD (ver)'],
    ['co.inventario.cargar', 'Inventario CD: cargar programación de CE y resultado de la toma'], ['co.inventario.asignar', 'Inventario CD: asignar jefe de turno de la empresa y supervisor'],
    ['co.inventario.calendario', 'Inventario CD: ver programación y avance'], ['co.inventario.resultados', 'Inventario CD: ver resultados ERI / ERU y diferencias'],
    ['co.inventario.planificar', 'Calendario de planificación: asignar pasillos, reprogramar y quitar ubicaciones'],
    ['co.inventario.dashboard', 'Dashboard de inventario: ERI / ERU, resultado neto y absoluto, top de SKU y ABC / XYZ'],
    ['co.inventario.validacion', 'Validación de la toma: primera, segunda y tercera pasada'],
    ['co.inventario.comparacion', 'Toma CE vs operación: comparar la toma oficial de Control de Existencia con la de la operación'],
    ['co.inventario.movimientos', 'Movimientos de SKU (menú Sloting): cambios de ubicación entre las fotos diarias de stock']]],
  ['Auditoría', [['au.reclamos', 'Reclamos de clientes (ver): faltantes y despachos equivocados cruzados con stock y picking por CD'], ['au.reclamos.cargar', 'Reclamos de clientes: cargar el archivo de reclamos']]],
  ['Datos', [['da.cargas', 'Cargas de extracciones'], ['da.configuracion', 'Metas, calendario y causas']]],
  ['Administración', [['ad.usuarios', 'Usuarios y roles'], ['ad.actualizaciones', 'Actualizaciones automáticas: encender, apagar y cambiar cada cuántos minutos se lee cada base'], ['ad.robots', 'Robots: ejecutar, detener y programar los robots de descarga (Active)'], ['gd.config', 'Configuración (CD, operarios, ubicaciones reservadas y parámetros de Gestión diaria)']]]
].map(([grupo, items]) => ({ grupo, items: items.map(([clave, nombre]) => ({ clave, nombre })) }));

export const CLAVES = new Set(PERMISOS.flatMap(g => g.items.map(i => i.clave)));
const de = pref => [...CLAVES].filter(c => c.startsWith(pref));

// Roles iniciales (editables en Administración, salvo Admin, que siempre tiene todo)
export const ROLES_BASE = [
  ['Admin', 'Administra usuarios y roles. Tiene acceso a todo.', [...CLAVES], true],
  ['Jefe de Operaciones', 'Opera y configura el CD: todas las vistas, sin administrar usuarios.', [...CLAVES].filter(c => c !== 'ad.usuarios'), false],
  ['Supervisor', 'Supervisor Paris: monitorea y valida lo que reportan los turnos; control, cierre, inventario y cargas de extracciones.',
    [...de('op.'), 'gd.turno', 'gd.cierre', 'co.panel', 'co.turno', 'co.calendario', 'co.monitorear', ...de('co.inventario'), 'da.cargas'].filter(c => c !== 'op.cierre.reabrir'), false],
  // Empresas externas: informan el avance de su turno. Lo que ven y registran se limita a su empresa, turno y CD (lib/alcance.js),
  // según la persona del Equipo vinculada al usuario.
  ['Jefe de Operaciones Externo', 'Empresa externa: reporta y sigue todos los turnos que opera su empresa.',
    ['op.resumen', 'op.control', 'op.cierre', 'op.almacenamiento', 'op.avanceAlm', 'gd.turno', 'gd.cierre', 'co.panel', 'co.turno', 'co.calendario', 'co.indicadores', 'co.reportar'], false],
  ['Jefe de Turno Externo', 'Empresa externa: reporta su turno (asistencia, avance, actividades) y entrega el turno.',
    ['op.resumen', 'op.control', 'op.cierre', 'op.almacenamiento', 'op.avanceAlm', 'gd.turno', 'co.panel', 'co.turno', 'co.calendario', 'co.reportar'], false],
  ['Supervisor Externo', 'Empresa externa: reporta las actividades de su CD y turno.',
    ['op.control', 'op.almacenamiento', 'op.avanceAlm', 'gd.turno', 'co.turno', 'co.calendario', 'co.reportar'], false],
  ['Gerente', 'Consulta resultados e indicadores, sin cargar ni modificar la operación.',
    ['ge.dashboard', ...de('op.'), 'gd.cierre', 'gd.slow', 'gd.abc', 'gd.optimizacion', 'gd.osr', 'gd.participacion', 'co.panel', 'co.calendario', 'co.indicadores', 'ad.actualizaciones'].filter(c => !['op.cierre.registrar', 'op.cierre.reabrir'].includes(c)), false]
];

// Reglas para las operaciones que modifican datos: [método, ruta, permisos (basta uno)].
// Las lecturas (GET) solo exigen sesión. Una modificación sin regla se rechaza.
const R = (metodo, ruta, ...permisos) => [metodo, new RegExp(`^/api${ruta}$`), permisos];
export const REGLAS = [
  // Actualizaciones automáticas (Administración): encender, apagar e intervalo; leer ahora también con Cargas de extracciones
  R('(POST|PUT|DELETE)', '/robots/.*', 'ad.robots'),                                          // Robots: ejecutar, detener y horario
  R('POST', '/actualizaciones/todas', 'ad.actualizaciones', 'da.cargas'),           // botón «Actualizar»: leer todas las bases
  R('POST', '/actualizaciones/[^/]+/actualizar', 'ad.actualizaciones', 'da.cargas'),
  R('POST', '/actualizaciones/[^/]+', 'ad.actualizaciones'),
  R('POST', '/gestion/participacion/venta/sql', 'ad.actualizaciones'),
  R('POST', '/continuidad/inventario/sql', 'ad.actualizaciones'),
  R('POST', '/merma/config', 'ad.actualizaciones'),
  // Operación
  R('PUT', '/cierres/[^/]+/[^/]+/(causas|jefe)', 'op.cierre.registrar'),
  R('POST', '/cierres/[^/]+/[^/]+/cerrar', 'op.cierre.registrar'),
  R('POST', '/cierres/[^/]+/[^/]+/reabrir', 'op.cierre.reabrir'),
  R('POST', '/cargas/olas', 'da.cargas', 'op.olas'),
  R('POST', '/cargas/agenda', 'da.cargas', 'op.agendamiento'),
  R('POST', '/cargas/[^/]+', 'da.cargas'),
  R('DELETE', '/cargas/[^/]+', 'da.cargas'),
  R('POST', '/olas/(pivot|detalle|consumo)', 'op.olas'),
  R('POST', '/olas/sql', 'ad.actualizaciones'),
  R('POST', '/olas/sql/actualizar', 'da.cargas', 'op.olas'),
  R('POST', '/pedidos/sql', 'ad.actualizaciones'),                              // Flujo de pedidos desde SQL: encender/apagar
  R('POST', '/pedidos/sql/actualizar', 'da.cargas', 'op.pedidos'),     // Flujo de pedidos desde SQL: leer ahora
  R('POST', '/pendiente/sql', 'ad.actualizaciones'),                            // Por almacenar desde SQL: encender/apagar
  R('POST', '/pendiente/sql/actualizar', 'da.cargas', 'op.almacenamiento'), // Por almacenar desde SQL: leer ahora
  R('POST', '/traspasos/sql', 'ad.actualizaciones'),                            // Traspasos desde SQL: encender/apagar
  R('POST', '/traspasos/sql/actualizar', 'da.cargas', 'op.traspasos'), // Traspasos desde SQL: leer ahora
  R('POST', '/almacenado/sql', 'ad.actualizaciones'),                           // Almacenado desde SQL: encender/apagar
  R('POST', '/almacenado/sql/actualizar', 'da.cargas', 'op.recepcion'), // Almacenado desde SQL: leer ahora
  R('POST', '/merma/(cargar|config|actualizar)', 'da.cargas'),   // base de merma (Datos)   // Simulador de olas desde SQL Server          // consultas con filtros en el cuerpo
  // Datos: metas, calendario, causas y parámetros
  R('(PUT|POST|PATCH)', '/config/.*', 'da.configuracion'),
  R('PUT', '/almacenamiento/metas', 'da.configuracion'),                         // Avance por hora: meta por CD y turno
  // Continuidad
  R('(POST|DELETE)', '/continuidad/personas(/[^/]+)?', 'co.equipo'),
  R('POST', '/continuidad/tareas(/grupo)?', 'co.asignar'),
  R('PATCH', '/continuidad/tareas/[^/]+', 'co.asignar', 'co.turno', 'co.panel', 'co.reportar'),
  R('DELETE', '/continuidad/tareas/[^/]+', 'co.asignar'),
  R('POST', '/continuidad/handovers', 'co.turno', 'co.reportar'),
  R('POST', '/continuidad/handovers/[^/]+/confirmar', 'co.turno', 'co.panel', 'co.reportar'),
  R('PUT', '/continuidad/dotacion', 'co.dotacion'),
  R('PUT', '/continuidad/asistencia', 'co.turno', 'co.dotacion', 'co.reportar'),
  R('POST', '/continuidad/reporte/corte', 'co.reportar'),               // avance por corte (empresa externa)
  R('PUT', '/continuidad/reporte/asistencia', 'co.reportar'),           // asistencia de la empresa en el turno
  R('POST', '/continuidad/monitoreo/revisar', 'co.monitorear'),         // Paris valida u observa un corte
  R('POST', '/continuidad/tareas/[^/]+/revisar', 'co.monitorear'),      // Paris valida u observa una actividad
  // Plan de trabajo: el responsable actualiza el avance de lo suyo (el servidor lo comprueba) y cierra compromisos; el resto es de quien edita
  R('POST', '/continuidad/planes/actividades/[^/]+/avance', 'co.plan', 'co.plan.editar'),
  R('PATCH', '/continuidad/planes/compromisos/[^/]+', 'co.plan', 'co.plan.editar'),
  R('(POST|PUT|DELETE)', '/continuidad/planes(/.*)?', 'co.plan.editar'),
  R('(POST|PUT|DELETE)', '/continuidad/contingencia(/.*)?', 'co.plan.editar'),   // matriz de polivalencia, fichas y simulacros
  R('POST', '/continuidad/inventario/importar', 'co.inventario.cargar'),
  R('POST', '/continuidad/inventario/sql(/actualizar)?', 'co.inventario.cargar'),   // resultado de la toma desde SQL
  R('PUT', '/continuidad/inventario/asignacion', 'co.inventario.asignar'),
  R('POST', '/continuidad/inventario/(reprogramar|quitar|restaurar|asignar-pasillos|repartir-turnos|turno-pasillo|calendario/pdf|calendario/pdf/aplicar|calendario/pdf/deshacer)', 'co.inventario.planificar'),
  // Auditoría
  R('POST', '/auditoria/reclamos/cargar', 'au.reclamos.cargar'),
  R('POST', '/auditoria/actividad/(cargar|carpeta|auto|resumen)', 'au.reclamos.cargar'),
  R('POST', '/auditoria/alertas/actualizar', 'au.reclamos.cargar'),
  R('POST', '/auditoria/cobros/cargar', 'au.reclamos.cargar'),
  R('POST', '/auditoria/usuarios-empresa/cargar', 'au.reclamos.cargar', 'da.cargas'),
  // Gestión diaria
  R('POST', '/gestion/cargas/inicio', 'gd.asignacion.base', 'da.cargas'),
  R('POST', '/gestion/asignaciones', 'gd.asignacion.generar'),
  R('POST', '/gestion/cargas/cierre', 'gd.conciliacion', 'da.cargas'),
  R('POST', '/gestion/avances/importar', 'gd.conciliacion'),
  R('PATCH', '/gestion/tareas/[^/]+', 'gd.tareas', 'gd.turno'),
  R('(POST|DELETE)', '/gestion/slow/.*', 'gd.slow'),
  R('POST', '/gestion/traspaso/(cargar|borrar)', 'gd.slow', 'da.cargas'),
  R('POST', '/gestion/traspaso/.*', 'gd.slow'),
  R('(POST|DELETE)', '/gestion/abcxyz(/.*)?', 'gd.abc'),
  R('POST', '/gestion/participacion/.*', 'gd.participacion'),
  R('(POST|PUT)', '/gestion/log-osr/.*', 'gd.osr'),
  // la ocupación y el recall de totes también se ven en Sloting → Ingreso OSR «Y» (permiso de Participación por CD)
  R('POST', '/gestion/optimizacion/osr/recall', 'gd.osr', 'gd.participacion'),
  R('POST', '/gestion/optimizacion/(osr|abastecimiento|eventos)/.*', 'gd.osr'),
  R('POST', '/gestion/osr/vacios/(cargar|borrar)', 'gd.osr', 'da.cargas'),
  R('POST', '/gestion/optimizacion/.*', 'gd.optimizacion'),
  R('POST', '/gestion/layout/.*', 'gd.layout'),
  R('(POST|PUT|DELETE)', '/gestion/config/.*', 'gd.config')
];

export function permisoRequerido(metodo, ruta) {
  for (const [m, re, permisos] of REGLAS) if (new RegExp(`^(${m})$`).test(metodo) && re.test(ruta)) return permisos;
  return null;
}
