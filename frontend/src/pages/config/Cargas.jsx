// Carga de todos los archivos del sistema, agrupados por módulo: extracciones del WMS (Operación), archivos de Gestión diaria
// (stock, avance del turno, historia de ventas, ubicaciones reservadas, Pro_Evt, picking por CD, listado slow moving) y el
// calendario de inventario (Continuidad) y el acta de cobro (Auditoría). Cada carga tiene su modelo descargable con las columnas que lee el sistema.
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { useApp, useCarga } from '../../lib/contexto.jsx';
import { api, API_URL } from '../../lib/api.js';
import { Card, Cargando, PageHead, SubirArchivo } from '../../components/ui.jsx';
import PedidosSql from '../../components/PedidosSql.jsx';
import { N, fechaHora, ymd, dmy } from '../../lib/fmt.js';

const modelo = (tipo) => `${API_URL}/cargas/modelo/${tipo}`;
const LinkModelo = ({ tipo, texto = 'Descargar modelo' }) => <a href={modelo(tipo)}>{texto}</a>;

const TIPOS = [
  ['pedidos', 'Flujo de pedidos', 'La misma extracción que hoy alimenta la tabla dinámica (Flujo de pedido.xlsx). Se detecta sola la fila de encabezados. Cada carga se compara con la anterior para calcular las unidades que salieron de cada etapa: cuanto más seguido se cargue, más preciso es el control por hora.'],
  ['almacenado', 'Almacenados', 'La extracción de almacenados del WMS (ALM_USER): una fila por LPN ubicado con QUANTITY, F_MOD, TURNO, ITEM_ID, TARGET_LOCATION_ID, USUARIO, CD, OPERACION… Se reemplazan los días que trae el archivo y se analiza en Operación, Almacenado.', true],
  ['recepcion', 'Recepción: citas', 'Citas del día con sus horas de llegada, descarga y unidades. Volver a cargar el mismo día actualiza las citas.'],
  ['almacenamiento', 'Por almacenar y almacenados', 'Se reconoce solo cuál archivo es. Pendiente por almacenar: la foto del WMS con una fila por iLPN (ILPN_ID, QTY, ZONA, ORIGEN, FECHA_CREAC, CD…); cada carga reemplaza la anterior. Almacenados (ALM_USER): una fila por LPN ubicado (QUANTITY, F_MOD, TURNO, USUARIO, CD, OPERACION…); se reemplazan los días que trae. Lo pendiente se analiza en Operación, Por almacenar y los almacenados en Operación, Almacenado.'],
  ['pendiente', 'Pendiente por almacenar', '', true],
  ['agenda', 'Agendamiento de recepción', 'El archivo de agendamiento (Fecha Cita, Lote, Nombre Proveedor, Rut Proveedor, OC, Departamento, Dpto, Cod Local Destino, SKU, Unidades, Monto, Tipo de Flujo, Tipo de Lote, Origen, LOCAL y LOTE CORREGIDO). Cada carga queda como una versión nueva para comparar la variación de la agenda; se analiza en Operación, Agendamiento.'],
  ['olas', 'Simulador de olas', 'El reporte del simulador de olas (ESTADO, OD, SKU, QTY, FECHA_SALIDA, TIPO_PICKING…). Cada carga reemplaza a la anterior y se analiza en Operación, Simulador de olas.']
];

const detalle = c => c.tipo === 'pedidos'
  ? `${N(c.resumen.unidades)} un. en flujo${c.resumen.primera ? ', primera carga (sin comparación)' : `, ${N(c.resumen.unidadesMovidas)} un. avanzaron de etapa`}`
  : c.tipo === 'pendiente' ? `${N(c.resumen.unidades)} un. pendientes en ${N(c.resumen.ilpns)} iLPN, ${N(c.resumen.skus)} SKU`
  : c.tipo === 'almacenado' ? `${N(c.resumen.unidades)} un. en ${N(c.resumen.lpns)} LPN, ${c.resumen.dias} días (${dmy(c.resumen.desde)} al ${dmy(c.resumen.hasta)})`
  : c.tipo === 'agenda' ? `${N(c.resumen.lotes)} lotes, ${N(c.resumen.unidades)} un., citas del ${dmy(c.resumen.desde)} al ${dmy(c.resumen.hasta)}`
  : c.tipo === 'recepcion' ? `${c.resumen.citas} citas` : c.tipo === 'olas' ? `${N(c.resumen.unidades)} un., ${N(c.resumen.ods)} OD` : `${c.resumen.zonas || 0} zonas, ${c.resumen.lpns || 0} LPN, ${c.resumen.reposiciones || 0} reposiciones`;

