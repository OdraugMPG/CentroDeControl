// Por almacenar (ruta /almacenamiento): lo pendiente por almacenar (última foto del WMS, una fila por iLPN), con filtros por ZONA, ORIGEN, AÑO, MES,
// DIA, EMPRESA_USUARIO, LEVEL, DESC_DEPTO, TEMPORADA, CD_DESDE y CD. La antigüedad se mide desde FECHA_CREAC hasta la carga.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useCarga } from '../../lib/contexto.jsx';
import { api, API_URL } from '../../lib/api.js';
import { Kpis, Card, Cargando, PageHead, Segmentador } from '../../components/ui.jsx';
import Grafico from '../../components/Grafico.jsx';
import { N, pctf, css, fechaHora } from '../../lib/fmt.js';
import { TablaOrden, Barra } from './Recepcion.jsx';
import { GruposFiltro, useSeleccionFija } from '../../components/GruposFiltro.jsx';
import { useRecordado } from '../../lib/recordar.js';

const MESES = ['ENERO', 'FEBRERO', 'MARZO', 'ABRIL', 'MAYO', 'JUNIO', 'JULIO', 'AGOSTO', 'SEPTIEMBRE', 'OCTUBRE', 'NOVIEMBRE', 'DICIEMBRE'];
// orden de las opciones: numérico si todas son números, por mes si son nombres de mes, si no alfabético
const ordenar = (vals) => {
  const n = (v) => (/^\d+(\.\d+)?$/.test(v) ? Number(v) : MESES.indexOf(String(v).toUpperCase()) >= 0 ? MESES.indexOf(String(v).toUpperCase()) + 1 : null);
  return vals.every((v) => n(v) !== null) ? vals.slice().sort((a, b) => n(a) - n(b)) : vals.slice().sort((a, b) => a.localeCompare(b));
};
// antigüedad en horas a texto
const edadTxt = (h) => (h === null || h === undefined ? '—' : h < 1 ? `${Math.round(h * 60)} min` : h < 48 ? `${N(h)} h` : `${(h / 24).toFixed(1).replace('.', ',')} días`);
const COLORES_TRAMO = ['--teal', '--teal', '--green', '--yellow', '--yellow', '--red', '--red'];
const $ = (v) => `$${N(v)}`;

// Tabla de un corte (zona, origen, CD…) con participación, antigüedad y costo
// filtrable: selección múltiple propia de la tarjeta (solo filtra esta tabla) con una fila de total de lo elegido
function Corte({ titulo, filas, tot, className = 's6', vacio, max = 12, hint, filtrable = false }) {
  const [sel, setSel] = useRecordado(`porAlmacenar:corte:${titulo}`, () => new Set());
  const conPart = filas.map((x) => ({ ...x, part: tot.unidades ? x.unidades / tot.unidades : 0 })).filter((x) => !sel.size || sel.has(x.v));
  const sumar = (k) => conPart.reduce((s, x) => s + (Number(x[k]) || 0), 0);
  const pie = sel.size > 0 && conPart.length > 0 ? { v: `Total (${conPart.length})`, unidades: sumar('unidades'), part: tot.unidades ? sumar('unidades') / tot.unidades : 0, ilpns: sumar('ilpns'), skus: null,
    edad_prom: sumar('unidades') ? conPart.reduce((s, x) => s + (x.edad_prom || 0) * x.unidades, 0) / sumar('unidades') : null, edad_max: Math.max(...conPart.map((x) => x.edad_max || 0)), costo: sumar('costo') } : null;
  return (
    <Card className={className} title={titulo} hint={hint} actions={filtrable && <span className="filtros-compactos">
      <Segmentador label={`Elegir ${titulo.toLowerCase()}`} valores={filas.map((x) => x.v).sort((a, b) => String(a).localeCompare(String(b), 'es', { numeric: true }))} sel={sel}
        etiqueta={(v) => (v === vacio ? 'Sin dato' : v)} onChange={setSel} />
      {sel.size > 0 && <button type="button" className="ghost sm" onClick={() => setSel(new Set())}>Quitar ({sel.size})</button>}</span>}>
      <TablaOrden filas={conPart} inicial={['unidades', -1]} max={sel.size ? Math.max(max, conPart.length) : max} clave={(x) => x.v} pie={pie} cols={[
        ['v', titulo, false, (v) => (v === vacio ? <span className="muted">Sin dato</span> : v)], ['unidades', 'Unidades', true, N],
        ['part', '%', true, (v) => <Barra v={v} color="--yellow" />], ['ilpns', 'iLPN', true, N], ['skus', 'SKU', true, N],
        ['edad_prom', 'Antig. prom.', true, edadTxt], ['edad_max', 'Más antiguo', true, edadTxt], ['costo', 'Costo', true, $]]} />
    </Card>
  );
}

