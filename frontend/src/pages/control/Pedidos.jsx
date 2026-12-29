// Flujo de pedidos: reemplaza la tabla dinámica (segmentadores, operación × etapa y detalle)
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useApp } from '../../lib/contexto.jsx';
import { Kpis, Card, Cargando, PageHead, Segmentador } from '../../components/ui.jsx';
import Flujo from '../../components/Flujo.jsx';
import PedidosSql from '../../components/PedidosSql.jsx';
import { N, sum, uniq, css, fmtAge, minsDesde, hhmm, fechaHora, ymd, REGIONES } from '../../lib/fmt.js';
import { FILTROS, BLANCO, val, filtrar, nFiltros, catalogoEtapas, mPedidos, etapasParaFlujo, FASES_FLUJO } from '../../lib/ops.jsx';
import { cartonesDetenidos } from '../../lib/alarmaCartones.js';
import { BotonSonido } from '../../components/AlarmaCartones.jsx';

// círculo del semáforo de cartones detenidos (verde, amarillo, rojo)
const Sem = ({ n }) => <i className={`sem-dot ${n}`} aria-label={{ verde: 'Sin cartones detenidos', amarillo: 'Aviso', rojo: 'Alerta' }[n]} role="img" />;

// las luces que correspondan: rojo y amarillo juntos cuando hay de ambos, cada una con su cantidad
const Luces = ({ rojo, amarillo }) => <>
  {rojo > 0 && <span className="sem-luz"><Sem n="rojo" />{rojo}</span>}
  {amarillo > 0 && <span className="sem-luz"><Sem n="amarillo" />{amarillo}</span>}
</>;