// Archivos de Gestión diaria, Continuidad y Auditoría: [id, título, ayuda, URL de carga, permisos, modelo, vista del módulo, resultado]
const ARCHIVOS = {
  gestion: [
    ['avances', 'Avance del turno (Conciliación)', 'El archivo del turno que se descarga en Tareas o Mi turno, con ESTADO, Unid. reales y Observación completados. Actualiza las tareas sin digitar.',
      '/gestion/avances/importar', ['gd.conciliacion'], 'avances', ['/gestion/conciliacion', 'Conciliación'],
      r => `${N(r.actualizadas)} tareas actualizadas${r.errores?.length ? ` · ${r.errores.length} con error: ${r.errores.slice(0, 3).join('; ')}` : ''}.`],
    ['historia', 'Historia de ventas (ABC / XYZ)', 'Venta mensual por SKU (y CD, opcional) para la clasificación XYZ por historia. Un mes ya cargado para el mismo CD y SKU se reemplaza.',
      '/gestion/abcxyz/historia', ['gd.abc'], 'historia', ['/gestion/abc', 'ABC / XYZ'],
      r => `${N(r.filas)} filas, ${N(r.skus)} SKU, ${r.meses.length} meses (${r.meses[0]} a ${r.meses[r.meses.length - 1]}), formato ${r.formato}.`],
    ['reservadas', 'Ubicaciones reservadas (Blq_Stk_unit)', 'Ubicaciones reservadas para stock unitario: columna A la ubicación, B el grupo y C el máximo. Cada carga reemplaza la lista anterior.',
      '/gestion/config/reservadas', ['gd.config'], 'reservadas', ['/gestion/config', 'Configuración'],
      r => `${N(r.cargadas)} ubicaciones reservadas.`],
    ['proevt', 'Proyección del evento (Pro_Evt)', 'Departamento, Desc Dpto y Unidades proyectadas (opcional % OSR por depto). Es la base del reabasto OSR del evento.',
      '/gestion/optimizacion/abastecimiento/proyeccion', ['gd.osr'], 'proevt', ['/gestion/osr', 'Abastecimiento OSR'],
      r => r.anterior ? `${r.evento}: ${N(r.deptos)} deptos, ${N(r.unidades)} unidades (hoja ${r.hoja}), guardada como versión anterior. La proyección activa sigue siendo ${r.activa}: compáralas al final de Reabasto por proyección.` : `${r.evento}: ${N(r.deptos)} deptos, ${N(r.unidades)} unidades proyectadas (hoja ${r.hoja}).${r.hojas?.length > 1 ? ` El libro trae ${r.hojas.length} hojas de proyección: queda activa la de fecha más reciente y todas quedan como versiones para comparar en Abastecimiento OSR.` : ''}`, 'evento'],
    ['osrcap', 'Capacidad del OSR (rack lines)', 'Una fila por rack line con Rack line, Positions, Locked, Occupied, Load unit stacked y Free/available. La rack line 6 (seguridad de la máquina) no cuenta en la capacidad. Cada carga reemplaza la anterior.',
      '/gestion/optimizacion/osr/capacidad/cargar', ['gd.osr'], 'osrcap', ['/gestion/osr', 'Abastecimiento OSR'],
      r => `${N(r.lineas)} rack lines (${N(r.cuentan)} cuentan en la capacidad): ${N(r.positions)} posiciones, ${N(r.occupied)} ocupadas (${N(r.positions ? Math.round(r.occupied / r.positions * 100) : 0)}%).`],
    ['osrtotes', 'Distribución de totes OSR', 'Una fila por SKU con Article number, Article name, Stock, Stock locations y los compartimentos que ocupa en FULL, HALF y QUARTER. Cada carga reemplaza la anterior.',
      '/gestion/optimizacion/osr/totes/distribucion', ['gd.osr'], 'osrtotes', ['/gestion/osr', 'Abastecimiento OSR'],
      r => `${N(r.skus)} SKU, ${N(r.stock)} u., ${N(r.ubicaciones)} compartimentos (${N(r.full)} full, ${N(r.half)} half, ${N(r.quarter)} quarter) = ${N(Math.ceil(r.totes))} totes${r.noCuadra ? ` · ${N(r.noCuadra)} SKU con Stock locations distinto de FULL + HALF + QUARTER` : ''}.`],
    ['osrslots', 'Stock del OSR por compartimento (KiSoft)', 'Extracción de KiSoft con una fila por compartimento: PRODUCT_CODE, LOAD_UNIT, SLOT_INT, STOCK_LOCATION_TYPE (111 Full, 121 Half, 141 Quarter), QUANTITY_TOTAL_INT y CAPACITY_111 / 121 / 141. Es una foto por día con la fecha que elijas abajo: volver a cargar la misma fecha la reemplaza y las de otros días se guardan para la evolución.',
      '/gestion/optimizacion/osr/recall/cargar', ['gd.osr'], 'osrslots', ['/gestion/osr', 'Abastecimiento OSR'],
      r => `Foto del ${dmy(r.fecha)}: ${N(r.compartimentos)} compartimentos en ${N(r.totes)} totes (${r.porTipo.map(p => `${N(p.totes)} ${p.nom}`).join(', ')}), ${N(r.skus)} SKU, ${N(r.unidades)} u. Recall: ${N(r.recall.totesLlamar)} totes a llamar liberan ${N(Math.round(r.recall.ahorro))} totes.${r.otrosTipos ? ` ${N(r.otrosTipos)} compartimentos con un tipo distinto de 111 / 121 / 141.` : ''}${r.fechaArchivo && r.fechaArchivo !== r.fecha ? ` Ojo: la fecha dentro del archivo (FILE_DATE) es el ${dmy(r.fechaArchivo)}; se guardó con la fecha elegida.` : ''}${r.reemplazo ? ` Reemplazó la foto que había del ${dmy(r.fecha)} (${r.reemplazo}).` : ''}`, 'fecha'],
    ['osrvacios', 'Totes vacíos del OSR (KiSoft)', 'Una fila por tote vacío con Load unit number, Stock location type, Size, Owner, Container flow type, Preferred zone, Zone, Load carriers e IS_TRAY_EMPTY. Es una foto por día con la fecha que elijas abajo: volver a cargar la misma fecha la reemplaza y las de otros días se guardan para ver la evolución en Sloting, Evolución OSR.',
      '/gestion/osr/vacios/cargar', ['gd.osr'], 'osrvacios', ['/gestion/osr-historia', 'Evolución OSR'],
      r => `Foto del ${dmy(r.fecha)}: ${N(r.vacios)} totes vacíos${r.porTipo?.length ? ` (${r.porTipo.slice(0, 4).map(p => `${N(p.n)} ${p.tipo}`).join(', ')})` : ''}.${r.noVacios ? ` ${N(r.noVacios)} filas con IS_TRAY_EMPTY en falso no cuentan como vacíos.` : ''}${r.sinMarca ? ` ${N(r.sinMarca)} filas con IS_TRAY_EMPTY sin valor reconocible se contaron como vacíos.` : ''}${r.repetidas ? ` ${N(r.repetidas)} Load unit repetidos se tomaron una vez.` : ''}${r.reemplazo ? ` Reemplazó la foto que había del ${dmy(r.fecha)} (${r.reemplazo}).` : ''}`, 'fecha'],
    ['venta', 'Picking por CD (Participación por CD)', 'Archivo de picking con SKU, QTY_PICKING, CD_PICKING, TIPO_PICKING, FECHA_PICKING, FECHA_SALIDA y SOLICITUD (en una hoja o como origen de una tabla dinámica). Las unidades son solo QTY_PICKING. La venta se cuenta por FECHA_SALIDA; también se guarda FECHA_PICKING para consultarla en Participación por CD. Se reemplazan los días de salida que trae.',
      '/gestion/participacion/venta', ['gd.participacion'], 'venta', ['/gestion/participacion', 'Participación por CD'],
      r => `${N(r.filas)} líneas · ${r.dias} días${r.desde ? ` (${dmy(r.desde)} al ${dmy(r.hasta)})` : ''} · ${N(r.pedidos)} pedidos, ${N(r.pedidosMixtos)} mixtos · ${N(r.anuladas)} líneas CANCELLED excluidas.`],
    ['ubicaciones', 'Maestro de ubicaciones (Layout)', 'Todas las ubicaciones de todos los CD con UBICACION, SETEO, POSN, PASILLO, ZONA, LVL, LOCATION_ID, BAHIA, ESTADO, QTY, CD, VALIDADA, USUARIO, FECHA_VALIDACION y OPERACION. Es el espacio de las simulaciones de Layout: PASILLO, BAHIA, LVL y POSN arman la vista 3D, OPERACION es el piso y en el Layout se eligen los ESTADO utilizables. Las unidades salen de la Base de stock (QTY no se usa). Cada carga reemplaza la anterior.',
      '/gestion/layout/maestro', ['gd.layout'], 'ubicaciones', ['/gestion/layout', 'Layout'],
      r => `${N(r.filas)} ubicaciones en ${N(r.cds.length)} CD (${r.cds.slice(0, 6).map((c) => `${c.cd} ${N(c.ubicaciones)}`).join(' · ')}${r.cds.length > 6 ? '…' : ''}).${r.repetidas ? ` ${N(r.repetidas)} filas repetidas (mismo CD y ubicación) se tomaron una vez.` : ''}${r.sinDatos ? ` ${N(r.sinDatos)} filas sin UBICACION o CD se omitieron.` : ''}`],
    ['slow', 'Listado a validar (Slow moving)', 'Listado de SKU y QTY para cruzar con la Base vigente: stock y ubicaciones por CD y diferencia contra el listado. Cada carga reemplaza el listado anterior.',
      '/gestion/slow/validar', ['gd.slow'], 'slow', ['/gestion/slow', 'Slow moving'],
      r => `${N(r.skus)} SKU, ${N(r.unidades)} unidades.`],
    ['traspaso', 'Base de traspasos (Sim_Traspaso)', 'Base_Traspasos.xlsx tal como viene: se lee la hoja BASE (o la primera si no existe). Columna K = SKU (Item), N = Tienda y O = Tda (el origen, se elige en el filtro) y V = cantidad solicitada (Disp CD100). Se cruza con la Base de stock vigente en Sloting, Sim_Traspaso. Cada carga reemplaza la anterior.',
      '/gestion/traspaso/cargar', ['gd.slow', 'da.cargas'], null, ['/gestion/traspaso', 'Sim_Traspaso'],
      r => `Hoja ${r.hoja}: ${N(r.filas)} líneas, ${N(r.skus)} SKU, ${N(r.solicitado)} u. solicitadas (columna V «${r.nomSolicitado}») en ${N(r.tiendas)} orígenes (Tienda · Tda).`],
  ],
  continuidad: [
    ['inventario', 'Inventario: programación de CE, resultado de la toma y toma de CE', 'Se reconoce solo cuál archivo es. Programación de Control de Existencia (Loc, Ubicación, Zona, Pasillo, Fecha programada, Re-Programación…): se reemplaza todo el rango de fechas programadas que cubre el archivo (del primer al último día), sin perder las asignaciones. Una Re-Programación más de un mes antes de la fecha programada es la toma anterior y no cambia la fecha. Resultado de la toma (UBICACION, CD, SKU, CONTADO, SISTEMA, FECHA…): se reemplazan los días que trae. Toma oficial de CE (Fecha, Ubicación, SKU, Teorico, Fisico, Costo…): se reemplazan los días que trae y se compara en Toma CE vs operación.',
      '/continuidad/inventario/importar', ['co.inventario.cargar'], [['inventario', 'Modelo programación CE'], ['inventario_resultado', 'Modelo resultado de la toma'], ['inventario_ce', 'Modelo toma de CE']], ['/inventario', 'Inventario CD'],
      r => (r.tipo === 'toma_ce'
        ? `Toma de CE: ${N(r.filas)} líneas en ${N(r.ubicaciones)} ubicaciones, del ${dmy(r.desde)} al ${dmy(r.hasta)} (diferencia neta ${N(r.dif)} u.)${r.reemplazadas ? `. Se reemplazaron ${N(r.reemplazadas)} líneas de esos días` : ''}${r.sinFecha ? `. ${N(r.sinFecha)} filas sin fecha se omitieron` : ''}. Compárala en Gestión de inventario, Toma CE vs operación.`
        : r.tipo === 'programa'
        ? `Programación: ${N(r.filas)} ubicaciones, fechas CE del ${dmy(r.desde)} al ${dmy(r.hasta)} (operación del ${dmy(r.opDesde)} al ${dmy(r.opHasta)})${r.reprogramadas ? `, ${N(r.reprogramadas)} re-programadas` : ''}${r.reprogAntigua ? `. ${N(r.reprogAntigua)} con Re-Programación de un ciclo anterior quedaron en su fecha programada` : ''}${r.reemplazadas ? `. Se reemplazaron ${N(r.reemplazadas)} ubicaciones que había${r.todo ? ' (toda la programación anterior)' : ' en ese rango'}` : ''}${r.sinFecha ? `. ${N(r.sinFecha)} filas sin fecha programada se omitieron` : ''}.`
        : `Resultado de la toma: ${N(r.filas)} líneas en ${N(r.ubicaciones)} ubicaciones, del ${dmy(r.desde)} al ${dmy(r.hasta)}.`)],
  ],
  auditoria: [
    ['actas', 'Base de actas de cobro (Base_Acta_Cobro)', 'El Excel de actas de cobro a las agencias externas, tal como lo usas (hoja BASE ACTA, con NUM_ACTA, FECHA_ACTA, SKU y una columna VERDADERO / FALSO por empresa). Cada carga reemplaza la base completa, así que sube siempre el archivo acumulado. Se analiza en Auditoría, pestañas Cobros y Vista 360. Puede tardar hasta 1 minuto.',
      '/auditoria/cobros/cargar', ['au.reclamos.cargar'], null, ['/auditoria', 'Auditoría (pestaña Cobros)'],
      r => `${N(r.filas)} registros, ${N(r.sinEmpresa)} sin empresa.`],
    ['usuarios', 'Usuarios y empresa (DB_User_EMP)', 'Una fila por usuario con las columnas usuario, nombre y empresa. Súbelo cuando haya cambios de usuarios: agrega los nuevos y actualiza el nombre y la empresa de los que ya estaban. Los que no vienen en el archivo se conservan.',
      '/auditoria/usuarios-empresa/cargar', ['au.reclamos.cargar', 'da.cargas'], null, null,
      r => `${N(r.filas)} usuarios leídos: ${N(r.nuevos)} nuevos, ${N(r.cambiados)} con cambios. Quedan ${N(r.total)} en total.`],
  ],
};

