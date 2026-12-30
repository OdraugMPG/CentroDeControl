// Auditoría · Cobros a agencias (acta de cobro) y ficha 360 de un SKU o LPN (desviación en Active → reclamo del cliente → cobro).
// La vista general de las tres bases está en el Resumen (ResumenReclamos.jsx).
import { useRef, useState } from 'react';
import { useApp, useCarga } from '../../lib/contexto.jsx';
import { api, API_URL, qs as aQs } from '../../lib/api.js';
import { Kpis, Card, Cargando } from '../../components/ui.jsx';
import Grafico from '../../components/Grafico.jsx';
import { TablaOrden } from '../control/Recepcion.jsx';
import { N, css, dmy, fechaHora } from '../../lib/fmt.js';
import { useRecordado } from '../../lib/recordar.js';

const chico = (v) => <span style={{ fontSize: 12.5 }}>{v || '—'}</span>;
const $ = (v) => `$${N(Math.round(v || 0))}`;
const mill = (v) => `$${((v || 0) / 1e6).toLocaleString('es-CL', { maximumFractionDigits: 1 })} M`;
const pct = (v) => `${(v * 100).toLocaleString('es-CL', { maximumFractionDigits: 1 })}%`;
const siNo = (v) => (v ? <b className="warn">Sí</b> : '—');

function Subir({ listo }) {
  const { puede, avisar } = useApp();
  const inp = useRef(null);
  const [subiendo, setSubiendo] = useState(false);
  if (!puede('au.reclamos.cargar')) return null;
  const subir = async (file) => {
    if (!file) return;
    setSubiendo(true);
    try {
      const fd = new FormData(); fd.append('archivo', file);
      const r = await api.post('/auditoria/cobros/cargar', fd);
      avisar(`Acta de cobro cargada: ${N(r.filas)} registros, ${N(r.sinEmpresa)} sin empresa.`);
      listo();
    } catch (e) { avisar(e.message, 'err'); } finally { setSubiendo(false); }
  };
  return <>
    <button type="button" className="btn" disabled={subiendo} onClick={() => inp.current.click()}>{subiendo ? 'Cargando… (hasta 1 minuto)' : 'Cargar acta de cobro'}</button>
    <input ref={inp} type="file" accept=".xlsx,.xls,.xlsb" hidden onChange={(e) => { subir(e.target.files[0]); e.target.value = ''; }} />
  </>;
}

const tablaMontos = (filas, titulo, alClic) => <TablaOrden filas={filas} inicial={['pendiente', -1]} clave={(x) => x.k} alClic={alClic} cols={[
  ['k', titulo, false, chico], ['n', 'Registros', true, N], ['emitido', 'Emitido', true, $], ['recuperado', 'Recuperado', true, $], ['pendiente', 'Pendiente', true, (v) => <b>{$(v)}</b>], ['pct', '% pendiente', true, pct]]} />;