// Procesos abiertos por turno: el turno en que se creó cada iLPN pendiente (lo recibió y quedó sin almacenar), por zona
const COLOR_ZONA = ['--blue', '--violet', '--teal', '--slate', '--yellow', '--green'];
// orden de las columnas de zona en «Días con más procesos abiertos»
const ORDEN_ZONAS = ['DZI', 'ALM', '0INA', 'DZD', 'PER', 'PIA', 'EXT', 'INI', 'PJI', 'TRI', 'IAA', 'HOS', 'FIC', 'RCI', 'EM1'];
const fechaDm = (f) => (f ? `${f.slice(8, 10)}-${f.slice(5, 7)}` : 'Sin fecha');
function ProcesosTurno({ pt, vacio }) {
  const [med, setMed] = useRecordado('porAlmacenar:procesosTurno:medida', 'ilpns');
  const zonas = pt.zonas, Z = (z) => (z === vacio ? 'Sin dato' : z);
  const etq = med === 'ilpns' ? 'iLPN' : 'unidades';
  const tot = pt.turnos.reduce((s, t) => s + t[med], 0);
  const v = (t, z) => t.zonas[z]?.[med] || 0;
  const totZ = (z) => pt.turnos.reduce((s, t) => s + v(t, z), 0);
  const lider = pt.turnos.slice().sort((a, b) => b[med] - a[med])[0];
  const liderZ = (z) => pt.turnos.slice().sort((a, b) => v(b, z) - v(a, z))[0];
  if (!lider) return null;
  const datos = {
    labels: pt.turnos.map((t) => t.turno),
    datasets: zonas.map((z, i) => ({ label: Z(z), data: pt.turnos.map((t) => v(t, z)), backgroundColor: css(COLOR_ZONA[i % COLOR_ZONA.length]), borderRadius: 3, borderSkipped: false, maxBarThickness: 60 }))
  };
  // una fila por día (todos sus turnos sumados), en unidades; solo las zonas con unidades en algún día
  const dias = (pt.dias || []).map((x) => ({ ...x, ...Object.fromEntries(zonas.map((z) => [`z_${z}`, x.zonas[z]?.unidades || 0])) }));
  // orden fijo de las zonas (el de la operación); las que no están en la lista van al final, de más a menos unidades
  const pos = (z) => { const i = ORDEN_ZONAS.indexOf(String(z).toUpperCase()); return i < 0 ? ORDEN_ZONAS.length : i; };
  const zonasDia = zonas.filter((z) => dias.some((x) => x[`z_${z}`] > 0)).sort((a, b) => pos(a) - pos(b));
  // fila de totales: suma de cada zona, del total y del costo; la antigüedad promedio, ponderada por unidades
  const sumD = (k) => dias.reduce((s, x) => s + (x[k] || 0), 0);
  const uTot = sumD('unidades');
  const totalDias = { ...Object.fromEntries(zonasDia.map((z) => [`z_${z}`, sumD(`z_${z}`)])), unidades: uTot, costo: sumD('costo'),
    edad_prom: uTot ? dias.reduce((s, x) => s + (x.edad_prom || 0) * x.unidades, 0) / uTot : null };
  return (
    <Card title="Procesos abiertos por turno" actions={
      <div className="row" role="group" aria-label="Medida" style={{ gap: 6 }}>
        {[['ilpns', 'iLPN'], ['unidades', 'Unidades']].map(([k, l]) => <button key={k} type="button" className={med === k ? 'btn' : 'ghost'} aria-pressed={med === k} onClick={() => setMed(k)}>{l}</button>)}
      </div>}
      hint="Cada iLPN pendiente se asigna al turno en que se creó (FECHA_CREAC): el turno que lo recibió y lo dejó sin almacenar. AM 06 a 14 h, PM 14 a 22 h, Noche 22 a 06 h. Respeta los filtros de arriba.">
      <div className="grid">
        <div className="s5">
          <Grafico apilado alto={240} label={`Procesos abiertos por turno y zona, en ${etq}`} datos={datos} />
        </div>
        <div className="s7 tscroll">
          <table className="pt-tabla">
            <thead><tr><th>Turno</th>{zonas.map((z) => <th key={z} className="num">{Z(z)}</th>)}<th className="num">Total</th><th className="num">%</th><th className="num">Antig. prom.</th></tr></thead>
            <tbody>{pt.turnos.map((t) => (
              <tr key={t.turno}><td><b>{t.turno}</b></td>
                {zonas.map((z) => { const x = v(t, z), max = liderZ(z) === t && x > 0; return (
                  <td key={z} className={`num ${max ? 'pt-max' : ''}`} title={max ? `Turno con más ${etq} en ${Z(z)}` : undefined}>
                    {N(x)} <small className="muted">{pctf(totZ(z) ? x / totZ(z) : 0)}</small>{max && <span className="pt-tag"> ▲ mayor</span>}</td>); })}
                <td className={`num ${t === lider ? 'pt-max' : ''}`}><b>{N(t[med])}</b></td>
                <td className="num">{pctf(tot ? t[med] / tot : 0)}</td>
                <td className="num">{edadTxt(t.edad_prom)}</td></tr>))}</tbody>
            <tfoot><tr><td>Total</td>{zonas.map((z) => <td key={z} className="num">{N(totZ(z))}</td>)}<td className="num">{N(tot)}</td><td className="num">100%</td><td /></tr></tfoot>
          </table>
        </div>
      </div>
      <h4 className="dash-sub" style={{ marginTop: 12 }}>Días con más procesos abiertos <small>unidades de cada día según AÑO, MES y DIA de la base (la misma fecha de los filtros)</small></h4>
      <TablaOrden filas={dias} inicial={['unidades', -1]} max={15} clave={(x) => x.fecha || 'sin'} pie={totalDias} cols={[
        ['fecha', 'Fecha', false, fechaDm],
        ...zonasDia.map((z) => [`z_${z}`, Z(z), true, N]),
        ['unidades', 'Total', true, (v) => <b>{N(v)}</b>], ['edad_prom', 'Antig. prom.', true, edadTxt], ['costo', 'Costo', true, $]]} />
    </Card>
  );
}