/** Tarjeta de carga de un archivo con su modelo, el resultado de la última carga y el acceso a la vista que lo usa. */
function CargaArchivo({ id, titulo, ayuda, url, modeloTipo, ir, mensaje, campo }) {
  const [subiendo, setSubiendo] = useState(false);
  const [res, setRes] = useState(null);
  const [valor, setValor] = useState(() => (campo === 'fecha' ? ymd(new Date()) : ''));
  const [anterior, setAnterior] = useState(false);
  const subir = async f => {
    setSubiendo(true); setRes(null);
    const fd = new FormData(); fd.append('archivo', f);
    if (campo && valor) fd.append(campo, valor);
    if (campo === 'evento' && anterior) fd.append('anterior', '1');
    if (id === 'inventario' && anterior) fd.append('reemplazar', 'todo');
    try { const r = await api.post(url, fd); setRes({ ok: true, t: `${f.name}: ${mensaje(r)}` }); } catch (e) { setRes({ ok: false, t: e.message }); }
    setSubiendo(false);
  };
  return (
    <section id={`carga-${id}`} className="card s6">
      <h3>{titulo}</h3><p className="hint">{ayuda}</p>
      {campo === 'fecha' && <label className="field" style={{ width: 'auto', marginBottom: 8 }}><span>Fecha de la foto</span>
        <input type="date" value={valor} onChange={e => setValor(e.target.value || ymd(new Date()))} /></label>}
      {campo === 'evento' && <label className="field" style={{ width: 'auto', marginBottom: 8 }}><span>Nombre del evento (opcional)</span>
        <input type="text" value={valor} placeholder="Se toma del nombre del archivo" onChange={e => setValor(e.target.value)} /></label>}
      {campo === 'evento' && <label className="hint" style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 8 }}>
        <input type="checkbox" checked={anterior} onChange={e => setAnterior(e.target.checked)} />
        Es una versión anterior: solo se guarda para comparar y no reemplaza la proyección activa</label>}
      {id === 'inventario' && <label className="hint" style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 8 }}>
        <input type="checkbox" checked={anterior} onChange={e => setAnterior(e.target.checked)} />
        Programación definitiva: reemplaza toda la programación de CE cargada, no solo las fechas del archivo (las asignaciones y los resultados se conservan)</label>}
      <SubirArchivo onFile={subir} disabled={subiendo} texto={subiendo ? 'Procesando…' : 'Elegir archivo'} />
      <p className="hint" style={{ marginTop: 8 }}>{!modeloTipo ? null : Array.isArray(modeloTipo) ? modeloTipo.map(([t, l]) => <span key={t}><LinkModelo tipo={t} texto={l} /> · </span>) : <><LinkModelo tipo={modeloTipo} /> · </>}{ir && <Link to={ir[0]}>Ir a {ir[1]}</Link>}</p>
      {res && <p className={`msg ${res.ok ? '' : 'err'}`} role="status">{res.t}</p>}
      {id === 'venta' && <PedidosSql tipo="venta" />}
      {id === 'inventario' && <PedidosSql tipo="inventario" />}
    </section>
  );
}