export default function Pedidos() {
  const { snap, meta, filtros, setFiltros } = useApp();
  const [sp] = useSearchParams();
  const [drill, setDrill] = useState(() => sp.get('detenidos') ? { detenidos: true } : sp.get('etapa') ? { area: sp.get('etapa') } : null);
  const [limite, setLimite] = useState(50);
  const detalle = useRef(null);
  // «Ver cartones» del banner: /pedidos?detenidos=1 (también si ya se estaba en esta vista)
  useEffect(() => { if (sp.get('detenidos')) { setDrill({ detenidos: true }); setTimeout(() => detalle.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 300); } }, [sp]);
  const opciones = useMemo(() => snap ? Object.fromEntries(FILTROS.map(([k]) =>
    [k, [...new Set(snap.pedidos.map(r => val(r, k)))].sort((a, b) => a.localeCompare(b, 'es', { numeric: true }))])) : {}, [snap]);
  if (!snap || !meta) return <Cargando />;
  const p = meta.parametros, hoy = ymd(new Date(snap.ahora));
  const f = filtrar(snap.pedidos, filtros);
  const etapas = catalogoEtapas(meta, snap.pedidos);
  const P = mPedidos(f, etapas, snap.corte, p, hoy);
  const nombre = a => etapas.find(e => e.area === a)?.nombre || a;
  const ops = [...new Set(snap.pedidos.map(r => r.operacion || BLANCO))].sort((a, b) => a.localeCompare(b, 'es', { numeric: true }));
  const areas = etapas.map(e => e.area).filter(a => snap.pedidos.some(r => r.area === a) || P.st.find(s => s.area === a));

  const irDetalle = d => { setDrill(d); setLimite(50); setTimeout(() => detalle.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50); };
  // cartones detenidos (con los filtros aplicados): semáforo por operación, marca por celda y filtro del detalle
  const D = cartonesDetenidos({ ...snap, pedidos: f }, p, meta.etapas);
  // texto de ayuda del semáforo (solo los niveles que hay) y duraciones sin «0 min»
  const dur = m => (m % 60 === 0 && m >= 60 ? `${m / 60} h` : fmtAge(m));
  const textoSem = (rojo, amarillo, max) => [rojo && `${rojo} ${rojo === 1 ? 'cartón' : 'cartones'} con más de ${dur(D.rojoMin)}`,
    amarillo && `${amarillo} con más de ${dur(D.avisoMin)}`].filter(Boolean).join(' y ') + `; el más antiguo lleva ${dur(max)}`;
  const claveDe = r => `${r.carton || `Orden ${r.orden || '—'}`}|${r.area}`;
  const cell = {}; f.forEach(r => { const k = (r.operacion || BLANCO) + '|' + r.area; cell[k] = (cell[k] || 0) + r.qty; });
  const cmax = Math.max(1, ...Object.values(cell));
  const dRows = (drill?.detenidos ? f.filter(r => D.claves.has(claveDe(r)) && (!drill.op || (r.operacion || BLANCO) === drill.op))
    : drill ? f.filter(r => r.area === drill.area && (!drill.op || (r.operacion || BLANCO) === drill.op)) : f).slice().sort((a, b) => (a.t || 0) - (b.t || 0));

  if (!snap.pedidos.length) return <><PageHead title="Flujo de pedidos" /><Card><p className="empty">Aún no hay extracciones de pedidos. <Link to="/cargas">Carga la primera</Link>.</p></Card></>;

  return (
    <>
      <PageHead title="Flujo de pedidos" sub={`Extracción ${snap.cargas.pedidos?.archivo || ''}, corte ${fechaHora(snap.corte)}`}><PedidosSql compacto /></PageHead>
      <div className="filters" aria-label="Filtros de pedidos">
        {FILTROS.map(([k, l]) => (
          <Segmentador key={k} label={l} valores={opciones[k] || []} sel={filtros[k] || new Set()}
            etiqueta={v => k === 'region' && REGIONES[v] ? `${v} ${REGIONES[v]}` : v}
            onChange={s => { setFiltros({ ...filtros, [k]: s }); setLimite(50); }} />))}
        {nFiltros(filtros) > 0 && <button type="button" className="ghost" onClick={() => { setFiltros({}); setDrill(null); }}>Limpiar filtros</button>}
      </div>
      <Kpis items={[
        ['Unidades en flujo', N(P.tot)], ['Órdenes', N(uniq(f, 'orden'))], ['Olas', N(uniq(f, 'nro_ola'))],
        ['Picking pendiente', <>{N(sum(P.pend, r => r.qty))} <small>un.</small></>],
        ['Tarea más antigua en picking', P.pend.length ? fmtAge(P.maxPend) : '—', P.maxPend > p.minAntiguo ? 'warn' : ''],
        ['Listo para despacho', <>{N(sum(P.listo, r => r.qty))} <small>un.</small></>],
        ['Compromiso hoy o vencido sin llegar a despacho', <>{N(sum(P.riesgo, r => r.qty))} <small>un., {uniq(P.riesgo, 'orden')} órd.</small></>, P.riesgo.length ? 'warn' : '']]} />
      <Card title="Unidades en cada etapa" hint="Toca una etapa para ver su detalle. La antigüedad se mide desde la última modificación de cada tarea.">
        <Flujo etapas={etapasParaFlujo(P.st, p, false)} fases={FASES_FLUJO} seleccion={drill && !drill.op ? drill.area : null}
          onSelect={k => irDetalle(drill && drill.area === k && !drill.op ? null : { area: k })} />
      </Card>
      <Card title="Operación por etapa" actions={<BotonSonido />}
        hint={<>Misma vista que la tabla dinámica. Toca una celda para ver las tareas. Alerta: <Sem n="rojo" />cartones detenidos más de {dur(D.rojoMin)} en su etapa, <Sem n="amarillo" />más de {dur(D.avisoMin)}, <Sem n="verde" />ninguno (solo Picking, Consolidación y Empaque, sin contar Picking pendiente); toca la alerta para ver esos cartones.</>}>
        <div className="tscroll"><table className="heat heat-op" style={{ minWidth: 300 + areas.length * 78 }}>
          <colgroup><col className="c-op" /><col className="c-al" />{areas.map(a => <col key={a} />)}<col className="c-tot" /></colgroup>
          <thead><tr><th>Operación</th><th>Alerta</th>{areas.map(a => <th key={a} title={a}>{nombre(a)}</th>)}<th>Total</th></tr></thead>
          <tbody>{ops.map(o => {
            const rt = sum(areas, a => cell[o + '|' + a] || 0); if (!rt) return null;
            const al = D.porOp[o];
            return <tr key={o}><td title={o}>{o}</td><td className="alerta-op">{al ? (
              <button type="button" className="sem-btn" title={textoSem(al.rojo, al.amarillo, al.max)}
                onClick={() => irDetalle({ detenidos: true, op: o })}><Luces rojo={al.rojo} amarillo={al.amarillo} /></button>)
              : <span className="sem-btn" title="Sin cartones detenidos"><Sem n="verde" /></span>}</td>{areas.map(a => {
              const v = cell[o + '|' + a] || 0, pr = v / cmax, ce = D.porCelda[o + '|' + a];
              return <td key={a} className={ce ? (ce.rojo ? 'det rojo' : 'det') : undefined} title={ce ? `${ce.rojo + ce.amarillo} cartones detenidos (el más antiguo, ${fmtAge(ce.max)})` : undefined}><button type="button" disabled={!v} className={drill && drill.area === a && drill.op === o ? 'sel' : ''}
                style={{ background: v ? `color-mix(in srgb, var(--blue) ${Math.round(12 + pr * 78)}%, transparent)` : 'transparent', ...(pr > 0.5 ? { color: '#fff', fontWeight: 600 } : {}) }}
                onClick={() => irDetalle(drill && drill.area === a && drill.op === o ? null : { area: a, op: o })}>{v || '·'}</button></td>;
            })}<td className="tot">{N(rt)}</td></tr>;
          })}</tbody>
          <tfoot><tr><td>Total</td><td className="alerta-op">{D.cartones.length
            ? <span className="sem-btn" title={textoSem(D.rojos.length, D.amarillos.length, D.cartones[0].min)}><Luces rojo={D.rojos.length} amarillo={D.amarillos.length} /></span>
            : <span className="sem-btn"><Sem n="verde" /></span>}</td>{areas.map(a => <td key={a}>{N(sum(f.filter(r => r.area === a), r => r.qty))}</td>)}<td>{N(P.tot)}</td></tr></tfoot>
        </table></div>
      </Card>
      <section className="card" ref={detalle}>
        <div className="card-h">
          <h3>{drill?.detenidos ? `Cartones detenidos${drill.op ? ', ' + drill.op : ''}: ${N(new Set(dRows.map(claveDe)).size)} cartones (${N(sum(dRows, r => r.qty))} un.)` : drill ? `Detalle: ${nombre(drill.area)}${drill.op ? ', ' + drill.op : ''} (${N(sum(dRows, r => r.qty))} un.)` : 'Detalle de tareas, más antiguas primero'}</h3>
          {drill && <button type="button" className="ghost" onClick={() => setDrill(null)}>Quitar selección</button>}
        </div>
        {dRows.length ? <div className="tscroll"><table>
          <thead><tr><th>Cartón</th><th>Orden</th><th>Batch</th><th>Etapa</th><th>Operación</th><th>Ítem</th><th>Descripción</th><th className="num">Cant.</th><th className="num">Antigüedad</th><th>Flujo</th><th>Compromiso</th><th>Región</th><th>Jaula</th><th>Usuario</th></tr></thead>
          <tbody>{dRows.slice(0, limite).map((r, i) => { const m = minsDesde(r.t, snap.corte); return (
            <tr key={i}><td>{(() => { const c = D.claves.get(claveDe(r)); return c ? <span className="sem-btn" title={`Detenido ${fmtAge(c.min)} en esta etapa`}><Sem n={c.nivel} />{r.carton || '—'}</span> : r.carton || <span className="muted">—</span>; })()}</td><td>{r.orden}</td><td>{r.batch || <span className="muted">—</span>}</td><td>{nombre(r.area)}</td><td>{r.operacion}</td><td>{r.item}</td><td>{r.descripcion}</td><td className="num">{r.qty}</td>
              <td className={`num ${m > p.minAntiguo ? 'old' : ''}`} title={hhmm(r.t)}>{fmtAge(m)}</td><td>{r.flujo}</td>
              <td className={r.fecha_compromiso && r.fecha_compromiso <= hoy ? 'old' : ''}>{r.fecha_compromiso}</td><td>{REGIONES[r.region] || r.region}</td><td>{r.jaula}</td><td>{r.usuario}</td></tr>); })}</tbody>
          {dRows.length > limite && <tfoot><tr><td colSpan={14} className="muted">Mostrando {limite} de {dRows.length} tareas. <button type="button" className="ghost" onClick={() => setLimite(limite + 50)}>Mostrar 50 más</button></td></tr></tfoot>}
        </table></div> : <p className="empty">No hay tareas con estos filtros. Prueba quitando alguno.</p>}
      </section>
    </>
  );
}
