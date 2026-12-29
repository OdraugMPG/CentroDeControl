// Operaciones · Almacenamiento · Avance por hora: igual que Control por hora, pero del almacenamiento. Por turno (o día operativo) y por
// CD, las unidades almacenadas en cada hora contra la meta por hora del CD (o su promedio de los 7 días anteriores si no tiene meta),
// lo pendiente por almacenar al cierre de cada hora y el balance del turno.
import { useEffect, useState } from 'react';
import { useApp, useCarga } from '../../lib/contexto.jsx';
import { api, qs } from '../../lib/api.js';
import { Kpis, Card, Cargando, PageHead, SelectorTurno, useTurnoSel } from '../../components/ui.jsx';
import Grafico from '../../components/Grafico.jsx';
import { N, pctf, hh, hhmm, css, dmy, pctClass, pctColor } from '../../lib/fmt.js';
import AvancePendiente from './AvancePendiente.jsx';

// «DZI, ALM, DZD y 0INA»
const enLista = (l = []) => (l.length > 1 ? `${l.slice(0, -1).join(', ')} y ${l.at(-1)}` : l.join(''));
const horasTxt = (h) => (h === null || h === undefined || !Number.isFinite(h) ? '—' : h < 1 ? `${Math.round(h * 60)} min` : `${h.toFixed(1).replace('.', ',')} h`);

// Balance del turno: pendiente al inicio + ingresó − almacenado = pendiente al cierre
function Balance({ b }) {
  const L = ({ s, l, v, d, fuerte }) => <div className={`bal-l ${fuerte ? 'fuerte' : ''}`}><span className="bal-s">{s}</span><span className="bal-t">{l}{d && <small>{d}</small>}</span><b>{N(v)}</b></div>;
  const corto = b.almHasta && b.almHasta < b.hasta - 10 * 60e3;
  return (
    <Card title="Balance del turno" hint={`Desde la lectura de Por almacenar de las ${hhmm(b.desde)} hasta la de las ${hhmm(b.hasta)} (${b.lecturas} lecturas). Lo que ingresó se calcula: pendiente al cierre − pendiente al inicio + almacenado (incluye recepción nueva y ajustes).${corto ? ` Lo almacenado llega hasta las ${hhmm(b.almHasta)}: lo que se almacenó después aún no está y el ingreso queda corto.` : ''}`}>
      <div className="bal">
        <div className="bal-c">
          <h4>Pendiente por almacenar en {enLista(b.zonas)} (unidades)</h4>
          <L s="" l="Pendiente al inicio" d={`lectura de las ${hhmm(b.desde)}`} v={b.pendIni} />
          <L s="+" l="Ingresó" d="recepción nueva y ajustes (calculado)" v={b.ingreso} />
          <L s="−" l={`Almacenado desde ${enLista(b.zonas)}`} d={`${N(b.lpns)} LPN · de ${N(b.almacenadoTotal)} u almacenadas en total (el resto sale de otras zonas o sin origen)`} v={b.almacenado} fuerte />
          <L s="=" l="Pendiente al cierre" d={`lectura de las ${hhmm(b.hasta)}`} v={b.pendFin} />
        </div>
        <div className="bal-c">
          <h4>iLPN pendientes en {enLista(b.zonas)}</h4>
          <L s="" l="Al inicio" v={b.ilpnIni} />
          <L s="" l="Al cierre" v={b.ilpnFin} />
          <L s="" l="Variación" d={b.ilpnFin <= b.ilpnIni ? 'bajó el pendiente' : 'subió el pendiente'} v={b.ilpnFin - b.ilpnIni} fuerte />
        </div>
      </div>
    </Card>
  );
}