// Archivos de stock de Gestión Diaria: Base del inicio de la jornada o foto al cierre de un turno (concilia las tareas)
function StockGestion({ onCargado }) {
  const { puede: p } = useApp();
  const [sp] = useSearchParams();
  const [fecha, setFecha] = useState(() => /^\d{4}-\d{2}-\d{2}$/.test(sp.get('fecha') || '') ? sp.get('fecha') : ymd(new Date()));
  const [tipo, setTipo] = useState('inicio');
  const [subiendo, setSubiendo] = useState(false);
  const [res, setRes] = useState(null);
  const puedeInicio = p('da.cargas', 'gd.asignacion.base'), puedeCierre = p('da.cargas', 'gd.conciliacion');
  const tipoOk = tipo === 'inicio' ? puedeInicio : puedeCierre;
  const subir = async f => {
    setSubiendo(true); setRes(null);
    const fd = new FormData(); fd.append('archivo', f);
    try {
      if (tipo === 'inicio') {
        const r = await api.post(`/gestion/cargas/inicio?fecha=${fecha}`, fd);
        setRes({ ok: true, t: `${f.name}: ${N(r.carga.filas)} filas para la jornada del ${dmy(fecha)}.${r.cdsNuevos.length ? ` CD nuevos: ${r.cdsNuevos.join(', ')} (revisa su configuración).` : ''}${r.avisos.length ? ' ' + r.avisos.join(' ') : ''} Ahora genera la asignación.` });
      } else {
        fd.append('turno', tipo);
        const r = await api.post(`/gestion/cargas/cierre?fecha=${fecha}`, fd);
        setRes({ ok: true, t: `${f.name}: cierre T${tipo} del ${dmy(fecha)}. ${N(r.revisadas)} tareas revisadas: ${N(r.ejecutadas)} ejecutadas, ${N(r.parciales)} parciales, ${N(r.sinCambio)} sin cambio.` });
      }
      onCargado();
    } catch (e) { setRes({ ok: false, t: e.message }); }
    setSubiendo(false);
  };
  if (!puedeInicio && !puedeCierre) return null;
  return (
    <section id="carga-stock" className="card s12">
      <h3>Base de stock</h3>
      <p className="hint">El mismo archivo de stock que hoy se pega en la hoja Base del libro de consolidación (.xlsx, .xlsm o .csv). La Base del inicio genera el plan y las tareas del día; la foto al cierre de cada turno mide el avance sin digitar nada. La Base vigente también la usan Slow moving, ABC / XYZ, Optimización y Abastecimiento OSR.</p>
      <div className="row" style={{ marginBottom: 10 }}>
        <label className="field" style={{ width: 'auto' }}><span>Jornada</span><input type="date" value={fecha} onChange={e => setFecha(e.target.value || ymd(new Date()))} /></label>
        <label className="field" style={{ width: 'auto' }}><span>Archivo</span>
          <select value={tipo} onChange={e => setTipo(e.target.value)}>
            {puedeInicio && <option value="inicio">Base del inicio de la jornada</option>}
            {puedeCierre && [1, 2, 3].map(t => <option key={t} value={t}>Stock al cierre del turno T{t}</option>)}
          </select></label>
      </div>
      <SubirArchivo accept=".xlsx,.xlsm,.xls,.csv" onFile={subir} disabled={subiendo || !tipoOk} texto={subiendo ? 'Procesando…' : 'Elegir archivo'} />
      {res && <p className={`msg ${res.ok ? '' : 'err'}`} role="status">{res.t}</p>}
      <p className="hint" style={{ marginTop: 8 }}>
        <LinkModelo tipo="stock" texto="Descargar modelo de la Base" /> · <Link to={`/gestion?fecha=${fecha}`}>Ir a la asignación del día</Link>
      </p>
    </section>
  );
}

function HistorialStock({ h }) {
  return (
    <Card title="Archivos de stock de Gestión diaria">
      {!h.data ? <Cargando error={h.error} /> : h.data.length ? <div className="tscroll"><table>
        <thead><tr><th>Cargado</th><th>Jornada</th><th>Tipo</th><th>Archivo</th><th className="num">Filas</th></tr></thead>
        <tbody>{h.data.map(c => <tr key={c.id}><td>{fechaHora(new Date(c.creado_en).getTime())}</td><td>{dmy(c.fecha)}</td>
          <td>{c.tipo === 'INICIO' ? 'Base del inicio' : `Cierre T${c.turno}`}</td><td>{c.archivo}</td><td className="num">{N(c.filas)}</td></tr>)}</tbody>
      </table></div> : <p className="empty">Aún no hay archivos de stock.</p>}
    </Card>
  );
}