export default function Cobros({ ver360 }) {
  const [f, setF] = useRecordado('auditoria:cobros:filtros', { desde: '', hasta: '', empresa: '', motivo: '', buscar: '' });
  const [busca, setBusca] = useState(() => f.buscar || '');
  const q = aQs(f);
  const d = useCarga(() => api.get(`/auditoria/cobros?${q}`), [q]);
  const r = d.data;
  if (!r) return <Cargando error={d.error} />;
  if (r.sinDatos) return <><p className="empty">Aún no se ha cargado el acta de cobro. Carga el Excel tal como lo usas (hoja «BASE ACTA»).</p><Subir listo={d.recargar} /></>;
  const t = r.tot;
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const porEmpresa = (x) => setF({ ...f, empresa: f.empresa === x.k ? '' : x.k });
  const graf = {
    labels: r.porMes.map((x) => `${x.k.slice(5, 7)}-${x.k.slice(0, 4)}`),
    datasets: [
      { label: 'Pendiente ($ M)', data: r.porMes.map((x) => Math.round(x.pendiente / 1e5) / 10), backgroundColor: css('--red'), borderRadius: 3, borderSkipped: false, maxBarThickness: 40 },
      { label: 'Recuperado ($ M)', data: r.porMes.map((x) => Math.round(x.recuperado / 1e5) / 10), backgroundColor: css('--teal'), borderRadius: 3, borderSkipped: false, maxBarThickness: 40 },
    ],
  };
  const grafEmp = {
    labels: r.porEmpresa.map((x) => x.k),
    datasets: [{ label: 'Pendiente ($ M)', data: r.porEmpresa.map((x) => Math.round(x.pendiente / 1e5) / 10), backgroundColor: r.porEmpresa.map((x) => css(x.k === 'Sin empresa' ? '--yellow' : '--blue')), borderRadius: 4, borderSkipped: false, maxBarThickness: 26 }],
  };
  const c = r.cruces;
  return (
    <>
      <div className="row" style={{ gap: 10, alignItems: 'flex-end', flexWrap: 'wrap', marginBottom: 8 }}>
        <label className="field" style={{ width: 'auto' }}><span>Acta desde</span><input type="date" value={f.desde || r.desde} onChange={set('desde')} /></label>
        <label className="field" style={{ width: 'auto' }}><span>Hasta</span><input type="date" value={f.hasta || r.hasta} onChange={set('hasta')} /></label>
        <label className="field" style={{ width: 'auto' }}><span>Empresa</span><select value={f.empresa} onChange={set('empresa')}><option value="">Todas</option>{r.opciones.empresas.map((x) => <option key={x}>{x}</option>)}</select></label>
        <label className="field" style={{ width: 'auto' }}><span>Motivo</span><select value={f.motivo} onChange={set('motivo')}><option value="">Todos</option>{r.opciones.motivos.map((x) => <option key={x}>{x}</option>)}</select></label>
        <label className="field" style={{ width: 'auto' }}><span>SKU, LPN o N° de acta</span><input type="search" placeholder="Enter para buscar" value={busca} onChange={(e) => { setBusca(e.target.value); if (!e.target.value) setF({ ...f, buscar: '' }); }} onKeyDown={(e) => e.key === 'Enter' && setF({ ...f, buscar: busca.trim() })} /></label>
        <a className="btn" href={`${API_URL}/auditoria/cobros/excel?${q}`}>Exportar a Excel</a>
        <Subir listo={d.recargar} />
      </div>
      <p className="hint" style={{ margin: '0 0 10px' }}>Archivo {r.carga.archivo} cargado el {fechaHora(new Date(r.carga.cargado_en).getTime())} ({N(r.carga.filas)} registros, del {dmy(r.carga.desde)} al {dmy(r.carga.hasta)}). Pendiente = columna ValorPendiente; recuperado = emitido menos pendiente. Los filtros de reclamos de arriba no se aplican aquí.</p>

      <Kpis items={[['Registros', N(t.n)], ['Cobro emitido', mill(t.emitido)], ['Recuperado', mill(t.recuperado)], ['Pendiente', mill(t.pendiente), 'bad'],
        ['Pendiente sin empresa asignada', mill(r.sinEmpresa.pendiente), r.sinEmpresa.pendiente ? 'warn' : ''], ['Registros sin empresa', N(r.sinEmpresa.n), r.sinEmpresa.n ? 'warn' : '']]} />

      <Card title="Cobros por empresa" hint="Haz clic en una empresa para filtrar toda la pantalla. «Sin empresa»: ninguna de las columnas de empresa está en VERDADERO.">
        {tablaMontos(r.porEmpresa, 'Empresa', porEmpresa)}
      </Card>
      <div className="grid" style={{ marginTop: 12 }}>
        <Card className="s6" title="Pendiente por empresa ($ millones)"><Grafico horizontal leyenda={false} alto={250} label="Pendiente por empresa en millones" datos={grafEmp} /></Card>
        <Card className="s6" title="Por mes ($ millones)"><Grafico apilado alto={250} label="Cobros por mes en millones" datos={graf} /></Card>
        <Card className="s6" title="Por motivo">{tablaMontos(r.porMotivo, 'Motivo', (x) => setF({ ...f, motivo: f.motivo === x.k ? '' : x.k }))}</Card>
        <Card className="s6" title="Dónde se pierde (zona)">{tablaMontos(r.porZona, 'Zona')}</Card>
      </div>

      <Card title="Relación con Active y con los reclamos" hint="LPN en Active es un cruce exacto (LPN + SKU). Desviación y reclamo se cruzan solo por SKU y fecha: son un indicio para revisar, no prueban que sea el mismo producto.">
        <TablaOrden filas={[
          { k: 'El LPN y SKU del cobro están en Active (se puede ver su historia)', ...c.enActive },
          { k: 'El SKU tuvo una desviación en el proceso en los 14 días antes del acta', ...c.desvio },
          { k: 'El SKU tiene un reclamo de despacho incompleto o equivocado (±30 días)', ...c.reclamo },
        ]} inicial={['n', -1]} clave={(x) => x.k} cols={[
          ['k', 'Cruce', false, chico], ['n', 'Cobros', true, N], ['id', '% de los cobros', true, (_, x) => pct(t.n ? x.n / t.n : 0)], ['emitido', 'Emitido', true, $], ['pendiente', 'Pendiente', true, $]]} />
      </Card>

      <Card title={`Detalle de cobros (${N(r.n)})`} hint={`Ordenados por monto pendiente. Haz clic en una línea para ver la ficha 360 del SKU.${r.n > r.limite ? ` Se muestran ${N(r.limite)}: el Excel trae todos y una hoja con los sin empresa.` : ''}`}>
        <TablaOrden filas={r.lista} inicial={['pendiente', -1]} max={50} clave={(x) => `${x.num_acta}-${x.lpn}-${x.sku}-${x.fecha}-${x.pendiente}`} alClic={(x) => ver360(x.sku)} cols={[
          ['fecha', 'Fecha', false, dmy], ['num_acta', 'Acta', false, chico], ['empresa', 'Empresa', false, (v) => <span className={v === 'Sin empresa' ? 'warn' : ''} style={{ fontSize: 12.5 }}>{v}</span>],
          ['motivo', 'Motivo', false, chico], ['zona', 'Zona', false, chico], ['sku', 'SKU'], ['descripcion', 'Producto', false, chico], ['lpn', 'LPN', false, chico],
          ['pendiente', 'Pendiente', true, (v) => <b>{$(v)}</b>], ['desvio', 'Desviación', false, siNo], ['reclamo', 'Reclamo', false, siNo]]} />
      </Card>
    </>
  );
}

