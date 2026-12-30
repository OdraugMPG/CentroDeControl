// Log_OSR: criterio y base propia (maestro) de Logística OSR por SKU. El stock que se sube cada día alimenta el maestro; aquí se define
// la política por tipo de producto y, para los tipos «Evaluar», el FULL mínimo y si se exige cubicado. Se compara contra el valor del
// archivo y se exportan las diferencias para corregir el stock.
import React, { useRef, useState } from 'react';
import { api, qs, urlApi, fmt, fFecha } from './api.js';
import { toast } from './ui.jsx';
import { useRecordado } from '../../lib/recordar.js';
import SelDeptos from './SelDeptos.jsx';

// la URL de la foto trae el tamaño (792x1068): se pide una versión chica para la tabla
const miniatura = (u) => String(u).replace(/\/\d+x\d+\//, '/120x160/');
const tono = (m) => 'm-' + ('ABC'.indexOf(m[0]) + 'XYZ'.indexOf(m[1]));
// opciones del filtro de clase (varias a la vez) y su código para el servidor
const CLASES_OPC = ['Clase A', 'Clase B', 'Clase C', 'AX', 'AY', 'AZ', 'BX', 'BY', 'BZ', 'CX', 'CY', 'CZ', 'Sin clasificar'];
const codigoClase = (id) => (id.startsWith('Clase ') ? id.slice(6) : id === 'Sin clasificar' ? 'SIN' : id);
const POL = { SIEMPRE: 'Siempre apto', EVALUAR: 'Evaluar (cubicado y FULL)', NUNCA: 'Nunca apto' };
const TONO_EST = { COINCIDE: '', FALTA_Y: 'm-2', SOBRA_Y: 'm-4' };
const TXT_EST = { COINCIDE: 'Coincide', FALTA_Y: 'Debería ser Y', SOBRA_Y: 'Sobra la Y' };

export default function LogOsr() {
  const [f, setF] = useRecordado('logosr:filtros', { tipo: '', depto: '', estado: 'DIF', osr: '', clase: '', extraer: '', marca: '', cubicado: '', modoMarca: 'archivo', familia: '', buscar: '', orden: '', dir: 'asc' });
  const [sim, setSim] = useState({ fullMin: '', exigirCub: '' });   // criterio de prueba (vacío = el guardado)
  const [rec, setRec] = useState(0);
  const [r, setR] = useState(null);
  const [cargando, setCargando] = useState(false);
  const archStock = useRef(null), archAjuste = useRef(null);
  const clasesSel = (f.clase || '').split('|').filter((x) => CLASES_OPC.includes(x));
  const pedir = { ...f, clase: clasesSel.map(codigoClase).join('|'), fullMin: sim.fullMin, exigirCub: sim.exigirCub };
  React.useEffect(() => {
    setCargando(true);
    const t = setTimeout(() => api.get('/api/log-osr' + qs(pedir)).then(setR).catch((e) => toast(e.message, true)).finally(() => setCargando(false)), 250);
    return () => clearTimeout(t);
  }, [JSON.stringify(pedir), rec]);
  // tarjetas que son botones: conservan el aspecto de tarjeta (la clase de fila les quita el borde y el relleno)
  const tarjetaBtn = { display: 'block', padding: '14px 16px', border: '1px solid var(--line)', borderRadius: 12, background: 'var(--panel)' };
  const NOM_MARCA = { Y: 'Marca Y', N: 'Marca N', REV: 'En revisión', OTRO: 'Sin marca' };
  const [verPolitica, setVerPolitica] = useState(false);   // la tabla de política por tipo se muestra solo al pedirla
  const [verRegla, setVerRegla] = useState(false);   // el editor de la regla de frágiles se muestra solo al pedirlo
  const [fr, setFr] = useState({ incluir: '', excluir: '', tipos: '' });   // borrador de la regla de productos frágiles
  React.useEffect(() => { if (r?.fragil) setFr({ incluir: r.fragil.incluir, excluir: r.fragil.excluir, tipos: r.fragil.tipos }); }, [JSON.stringify(r?.fragil && [r.fragil.incluir, r.fragil.excluir, r.fragil.tipos])]);
  const guardarFragil = async () => { try { await api.put('/api/log-osr/fragil', fr); toast('Regla de productos frágiles guardada.'); recargar(); } catch (e) { toast(e.message, true); } };
  const set = (k) => (v) => setF({ ...f, [k]: v });
  const recargar = () => setRec((x) => x + 1);

  const guardarCriterio = async () => {
    try { await api.put('/api/log-osr/params', { fullMin: sim.fullMin === '' ? r.prm.fullMin : sim.fullMin, exigirCub: sim.exigirCub === '' ? r.prm.exigirCub : sim.exigirCub }); setSim({ fullMin: '', exigirCub: '' }); toast('Criterio guardado.'); recargar(); }
    catch (e) { toast(e.message, true); }
  };
  const cambiarPolitica = async (tipo, politica) => { try { await api.put('/api/log-osr/politica', { tipo, politica }); recargar(); } catch (e) { toast(e.message, true); } };
  const marcarError = async (sku, tipo) => { try { await api.put('/api/log-osr/error', { sku, tipo }); recargar(); } catch (e) { toast(e.message, true); } };
  const manual = async (sku, valor) => { try { await api.put('/api/log-osr/manual', { sku, valor }); recargar(); } catch (e) { toast(e.message, true); } };
  const subir = (ref, ruta, ok) => async (e) => {
    const file = e.target.files?.[0]; e.target.value = '';
    if (!file) return;
    try { const fd = new FormData(); fd.append('archivo', file); const x = await api.post(ruta, fd); toast(ok(x)); recargar(); } catch (er) { toast(er.message, true); }
  };

  // encabezado que ordena en el servidor (la lista es de 500 filas de miles): 1.er clic A→Z, 2.º Z→A
  const Th = ({ k, num, title, children }) => {
    const act = f.orden === k;
    return <th className={num ? 'num' : undefined} title={title || 'Clic para ordenar A→Z; otra vez, Z→A'} aria-sort={act ? (f.dir === 'asc' ? 'ascending' : 'descending') : 'none'} style={{ cursor: 'pointer', userSelect: 'none', whiteSpace: 'normal', lineHeight: 1.25, verticalAlign: 'bottom', overflow: 'visible', textOverflow: 'clip', position: 'sticky', top: 0, zIndex: 1, paddingRight: 16 }}
      onClick={() => setF({ ...f, orden: k, dir: act && f.dir === 'asc' ? 'desc' : 'asc' })}>{children}<span style={{ position: 'absolute', right: 4, top: '50%', transform: 'translateY(-50%)', opacity: act ? 1 : 0.3 }}>{act ? (f.dir === 'asc' ? '▲' : '▼') : '↕'}</span></th>;
  };
  const modoMarca = f.modoMarca === 'criterio' ? 'criterio' : 'archivo';
  const dm = r?.dash?.[modoMarca];
  const totalSku = r?.tot?.skus || 0;
  // desde una tarjeta: deja solo ese filtro y baja a la lista
  const irLista = (extra) => { setF({ ...f, tipo: '', depto: '', familia: '', clase: '', estado: '', extraer: '', osr: '', marca: '', cubicado: '', buscar: '', modoMarca, ...extra }); setTimeout(() => document.getElementById('lo-lista')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 80); };
  const tile = (k, v, cls = '', n = '') => <div className={'kpi ' + cls}><div className="k">{k}</div><div className="v">{v}</div>{n && <div className="n">{n}</div>}</div>;
  const prm = r?.prm;
  const fullMin = sim.fullMin === '' ? (prm?.fullMin ?? 10) : sim.fullMin;
  const exigir = sim.exigirCub === '' ? (prm?.exigirCub ?? true) : sim.exigirCub;
  const hayCambio = r && (sim.fullMin !== '' && Number(sim.fullMin) !== prm.fullMin || sim.exigirCub !== '' && sim.exigirCub !== prm.exigirCub);
  // el Excel lleva los mismos filtros y orden de la pantalla
  const excel = urlApi('/api/log-osr/excel' + qs(pedir));   // los mismos parámetros de la tabla (clase incluida)

  return (
    <>
      <div className="top">
        <h1>Datos Logísticos OSR</h1>
        {r && !r.vacio && <a className="btn primary" href={excel} title="Con filtros: trae solo los SKU que estás viendo. Sin filtros: el reporte completo.">{['estado', 'clase', 'extraer', 'marca', 'cubicado', 'osr', 'depto', 'familia', 'tipo', 'buscar'].some((k) => f[k]) ? `Exportar a Excel (${fmt(r.nFiltrados)} filtrados)` : 'Exportar a Excel'}</a>}
      </div>
      <div className="sec">
        <p className="note" style={{ marginTop: 0 }}>Criterio de Logística OSR por SKU. No hay un maestro de materiales: cada stock del inicio de la jornada que se carga actualiza esta base (atributos del SKU y valor de LOGISTICA_OSR del archivo) y queda el historial de cambios. Un SKU es <b>Y</b> según su <b>ajuste manual</b>; si no tiene, según la <b>política de su tipo de producto</b>: <i>siempre apto</i>, <i>nunca apto</i> o <i>evaluar</i> (cubicado y FULL mínimo, las unidades que caben en un tote entero).</p>
        <div className="row" style={{ gap: 14, alignItems: 'flex-end', flexWrap: 'wrap', margin: '10px 0' }}>
          <div><label className="lbl" htmlFor="lo-full" title="Unidades por tote entero (columna FULL) desde las que un SKU de un tipo «Evaluar» es apto">FULL mínimo (u. por tote)</label>
            <input id="lo-full" type="number" min="0" className="w90" value={fullMin} onChange={(e) => setSim({ ...sim, fullMin: e.target.value })} /></div>
          <label className="inline" style={{ fontSize: 13 }}><input type="checkbox" checked={exigir} onChange={(e) => setSim({ ...sim, exigirCub: e.target.checked })} /> Exigir CUBICADO = SI (tipos «Evaluar»)</label>
          {hayCambio && <><button className="btn primary sm" onClick={guardarCriterio}>Guardar criterio</button><button className="btn sm" onClick={() => setSim({ fullMin: '', exigirCub: '' })}>Descartar</button><span className="note">Simulación sin guardar</span></>}
          <span style={{ flex: 1 }} />
          <div className="row" style={{ gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            {r && !r.vacio && <>
              <button className="btn sm" onClick={() => setVerRegla(!verRegla)} aria-expanded={verRegla}>{verRegla ? 'Ocultar la regla' : 'Ver y editar regla'}</button>
              <button className="btn sm" onClick={() => set('estado')('FRAGIL')} title="Ver la lista de SKU frágiles">Ver los SKU frágiles</button>
              <button className="btn sm" onClick={() => setVerPolitica(!verPolitica)} aria-expanded={verPolitica}>{verPolitica ? 'Ocultar las políticas' : 'Ver y editar políticas'}</button>
            </>}
            <button className="btn sm" onClick={() => archStock.current?.click()} title="Actualiza la base con un archivo de stock sin cargarlo como jornada">Actualizar desde un stock…</button>
            <button className="btn sm" onClick={() => archAjuste.current?.click()} title="Archivo con SKU y una columna Estado / Ajuste con Y o N">Importar ajustes manuales…</button>
            <input ref={archStock} type="file" accept=".xlsx,.xls,.csv" hidden onChange={subir(archStock, '/api/log-osr/stock', (x) => `${fmt(x.skus)} SKU actualizados desde ${x.archivo}${x.cambios ? ` · ${fmt(x.cambios)} cambios de valor` : ''}.`)} />
            <input ref={archAjuste} type="file" accept=".xlsx,.xls,.csv" hidden onChange={subir(archAjuste, '/api/log-osr/ajustes', (x) => `${fmt(x.aplicados)} ajustes aplicados${x.sinMaestro ? ` · ${fmt(x.sinMaestro)} SKU no están en la base` : ''}${x.conflictivos ? ` · ${fmt(x.conflictivos)} con valores contradictorios (omitidos)` : ''}.`)} />
          </div>
          {cargando && <span className="note">Calculando…</span>}
        </div>

        {r?.vacio && <div className="alert warn">La base Log_OSR está vacía. Carga el stock del inicio de la jornada (Asignación del día) o usa «Actualizar desde un stock…» con un archivo que traiga TIPO_PRODUCTO, DESC_SUBDEPTO, DESC_FAMILIA, CUBICADO y FULL.</div>}
        {r && !r.vacio && (
          <>
            <p className="note">Base al {fFecha(r.ultima)}{r.ultimoArchivo ? ` · ${r.ultimoArchivo}` : ''}.{r.skusFuera > 0 ? ` ${fmt(r.skusFuera)} SKU de cargas anteriores ya no aparecen en el último stock.` : ''}{r.cambios[0] ? ` Último cambio de valores en el archivo: ${fFecha(r.cambios[0].fecha)} (${fmt(r.cambios[0].n)} SKU).` : ''}</p>
            <style>{`.lo-card { border: 1px solid var(--line); border-radius: 12px; padding: 14px 16px; background: var(--panel); }
              .lo-lbl { font-size: 11px; letter-spacing: .06em; text-transform: uppercase; color: var(--muted); font-weight: 600; }
              .lo-num { font-size: 30px; font-weight: 700; line-height: 1.15; }
              .lo-fila { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; width: 100%; padding: 7px 4px; margin: 0; background: none; border: 0; border-top: 1px solid var(--line); font: inherit; font-size: 13px; text-align: left; color: inherit; cursor: pointer; }
              .lo-fila:hover { background: var(--bg); }
              .lo-fila b { font-size: 15px; }
              .lo-grid { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(250px, 1fr)); margin-top: 12px; }`}</style>
            <div className="row spread" style={{ alignItems: 'center', margin: '10px 0 0', flexWrap: 'wrap', gap: 8 }}>
              <h3 style={{ margin: 0 }}>Marcas de Logística OSR</h3>
              <div className="chips">
                <button className="chip" aria-pressed={modoMarca === 'archivo'} onClick={() => set('modoMarca')('archivo')} title="Valor de LOGISTICA_OSR tal como viene en el último stock">Marca del archivo</button>
                <button className="chip" aria-pressed={modoMarca === 'criterio'} onClick={() => set('modoMarca')('criterio')} title="Resultado de este criterio: ajuste manual, producto frágil, política del tipo, cubicado y FULL">Según el criterio</button>
              </div>
            </div>
            {r.distribucion?.cargada
              ? <p className="note" style={{ margin: '6px 0 0' }}>Stock y totes del OSR según la <b>Distribución de totes OSR</b> «{r.distribucion.archivo}» (cargada el {fFecha(r.distribucion.cargado)}): {fmt(r.distribucion.skus)} SKU y {fmt(r.distribucion.totes)} totes equivalentes (FULL + HALF/2 + QUARTER/4). Validación contra el último stock: {fmt(r.distribucion.fueraDelStock)} SKU de la distribución no están en el stock ({fmt(r.distribucion.fueraTotes)} totes), {fmt(r.distribucion.stockWmsSinDist)} SKU con stock en OSR en el stock no están en la distribución y {fmt(r.distribucion.difStock)} difieren en unidades.</p>
              : <p className="note" style={{ margin: '6px 0 0', color: 'var(--warn)' }}>No hay una Distribución de totes OSR cargada (Datos): los totes se cuentan como una ubicación por SKU del stock, que subestima los totes reales.</p>}
            <div className="lo-grid" style={{ gridTemplateColumns: 'minmax(220px, 1fr) minmax(320px, 3fr)' }}>
              <div className="lo-card"><div className="lo-lbl">SKU en el último stock</div><div className="lo-num">{fmt(totalSku)}</div>
                <div className="note" style={{ margin: '4px 0 0' }}>{modoMarca === 'criterio' ? 'Marca según el criterio' : 'Marca tal como viene en el archivo'}</div></div>
              <div className="lo-card"><div className="lo-lbl">Distribución de las marcas</div>
                <div style={{ display: 'flex', height: 22, borderRadius: 6, overflow: 'hidden', margin: '10px 0 8px', background: 'var(--line)' }} role="img" aria-label="Distribución de SKU por marca">
                  {[['Y', 'var(--good)'], ['N', 'var(--bad)'], ['REV', 'var(--warn)'], ['OTRO', 'var(--muted)']].map(([k, c]) => dm[k].skus > 0 && <div key={k} title={`${NOM_MARCA[k]}: ${fmt(dm[k].skus)}`} style={{ width: `${dm[k].skus / (totalSku || 1) * 100}%`, background: c, minWidth: 2 }} />)}
                </div>
                <div className="row" style={{ gap: 18, flexWrap: 'wrap', fontSize: 13 }}>
                  {[['Y', 'var(--good)'], ['N', 'var(--bad)'], ['REV', 'var(--warn)'], ['OTRO', 'var(--muted)']].filter(([k]) => dm[k].skus > 0 || k !== 'OTRO').map(([k, c]) => (
                    <span key={k}><i style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 3, background: c, marginRight: 6 }} />{NOM_MARCA[k]}: <b>{fmt(dm[k].skus)}</b> ({fmt(dm[k].skus / (totalSku || 1) * 100, 1)}%)</span>))}
                </div>
              </div>
            </div>
            <div className="lo-grid">
              {[['Y', 'Marca Y (aptos para OSR)', 'var(--good)', 'Con stock en OSR: ya están en el OSR. Sin stock en OSR: aptos que aún no se ingresan.'],
                ['N', 'Marca N (no aptos)', 'var(--bad)', 'Con stock en OSR: hay que extraerlos del OSR o cambiarles la marca.'],
                ['REV', 'En revisión', 'var(--warn)', modoMarca === 'criterio' ? 'Con el criterio todo SKU queda en Y o N.' : 'Con stock en OSR: hay que extraerlos del OSR o cambiarles la marca.']].map(([k, tit, col, ayuda]) => (
                <div key={k} className="lo-card" style={{ borderTop: `4px solid ${col}` }}>
                  <div className="lo-lbl">{tit}</div>
                  <div className="lo-num" style={{ color: col }}>{fmt(dm[k].skus)}</div>
                  <div className="note" style={{ margin: '0 0 8px' }}>{fmt(dm[k].skus / (totalSku || 1) * 100, 1)}% de los SKU</div>
                  <button className="lo-fila" onClick={() => irLista({ marca: k, osr: 'CON' })} disabled={!dm[k].skus} title="Ver estos SKU en la lista"><span>Con stock en OSR</span><span><b style={{ color: k !== 'Y' && dm[k].conOsr ? 'var(--bad)' : undefined }}>{fmt(dm[k].conOsr)}</b> <span className="note" style={{ margin: 0 }} title="Totes equivalentes según la Distribución de totes OSR">· {fmt(dm[k].totes)} totes</span></span></button>
                  <button className="lo-fila" onClick={() => irLista({ marca: k, osr: 'SIN' })} disabled={!dm[k].skus} title="Ver estos SKU en la lista"><span>Sin stock en OSR</span><b>{fmt(dm[k].sinOsr)}</b></button>
                  <div className="note" style={{ margin: '8px 0 0' }}>{ayuda}</div>
                </div>))}
            </div>

            <div className="lo-card" style={{ marginTop: 12 }}>
              <div className="row spread" style={{ alignItems: 'baseline', flexWrap: 'wrap', gap: 8 }}>
                <div className="lo-lbl">Cubicado</div>
                <span className="note" style={{ margin: 0 }}>{fmt(r.cubicado.SI / (totalSku || 1) * 100, 1)}% de los SKU está cubicado</span>
              </div>
              <div style={{ display: 'flex', height: 22, borderRadius: 6, overflow: 'hidden', margin: '8px 0', background: 'var(--line)' }} role="img" aria-label="SKU cubicados y no cubicados">
                {[['SI', 'var(--good)'], ['NO', 'var(--bad)'], ['SD', 'var(--muted)']].map(([k, c]) => r.cubicado[k] > 0 && <div key={k} title={`${k === 'SI' ? 'Cubicados' : k === 'NO' ? 'No cubicados' : 'Sin dato'}: ${fmt(r.cubicado[k])}`} style={{ width: `${r.cubicado[k] / (totalSku || 1) * 100}%`, background: c, minWidth: 2 }} />)}
              </div>
              <div className="row" style={{ gap: 22, flexWrap: 'wrap', fontSize: 13, marginBottom: 6 }}>
                <button className="lo-fila" style={{ width: 'auto', border: 0, padding: 0 }} onClick={() => irLista({ cubicado: 'SI' })} title="Ver los SKU cubicados"><i style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 3, background: 'var(--good)', marginRight: 6 }} />Cubicados: <b style={{ marginLeft: 4 }}>{fmt(r.cubicado.SI)}</b> <span className="note" style={{ margin: '0 0 0 6px' }}>({fmt(r.cubicado.conOsr.SI)} con stock en OSR)</span></button>
                <button className="lo-fila" style={{ width: 'auto', border: 0, padding: 0 }} onClick={() => irLista({ cubicado: 'NO' })} title="Ver los SKU no cubicados"><i style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 3, background: 'var(--bad)', marginRight: 6 }} />No cubicados: <b style={{ marginLeft: 4 }}>{fmt(r.cubicado.NO)}</b> <span className="note" style={{ margin: '0 0 0 6px' }}>({fmt(r.cubicado.conOsr.NO)} con stock en OSR)</span></button>
                {r.cubicado.SD > 0 && <span><i style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 3, background: 'var(--muted)', marginRight: 6 }} />Sin dato: <b>{fmt(r.cubicado.SD)}</b></span>}
              </div>
              <div className="tbl"><table style={{ width: '100%', fontSize: 12.5 }}>
                <thead><tr><th style={{ textAlign: 'left' }}>Cubicado por marca ({modoMarca === 'criterio' ? 'criterio' : 'archivo'})</th><th className="num">Cubicados</th><th className="num">No cubicados</th><th className="num">% cubicado</th></tr></thead>
                <tbody>{[['Y', 'Marca Y'], ['N', 'Marca N'], ['REV', 'En revisión']].filter(([k]) => dm[k].skus > 0).map(([k, t]) => (
                  <tr key={k}><td>{t}</td>
                    <td className="num"><button className="lo-fila" style={{ width: 'auto', border: 0, padding: 0, display: 'inline' }} onClick={() => irLista({ marca: k, cubicado: 'SI' })}><b>{fmt(dm[k].cub.SI)}</b></button></td>
                    <td className="num"><button className="lo-fila" style={{ width: 'auto', border: 0, padding: 0, display: 'inline' }} onClick={() => irLista({ marca: k, cubicado: 'NO' })}><b style={{ color: dm[k].cub.NO ? 'var(--bad)' : undefined }}>{fmt(dm[k].cub.NO)}</b></button></td>
                    <td className="num">{fmt(dm[k].skus ? dm[k].cub.SI / dm[k].skus * 100 : 0, 1)}%</td></tr>))}</tbody>
              </table></div>
            </div>


            <h3 style={{ margin: '16px 0 6px' }}>Productos frágiles (nunca aptos)</h3>
            <p className="note" style={{ marginTop: 0 }}>Las sombras, paletas, blush, bronzers, iluminadores y polvos prensados se quiebran con el movimiento del OSR: quedan en <b>N</b> sin importar su tipo, cubicado ni FULL. Se detectan por palabras al inicio de la descripción, dentro de los tipos de producto indicados; las palabras de exclusión descartan líquidos, lápices, cremas, brochas, etc. Si un SKU no corresponde, se corrige con el ajuste manual (Y).</p>
            <div className="lo-grid">
              <button className="lo-card lo-fila" style={{ ...tarjetaBtn, borderTop: '4px solid var(--warn)' }} onClick={() => irLista({ estado: 'FRAGIL' })} title="Ver los SKU frágiles"><div className="lo-lbl">SKU frágiles</div><div className="lo-num">{fmt(r.fragil.skus)}</div><div className="note" style={{ margin: 0 }}>detectados con esta regla</div></button>
              <button className="lo-card lo-fila" style={{ ...tarjetaBtn, borderTop: '4px solid var(--warn)' }} onClick={() => irLista({ estado: 'FRAGIL', marca: 'Y' })} title="Ver los frágiles con Y en el archivo"><div className="lo-lbl">Frágiles con Y en el archivo</div><div className="lo-num" style={{ color: r.fragil.conYArchivo ? 'var(--warn)' : undefined }}>{fmt(r.fragil.conYArchivo)}</div><div className="note" style={{ margin: 0 }}>deberían pasar a N</div></button>
              <button className="lo-card lo-fila" style={{ ...tarjetaBtn, borderTop: '4px solid var(--bad)' }} onClick={() => irLista({ extraer: 'AUTO' })} title="Ver los frágiles con stock en OSR"><div className="lo-lbl">Frágiles a extraer del OSR</div><div className="lo-num" style={{ color: r.fragil.conStockOsr ? 'var(--bad)' : undefined }}>{fmt(r.fragil.conStockOsr)}</div><div className="note" style={{ margin: 0 }}>con stock en OSR · {fmt(r.fragil.totes, 1)} totes ocupados</div></button>
            </div>
            {verRegla && (<div className="row" style={{ gap: 12, alignItems: 'flex-end', flexWrap: 'wrap', margin: '10px 0', padding: 10, border: '1px solid var(--line)', borderRadius: 8 }}>
              <div style={{ flex: '1 1 320px' }}><label className="lbl" htmlFor="fr-i">Palabras que identifican un producto frágil</label><textarea id="fr-i" rows={3} style={{ width: '100%' }} value={fr.incluir} onChange={(e) => setFr({ ...fr, incluir: e.target.value })} /></div>
              <div style={{ flex: '1 1 320px' }}><label className="lbl" htmlFor="fr-e">Palabras que lo descartan (no es frágil)</label><textarea id="fr-e" rows={3} style={{ width: '100%' }} value={fr.excluir} onChange={(e) => setFr({ ...fr, excluir: e.target.value })} /></div>
              <div style={{ flex: '0 1 200px' }}><label className="lbl" htmlFor="fr-t">Tipos de producto</label><input id="fr-t" style={{ width: '100%' }} value={fr.tipos} onChange={(e) => setFr({ ...fr, tipos: e.target.value })} /></div>
              <button className="btn primary sm" onClick={guardarFragil} disabled={fr.incluir === r.fragil.incluir && fr.excluir === r.fragil.excluir && fr.tipos === r.fragil.tipos}>Guardar regla</button>
            </div>)}

            {verPolitica && <h3 style={{ margin: '16px 0 6px' }}>Política por tipo de producto</h3>}
            {verPolitica && (<><p className="note" style={{ marginTop: 0 }}>La política inicial de un tipo nuevo sale de cuántos de sus SKU tienen Y en el archivo (90% o más = siempre apto, menos de 10% = nunca apto, el resto = evaluar). Corrígela aquí; se guarda al elegirla. Clic en un tipo para ver sus SKU.</p>
            <div className="tbl" style={{ maxHeight: 360 }}><table>
              <thead><tr><th>Tipo de producto</th><th>Política</th><th className="num">SKU</th><th className="num">Y en el archivo</th><th className="num">Y según el criterio</th><th className="num">Deberían ser Y</th><th className="num">Sobra la Y</th><th className="num">Manuales</th></tr></thead>
              <tbody>{r.tipos.map((t) => (
                <tr key={t.tipo} className={f.tipo === t.tipo ? 'sel' : ''}>
                  <td style={{ cursor: 'pointer' }} onClick={() => set('tipo')(f.tipo === t.tipo ? '' : t.tipo)} title="Filtrar la lista por este tipo">{t.tipo}</td>
                  <td><select value={t.politica} aria-label={`Política de ${t.tipo}`} disabled={t.tipo === '(sin tipo)'} onChange={(e) => cambiarPolitica(t.tipo, e.target.value)}>{Object.entries(POL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></td>
                  <td className="num">{fmt(t.skus)}</td><td className="num">{fmt(t.yArchivo)}</td><td className="num"><b>{fmt(t.yFinal)}</b></td>
                  <td className="num">{t.faltaY ? <b style={{ color: 'var(--warn)' }}>{fmt(t.faltaY)}</b> : '—'}</td><td className="num">{t.sobraY ? <b style={{ color: 'var(--bad)' }}>{fmt(t.sobraY)}</b> : '—'}</td><td className="num">{t.manuales || '—'}</td>
                </tr>))}</tbody>
            </table></div></>)}

            <div id="lo-lista" style={{ margin: '20px 0 10px', scrollMarginTop: 70 }}>
              <style>{`.lo-filtros { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 10px 14px; align-items: end; padding: 12px; border: 1px solid var(--line); border-radius: 10px; background: var(--panel); }
                .lo-filtros > div > select, .lo-filtros > div > input { width: 100%; height: 36px; box-sizing: border-box; font-size: 13px; }
                .lo-filtros > div > div > .chip { width: 100%; height: 36px; box-sizing: border-box; border-radius: 8px; display: flex; justify-content: space-between; align-items: center; padding: 0 10px; font-size: 13px; text-align: left; }
                .lo-filtros > div > .lbl { display: block; margin-bottom: 4px; }
                .lo-filtros input[type="checkbox"] { width: 16px; height: 16px; flex: 0 0 auto; margin: 0; }
                .lo-filtros label.inline { align-items: center; gap: 8px; padding: 5px 4px; margin: 0; cursor: pointer; text-transform: none; letter-spacing: normal; }`}</style>
              <div className="row spread" style={{ alignItems: 'center', marginBottom: 8, flexWrap: 'wrap', gap: 8 }}>
                <div className="row" style={{ gap: 10, alignItems: 'center' }}>
                  <h3 style={{ margin: 0 }}>SKU</h3>
                  {f.tipo && <button className="chip" aria-pressed onClick={() => set('tipo')('')}>Tipo: {f.tipo} ✕</button>}
                </div>
                <button className="btn sm" onClick={() => setF({ ...f, tipo: '', depto: '', estado: '', osr: '', clase: '', extraer: '', marca: '', cubicado: '', familia: '', buscar: '' })} title="Quita todos los filtros">Limpiar filtros</button>
              </div>
              <div className="lo-filtros">
                <div><label className="lbl">Situación</label><select value={f.estado} onChange={(e) => set('estado')(e.target.value)} aria-label="Situación">
                  <option value="DIF">Solo diferencias</option><option value="">Todos</option><option value="FALTA_Y">Deberían ser Y</option><option value="SOBRA_Y">Sobra la Y</option>
                  <option value="FRAGIL">Productos frágiles</option><option value="MANUAL">Con ajuste manual</option><option value="CAMBIO">Cambiaron en el archivo</option><option value="FUERA">Fuera del último stock</option></select></div>
                <div><label className="lbl">Clase ABC/XYZ</label><SelDeptos etiqueta="Clase" opciones={CLASES_OPC.map((c) => ({ depto: c }))} sel={clasesSel} buscarTexto="Buscar clase" vacio="Ninguna clase coincide."
                  onToggle={(c) => set('clase')((clasesSel.includes(c) ? clasesSel.filter((x) => x !== c) : [...clasesSel, c]).join('|'))} onLimpiar={() => set('clase')('')} /></div>
                <div><label className="lbl">Extraer del OSR</label><select value={f.extraer || ''} onChange={(e) => set('extraer')(e.target.value)} aria-label="Extraer del OSR"><option value="">Con y sin extraer</option><option value="CON">SKU a extraer del OSR ({fmt(r.conExtraer)})</option><option value="AUTO">Frágiles con stock en OSR ({fmt(r.extraerAuto)})</option><option value="MANUAL">Marcados a mano</option><option value="SIN">Sin extraer</option></select></div>
                <div><label className="lbl">Marca ({modoMarca === 'criterio' ? 'criterio' : 'archivo'})</label><select value={f.marca || ''} onChange={(e) => set('marca')(e.target.value)} aria-label="Marca"><option value="">Todas</option><option value="Y">Y</option><option value="N">N</option><option value="REV">En revisión</option></select></div>
                <div><label className="lbl">Cubicado</label><select value={f.cubicado || ''} onChange={(e) => set('cubicado')(e.target.value)} aria-label="Cubicado"><option value="">Todos</option><option value="SI">Cubicados</option><option value="NO">No cubicados</option></select></div>
                <div><label className="lbl">Stock en OSR</label><select value={f.osr || ''} onChange={(e) => set('osr')(e.target.value)} aria-label="Stock en OSR"><option value="">Con y sin stock en OSR</option><option value="CON">Con stock en OSR</option><option value="SIN">Sin stock en OSR</option></select></div>
                <div><label className="lbl">Depto</label><select value={f.depto} onChange={(e) => setF({ ...f, depto: e.target.value, familia: '' })} aria-label="Depto"><option value="">Todos los deptos</option>{r.deptos.map((d) => <option key={d}>{d}</option>)}</select></div>
                <div><label className="lbl">Familia</label><select value={f.familia || ''} onChange={(e) => set('familia')(e.target.value)} aria-label="Familia"><option value="">Todas las familias</option>{(r.familias || []).map((d) => <option key={d}>{d}</option>)}</select></div>
                <div><label className="lbl">Buscar</label><input type="search" placeholder="SKU o descripción" value={f.buscar} onChange={(e) => set('buscar')(e.target.value)} /></div>
              </div>
            </div>
            <div className="tbl" style={{ maxHeight: 460 }}><table className="lo-tabla" style={{ width: '100%', tableLayout: 'fixed', fontSize: 12 }}>
              <style>{`.lo-tabla th { text-align: center !important; }
                .lo-tabla td:is(:nth-child(1), :nth-child(3), :nth-child(9), :nth-child(10), :nth-child(11), :nth-child(12), :nth-child(13), :nth-child(14), :nth-child(15), :nth-child(16)) { text-align: center !important; }
                .lo-tabla td:nth-child(1) img, .lo-tabla td .chips { margin-left: auto; margin-right: auto; justify-content: center; }`}</style>
              <colgroup>{[46, 84, 66, '14%', '9%', '8%', '9%', '9%', 46, 48, 62, 62, 82, 62, 92, 58].map((w, i) => <col key={i} style={{ width: w }} />)}</colgroup>
              <thead><tr>
                <th style={{ whiteSpace: 'normal', verticalAlign: 'bottom' }}>Foto</th><Th k="sku">SKU</Th><Th k="clase" title="Clasificación ABC-XYZ vigente">ABC/XYZ</Th><Th k="desc">Descripción</Th><Th k="depto">Depto</Th><Th k="tipo">Tipo</Th><Th k="subdepto">Subdepto</Th><Th k="familia">Familia</Th>
                <Th k="cubicado" title="CUBICADO">Cub.</Th><Th k="full" num title="Unidades por tote entero">FULL</Th><Th k="stockOsr" num title="Unidades del SKU en OSR según el último stock">Stock OSR</Th><Th k="totes" num title="Totes equivalentes que el SKU ocupa en el OSR (FULL + HALF/2 + QUARTER/4) según la Distribución de totes OSR">Totes OSR</Th>
                <Th k="archivo" title="Marca actual: el valor de Logística OSR en el último stock cargado">Actual</Th><Th k="final" title="Resultado del criterio (política, cubicado y FULL, producto frágil o ajuste manual). Al pasar el mouse por el valor se ve el motivo">Regla</Th><Th k="manual">Ajuste manual</Th><Th k="extraer" title="SKU que se deben extraer del OSR: los productos frágiles con stock en OSR se marcan solos; el resto se marca a mano">Extraer</Th></tr></thead>
              <tbody>{r.detalle.map((x) => (
                <tr key={x.sku}>
                  <td>{x.imagen ? <a href={x.imagen} target="_blank" rel="noreferrer" title="Ver la foto grande"><img src={miniatura(x.imagen)} alt={x.sku} loading="lazy" width="38" height="50" style={{ objectFit: 'cover', borderRadius: 4, display: 'block' }} onError={(e) => { e.currentTarget.style.visibility = 'hidden'; }} /></a> : '—'}</td>
                  <td className="mono">{x.sku}</td>
                  <td>{x.clase ? <span className={'pill ' + tono(x.clase)}>{x.clase}</span> : '—'}</td>
                  <td className="wrap">{x.desc}</td><td className="wrap">{x.depto}</td><td className="wrap">{x.tipo}</td><td className="wrap">{x.subdepto}</td><td className="wrap">{x.familia}</td>
                  <td>{x.cubicado || '—'}</td><td className="num">{x.full === null ? '—' : fmt(x.full)}</td><td className="num">{x.stockOsr === null ? '—' : x.stockOsr > 0 ? <b>{fmt(x.stockOsr)}</b> : 0}</td><td className="num">{x.totes === null ? '—' : x.totes > 0 ? <b>{fmt(x.totes, x.totes % 1 ? 2 : 0)}</b> : 0}</td>
                  <td>{x.archivo || '—'}{x.cambio && <div className="note" style={{ margin: 0 }} title={`Cambió el ${fFecha(x.cambio)}`}>antes {x.anterior || '—'}</div>}</td><td title={`${TXT_EST[x.estado]} · ${x.motivo}`}><b>{x.final}</b></td>
                  <td><select value={x.manual || ''} aria-label={`Ajuste manual del SKU ${x.sku}`} onChange={(e) => manual(x.sku, e.target.value)} style={{ width: '100%', fontWeight: x.manual ? 700 : 400, borderColor: x.manual ? 'var(--accent)' : undefined }} title="Fija Y o N a mano; manda sobre la regla"><option value="">Sin ajuste</option><option value="Y">Y</option><option value="N">N</option></select></td>
                  <td style={{ textAlign: 'center' }}><input type="checkbox" checked={!!x.extraer} disabled={x.extraerAuto} aria-label={`Extraer el SKU ${x.sku} del OSR`} title={x.extraerAuto ? 'Producto frágil con stock en OSR: se debe extraer (para dejarlo, fíjele Y en el ajuste manual)' : 'Marcar para extraer el SKU del OSR'} onChange={(e) => marcarError(x.sku, e.target.checked ? 'Marcado' : '')} /></td>
                </tr>))}</tbody>
            </table></div>
            <p className="note">{r.nFiltrados > r.detalle.length ? `Se muestran ${fmt(r.detalle.length)} de ${fmt(r.nFiltrados)} SKU. El Excel trae todos los que cumplen los filtros.` : `${fmt(r.nFiltrados)} SKU.`}</p>
          </>
        )}
      </div>
    </>
  );
}