// ---------- Carga rápida: varios archivos a la vez ----------
// Se eligen o arrastran todos los archivos juntos. Para cada uno se sugiere el destino por su nombre (los archivos del día
// tienen siempre el mismo nombre y cambia solo la fecha); si no se reconoce, se elige una vez y queda recordado en este
// equipo. Se cargan uno tras otro con las mismas rutas y permisos de cada tarjeta, la Base de stock primero.
const fechaDeNombre = (n) => {
  const m = String(n).match(/(\d{2})[-_.]?(\d{2})[-_.]?(20\d{2})/) || null;
  if (m && +m[1] <= 31 && +m[2] <= 12) return `${m[3]}-${m[2]}-${m[1]}`;
  const m2 = String(n).match(/(20\d{2})[-_.]?(\d{2})[-_.]?(\d{2})/);
  if (m2 && +m2[2] <= 12 && +m2[3] <= 31) return `${m2[1]}-${m2[2]}-${m2[3]}`;
  // día, mes y año de 2 dígitos (031226AM.csv = 03-12-2026)
  const m3 = String(n).match(/(?:^|\D)(\d{2})[-_.]?(\d{2})[-_.]?(\d{2})(?!\d)/);
  return m3 && +m3[1] >= 1 && +m3[1] <= 31 && +m3[2] >= 1 && +m3[2] <= 12 ? `20${m3[3]}-${m3[2]}-${m3[1]}` : null;
};
// patrón del nombre: sin extensión, fechas, horas, AM/PM ni números (lo que no cambia de un día a otro)
const patronDe = (n) => String(n).toLowerCase().replace(/\.[a-z0-9]+$/, '').replace(/\d+/g, '').replace(/\b(am|pm)\b|(am|pm)(?=[^a-z]|$)/g, '')
  .replace(/[^a-záéíóúñ]+/g, ' ').trim() || '(solo fecha)';   // la Base de stock suele llamarse solo con la fecha (28-11-2026AM.xlsx)
// sugerencias por nombre cuando aún no hay uno recordado (en orden: la primera que calce)
const SUGERENCIAS = [
  [/traspaso/, 'traspaso'], [/acta|cobro/, 'actas'], [/db[ _]?user|user[ _]?emp|usuarios/, 'usuarios'], [/vac[ií]o|empty/, 'osrvacios'], [/pkt|picking/, 'venta'], [/seg[ _]?alm|actividad/, 'actividad'], [/kisoft|slot/, 'osrslots'], [/capacidad|rack/, 'osrcap'],
  [/distrib|totes/, 'osrtotes'], [/pro[ _]?evt|proyecc/, 'proevt'], [/agenda/, 'agenda'], [/olas|simulador/, 'olas'],
  [/alm[ _]?user|almacenad/, 'almacenado'], [/pendiente|por almacenar/, 'almacenamiento'], [/flujo|pedido/, 'pedidos'],
  [/recepci|citas/, 'recepcion'], [/maestro|ubicacion/, 'ubicaciones'], [/reservad|blq/, 'reservadas'], [/reclamo|csi/, 'reclamos'],
  [/inventario|toma|programaci/, 'inventario'], [/historia/, 'historia'], [/slow/, 'slow'], [/^base|stock|^\(solo fecha\)$/, 'inicio'],
];
const MEM = 'cargaRapida:destinos';
const leerMem = () => { try { return JSON.parse(localStorage.getItem(MEM) || '{}'); } catch { return {}; } };
const guardarMem = (m) => { try { localStorage.setItem(MEM, JSON.stringify(m)); } catch { /* sin almacenamiento */ } };