function AvanceAlmacenado({ pestañas }) {
  const { meta, puede, avisar } = useApp();
  const { fecha, turno, set } = useTurnoSel({ permitirDia: true });
  const [sel, setSel] = useState(null);
  const [hora, setHora] = useState(null);
  const { data: C, error, recargar, cargando } = useCarga(() => (fecha ? api.get('/almacenamiento/avance-hora?' + qs({ fecha, turno })) : null), [fecha, turno]);
  const cd = C?.rows?.length ? (C.rows.find((r) => r.cd === sel) ? sel : C.rows[0].cd) : null;
  const ops = useCarga(() => (cd ? api.get('/almacenamiento/avance-hora/operaciones?' + qs({ fecha, turno, cd, hora })) : []), [fecha, turno, cd, hora]);
  // se refresca sola cada 5 minutos (lo almacenado se lee del SQL cada hora y lo pendiente cada 30 a 60 min)
  useEffect(() => { const t = setInterval(() => recargar(), 5 * 60e3); return () => clearInterval(t); }, [recargar]);
  if (!meta) return <Cargando />;
  const puedeEditar = puede('da.configuracion') && turno !== 'dia';

  const guardarMeta = async (c, v) => {
    try { await api.put('/almacenamiento/metas', { cd: c, turno, valor: v }); avisar(v ? `Meta de ${c} en el turno ${turno}: ${N(v)} u/h.` : `Meta de ${c} borrada: se compara con el promedio.`); recargar(); }
    catch (e) { avisar(e.message, 'err'); }
  };

  const cuerpo = () => {
    if (!C) return <Cargando error={error} />;
    if (!C.inst) return <Card><p className="empty">No hay turnos programados ese día.</p></Card>;
    if (!C.rows.length) return <Card><p className="empty">No hay almacenado en este {turno === 'dia' ? 'día' : 'turno'}.</p></Card>;
    const umbral = C.umbral;
    const r = C.rows.find((x) => x.cd === cd);
    const hs = r ? r.cells.filter((c) => c.estado !== 'fut') : [];
    // «Sin CD» (LPN sin CD en el WMS) se muestra en la tabla, pero no entra en los rankings: con poco volumen da porcentajes sin sentido
    const conCd = C.rows.filter((x) => x.cd !== 'Sin CD');
    const bajo = conCd.filter((x) => x.bajo);
    const con = conCd.filter((x) => x.pct !== null).sort((a, b) => b.pct - a.pct);
    const rk = conCd.filter((x) => x.ult && x.ult.pct !== null).sort((a, b) => a.ult.pct - b.ult.pct);
    const sinDatos = C.corte && C.ref < C.ahora - 75 * 60e3;
    const tu = ops.data ? ops.data.reduce((s, o) => s + o.unidades, 0) : 0, tp = ops.data ? ops.data.reduce((s, o) => s + o.personas_hora, 0) : 0;
    // ritmo de las últimas 3 horas cerradas (todos los CD) y horas para liquidar lo pendiente a ese ritmo
    const cerradas = C.inst.horas.filter((h) => h < C.cur).slice(-3);
    const ritmo = cerradas.length ? C.rows.reduce((s, x) => s + x.cells.filter((c) => cerradas.includes(c.t)).reduce((a, c) => a + c.u, 0), 0) / cerradas.length : 0;
    const totalHora = (h) => C.rows.reduce((s, x) => s + x.cells.find((c) => c.t === h).u, 0);
    return <>
      {sinDatos && <p className="msg err">La última lectura de almacenados es de las {hhmm(C.corte)}. Las horas siguientes aparecen sin datos hasta la próxima lectura.</p>}
      <Kpis items={[
        ['Horas transcurridas', <>{Math.min(C.transcurridas, C.inst.horas.length)} <small>de {C.inst.horas.length}</small></>],
        ['Cumplimiento acumulado', pctf(C.pct), pctColor(C.pct, umbral)],
        ['Almacenado', <>{N(C.u)} <small>u · {N(C.lpns)} LPN</small></>],
        [`Pendiente por almacenar (${enLista(C.zonasPend)})`, C.pendActual ? <>{N(C.pendActual.u)} <small>u · {hhmm(C.pendActual.t)}</small></> : '—'],
        ['Ritmo (últimas 3 horas)', <>{N(ritmo)} <small>u/h · liquida en {horasTxt(ritmo && C.pendActual ? C.pendActual.u / ritmo : null)}</small></>],
        [`CD bajo ${pctf(umbral)} en la última hora`, C.ultT ? <>{bajo.length} <small>de {conCd.length}</small></> : '—', bajo.length ? 'warn' : ''],
        ['Menor cumplimiento', con.length ? <>{con.at(-1).cd} <small>{pctf(con.at(-1).pct)}</small></> : '—', con.length && con.at(-1).pct < umbral ? 'warn' : ''],
        ['Mayor cumplimiento', con.length ? <>{con[0].cd} <small>{pctf(con[0].pct)}</small></> : '—']]} />
      {C.balance && <Balance b={C.balance} />}
      <Card title={`Unidades almacenadas por CD y hora, ${turno === 'dia' ? 'día operativo' : 'turno ' + turno} del ${dmy(fecha)}`}
        hint={<>En cada celda: <b>unidades almacenadas</b> en esa hora y <b>cuántos operarios</b> almacenaron. El color es el cumplimiento contra la meta por hora del CD o, si no tiene meta para el turno, contra su <b>promedio de esa hora en los {C.diasRef} días anteriores</b>. La última fila muestra cuánto <b>quedaba por almacenar en {enLista(C.zonasPend)}</b> al cierre de cada hora (las demás zonas de Por almacenar no cuentan).{puedeEditar ? ' La meta por hora de este turno se edita en la segunda columna (vacía = promedio).' : ''} Toca un CD o una celda para ver el detalle.</>}>
        <div className="tscroll"><table className="ctl av-ctl">
          <thead><tr><th className="st">CD</th>{turno !== 'dia' && <th>Meta/h</th>}{C.inst.horas.map((h) => <th key={h}>{hh(h)}</th>)}<th>Total</th><th>Meta acum.</th><th>Cumpl.</th></tr></thead>
          <tbody>{C.rows.map((x) => (
            <tr key={x.cd} className={x.cd === cd ? 'sel' : ''}>
              <td className="st"><button type="button" style={{ '--c': 'var(--blue)' }} onClick={() => { setSel(x.cd); setHora(null); }}>{x.cd}</button></td>
              {turno !== 'dia' && <td>{puedeEditar
                ? <input type="number" min="0" step="10" defaultValue={x.metaHora || ''} placeholder="prom." key={x.cd + turno + x.metaHora} aria-label={`Meta por hora de ${x.cd}`}
                    onBlur={(e) => { const v = Math.max(0, +e.target.value || 0); if (v !== (x.metaHora || 0)) guardarMeta(x.cd, v); }} />
                : <span className="muted" style={{ padding: '0 8px' }}>{x.metaHora ? N(x.metaHora) : 'prom.'}</span>}</td>}
              {x.cells.map((c) => <td key={c.t}>{c.estado === 'fut'
                ? <div className="hc fut"><small>—</small></div>
                : <button type="button" className={`hc ${pctClass(c.pct, umbral)} ${c.estado === 'cur' ? 'cur' : ''} ${x.cd === cd && c.t === hora ? 'sel' : ''}`}
                    title={`${x.cd} ${hh(c.t)}: ${N(c.u)} u almacenadas (${N(c.lpns)} LPN, ${c.p} personas) frente a ${c.metaTipo === 'meta' ? 'una meta' : 'un promedio'} de ${N(c.meta)}${c.estado === 'cur' ? ' (proporcional, hora en curso)' : ''}`}
                    onClick={() => { setSel(x.cd); setHora(c.t); }}><b>{N(c.u)}</b><em className="hc-pend">{c.p ? `${c.p} ${c.p === 1 ? 'operario' : 'operarios'}` : 'sin operarios'}</em></button>}</td>)}
              <td className="tt">{N(x.u)}</td><td className="tt muted">{N(x.mAc)}</td><td className={`tt ${pctColor(x.pct, umbral)}`}>{pctf(x.pct)}</td>
            </tr>))}
            <tr className="av-total">
              <td className="st"><span className="ent-nom">Total almacenado</span></td>{turno !== 'dia' && <td />}
              {C.inst.horas.map((h) => <td key={h} className="tt">{h > C.cur ? '' : N(totalHora(h))}</td>)}
              <td className="tt">{N(C.u)}</td><td className="tt muted">{N(C.mAc)}</td><td className={`tt ${pctColor(C.pct, umbral)}`}>{pctf(C.pct)}</td>
            </tr>
            <tr className="av-pend">
              <td className="st"><span className="ent-nom" title={`Unidades por almacenar en las zonas ${enLista(C.zonasPend)} según la última lectura de Por almacenar de cada hora (no depende del CD)`}>Pendiente por almacenar <small className="muted">({enLista(C.zonasPend)})</small></span></td>
              {turno !== 'dia' && <td />}
              {C.pendHora.map((p, i) => {
                const ant = C.pendHora.slice(0, i).reverse().find((y) => y.u !== null);
                const d = p.u !== null && ant ? p.u - ant.u : null;
                return <td key={p.t}>{p.u === null ? <div className="hc fut"><small>—</small></div>
                  : <div className="hc ent" title={`Lectura de las ${hhmm(p.fotoT)}: ${N(p.u)} u en ${N(p.ilpns)} iLPN${d !== null ? ` (${d > 0 ? '+' : ''}${N(d)} frente a la hora anterior)` : ''}`}>
                    <b>{N(p.u)}</b><em className="hc-pend">{d === null ? 'quedan' : <span className={d > 0 ? 'av-down' : 'av-up'}>{d > 0 ? '+' : ''}{N(d)}</span>}</em></div>}</td>;
              })}
              <td className="tt" title={C.pendActual ? `Última lectura, de las ${hhmm(C.pendActual.t)}` : ''}>{C.pendActual ? N(C.pendActual.u) : '—'}<small className="av-sub">actual</small></td><td /><td />
            </tr></tbody>
        </table></div>
        <div className="legend">
          <span><i style={{ background: 'color-mix(in srgb,var(--green) 26%,transparent)' }} />100% o más</span>
          <span><i style={{ background: 'color-mix(in srgb,var(--yellow) 32%,transparent)' }} />{pctf(umbral)} a 99%</span>
          <span><i style={{ background: 'color-mix(in srgb,var(--red) 26%,transparent)' }} />Bajo {pctf(umbral)}</span>
          <span><i style={{ border: '2px dashed var(--ink)' }} />Hora en curso, contra la meta proporcional</span>
        </div>
      </Card>
      <div className="grid">
        {r && <Card className="s8" title={`Almacenado por hora: ${r.cd}`} hint={`Barras: unidades almacenadas por hora, con el color del cumplimiento. Línea punteada: ${r.conMeta ? 'meta' : 'promedio de los días anteriores'}.`}>
          <Grafico label={`Almacenado por hora de ${r.cd}`} datos={{
            labels: hs.map((c) => hh(c.t) + (c.estado === 'cur' ? ' (en curso)' : '')),
            datasets: [
              { type: 'line', label: r.conMeta ? 'Meta' : 'Promedio', data: hs.map((c) => c.meta), borderColor: css('--ink'), backgroundColor: css('--ink'), borderDash: [5, 4], borderWidth: 1.5, pointRadius: 0 },
              { label: 'Unidades', data: hs.map((c) => c.u), borderRadius: 4,
                backgroundColor: hs.map((c) => css(c.pct === null ? '--muted' : c.pct >= 1 ? '--green' : c.pct >= umbral ? '--yellow' : '--red')) }],
          }} opciones={{ plugins: { tooltip: { callbacks: { afterBody: (k) => { const c = hs[k[0].dataIndex]; return `${N(c.lpns)} LPN · ${c.p} personas${c.p ? ` · ${N(c.u / c.p)} u/persona` : ''}`; } } } } }} />
        </Card>}
        <Card className="s4" title={C.ultT ? `Última hora cerrada, ${hh(C.ultT)}` : 'Última hora cerrada'} hint="Cumplimiento por CD.">
          <div className="rank">{rk.length ? rk.map((x) => {
            const pc = x.ult.pct, col = pc >= 1 ? '--green' : pc >= umbral ? '--yellow' : '--red';
            return <div key={x.cd}><span>{x.cd}</span><span className="tr"><i style={{ width: `${Math.min(100, pc / 1.3 * 100)}%`, background: `var(${col})` }} /></span><b className={pc < umbral ? 'warn' : ''}>{pctf(pc)}</b></div>;
          }) : <p className="empty">Aún no hay horas cerradas.</p>}</div>
        </Card>
      </div>
      {r && <Card title={`Por operación: ${r.cd}${hora ? ', ' + hh(hora) : ', todo el período'}`}
        actions={hora && <button type="button" className="ghost" onClick={() => setHora(null)}>Ver todo el período</button>}>
        {ops.data?.length ? <div className="tscroll"><table>
          <thead><tr><th>Operación</th><th className="num">Unidades</th><th className="num">% del CD</th><th className="num">LPN</th><th className="num">Personas-hora</th><th className="num">U/persona-hora</th></tr></thead>
          <tbody>{ops.data.map((o) => <tr key={o.operacion}><td>{o.operacion}</td><td className="num">{N(o.unidades)}</td><td className="num">{pctf(o.unidades / Math.max(1, tu))}</td><td className="num">{N(o.lpns)}</td><td className="num">{N(o.personas_hora)}</td><td className="num">{o.personas_hora ? N(o.unidades / o.personas_hora) : '—'}</td></tr>)}</tbody>
          <tfoot><tr><td>Total</td><td className="num">{N(tu)}</td><td className="num">100%</td><td className="num">{N(ops.data.reduce((s, o) => s + o.lpns, 0))}</td><td className="num">{N(tp)}</td><td className="num">{tp ? N(tu / tp) : '—'}</td></tr></tfoot>
        </table></div> : <p className="empty">Sin almacenado para esta selección.</p>}
      </Card>}
    </>;
  };

  return (
    <>
      <PageHead title="Avance por hora">
        {pestañas}
        <button type="button" className="btn" onClick={() => recargar()} disabled={cargando}>{cargando ? 'Actualizando…' : 'Actualizar'}</button>
      </PageHead>
      <SelectorTurno fecha={fecha} turno={turno} permitirDia onChange={(f, t) => { set(f, t); setHora(null); }} />
      {cuerpo()}
    </>
  );
}

// Avance por hora con dos vistas: Almacenado (lo que se almacena cada hora) y Por almacenar (cómo varía lo pendiente); se recuerda la elegida
const VISTAS_AVANCE = [['alm', 'Almacenado'], ['pend', 'Por almacenar']];
export default function AvanceAlmacenamiento() {
  const [v, setV] = useState(() => { try { return localStorage.getItem('avanceHora:vista') === 'pend' ? 'pend' : 'alm'; } catch { return 'alm'; } });
  const elegir = (k) => { setV(k); try { localStorage.setItem('avanceHora:vista', k); } catch { /* sin almacenamiento */ } };
  const pestañas = (
    <div className="seg" role="tablist" aria-label="Vistas de avance por hora">
      {VISTAS_AVANCE.map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={v === k} onClick={() => elegir(k)}>{l}</button>)}
    </div>
  );
  return v === 'pend' ? <AvancePendiente pestañas={pestañas} /> : <AvanceAlmacenado pestañas={pestañas} />;
}