export default function Pendiente({ titulo = 'Por almacenar', extra = null }) {
  // el filtro Responsable se recuerda al recargar (y tiene grupos guardados); los demás empiezan vacíos
  const [resp, setResp] = useSeleccionFija('porAlmacenar:responsable');
  const [otros, setOtros] = useRecordado('porAlmacenar:pendiente:filtros', {});
  const filtros = { ...otros, responsable: resp };
  const setFiltros = ({ responsable, ...o }) => { setOtros(o); setResp(responsable || new Set()); };
  const f = Object.fromEntries(Object.entries(filtros).filter(([, s]) => s.size).map(([k, s]) => [k, [...s]]));
  const fj = JSON.stringify(f);
  const d = useCarga(() => api.get(`/almacenamiento/pendiente${fj !== '{}' ? `?f=${encodeURIComponent(fj)}` : ''}`), [fj]);
  const r = d.data;
  if (!r) return <><PageHead title={titulo}>{extra}</PageHead><Cargando error={d.error} /></>;
  if (!r.cargado) return (
    <>
      <PageHead title={titulo} sub="Pendiente por almacenar según la foto del WMS">{extra}</PageHead>
      <p className="empty">Aún no hay una foto de lo pendiente por almacenar. Súbela en <Link to="/cargas#carga-almacenamiento">Datos, Cargas (Almacenamiento)</Link>.</p>
    </>
  );

  const t = r.tot, n = Object.keys(f).length, vacio = r.vacio;
  const tramos = r.tramos.map((l, i) => ({ l, ...(r.porTramo.find((x) => x.tramo === i) || { unidades: 0, ilpns: 0 }) }));
  return (
    <>
      <PageHead title={titulo}>
        {extra}
      </PageHead>
      <div className="filters filtros-compactos" aria-label="Filtros de pendiente por almacenar">
        {r.dims.map(([k, l]) => {
          const ops = r.opciones[k] || [];
          const seg = <Segmentador key={k} label={l} valores={ordenar(ops.map((o) => o.v))} sel={filtros[k] || new Set()}
            etiqueta={(v) => (v === vacio ? 'Sin dato' : v)} conDatos={new Set(ops.filter((o) => o.unidades > 0).map((o) => o.v))}
            onChange={(s) => setFiltros({ ...filtros, [k]: s })} />;
          return k === 'responsable' ? <span key={k} className="row" style={{ gap: 6, alignItems: 'center' }}>{seg}<GruposFiltro clave="porAlmacenar:responsable" sel={resp} onChange={setResp} /></span> : seg;
        })}
        {n > 0 && <button type="button" className="ghost" onClick={() => setFiltros({})}>Limpiar filtros ({n})</button>}
      </div>
      <Kpis items={[
        ['Unidades pendientes', N(t.unidades)],
        ['iLPN', <>{N(t.ilpns)} <small>{t.ilpns ? (t.unidades / t.ilpns).toFixed(1).replace('.', ',') : '—'} un./iLPN</small></>],
        ['SKU', N(t.skus)],
        ['Costo pendiente', $(t.costo)],
        ['Antigüedad promedio', edadTxt(t.edad_prom), t.edad_prom >= 24 ? 'warn' : ''],
        ['Más antiguo', edadTxt(t.edad_max), t.edad_max >= 72 ? 'warn' : ''],
        ['Más de 24 h', <>{pctf(t.unidades ? t.mas_24h / t.unidades : 0)} <small>{N(t.mas_24h)} un.</small></>, t.mas_24h ? 'warn' : '']]} />
      {r.porTurno && <ProcesosTurno pt={r.porTurno} vacio={vacio} />}
      <div className="grid">
        <Card className="s6" title="Antigüedad de lo pendiente" hint="Unidades por tiempo desde la creación del iLPN (FECHA_CREAC) hasta la carga de la foto.">
          <Grafico leyenda={false} label="Unidades pendientes por antigüedad" datos={{
            labels: tramos.map((x) => x.l),
            datasets: [{ label: 'Unidades', data: tramos.map((x) => x.unidades), backgroundColor: tramos.map((_, i) => css(COLORES_TRAMO[i])), borderRadius: 3 }]
          }} opciones={{ plugins: { tooltip: { callbacks: { afterLabel: (c) => `${N(tramos[c.dataIndex].ilpns)} iLPN · ${pctf(tramos[c.dataIndex].unidades / Math.max(1, t.unidades))}` } } } }} />
        </Card>
        <Card className="s6" title="Por zona">
          <Grafico horizontal leyenda={false} alto={Math.max(180, Math.min(r.porZona.length, 12) * 30)} label="Unidades pendientes por zona" datos={{
            labels: r.porZona.slice(0, 12).map((x) => (x.v === vacio ? 'Sin dato' : x.v)),
            datasets: [{ label: 'Unidades', data: r.porZona.slice(0, 12).map((x) => x.unidades), backgroundColor: css('--yellow'), borderRadius: 3 }]
          }} />
        </Card>
        <Corte titulo="Zona" filas={r.porZona} tot={t} vacio={vacio} />
        <Corte titulo="Origen" filas={r.porOrigen} tot={t} vacio={vacio} />
        <Corte titulo="CD" filas={r.porCd} tot={t} vacio={vacio} />
        <Corte titulo="CD desde" filas={r.porCdDesde} tot={t} vacio={vacio} />
        <Corte titulo="Depto" filas={r.porDepto} tot={t} vacio={vacio} />
        <Corte titulo="Temporada" filas={r.porTemporada} tot={t} vacio={vacio} />
        <Corte titulo="Level" filas={r.porLevel} tot={t} vacio={vacio} filtrable hint="Elige varios Level para ver solo esos y su total (filtra solo esta tabla; el filtro Level de arriba filtra toda la página)." />
        <Corte titulo="Empresa usuario" filas={r.porEmpresa} tot={t} vacio={vacio} />
        <Corte titulo="Status" filas={r.porStatus} tot={t} vacio={vacio} />
        <Corte titulo="Hay en OSR" filas={r.porOsr} tot={t} vacio={vacio} hint="Columna HAY_EN_OSR del archivo: si el SKU ya tiene stock en el OSR." />
      </div>
      <Card title="iLPN más antiguos sin almacenar" hint={`Los ${N(r.antiguos.length)} más antiguos con los filtros aplicados. El Excel trae todos los iLPN que cumplen los filtros.`}
        actions={<a className="ghost ctl-btn" href={`${API_URL}/almacenamiento/pendiente/excel${fj !== '{}' ? `?f=${encodeURIComponent(fj)}` : ''}`} title="Todos los iLPN sin almacenar con los filtros aplicados, del más antiguo al más nuevo (con responsable, supervisor, ASN y costo)">⭳ Exportar a Excel</a>}>
        <TablaOrden filas={r.antiguos.map((x) => ({ ...x, desde: x.desde ? new Date(x.desde).getTime() : null }))} inicial={['edad', -1]} max={50} clave={(x) => x.ilpn + x.sku} cols={[
          ['ilpn', 'iLPN'], ['sku', 'SKU'], ['descripcion', 'Descripción'], ['qty', 'Unid.', true, N], ['zona', 'Zona'], ['ubicacion', 'Ubicación'],
          ['origen', 'Origen'], ['cd_desde', 'CD desde'], ['cd', 'CD'], ['desc_depto', 'Depto'], ['status', 'Status'],
          ['desde', 'Creado', true, (v) => fechaHora(v)], ['edad', 'Antigüedad', true, edadTxt]]} />
      </Card>
    </>
  );
}