function CargaRapida({ alTerminar }) {
  const { puede } = useApp();
  // destinos que este usuario puede cargar: [id, nombre, orden, subir(file, fecha) → texto del resultado, usaFecha]
  const destinos = [
    ['inicio', 'Base de stock (inicio de la jornada)', 0, puede('da.cargas', 'gd.asignacion.base'), async (f, fecha) => {
      const fd = new FormData(); fd.append('archivo', f);
      const r = await api.post(`/gestion/cargas/inicio?fecha=${fecha}`, fd);
      return `${N(r.carga.filas)} filas para la jornada del ${dmy(fecha)}${r.avisos?.length ? `. ${r.avisos.join(' ')}` : ''}`;
    }, true],
    ...TIPOS.filter(([, , , oculto]) => !oculto).map(([tipo, titulo]) => [tipo, titulo, tipo === 'pedidos' ? 9 : 5, puede('da.cargas') || (tipo === 'agenda' && puede('op.agendamiento')), async (f) => {
      const fd = new FormData(); fd.append('archivo', f);
      const c = await api.post(`/cargas/${tipo}`, fd);
      return `${N(c.filas)} filas. ${detalle(c)}`;
    }]),
    ...[...ARCHIVOS.gestion, ...ARCHIVOS.continuidad, ...ARCHIVOS.auditoria].filter(([id]) => id !== 'avances').map(([id, titulo, , url, permisos, , , mensaje, campo]) => [id, titulo, id === 'venta' ? 2 : 3, puede(...permisos), async (f, fecha) => {
      const fd = new FormData(); fd.append('archivo', f);
      if (campo === 'fecha') fd.append('fecha', fecha);
      return mensaje(await api.post(url, fd));
    }, campo === 'fecha']),
    ['actividad', 'Seguimiento de la actividad del almacén (Active)', 4, puede('au.reclamos.cargar'), async (f) => {
      const fd = new FormData(); fd.append('archivos', f);
      const r = await api.post('/auditoria/actividad/cargar', fd);
      if (r.conError.length) throw new Error(r.conError[0].error);
      return r.repetidos ? 'ya estaba cargado' : `${N(r.nuevas)} movimientos nuevos`;
    }],
    ['reclamos', 'Reclamos de clientes (Auditoría)', 4, puede('au.reclamos.cargar'), async (f) => {
      const fd = new FormData(); fd.append('archivo', f);
      const r = await api.post('/auditoria/reclamos/cargar', fd);
      const s = r.resumen;
      return `${N(s.reclamos)} reclamos: ${N(s.nuevos)} nuevos, ${N(s.actualizados)} actualizados, ${N(s.lineasSku)} líneas SKU`
        + (s.sinCodigo ? ` · ${N(s.sinCodigo)} fila(s) sin Código no se cargaron` : '')
        + (s.codigosNumericos ? ` · ${N(s.codigosNumericos)} Código(s) venían como número en Excel (conviene formato texto)` : '')
        + (s.columnasFaltantes?.length ? ` · Columnas no encontradas: ${s.columnasFaltantes.join(', ')}` : '');
    }],
  ].filter((d) => d[3]);
  const porId = Object.fromEntries(destinos.map((d) => [d[0], d]));
  const [lista, setLista] = useState([]);
  const [corriendo, setCorriendo] = useState(false);
  const inp = useRef(null);
  const [drag, setDrag] = useState(false);
  if (!destinos.length) return null;

  const agregar = (files) => {
    const mem = leerMem();
    const nuevos = [...files].map((f, i) => {
      const pat = patronDe(f.name);
      const sug = mem[pat] || SUGERENCIAS.find(([re]) => re.test(pat))?.[1] || '';
      return { key: `${f.name}-${f.size}-${Date.now()}-${i}`, f, pat, destino: porId[sug] ? sug : '', recordado: !!mem[pat], fecha: fechaDeNombre(f.name) || ymd(new Date()), estado: 'listo', msg: '' };
    });
    setLista((l) => [...l.filter((x) => x.estado !== 'ok'), ...nuevos]);
  };
  const cambiar = (key, cambios) => setLista((l) => l.map((x) => (x.key === key ? { ...x, ...cambios } : x)));
  const cargarTodo = async () => {
    setCorriendo(true);
    const mem = leerMem();
    const orden = [...lista].filter((x) => x.estado !== 'ok' && x.destino).sort((a, b) => porId[a.destino][2] - porId[b.destino][2] || a.f.name.localeCompare(b.f.name));
    for (const x of orden) {
      cambiar(x.key, { estado: 'cargando', msg: '' });
      try {
        const t = await porId[x.destino][4](x.f, x.fecha);
        cambiar(x.key, { estado: 'ok', msg: t });
        // la próxima vez este nombre va directo a su destino (salvo los nombrados solo con la fecha: Base, capacidad y
        // totes vacíos se llaman igual y no se puede saber cuál es)
        if (x.pat !== '(solo fecha)') { mem[x.pat] = x.destino; guardarMem(mem); }
      } catch (e) { cambiar(x.key, { estado: 'error', msg: e.message }); }
    }
    setCorriendo(false);
    alTerminar();
  };
  const pendientes = lista.filter((x) => x.estado !== 'ok');
  const sinDestino = pendientes.filter((x) => !x.destino).length;
  const ICON = { listo: '·', cargando: '⏳', ok: '✓', error: '✕' };
  return (
    <section className="card s12" id="carga-rapida" style={{ marginTop: 12 }}>
      <h3>Carga rápida: varios archivos a la vez</h3>
      <p className="hint">Elige o arrastra todos los archivos juntos. Cada uno se envía a su carga según su nombre; si no se reconoce, elige el destino una vez y la próxima vez se recordará (en este equipo). Se cargan uno tras otro, la Base de stock primero, con las mismas reglas que cada tarjeta de abajo.</p>
      <div className={`upload ${drag ? 'drag' : ''}`} onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); agregar(e.dataTransfer.files); }}>
        <div className="row">
          <button type="button" className="btn" disabled={corriendo} onClick={() => inp.current.click()}>Elegir archivos</button>
          <span className="muted" style={{ fontSize: 13 }}>o arrastra aquí todos los archivos</span>
        </div>
        <input ref={inp} type="file" multiple hidden accept=".xlsx,.xlsm,.xls,.csv" onChange={(e) => { agregar(e.target.files); e.target.value = ''; }} />
      </div>
      {lista.length > 0 && <>
        <div className="tscroll" style={{ marginTop: 10 }}><table>
          <thead><tr><th /><th>Archivo</th><th>Destino</th><th>Fecha</th><th>Resultado</th><th /></tr></thead>
          <tbody>{lista.map((x) => {
            const d = porId[x.destino];
            return (
              <tr key={x.key}>
                <td className={x.estado === 'ok' ? '' : x.estado === 'error' ? 'bad' : 'muted'} style={{ fontWeight: 700 }}>{ICON[x.estado]}</td>
                <td style={{ fontSize: 13 }}>{x.f.name}<div className="muted" style={{ fontSize: 12 }}>{(x.f.size / 1048576).toLocaleString('es-CL', { maximumFractionDigits: 1 })} MB</div></td>
                <td><select value={x.destino} disabled={corriendo || x.estado === 'ok'} onChange={(e) => cambiar(x.key, { destino: e.target.value, estado: 'listo', msg: '' })} style={{ maxWidth: 300 }}>
                  <option value="">— Elegir destino —</option>
                  {destinos.map((o) => <option key={o[0]} value={o[0]}>{o[1]}</option>)}
                </select>{x.recordado && x.destino && <div className="muted" style={{ fontSize: 11.5 }}>recordado</div>}</td>
                <td>{d && d[5] ? <input type="date" value={x.fecha} disabled={corriendo || x.estado === 'ok'} onChange={(e) => cambiar(x.key, { fecha: e.target.value })} /> : <span className="muted">—</span>}</td>
                <td style={{ fontSize: 12.5, maxWidth: 420 }} className={x.estado === 'error' ? 'bad' : ''}>{x.estado === 'cargando' ? 'Cargando…' : x.msg || (x.destino ? '' : 'Elige el destino')}</td>
                <td>{!corriendo && x.estado !== 'ok' && <button type="button" className="link" onClick={() => setLista((l) => l.filter((y) => y.key !== x.key))}>Quitar</button>}</td>
              </tr>);
          })}</tbody>
        </table></div>
        <div className="row" style={{ marginTop: 10, gap: 10, alignItems: 'center' }}>
          <button type="button" className="btn" disabled={corriendo || !pendientes.some((x) => x.destino)} onClick={cargarTodo}>
            {corriendo ? 'Cargando…' : `Cargar ${N(pendientes.filter((x) => x.destino).length)} archivo(s)`}</button>
          {sinDestino > 0 && <span className="muted" style={{ fontSize: 13 }}>{N(sinDestino)} sin destino: no se cargarán.</span>}
          {!corriendo && lista.some((x) => x.estado === 'ok') && <button type="button" className="ghost" onClick={() => setLista((l) => l.filter((x) => x.estado !== 'ok'))}>Limpiar los cargados</button>}
        </div>
      </>}
    </section>
  );
}

const Grupo = ({ titulo }) => <h2 style={{ margin: '22px 0 0', fontSize: 18 }}>{titulo}</h2>;