/** Ficha 360 de un SKU o LPN: desviaciones en Active, reclamos, cobros e historia del LPN. setBuscar('') vuelve al Resumen. */
export function Ficha360({ buscar, setBuscar }) {
  const [txt, setTxt] = useState(buscar);
  const d = useCarga(() => api.get(`/auditoria/cobros/360?q=${encodeURIComponent(buscar)}`), [buscar]);
  const r = d.data;
  return (
    <>
      <form className="row" style={{ gap: 8, alignItems: 'flex-end', marginBottom: 12 }} onSubmit={(e) => { e.preventDefault(); setBuscar(txt.trim()); }}>
        <button type="button" className="ghost" onClick={() => setBuscar('')}>← Volver al resumen</button>
        <label className="field" style={{ width: 'auto' }}><span>SKU o LPN</span><input value={txt} onChange={(e) => setTxt(e.target.value)} placeholder="Ej.: 405751004 o LPI04985036" style={{ width: 260 }} /></label>
        <button type="submit" className="btn">Ver</button>
      </form>
      {!r ? <Cargando error={d.error} /> : r.vacio ? <p className="empty">Escribe un SKU o un LPN.</p> : <>
        <h3 style={{ margin: '0 0 8px' }}>{r.buscar}{r.descripcion ? ` · ${r.descripcion}` : ''}</h3>
        <Kpis items={[['Desviaciones en el proceso', N(r.desvios.length), r.desvios.length ? 'warn' : ''], ['Reclamos de clientes', N(r.reclamos.length), r.reclamos.length ? 'bad' : ''],
          ['Cobros en actas', N(r.cobros.length)], ['Cobro emitido', $(r.tot.emitido)], ['Pendiente', $(r.tot.pendiente), r.tot.pendiente ? 'bad' : '']]} />
        <Card title={`1. Desviaciones en Active (${N(r.desvios.length)})`} hint="Órdenes donde al SKU le faltaron unidades entre una etapa y otra.">
          {r.desvios.length ? <TablaOrden filas={r.desvios} inicial={['fecha', -1]} max={20} clave={(x) => x.orden} cols={[
            ['fecha', 'Pick', false, chico], ['orden', 'Orden'], ['flujo', 'Tipo', false, chico], ['desvio', 'Desviación', false, chico], ['turno', 'Turno'], ['cartones', 'Cartones', false, chico], ['pickers', 'Picker', false, chico]]} />
            : <p className="empty">Sin desviaciones registradas.</p>}
        </Card>
        <Card title={`2. Reclamos de clientes (${N(r.reclamos.length)})`}>
          {r.reclamos.length ? <TablaOrden filas={r.reclamos} inicial={['fecha', -1]} max={20} clave={(x) => `${x.codigo}-${x.sku}`} cols={[
            ['fecha', 'Reclamo', false, dmy], ['codigo', 'Código', false, chico], ['subtipo', 'Motivo', false, chico], ['estado', 'Estado', false, chico], ['cartones', 'Cartones', false, chico],
            ['descripcion', 'Descripción', false, (v) => <span style={{ fontSize: 12.5, display: 'inline-block', minWidth: 280 }}>{v || '—'}</span>]]} />
            : <p className="empty">Sin reclamos de este SKU.</p>}
        </Card>
        <Card title={`3. Cobros a las agencias (${N(r.cobros.length)})`}>
          {r.cobros.length ? <TablaOrden filas={r.cobros} inicial={['fecha', -1]} max={20} clave={(x) => `${x.num_acta}-${x.lpn}-${x.sku}-${x.fecha}-${x.pendiente}`} cols={[
            ['fecha', 'Fecha', false, dmy], ['num_acta', 'Acta', false, chico], ['empresa', 'Empresa', false, chico], ['motivo', 'Motivo', false, chico], ['zona', 'Zona', false, chico], ['lpn', 'LPN', false, chico], ['sku', 'SKU'],
            ['cantidad', 'Unid.', true, N], ['emitido', 'Emitido', true, $], ['pendiente', 'Pendiente', true, $]]} />
            : <p className="empty">Sin cobros.</p>}
        </Card>
        <Card title={`4. Historia del LPN en Active (${N(r.movimientos.length)})`} hint="Movimientos de los LPN que aparecen en los cobros (o del LPN buscado).">
          {r.movimientos.length ? <TablaOrden filas={r.movimientos.map((x, i) => ({ ...x, i }))} inicial={['fecha', -1]} max={30} clave={(x) => x.i} cols={[
            ['fecha', 'Fecha', false, chico], ['lpn', 'LPN', false, chico], ['sku', 'SKU', false, chico], ['trx', 'Movimiento', false, chico], ['usuario', 'Usuario', false, chico],
            ['ubic_ant', 'Desde', false, chico], ['ubic_obj', 'Hacia', false, chico], ['cantidad', 'Cant.', true, N]]} />
            : <p className="empty">Sin movimientos en los archivos de Active cargados.</p>}
        </Card>
      </>}
    </>
  );
}