/** Simulador de olas desde SQL Server: estado de la conexión, carga automática cada N minutos y lectura inmediata. */
function OlasSql({ alCargar }) {
  const { avisar } = useApp();
  const e = useCarga(() => api.get('/olas/sql'), []);
  const [ocupado, setOcupado] = useState(false);
  const [cada, setCada] = useState('');
  const x = e.data;
  if (!x) return <p className="hint" style={{ marginTop: 10 }}>{e.error ? `Conexión SQL: ${e.error}` : 'Revisando la conexión SQL…'}</p>;
  const c = x.conexion, u = x.ultimo;
  const guardar = async (activo, cadaMin) => {
    try { await api.post('/olas/sql', { activo, cadaMin }); e.recargar(); avisar(activo ? `Carga automática encendida: cada ${cadaMin} min.` : 'Carga automática apagada.'); } catch (er) { avisar(er.message, 'err'); }
  };
  const ahora = async () => {
    setOcupado(true);
    try {
      const r = await api.post('/olas/sql/actualizar', {});
      e.recargar();
      if (r.resultado) { avisar(`Simulador de olas actualizado desde SQL: ${N(r.resultado.filas)} líneas, ${N(r.resultado.pedidos)} OD en ${r.resultado.segundos} s.`); alCargar?.(); }
      else avisar('Otro proceso estaba leyendo la vista; intenta de nuevo en un momento.', 'err');
    } catch (er) { e.recargar(); avisar(er.message, 'err'); }
    setOcupado(false);
  };
  const min = Number(cada) || x.cada_min;
  return (
    <div style={{ marginTop: 12, paddingTop: 10, borderTop: '1px solid var(--line)' }}>
      <b>Actualización automática</b> <span className="hint">{c.server ? `${c.server} · base ${c.database} · ${c.vista}` : 'sin configurar'}</span>
      {!c.lista
        ? <p className="msg err" role="status" style={{ marginTop: 6 }}>Falta configurar en backend/.env: {c.falta.join(', ')}. Luego reinicia el servidor.</p>
        : <>
          <div className="row" style={{ gap: 10, alignItems: 'center', flexWrap: 'wrap', marginTop: 8 }}>
            <label className="inline" style={{ fontSize: 13 }}><input type="checkbox" checked={!!x.activo} onChange={(ev) => guardar(ev.target.checked, min)} /> Actualizar automáticamente cada</label>
            <input type="number" min="5" max="1440" style={{ width: 70 }} value={cada || x.cada_min} onChange={(ev) => setCada(ev.target.value)} onBlur={() => { if (Number(cada) && Number(cada) !== x.cada_min) guardar(!!x.activo, Number(cada)); }} />
            <span style={{ fontSize: 13 }}>min</span>
            <button type="button" className="btn sm" disabled={ocupado || x.leyendo} onClick={ahora}>{ocupado || x.leyendo ? 'Leyendo la vista…' : 'Actualizar ahora'}</button>
          </div>
          <p className="hint" style={{ marginTop: 6 }}>Usuario {c.usuario}. {u
            ? (u.ok ? <>Última lectura {fechaHora(new Date(u.en).getTime())}: {N(u.filas)} líneas, {N(u.pedidos)} OD, {u.segundos} s.</> : <span style={{ color: 'var(--red)' }}>Última lectura {fechaHora(new Date(u.en).getTime())} con error: {u.error}</span>)
            : 'Aún no se ha leído la vista.'}{x.activo && x.cambiado_por ? ` Encendida por ${x.cambiado_por}.` : ''}</p>
        </>}
    </div>
  );
}

/** Base de merma (BASE_MERMA.xlsx): carga manual y lectura automática desde una ruta del equipo donde corre el servidor. */
function CargaMerma() {
  const { avisar } = useApp();
  const e = useCarga(() => api.get('/merma/estado'), []);
  const [subiendo, setSubiendo] = useState(false);
  const [ruta, setRuta] = useState(null);
  const x = e.data;
  const msg = (c) => `${N(c.filas)} registros${c.desde ? ` del ${fechaHora(new Date(c.desde).getTime())} al ${fechaHora(new Date(c.hasta).getTime())}` : ''} (${c.segundos} s)`;
  const subir = async (f) => {
    setSubiendo(true);
    try { const fd = new FormData(); fd.append('archivo', f); const c = await api.post('/merma/cargar', fd); avisar(`Base de merma cargada: ${msg(c)}.`); e.recargar(); }
    catch (er) { avisar(er.message, 'err'); }
    setSubiendo(false);
  };
  const guardar = async (cambio) => { try { await api.post('/merma/config', cambio); e.recargar(); } catch (er) { avisar(er.message, 'err'); } };
  const ahora = async () => {
    setSubiendo(true);
    try { const r = await api.post('/merma/actualizar', {}); avisar(`Base de merma leída desde la ruta: ${msg(r.carga)}.`); e.recargar(); }
    catch (er) { avisar(er.message, 'err'); e.recargar(); }
    setSubiendo(false);
  };
  const u = x?.cargas?.[0], ul = x?.ultimo;
  return (
    <section id="carga-merma" className="card s6">
      <h3>Base de merma (BASE_MERMA)</h3>
      <p className="hint">El Excel de merma tal como lo usas (hoja BASE: ID_REGISTRO, FECHA_ACTA, LPN, SKU, MOTIVO, ZONA, AREA…). Es acumulado: cada carga reemplaza la base completa. Se cruza por LPN con lo pendiente por almacenar en Operación, Por almacenar, Tracking. Tarda unos 20 segundos.</p>
      <SubirArchivo onFile={subir} disabled={subiendo || x?.cargando} texto={subiendo || x?.cargando ? 'Procesando…' : 'Elegir archivo'} />
      {!x ? <p className="hint" style={{ marginTop: 8 }}>{e.error || 'Revisando…'}</p> : <>
        <p className="hint" style={{ marginTop: 8 }}>{u ? <>Última carga {fechaHora(new Date(u.cargado_en).getTime())} ({u.origen === 'ruta' ? 'automática desde la ruta' : `manual${u.cargado_por ? `, ${u.cargado_por}` : ''}`}): {msg(u)}.</> : 'Aún no se ha cargado.'} <Link to="/almacenamiento">Ir a Por almacenar</Link></p>
        <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--line)' }}>
          <b>Actualización automática desde una ruta</b>
          <p className="hint" style={{ margin: '4px 0 6px' }}>El servidor lee el archivo en el equipo donde está instalado y solo lo carga si cambió desde la última lectura (queda con su fecha y hora).</p>
          <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <input type="text" value={ruta ?? x.ruta ?? ''} placeholder="C:/carpeta/BASE_MERMA.xlsx" onChange={(ev) => setRuta(ev.target.value)} style={{ flex: '1 1 320px' }} aria-label="Ruta del archivo de merma" />
            {ruta !== null && ruta !== (x.ruta ?? '') && <button type="button" className="btn sm" onClick={async () => { await guardar({ ruta }); setRuta(null); }}>Guardar ruta</button>}
          </div>
          {x.ruta && <>
            <div className="row" style={{ gap: 10, alignItems: 'center', flexWrap: 'wrap', marginTop: 8 }}>
              <label className="inline" style={{ fontSize: 13 }}><input type="checkbox" checked={!!x.activo} onChange={(ev) => guardar({ activo: ev.target.checked })} /> Revisar cada</label>
              <select value={x.cada_min} onChange={(ev) => guardar({ cadaMin: Number(ev.target.value) })}>{[15, 30, 60, 120, 240].map((m) => <option key={m} value={m}>{m} min</option>)}</select>
              <button type="button" className="btn sm" disabled={subiendo || x.cargando} onClick={ahora}>{subiendo || x.cargando ? 'Leyendo…' : 'Actualizar ahora'}</button>
            </div>
            <p className="hint" style={{ marginTop: 6 }}>
              {x.archivo?.existe ? <>Archivo encontrado ({x.archivo.mb} MB), modificado {fechaHora(new Date(x.archivo.modificado).getTime())}.</> : <span style={{ color: 'var(--red)' }}>No se encuentra el archivo en esa ruta.</span>}
              {ul && !ul.ok && <span style={{ color: 'var(--red)' }}> Última lectura con error ({fechaHora(new Date(ul.en).getTime())}): {ul.error}</span>}
            </p>
          </>}
        </div>
      </>}
    </section>
  );
}

export default function Cargas() {
  const { avisar, refrescar, puede } = useApp();
  const ops = puede('da.cargas');
  // tarjetas de Operación que también ve quien tiene el permiso de su vista (sin da.cargas)
  const opsVer = (tipo) => ops || (tipo === 'agenda' && puede('op.agendamiento'));
  // desde un módulo se llega con #carga-<archivo>: se baja a esa tarjeta y se resalta un momento
  const { hash } = useLocation();
  useEffect(() => {
    const el = hash && document.getElementById(hash.slice(1));
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.classList.add('resaltar');
    const t = setTimeout(() => el.classList.remove('resaltar'), 2200);
    return () => clearTimeout(t);
  }, [hash]);
  const d = useCarga(() => api.get('/cargas'), []);
  const hs = useCarga(() => api.get('/gestion/cargas'), []);
  const [subiendo, setSubiendo] = useState(null);
  const [res, setRes] = useState({});
  const subir = async (tipo, f) => {
    setSubiendo(tipo); setRes({ ...res, [tipo]: null });
    const fd = new FormData(); fd.append('archivo', f);
    try { const c = await api.post(`/cargas/${tipo}`, fd); setRes({ ...res, [tipo]: { ok: true, t: `${f.name}: ${c.filas} filas, corte ${fechaHora(new Date(c.corte).getTime())}. ${detalle(c)}.` } }); d.recargar(); refrescar(); }
    catch (e) { setRes({ ...res, [tipo]: { ok: false, t: e.message } }); }
    setSubiendo(null);
  };
  const borrar = async c => {
    if (!window.confirm(`¿Eliminar la carga "${c.archivo}"?`)) return;
    try { await api.del(`/cargas/${c.id}`); avisar('Carga eliminada.'); d.recargar(); refrescar(); } catch (e) { avisar(e.message, 'err'); }
  };
  const tarjetas = (lista) => lista.filter(([, , , , permisos]) => puede(...permisos)).map(([id, titulo, ayuda, url, , modeloTipo, ir, mensaje, campo]) => (
    <CargaArchivo key={id} id={id} titulo={titulo} ayuda={ayuda} url={url} modeloTipo={modeloTipo} ir={ir} mensaje={mensaje} campo={campo} />));
  const gestion = tarjetas(ARCHIVOS.gestion), continuidad = tarjetas(ARCHIVOS.continuidad), auditoria = tarjetas(ARCHIVOS.auditoria);
  return (
    <>
      <PageHead title="Cargas de archivos" sub="Todos los archivos del sistema se cargan aquí. Cada carga tiene su modelo descargable con las columnas que se leen. Todos los usuarios ven la información apenas se carga." />
      <div className="grid"><CargaRapida alTerminar={() => { d.recargar(); hs.recargar(); refrescar(); }} /></div>
      {(ops || opsVer('agenda')) && <>
        <Grupo titulo="Operación (extracciones del WMS)" />
        <div className="grid">
          {TIPOS.filter(([tipo, , , oculto]) => !oculto && opsVer(tipo)).map(([tipo, titulo, ayuda]) => (
            <section key={tipo} id={`carga-${tipo}`} className="card s6">
              <h3>{titulo}</h3><p className="hint">{ayuda}</p>
              <SubirArchivo onFile={f => subir(tipo, f)} disabled={!!subiendo} texto={subiendo === tipo ? 'Procesando…' : 'Elegir archivo'} />
              <p className="hint" style={{ marginTop: 8 }}>{tipo === 'almacenamiento' ? <><LinkModelo tipo="pendiente" texto="Modelo pendiente por almacenar" /> · <LinkModelo tipo="almacenado" texto="Modelo almacenados" /></> : <LinkModelo tipo={tipo} />}</p>
              {res[tipo] && <p className={`msg ${res[tipo].ok ? '' : 'err'}`} role="status">{res[tipo].t}</p>}
              {tipo === 'olas' && <OlasSql alCargar={() => { d.recargar(); refrescar(); }} />}
              {tipo === 'pedidos' && <PedidosSql alCargar={() => { d.recargar(); refrescar(); }} />}
              {tipo === 'almacenamiento' && <PedidosSql tipo="pendiente" alCargar={() => { d.recargar(); refrescar(); }} />}
              {tipo === 'almacenamiento' && <PedidosSql tipo="almacenado" alCargar={() => { d.recargar(); refrescar(); }} />}
            </section>))}
          {ops && <CargaMerma />}
        </div>
      </>}
      <Grupo titulo="Gestión diaria" />
      <div className="grid">
        <StockGestion onCargado={hs.recargar} />
        {gestion}
      </div>
      {continuidad.length > 0 && <>
        <Grupo titulo="Continuidad" />
        <div className="grid">{continuidad}</div>
      </>}
      {auditoria.length > 0 && <>
        <Grupo titulo="Auditoría" />
        <div className="grid">{auditoria}</div>
      </>}
      {ops && <Card title="Historial de extracciones" hint="Una extracción de pedidos solo se puede eliminar si es la última, porque las siguientes se calcularon comparando contra ella.">
        {!d.data ? <Cargando error={d.error} /> : d.data.length ? <div className="tscroll"><table>
          <thead><tr><th>Cargada</th><th>Tipo</th><th>Archivo</th><th>Corte</th><th className="num">Filas</th><th>Resultado</th><th>Por</th><th /></tr></thead>
          <tbody>{d.data.map(c => <tr key={c.id}><td>{fechaHora(new Date(c.cargado_en).getTime())}</td><td>{TIPOS.find(t => t[0] === c.tipo)?.[1]}</td><td>{c.archivo}</td>
            <td>{fechaHora(new Date(c.corte).getTime())}</td><td className="num">{N(c.filas)}</td><td>{detalle(c)}</td><td>{c.cargado_por || '—'}</td>
            <td><button type="button" className="link danger" onClick={() => borrar(c)}>Eliminar</button></td></tr>)}</tbody>
        </table></div> : <p className="empty">Aún no hay cargas.</p>}
      </Card>}
      <HistorialStock h={hs} />
    </>
  );
}
