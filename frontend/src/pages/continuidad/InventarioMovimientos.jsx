// Movimientos de SKU (Gestión de inventario): cambios de ubicación detectados comparando la Base de stock de cada día con
// la del día anterior. Resumen por día y CD, movimientos por categoría ABC / XYZ (con tiempo estimado y sugerencias),
// SKU con más cambios y la historia de un SKU
// (en qué ubicaciones estuvo cada día).
import { useRef, useState } from 'react';
import { useCarga } from '../../lib/contexto.jsx';
import { api } from '../../lib/api.js';
import { Card, Cargando, PageHead } from '../../components/ui.jsx';
import Grafico from '../../components/Grafico.jsx';
import { N, dmy, dm, css } from '../../lib/fmt.js';
import { TablaOrden } from '../control/Recepcion.jsx';
import { descargar } from './Inventario.jsx';
import { useRecordado } from '../../lib/recordar.js';

const CLASE = {
  traslado: ['Cambios de ubicación', '--blue', 'El SKU sale de una ubicación y entra a otra, o se reparte / consolida sin que cambie su stock total.'],
  almacenamiento: ['Almacenamientos', '--teal', 'El SKU aparece en una ubicación nueva y su stock total sube (mercadería nueva o reposición).'],
  vaciada: ['Ubicaciones vaciadas', '--slate', 'El SKU sale de la ubicación y su stock total baja (venta o picking).']
};
const div = (a, b) => (b > 0 ? a / b : null);
// clase ABC / XYZ: color de AX (verde) a CZ (rojo), como la matriz de ABC / XYZ
const TONO_ABC = ['--green', '--teal', '--yellow', '--yellow', '--red'];
const ABC_T = { A: 'alta demanda', B: 'demanda media', C: 'baja demanda' };
const XYZ_T = { rotacion: { X: 'alta rotación', Y: 'rotación baja', Z: 'sin venta o sin stock' }, historia: { X: 'demanda estable', Y: 'demanda variable', Z: 'demanda muy variable' } };
function Abc({ m, metodo = 'rotacion' }) {
  if (!m) return <span className="muted" title="Sin clasificación ABC / XYZ">—</span>;
  const t = m[1] === '-' ? 'm-n' : 'ABC'.indexOf(m[0]) + 'XYZ'.indexOf(m[1]);
  return <span className="cmp-res" style={{ '--c': `var(${t === 'm-n' ? '--slate' : TONO_ABC[t]})`, fontWeight: 700 }}
    title={`${m[0]}: ${ABC_T[m[0]] || ''}${m[1] !== '-' ? ` · ${m[1]}: ${XYZ_T[metodo]?.[m[1]] || ''}` : ''}`}>{m[1] === '-' ? `${m[0]} —` : m}</span>;
}

// ---------- Movimientos por categoría ABC / XYZ ----------
const hrs = (min) => (min === null || min === undefined ? '—' : min < 60 ? `${N(min)} min` : `${N(min / 60)} h`);
const dec = (v, d = 1) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : v.toLocaleString('es-CL', { minimumFractionDigits: d, maximumFractionDigits: d }));
const pct1 = (v) => (v === null || v === undefined ? '—' : `${dec(v * 100)}%`);
const MED_MAT = {
  cambios: ['Cambios', (c) => c.cambios, (c) => N(c.cambios)],
  horas: ['Horas estimadas', (c) => c.minutos, (c) => hrs(c.minutos)],
  idx: ['Intensidad', (c) => c.idx, (c) => (c.idx === null ? '—' : `${dec(c.idx)}×`)],
  porSku: ['Cambios por SKU', (c) => c.porSku, (c) => dec(c.porSku)]
};
// sugerencia según la categoría y lo que muestran sus datos
function sugerencia(c, T) {
  const a = c.matriz[0], x = c.matriz[1], out = [];
  if (c.matriz === '—') out.push('SKU sin clasificación vigente (no están en la Base de ABC / XYZ): revisar y clasificarlos para asignarles una ubicación según su demanda.');
  else if (a !== 'C' && x === 'X') out.push('Alta demanda y estable: ubicación fija de picking en la zona de mejor acceso, dimensionada para varios días de venta, con reposición mínimo / máximo desde reserva. No debería reubicarse.');
  else if (a !== 'C' && x === 'Y') out.push('Demanda alta pero con rotación irregular: ubicación fija con capacidad para el pico y reposición programada. Muchos cambios suelen venir de ubicaciones chicas que se desbordan: revisar el tamaño de la ubicación (slotting por volumen).');
  else if (a !== 'C' && x === 'Z') out.push('Demanda alta pero sin venta en el período: dejar en reserva cercana y mover solo con reposición planificada.');
  else if (x === 'Z') out.push('Sin venta o sin stock: no debería moverse. Congelar las reubicaciones (solo para liberar espacio), consolidar en una ubicación de reserva o nivel alto y derivar a Slow moving para liquidar o devolver.');
  else out.push('Baja demanda: ubicación fija en reserva o niveles altos; si hay que reubicar, agrupar los cambios en una ventana semanal en vez de hacerlos a diario.');
  if (c.cambios && c.entreCd / c.cambios >= 0.15) out.push(`${pct1(c.entreCd / c.cambios)} de sus cambios son entre CD (${hrs(c.entreCd * T.entreCd)}): revisar la regla de CD de destino (Participación por CD, Optimización ABC) para que quede en su CD definitivo al primer almacenamiento.`);
  if (c.skus && c.multi / c.skus >= 0.3) out.push(`${N(c.multi)} SKU (${pct1(c.multi / c.skus)}) pasaron por más de 2 ubicaciones: consolidar el stock repartido en una sola.`);
  return out;
}

function MatrizMov({ M, metodo, clase, setClase }) {
  const [med, setMed] = useRecordado('inventario:movimientos:matriz:medida', 'horas');
  const T = M.tiempos;
  const tot = M.celdas.reduce((s, c) => ({ stock: s.stock + c.skusStock, cambios: s.cambios + c.cambios, min: s.min + c.minutos, skus: s.skus + c.skus }), { stock: 0, cambios: 0, min: 0, skus: 0 });
  const celdas = M.celdas.map((c) => ({ ...c, pStock: div(c.skusStock, tot.stock), pMov: div(c.cambios, tot.cambios), pMin: div(c.minutos, tot.min),
    idx: c.skusStock && tot.stock ? div(c.cambios, tot.cambios) / div(c.skusStock, tot.stock) : null, porSku: div(c.cambios, c.skus), horasDia: div(c.minutos / 60, M.dias || 1) }));
  const de = (k) => celdas.find((c) => c.matriz === k);
  const [, val, fmt] = MED_MAT[med];
  const max = Math.max(1e-9, ...celdas.filter((c) => c.matriz !== '—').map((c) => val(c) || 0));
  const xyz = metodo === 'historia' ? { X: 'estable', Y: 'variable', Z: 'muy variable' } : { X: 'alta rotación', Y: 'rotación baja', Z: 'sin venta / sin stock' };
  // intensidad: rojo sobre 1 (se mueve más que su peso en el surtido); el resto, azul por magnitud
  const fondo = (c) => {
    const v = val(c);
    if (!v) return 'var(--empty)';
    if (med === 'idx') return v > 1 ? `color-mix(in srgb, var(--red) ${Math.round(15 + 70 * Math.min(1, (v - 1) / 2))}%, var(--panel))` : `color-mix(in srgb, var(--blue) ${Math.round(10 + 25 * v)}%, var(--panel))`;
    return `color-mix(in srgb, var(--blue) ${Math.round(10 + 75 * (v / max))}%, var(--panel))`;
  };
  const claro = (c) => (med === 'idx' ? (val(c) || 0) > 2.2 : (val(c) || 0) / max > 0.6);
  const orden = celdas.filter((c) => c.cambios).sort((a, b) => b.minutos - a.minutos);
  const foco = [...new Set([...orden.slice(0, 3), ...orden.filter((c) => c.idx >= 1.5)])];
  return (
    <Card title="Movimientos por categoría ABC / XYZ" actions={
      <div className="row" role="group" aria-label="Medida de la matriz" style={{ gap: 6 }}>
        {Object.entries(MED_MAT).map(([k, [l]]) => <button key={k} type="button" className={med === k ? 'btn' : 'ghost'} aria-pressed={med === k} onClick={() => setMed(k)}>{l}</button>)}
      </div>}
      hint="Qué categoría genera más cambios de ubicación y cuánto tiempo consumen. Clasificación consolidada vigente (Sloting, ABC / XYZ). Intensidad = % de los cambios ÷ % de los SKU del surtido: sobre 1× la categoría se mueve más de lo que pesa. Clic en una celda para filtrar el ranking de SKU.">
      <dl className="kpis" style={{ marginTop: 0 }}>
        <div className="kpi"><dt>Tiempo estimado en cambios</dt><dd>{hrs(tot.min)}</dd><small className="muted" style={{ display: 'block', fontSize: 12 }}>{N(tot.cambios)} cambios en {N(M.dias)} {M.dias === 1 ? 'día' : 'días'}</small></div>
        <div className="kpi"><dt>Por día</dt><dd>{hrs(div(tot.min, M.dias))}</dd><small className="muted" style={{ display: 'block', fontSize: 12 }}>≈ {dec(div(tot.min / 60, (M.dias || 1) * 8))} personas de jornada completa (8 h)</small></div>
        <div className="kpi"><dt>Por cambio</dt><dd>{dec(T.dentro)} <small>min</small></dd><small className="muted" style={{ display: 'block', fontSize: 12 }}>dentro del CD · entre CD {dec(T.entreCd)} min</small></div>
        {orden[0] && <div className="kpi"><dt>Categoría con más tiempo</dt><dd>{orden[0].matriz}</dd><small className="muted" style={{ display: 'block', fontSize: 12 }}>{pct1(orden[0].pMin)} del tiempo · {pct1(orden[0].pStock)} de los SKU</small></div>}
      </dl>
      <div className="grid" style={{ marginTop: 12 }}>
        <div className="s5">
          <table className="mm-tabla" aria-label={`Matriz ABC / XYZ: ${MED_MAT[med][0]}`}>
            <thead><tr><th />{['X', 'Y', 'Z'].map((z) => <th key={z}>{z}<small>{xyz[z]}</small></th>)}</tr></thead>
            <tbody>{['A', 'B', 'C'].map((a) => (
              <tr key={a}><th>{a}<small>{ABC_T[a]}</small></th>
                {['X', 'Y', 'Z'].map((z) => {
                  const c = de(a + z);
                  if (!c) return <td key={z} className="mm-vacia">—</td>;
                  const sel = clase === c.matriz;
                  return (
                    <td key={z}>
                      <button type="button" className={`mm-celda ${claro(c) ? 'mm-claro' : ''} ${sel ? 'mm-sel' : ''}`} style={{ background: fondo(c) }} aria-pressed={sel}
                        onClick={() => setClase(sel ? '' : c.matriz)}
                        title={`${c.matriz}: ${N(c.cambios)} cambios (${pct1(c.pMov)}) · ${hrs(c.minutos)} · ${N(c.skus)} de ${N(c.skusStock)} SKU se movieron · intensidad ${dec(c.idx)}×`}>
                        <b>{a + z}</b><span className="mm-v">{fmt(c)}</span><small>{pct1(c.pMov)} de los cambios</small>
                      </button>
                    </td>);
                })}</tr>))}</tbody>
          </table>
          {de('—')?.cambios > 0 && <p className="hint" style={{ marginTop: 6 }}>Sin clasificación: {N(de('—').cambios)} cambios ({hrs(de('—').minutos)}) de {N(de('—').skus)} SKU que no están en la Base vigente.</p>}
        </div>
        <div className="s7">
          <TablaOrden filas={celdas.filter((c) => c.cambios || c.skusStock)} inicial={['minutos', -1]} clave={(c) => c.matriz} cols={[
            ['matriz', 'Clase', false, (v) => <Abc m={v === '—' ? null : v} metodo={metodo} />], ['pStock', '% SKU', true, pct1], ['cambios', 'Cambios', true, N], ['pMov', '% cambios', true, pct1],
            ['idx', 'Intensidad', true, (v) => <span className={v > 1.2 ? 'warn' : ''}>{v === null ? '—' : `${dec(v)}×`}</span>], ['porSku', 'Cambios / SKU', true, (v) => dec(v)],
            ['entreCd', 'Entre CD', true, N], ['minutos', 'Horas', true, (v) => <b>{hrs(v)}</b>], ['horasDia', 'h / día', true, (v) => dec(v)]]} />
        </div>
      </div>
      <h4 className="dash-sub" style={{ marginTop: 12 }}>Dónde actuar y cómo mitigar <small>las 3 categorías con más tiempo y las que se mueven 1,5× o más de su peso</small></h4>
      <ol className="mm-sug">{foco.map((c) => (
        <li key={c.matriz}>
          <div className="mm-sug-h"><Abc m={c.matriz === '—' ? null : c.matriz} metodo={metodo} /> <b>{hrs(c.minutos)}</b> <span className="muted">· {N(c.cambios)} cambios · {pct1(c.pMin)} del tiempo · intensidad {dec(c.idx)}× · reducirlos a la mitad libera ≈ {hrs(c.minutos / 2)} ({dec(div(c.minutos / 2 / 60, (M.dias || 1) * 8))} personas por día)</span></div>
          <ul>{sugerencia(c, T).map((t, i) => <li key={i}>{t}</li>)}</ul>
        </li>))}</ol>
      <p className="hint">Tiempo estimado: un cambio dentro del CD = sacar + almacenar = {dec(T.dentro)} min{T.medido ? ` (2 × ${dec(T.ciclo)} min, la mediana entre almacenamientos consecutivos del mismo operario en ALM_USER, ${N(T.n)} registros)` : ' (fijado en Datos)'}; entre CD se suman {dec(T.extraEntreCd)} min de traslado. Ambos se ajustan en Datos, Metas y calendario. Es una estimación: los cambios se detectan por día con las fotos de stock y no traen hora ni operario.</p>
    </Card>
  );
}

// Turnos del WMS (recepcion_almacenado): AM 06–14, PM 14–22, Noche 22–06. Los movimientos sin registro de almacenamiento no tienen hora.
const TURNOS = [['AM', 'AM', '06 a 14 h', '--yellow'], ['PM', 'PM', '14 a 22 h', '--blue'], ['NOC', 'Noche', '22 a 06 h', '--violet'], [null, 'Sin registro', 'sin hora en el WMS', '--slate']];
const tDe = (t) => TURNOS.find((x) => x[0] === (t || null)) || TURNOS[3];
const horasTxt = (f) => (f.horas || []).map((r) => `${dm(r.dia)} ${String(r.hora ?? '').padStart(2, '0')}h · ${tDe(r.turno)[1]} · ${N(r.qty)} u.${r.usuario ? ` · ${r.usuario}` : ''}`).join(String.fromCharCode(10));
const chipTurno = (f) => (f.turno ? <span className="flujo-chip" style={{ '--c': `var(${tDe(f.turno)[3]})` }} title={horasTxt(f)}>{tDe(f.turno)[1]}</span> : null);

const TIPO_FLUJO = { traslado: ['Traslado', '--blue'], entrada: ['Entrada', '--teal'], salida: ['Salida', '--slate'] };
const lugar = (x) => (x ? <><b>{x.ubicacion}</b> <span className="muted">{x.cd} · {N(x.antes)} → {N(x.despues)}</span></> : <span className="muted">—</span>);

// Trazabilidad del SKU: cada movimiento de un día de foto al siguiente, con origen, destino y cantidad
function Trazabilidad({ h }) {
  const [ver, setVer] = useRecordado('inventario:movimientos:traza:ver', 'traslado');
  const F = h.flujos || [];
  const sum = (t) => F.filter((f) => f.tipo === t).reduce((a, f) => a + f.qty, 0);
  const n = (t) => F.filter((f) => f.tipo === t).length;
  const sel = ver === 'todo' ? F : F.filter((f) => f.tipo === ver);
  const csv = () => descargar([['Desde', 'Hasta', 'Tipo', 'CD origen', 'Ubicación origen', 'Origen antes', 'Origen después', 'CD destino', 'Ubicación destino', 'Destino antes', 'Destino después', 'Cantidad', 'Entre CD', 'Turno', 'Registros WMS (día hora · turno · u. · usuario)'],
    ...F.map((f) => [f.desde, f.fecha, TIPO_FLUJO[f.tipo][0], f.origen?.cd ?? '', f.origen?.ubicacion ?? '', f.origen?.antes ?? '', f.origen?.despues ?? '',
      f.destino?.cd ?? '', f.destino?.ubicacion ?? '', f.destino?.antes ?? '', f.destino?.despues ?? '', f.qty, f.entreCd ? 'SI' : '', f.turno ? tDe(f.turno)[1] : '', horasTxt(f).split(String.fromCharCode(10)).join(' | ')])], `trazabilidad_sku_${h.sku}.csv`);
  if (!F.length) return <p className="empty">El SKU no tuvo movimientos en el período.</p>;
  return (
    <>
      <div className="row spread" style={{ margin: '0 0 8px', gap: 8, flexWrap: 'wrap' }}>
        <p className="hint" style={{ margin: 0 }}>
          <b>{N(n('traslado'))} traslados</b> ({N(sum('traslado'))} u.{F.some((f) => f.entreCd) ? `, ${N(F.filter((f) => f.entreCd).length)} entre CD` : ''}) ·
          {' '}{N(n('entrada'))} entradas ({N(sum('entrada'))} u.) · {N(n('salida'))} salidas ({N(sum('salida'))} u.)
        </p>
        <div className="row" style={{ gap: 8 }}>
          <div className="seg-inv" role="group" aria-label="Tipo de movimiento">
            {[['todo', 'Todos'], ['traslado', 'Traslados'], ['entrada', 'Entradas'], ['salida', 'Salidas']].map(([v, t]) => <button key={v} type="button" aria-pressed={ver === v} onClick={() => setVer(v)}>{t}</button>)}
          </div>
          <button type="button" className="ghost" onClick={csv}>Descargar CSV</button>
        </div>
      </div>
      <div className="tscroll val-det" style={{ maxHeight: 380, overflow: 'auto' }}><table>
        <thead><tr><th>Día</th><th>Tipo</th><th>Origen (antes → después)</th><th /><th>Destino (antes → después)</th><th className="num">Cantidad</th><th>Turno</th></tr></thead>
        <tbody>{sel.map((f, i) => (
          <tr key={i}>
            <td title={`De la foto del ${dmy(f.desde)} a la del ${dmy(f.fecha)}`}>{dm(f.fecha)}{f.desde && f.fecha && (Date.parse(f.fecha) - Date.parse(f.desde)) > 864e5 * 1.5 ? <span className="muted"> (desde {dm(f.desde)})</span> : ''}</td>
            <td><span className="cmp-res" style={{ '--c': `var(${TIPO_FLUJO[f.tipo][1]})` }}>{TIPO_FLUJO[f.tipo][0]}{f.entreCd ? ' entre CD' : ''}</span></td>
            <td>{f.tipo === 'entrada' ? <span className="muted">Mercadería nueva o reposición</span> : lugar(f.origen)}</td>
            <td className="muted">→</td>
            <td>{f.tipo === 'salida' ? <span className="muted">Venta o picking</span> : lugar(f.destino)}</td>
            <td className="num"><b>{N(f.qty)}</b></td>
            <td>{chipTurno(f) || <span className="muted" title={f.tipo === 'salida' ? 'Venta o picking: sin registro con hora' : 'Sin registro de almacenamiento en el WMS'}>—</span>}</td>
          </tr>))}</tbody>
      </table></div>
    </>
  );
}

// Flujo entre CD del SKU: los movimientos de la trazabilidad agrupados por CD de origen y de destino.
// La entrada (mercadería nueva o reposición) es un origen y la salida (venta o picking) un destino.
const ENTRADA = 'Entrada', SALIDA = 'Salida';
const COLOR_CD = ['--blue', '--violet', '--teal', '--yellow', '--green', '--red'];
const nodoO = (f) => (f.tipo === 'entrada' ? ENTRADA : f.origen.cd);
const nodoD = (f) => (f.tipo === 'salida' ? SALIDA : f.destino.cd);
function colorDe(cds) { return (n) => (n === ENTRADA ? '--teal' : n === SALIDA ? '--slate' : COLOR_CD[Math.max(0, cds.indexOf(n)) % COLOR_CD.length]); }

/** Diagrama de flujo (tipo Sankey) de origen a destino con el grosor proporcional a las unidades */
function Flujo({ F, cds }) {
  const col = colorDe(cds);
  const links = new Map();
  for (const f of F) {
    const k = `${nodoO(f)}|${nodoD(f)}`;
    const l = links.get(k) || { o: nodoO(f), d: nodoD(f), q: 0, n: 0 };
    l.q += f.qty; l.n++; links.set(k, l);
  }
  const L = [...links.values()].sort((a, b) => b.q - a.q);
  const orden = (lado) => [...new Set(L.map((l) => l[lado]))].sort((a, b) => (a === ENTRADA || a === SALIDA ? 1 : 0) - (b === ENTRADA || b === SALIDA ? 1 : 0) || cds.indexOf(a) - cds.indexOf(b));
  const izq = orden('o'), der = orden('d');
  const total = L.reduce((t, l) => t + l.q, 0);
  const W = 720, gap = 14, nodoW = 14, MIN = 34, n = Math.max(izq.length, der.length), H = Math.max(120, 20 + n * (MIN + gap) + 40 + n * 16);
  const esc = (H - 20 - (gap + MIN) * n) / total;
  const pos = (nodos, lado) => {
    let y = 10;
    // cada nodo ocupa al menos MIN de alto para que su nombre y sus unidades no se monten con el siguiente
    return new Map(nodos.map((x) => { const h = Math.max(4, L.filter((l) => l[lado] === x).reduce((t, l) => t + l.q, 0) * esc); const p = { y: y + Math.max(0, (MIN - h) / 2), h, usado: 0 }; y += Math.max(h, MIN) + gap; return [x, p]; }));
  };
  const pi = pos(izq, 'o'), pd = pos(der, 'd');
  const xi = 150, xd = W - 150;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Flujo del SKU entre CD" style={{ width: '100%', maxWidth: W, display: 'block' }}>
      {L.map((l) => {
        const a = pi.get(l.o), b = pd.get(l.d), h = Math.max(1.5, l.q * esc);
        const y1 = a.y + a.usado + h / 2, y2 = b.y + b.usado + h / 2; a.usado += h; b.usado += h;
        const m = (xi + nodoW + xd) / 2;
        return (
          <path key={`${l.o}|${l.d}`} d={`M${xi + nodoW},${y1} C${m},${y1} ${m},${y2} ${xd},${y2}`} fill="none" stroke={`var(${col(l.o === ENTRADA ? l.d : l.o)})`} strokeOpacity="0.35" strokeWidth={h}>
            <title>{`${l.o} → ${l.d}: ${N(l.q)} u. en ${N(l.n)} ${l.n === 1 ? 'movimiento' : 'movimientos'}`}</title>
          </path>);
      })}
      {[[izq, pi, xi, 'end', 'o'], [der, pd, xd, 'start', 'd']].map(([nodos, P, x, anc, lado]) => nodos.map((n) => {
        const p = P.get(n), q = L.filter((l) => l[lado] === n).reduce((t, l) => t + l.q, 0);
        const tx = anc === 'end' ? x - 8 : x + nodoW + 8;
        return (
          <g key={`${lado}${n}`}>
            <rect x={x} y={p.y} width={nodoW} height={p.h} rx="3" fill={`var(${col(n)})`} />
            <text x={tx} y={p.y + p.h / 2 - 2} textAnchor={anc} className="flujo-n">{n === SALIDA ? 'Salida' : n === ENTRADA ? 'Entrada' : n}</text>
            <text x={tx} y={p.y + p.h / 2 + 13} textAnchor={anc} className="flujo-q">{N(q)} u.</text>
          </g>);
      }))}
    </svg>
  );
}

/** Días del recorrido (el más reciente primero) con sus flujos CD → CD agrupados y el stock con que quedó cada CD */
function diasRecorrido(h) {
  const dias = new Map();
  for (const f of h.flujos) {
    if (!dias.has(f.fecha)) dias.set(f.fecha, { desde: f.desde, l: new Map() });
    const g = dias.get(f.fecha).l, k = `${nodoO(f)}|${nodoD(f)}|${f.tipo}`;
    const x = g.get(k) || { o: nodoO(f), d: nodoD(f), tipo: f.tipo, q: 0, ub: new Set(), tur: new Map(), horas: [] };
    x.q += f.qty; x.ub.add((f.destino || f.origen).ubicacion); x.tur.set(f.turno || null, (x.tur.get(f.turno || null) || 0) + f.qty); x.horas.push(...(f.horas || [])); g.set(k, x);
  }
  const stockCd = (fecha) => {
    const i = h.fechas.indexOf(fecha), m = {};
    for (const u of h.ubicaciones) if (u.qty[i]) m[u.cd] = (m[u.cd] || 0) + u.qty[i];
    return m;
  };
  return {
    dias: [...dias].sort(([a], [b]) => b.localeCompare(a)).map(([fecha, g]) => ({ fecha, desde: g.desde, movs: [...g.l.values()].sort((a, b) => b.q - a.q), st: stockCd(fecha) })),
    ini: stockCd(h.fechas[0]),
  };
}
const verDesde = (fecha, desde) => (Date.parse(fecha) - Date.parse(desde)) > 864e5 * 1.5;

// ---------- Imagen para presentación: flujo entre CD a la izquierda y recorrido día a día a la derecha ----------
const TINTA = '#1e293b', GRIS = '#64748b', LINEA = '#e2e8f0';
/** El diagrama SVG en pantalla convertido a imagen, con los colores del tema y la letra resueltos */
async function svgAImagen(svg) {
  const vb = svg.viewBox.baseVal, cl = svg.cloneNode(true);
  const fam = getComputedStyle(document.body).fontFamily.replace(/"/g, "'");
  cl.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  cl.setAttribute('width', vb.width); cl.setAttribute('height', vb.height); cl.removeAttribute('style');
  cl.querySelectorAll('title').forEach((t) => t.remove());
  cl.querySelectorAll('[fill],[stroke]').forEach((el) => {
    for (const a of ['fill', 'stroke']) { const m = /^var\((--[\w-]+)\)$/.exec(el.getAttribute(a) || ''); if (m) el.setAttribute(a, css(m[1]) || GRIS); }
  });
  cl.querySelectorAll('text').forEach((t) => {
    const nom = t.classList.contains('flujo-n');
    // letra más grande que en pantalla para que se lea en la lámina; el nombre sube y las unidades bajan para no montarse
    t.setAttribute('fill', nom ? TINTA : GRIS); t.setAttribute('font-family', fam); t.setAttribute('font-size', nom ? 17 : 14.5); t.setAttribute('font-weight', nom ? 700 : 500); t.removeAttribute('class');
    t.setAttribute('y', (+t.getAttribute('y') || 0) + (nom ? -3 : 5));
  });
  const img = new Image();
  await new Promise((ok, mal) => { img.onload = ok; img.onerror = () => mal(new Error('No se pudo dibujar el diagrama')); img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(cl))}`; });
  return { img, w: vb.width, h: vb.height };
}

/**
 * Dónde debe estar el SKU según su demanda (ABC / XYZ) y cómo está al cierre del período.
 * El OSR guarda los SKU de mayor demanda (A); los B y C van fuera de OSR, cada uno en un solo CD.
 */
function segunDemanda(m, st) {
  const cdsSt = Object.keys(st), osr = cdsSt.find((c) => /OSR/i.test(c)) || 'OSR';
  const tot = cdsSt.reduce((t, c) => t + st[c], 0), enOsr = st[osr] || 0, pct = tot ? Math.round((enOsr / tot) * 100) : 0;
  const fuera = cdsSt.filter((c) => c !== osr && st[c] > 0).sort((a, b) => st[b] - st[a]);
  const lista = fuera.map((c) => `${c} ${N(st[c])} u.`).join(', ');
  const abc = m?.[0], xyz = m?.[1];
  const donde = !abc ? 'Sin clasificación vigente en Sloting: no se puede sugerir dónde debe estar.'
    : abc === 'A' ? (xyz === 'Z' ? 'En OSR, por ser de alta demanda. Hoy no tiene rotación (sin venta o sin stock): revisar antes de abastecerlo.' : 'En OSR, por ser de alta demanda. Fuera de OSR solo la reserva para reabastecerlo, en un solo CD.')
      : abc === 'B' ? 'Fuera de OSR, en un solo CD de picking (demanda media). Entra a OSR solo si queda espacio después de los SKU A.'
        : 'Fuera de OSR, en un solo CD y en zona de baja rotación (reserva o niveles altos). No debe ocupar OSR.';
  if (!tot) return { donde, hoy: 'Sin stock al cierre del período.', tono: '--slate' };
  if (!abc) return { donde, hoy: `${N(tot)} u. al cierre del período${lista ? `: ${lista}` : ''}.`, tono: '--slate' };
  const enOsrTxt = `${N(enOsr)} u. en OSR (${pct}% de su stock)`;
  if (abc === 'A') {
    if (!enOsr) return { donde, hoy: `Sin stock en OSR: sus ${N(tot)} u. están fuera (${lista}). Llevar a OSR.`, tono: '--red' };
    return fuera.length > 1 ? { donde, hoy: `${enOsrTxt}. La reserva está repartida en ${fuera.length} CD (${lista}): consolidarla en ${fuera[0]}.`, tono: '--yellow' }
      : { donde, hoy: `${enOsrTxt}${fuera.length ? `; reserva en ${lista}` : ''}. Correcto.`, tono: '--green' };
  }
  if (abc === 'C' && enOsr) return { donde, hoy: `Ocupa OSR: ${enOsrTxt}. Liberar ese espacio para SKU de alta demanda${fuera.length ? `; el resto está en ${lista}` : ''}.`, tono: '--red' };
  if (fuera.length > 1) return { donde, hoy: `Repartido en ${fuera.length} CD (${lista}): consolidar en ${fuera[0]}.${enOsr ? ` Además, ${enOsrTxt}.` : ''}`, tono: '--yellow' };
  return { donde, hoy: `${fuera.length ? `En ${lista}` : 'Solo en OSR'}${enOsr && fuera.length ? `; además ${enOsrTxt}` : ''}. ${enOsr && abc === 'B' ? 'Aceptable si sobra espacio en OSR.' : 'Correcto.'}`, tono: enOsr && abc === 'B' ? '--yellow' : '--green' };
}

/** PNG de la historia del SKU en una lámina 16:9 (1920 × 1080): flujo entre CD a la izquierda y el recorrido día a día como matriz a la derecha */
async function imagenHistoria({ svg, sku, h, F, cds, nomT }) {
  const col = colorDe(cds), color = (n) => css(col(n)) || GRIS;
  const fam = getComputedStyle(document.body).fontFamily;
  const W = 1920, H = 1080, M = 56, izqW = 640, derX = M + izqW + 56, derW = W - derX - M;
  const { dias, ini } = diasRecorrido({ ...h, flujos: F });
  // rutas origen → destino de mayor a menor; si no caben todas como columnas, las menores se suman en «Otras rutas»
  const rutasM = new Map();
  for (const f of F) {
    const k = `${nodoO(f)}|${nodoD(f)}`, r = rutasM.get(k) || { k, o: nodoO(f), d: nodoD(f), q: 0 };
    r.q += f.qty; rutasM.set(k, r);
  }
  let rutas = [...rutasM.values()].sort((a, b) => b.q - a.q);
  const cdsSt = cds.filter((c) => ini[c] || dias.some((d) => d.st[c]));
  const cF = 128, cTu = 120, cSt = 112, anchoRutas = derW - cF - cTu - cdsSt.length * cSt - 20;
  const maxR = Math.max(1, Math.min(rutas.length, Math.floor(anchoRutas / 118)));
  if (rutas.length > maxR) {
    const resto = rutas.slice(maxR - 1);
    rutas = [...rutas.slice(0, maxR - 1), { k: 'otras', o: 'Otras rutas', d: `${resto.length} rutas`, q: resto.reduce((t, r) => t + r.q, 0), otras: new Set(resto.map((r) => r.k)) }];
  }
  const cR = anchoRutas / Math.max(1, rutas.length);
  const valor = (d, r) => d.movs.filter((x) => (r.otras ? r.otras.has(`${x.o}|${x.d}`) : `${x.o}|${x.d}` === r.k)).reduce((t, x) => t + x.q, 0);
  const maxCol = new Map(rutas.map((r) => [r.k, Math.max(1, ...dias.map((d) => valor(d, r)))]));

  // filas: tantos días como quepan con letra legible; los más antiguos que no caben igual suman en el total
  const tabTop = 178, altoEnc = 62, pie = 1020, disp = pie - tabTop - altoEnc;
  const cabe = Math.floor(disp / 27) - 2;
  const filasDias = dias.slice(0, Math.max(1, cabe)), omitidos = dias.length - filasDias.length;
  const rH = Math.min(42, disp / (filasDias.length + 2));
  const fs = Math.round(Math.max(14, Math.min(20, rH * 0.5)));

  const dg = svg ? await svgAImagen(svg) : null;
  const S = 2, cv = document.createElement('canvas'), ctx = cv.getContext('2d');
  cv.width = W * S; cv.height = H * S;
  ctx.scale(S, S); ctx.textBaseline = 'middle';
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, W, H);
  const texto = (t, x, y, font, fill = TINTA, align = 'left') => { ctx.font = font; ctx.fillStyle = fill; ctx.textAlign = align; ctx.fillText(t, x, y); ctx.textAlign = 'left'; };
  const punto = (x, y, c) => { ctx.beginPath(); ctx.roundRect(x, y - 6, 12, 12, 3); ctx.fillStyle = c; ctx.fill(); };

  // encabezado
  texto(`Historia del SKU ${sku}`, M, 56, `800 40px ${fam}`);
  texto([h.desc, h.depto, `período ${dm(h.fechas[0])} al ${dm(h.fechas[h.fechas.length - 1])}`, nomT.replace(/^ · /, '')].filter(Boolean).join('  ·  '), M, 100, `20px ${fam}`, GRIS);
  ctx.fillStyle = TINTA; ctx.fillRect(M, 126, W - 2 * M, 2.5);
  texto('Flujo entre CD', M, 156, `700 24px ${fam}`);
  texto('Recorrido día a día (unidades trasladadas por ruta)', derX, 156, `700 24px ${fam}`);

  // izquierda: diagrama y cifras del período
  const esc = dg ? Math.min(izqW / dg.w, 320 / dg.h) : 1, altoDg = dg ? dg.h * esc : 40;
  if (dg) ctx.drawImage(dg.img, M + (izqW - dg.w * esc) / 2, tabTop + 8, dg.w * esc, altoDg);
  else texto('Sin traslados en el período', M, tabTop + 30, `18px ${fam}`, GRIS);
  const totU = F.reduce((t, f) => t + f.qty, 0), dentro = F.filter((f) => nodoO(f) === nodoD(f)).reduce((t, f) => t + f.qty, 0);
  const cifras = [[N(totU), 'unidades trasladadas'], [N(F.length), 'movimientos'], [N(dias.length), 'días con traslados'], [totU ? `${Math.round((dentro / totU) * 100)}%` : '—', 'dentro del mismo CD']];
  const yC = tabTop + altoDg + 34;
  ctx.fillStyle = LINEA; ctx.fillRect(M, yC - 16, izqW, 1.5);
  cifras.forEach(([v, t], i) => { const x = M + i * (izqW / 4); texto(v, x, yC + 16, `800 32px ${fam}`); texto(t, x, yC + 47, `15px ${fam}`, GRIS); });

  // unidades por turno (el turno sale del registro de almacenamiento del WMS en la ubicación de destino)
  const porTurno = (pares) => { const m = new Map(); for (const [t, q] of pares) m.set(t || null, (m.get(t || null) || 0) + q); return m; };
  const barraTurnos = (m, x, yc, w, alto) => {
    const tot = [...m.values()].reduce((a, b) => a + b, 0); if (!tot) return;
    let xx = x;
    for (const [t] of TURNOS) {
      const v = m.get(t) || 0; if (!v) continue;
      const ww = (w * v) / tot; ctx.fillStyle = css(tDe(t)[3]) || GRIS; ctx.fillRect(xx, yc - alto / 2, Math.max(1, ww - 2), alto); xx += ww;
    }
  };
  const turTot = porTurno(F.map((f) => [f.turno, f.qty]));
  const yTu = yC + 84;
  texto('Por turno', M, yTu, `700 17px ${fam}`);
  barraTurnos(turTot, M + 100, yTu, izqW - 100, 18);
  let xL = M, yL = yTu + 32;
  for (const [t, nom] of TURNOS) {
    const v = turTot.get(t) || 0; if (!v) continue;
    const etq = `${nom} ${N(v)} u. (${Math.round((v / Math.max(1, totU)) * 100)}%)`;
    ctx.font = `16px ${fam}`; const wE = 18 + ctx.measureText(etq).width;
    if (xL > M && xL + wE > M + izqW) { xL = M; yL += 26; }
    punto(xL, yL, css(tDe(t)[3]) || GRIS); texto(etq, xL + 18, yL, `16px ${fam}`);
    xL += wE + 22;
  }

  // clasificación ABC / XYZ, su significado y dónde debe estar según su demanda (contra el stock al cierre del período)
  const mz = h.abc?.total || '', met = h.abc?.metodo || 'rotacion';
  const stFin = {};
  for (const u of h.ubicaciones) { const v = u.qty[h.fechas.length - 1]; if (v) stFin[u.cd] = (stFin[u.cd] || 0) + v; }
  const rec = segunDemanda(mz, stFin);
  const envolver = (t, font, maxW) => {
    ctx.font = font; const out = []; let l = '';
    for (const w of t.split(' ')) { const p = l ? `${l} ${w}` : w; if (l && ctx.measureText(p).width > maxW) { out.push(l); l = w; } else l = p; }
    if (l) out.push(l); return out;
  };
  const pad = 22, lh = 23, colT = 112, fT = `17px ${fam}`, fH = `600 17px ${fam}`;
  const significado = mz ? [`${mz[0]}: ${ABC_T[mz[0]] || ''}`, mz[1] && mz[1] !== '-' ? `${mz[1]}: ${XYZ_T[met]?.[mz[1]] || ''}` : 'sin XYZ'].join(' · ') : 'Sin clasificación vigente en Sloting';
  const porCdTxt = h.abc ? Object.entries(h.abc.porCd || {}).map(([c, v]) => `${c} ${v || '—'}`).join('  ·  ') : '';
  const lDonde = envolver(rec.donde, fT, izqW - 2 * pad - colT), lHoy = envolver(rec.hoy, fH, izqW - 2 * pad - colT);
  const altoP = pad + 22 + 36 + (porCdTxt ? 26 : 0) + 16 + lDonde.length * lh + 12 + lHoy.length * lh + pad - 8;
  const yP = Math.min(yL + 30, pie - 14 - altoP);
  ctx.beginPath(); ctx.roundRect(M, yP, izqW, altoP, 10); ctx.fillStyle = '#f8fafc'; ctx.fill(); ctx.strokeStyle = LINEA; ctx.lineWidth = 1.5; ctx.stroke();
  let yy = yP + pad + 20;
  const tM = mz && mz[1] !== '-' ? TONO_ABC['ABC'.indexOf(mz[0]) + 'XYZ'.indexOf(mz[1])] : '--slate';
  const cM = css(tM || '--slate') || GRIS;
  ctx.font = `800 26px ${fam}`; const wM = ctx.measureText(mz || '—').width + 30;
  ctx.beginPath(); ctx.roundRect(M + pad, yy - 20, wM, 40, 20); ctx.globalAlpha = 0.16; ctx.fillStyle = cM; ctx.fill(); ctx.globalAlpha = 1; ctx.strokeStyle = cM; ctx.lineWidth = 2; ctx.stroke();
  texto(mz || '—', M + pad + 15, yy + 1, `800 26px ${fam}`);
  texto('Clasificación ABC / XYZ', M + pad + wM + 16, yy - 10, `700 19px ${fam}`);
  texto(significado, M + pad + wM + 16, yy + 13, `16px ${fam}`, GRIS);
  yy += 36;
  if (porCdTxt) { yy += 4; texto(`Por CD: ${porCdTxt}`, M + pad, yy, `15px ${fam}`, GRIS); yy += 22; }
  yy += 16;
  texto('Debe estar', M + pad, yy, `700 17px ${fam}`);
  lDonde.forEach((l, i) => texto(l, M + pad + colT, yy + i * lh, fT));
  yy += lDonde.length * lh + 12;
  texto('Hoy', M + pad, yy, `700 17px ${fam}`);
  ctx.beginPath(); ctx.arc(M + pad + 52, yy, 7, 0, Math.PI * 2); ctx.fillStyle = css(rec.tono) || GRIS; ctx.fill();
  lHoy.forEach((l, i) => texto(l, M + pad + colT, yy + i * lh, fH));
  texto('El grosor de cada banda es proporcional a las unidades trasladadas.', M, pie + 4, `16px ${fam}`, GRIS);

  // derecha: matriz día × ruta y stock al cierre por CD
  const xRuta = (i) => derX + cF + cTu + i * cR, xSt = derX + cF + cTu + anchoRutas + 20, xTu = derX + cF;
  let y = tabTop;
  texto('Fecha', derX, y + altoEnc / 2, `700 17px ${fam}`, GRIS);
  texto('Turno', xTu, y + 18, `700 16px ${fam}`);
  texto('unidades por turno', xTu, y + 42, `14px ${fam}`, GRIS);
  rutas.forEach((r, i) => {
    const cx = xRuta(i) + cR / 2, c = r.otras ? GRIS : color(r.o);
    ctx.font = `700 16px ${fam}`; const w = ctx.measureText(r.o).width;
    punto(cx - (w + 18) / 2, y + 18, c); texto(r.o, cx - (w + 18) / 2 + 18, y + 18, `700 16px ${fam}`);
    texto(r.otras ? r.d : r.o === r.d ? 'dentro del CD' : `→ ${r.d}`, cx, y + 42, `16px ${fam}`, r.otras || r.o === r.d ? GRIS : TINTA, 'center');
  });
  ctx.fillStyle = LINEA; ctx.fillRect(xSt - 10, y + 6, 1.5, altoEnc + (filasDias.length + 2) * rH - 6);
  cdsSt.forEach((c, i) => {
    const xr = xSt + (i + 1) * cSt;
    texto('Stock', xr, y + 18, `16px ${fam}`, GRIS, 'right');
    ctx.font = `700 16px ${fam}`; const w = ctx.measureText(c).width;
    punto(xr - w - 18, y + 42, color(c)); texto(c, xr, y + 42, `700 16px ${fam}`, TINTA, 'right');
  });
  y += altoEnc;
  ctx.fillStyle = TINTA; ctx.fillRect(derX, y - 2, derW, 2);
  const fila = ({ fecha, sub, vals, st, total, tur }) => {
    const yc = y + rH / 2, fB = `700 ${fs}px ${fam}`, fN = `${fs}px ${fam}`;
    texto(fecha, derX, yc, fB);
    if (tur) barraTurnos(tur, xTu, yc, cTu - 22, Math.max(10, rH * 0.42));
    if (sub) { ctx.font = fB; texto(sub, derX + ctx.measureText(fecha).width + 8, yc + 1, `${fs - 4}px ${fam}`, GRIS); }
    rutas.forEach((r, i) => {
      const v = vals[i]; if (!v) return;
      if (!total) {
        ctx.globalAlpha = 0.1 + 0.4 * Math.min(1, v / maxCol.get(r.k));
        ctx.beginPath(); ctx.roundRect(xRuta(i) + 6, y + 3, cR - 12, rH - 6, 5); ctx.fillStyle = r.otras ? GRIS : color(r.o); ctx.fill(); ctx.globalAlpha = 1;
      }
      texto(N(v), xRuta(i) + cR / 2, yc, fB, TINTA, 'center');
    });
    cdsSt.forEach((c, i) => texto(st ? (st[c] ? N(st[c]) : '—') : '', xSt + (i + 1) * cSt, yc, total ? fB : fN, st && st[c] ? TINTA : GRIS, 'right'));
    y += rH;
    ctx.fillStyle = total ? TINTA : LINEA; ctx.fillRect(derX, total ? y - rH : y - 1, derW, total ? 2 : 1);
  };
  for (const d of filasDias) fila({ fecha: dm(d.fecha), sub: verDesde(d.fecha, d.desde) ? `desde ${dm(d.desde)}` : '', vals: rutas.map((r) => valor(d, r)), st: d.st, tur: porTurno(d.movs.flatMap((x) => [...x.tur])) });
  fila({ fecha: dm(h.fechas[0]), sub: 'inicio', vals: [], st: ini });
  fila({ fecha: 'Total', sub: omitidos ? 'período' : '', vals: rutas.map((r) => r.q), st: null, total: true, tur: turTot });
  if (omitidos) texto(`Se muestran los ${N(filasDias.length)} días más recientes; ${N(omitidos)} días anteriores suman en el total.`, derX, pie + 4, `16px ${fam}`, GRIS);

  texto('Centro de control CD · movimientos de SKU según la Base de stock diaria', W - M, H - 26, `14px ${fam}`, GRIS, 'right');
  await new Promise((ok) => cv.toBlob((b) => {
    const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = `historia_sku_${sku}.png`;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); ok();
  }, 'image/png'));
}

/** Recorrido día a día: los flujos CD → CD de cada día y el stock con que quedó cada CD */
function Recorrido({ h, cds }) {
  const col = colorDe(cds);
  const { dias, ini } = diasRecorrido(h);
  const chip = (n) => <span className="flujo-chip" style={{ '--c': `var(${col(n)})` }}>{n === SALIDA ? 'Salida' : n}</span>;
  // el día más reciente primero; el inicio del período queda al final
  return (
    <div className="flujo-wrap">
      <div className="flujo-enc" aria-hidden="true"><span>Fecha</span><span>Movimientos del día (origen → destino, unidades)</span><span>Stock al cierre por CD</span></div>
    <ol className="flujo-dias">
      {dias.map(({ fecha, desde, movs, st }) => {
        return (
          <li key={fecha}>
            <div className="flujo-f">{dm(fecha)}{verDesde(fecha, desde) && <small className="muted"> desde {dm(desde)}</small>}</div>
            <div className="flujo-mov">{movs.map((x, i) => (
              <div key={i}>{x.tipo === 'entrada' ? chip(ENTRADA) : chip(x.o)} <span className="muted">→</span> {x.tipo === 'salida' ? chip(SALIDA) : chip(x.d)}
                {' '}<b>{N(x.q)} u.</b> <span className="muted">· {N(x.ub.size)} {x.ub.size === 1 ? 'ubicación' : 'ubicaciones'}{x.tipo === 'traslado' && x.o === x.d ? ' · reubicación dentro del CD' : ''}</span>
                {[...x.tur].filter(([t]) => t).sort((a, b) => b[1] - a[1]).map(([t, u]) => <span key={t} className="flujo-chip" style={{ '--c': `var(${tDe(t)[3]})`, marginLeft: 6 }} title={horasTxt({ horas: x.horas.filter((r) => r.turno === t) })}>{tDe(t)[1]} {N(u)}</span>)}</div>))}</div>
            <div className="flujo-st" title="Stock del SKU en cada CD después de los movimientos del día">{Object.keys(st).length ? Object.entries(st).sort(([a], [b]) => cds.indexOf(a) - cds.indexOf(b)).map(([c, q]) => <span key={c}>{chip(c)} {N(q)}</span>) : <span className="muted">sin stock</span>}</div>
          </li>);
      })}
      <li><div className="flujo-f">{dm(h.fechas[0])}</div><div className="flujo-mov muted">Inicio del período</div>
        <div className="flujo-st">{Object.entries(ini).map(([c, q]) => <span key={c}>{chip(c)} {N(q)}</span>)}</div></li>
    </ol>
    </div>
  );
}

// Historia de un SKU: trazabilidad (origen, destino y cantidad) y ubicaciones (filas) por día de foto (columnas)
function Historia({ sku, desde, hasta, alcance = '', cerrar }) {
  const d = useCarga(() => api.get(`/continuidad/inventario/movimientos/sku?${new URLSearchParams({ sku, desde, hasta })}`), [sku, desde, hasta]);
  const h0 = d.data;
  // filtro «Movimiento» de la página: con «Entre CD» quedan solo los traslados de un CD a otro; con «Dentro del mismo CD», las
  // reubicaciones en el mismo CD. Las entradas y salidas no son traslados y se mantienen en la trazabilidad.
  const pasaAlcance = (f) => f.tipo !== 'traslado' || !alcance || (alcance === 'entre') === (nodoO(f) !== nodoD(f));
  const h = h0 && alcance ? { ...h0, flujos: h0.flujos.filter(pasaAlcance) } : h0;
  const nomA = alcance === 'entre' ? ' entre CD' : alcance === 'mismo' ? ' dentro del mismo CD' : '';
  const [tSel, setTSel] = useRecordado('inventario:movimientos:tipo', 'todos');
  const refFlujo = useRef(null);
  const [generando, setGenerando] = useState(false);
  // traslados del turno elegido: los usan el diagrama, el recorrido y la imagen para presentación
  const cds = h ? [...new Set(h.ubicaciones.map((u) => u.cd))].sort() : [];
  const todos = h ? h.flujos.filter((f) => f.tipo === 'traslado') : [];
  // segmentación por turno: el turno sale del registro de almacenamiento del WMS en la ubicación de destino
  const deT = (t) => (t === 'todos' ? todos : todos.filter((f) => (f.turno || null) === (t === 'sin' ? null : t)));
  const traslados = deT(tSel);
  const nomT = (nomA ? ` · solo traslados${nomA}` : '') + (tSel === 'todos' ? '' : tSel === 'sin' ? ' · sin registro de turno' : ` · turno ${tDe(tSel)[1]}`);
  const bajarImagen = async () => {
    setGenerando(true);
    try { await imagenHistoria({ svg: refFlujo.current?.querySelector('svg'), sku, h, F: traslados, cds, nomT }); }
    catch (e) { window.alert(`No se pudo generar la imagen: ${e.message}`); }
    finally { setGenerando(false); }
  };
  return (
    <Card title={`Historia del SKU ${sku}`} hint={h ? `${h.desc || ''}${h.depto ? ` · ${h.depto}` : ''} · ${N(h.ubicaciones.length)} ubicaciones en el período · ${N(h.cambios)} cambios de ubicación. ` : ''}
      actions={<div className="row" style={{ gap: 8 }}>
        {h && traslados.length > 0 && <button type="button" className="ghost" onClick={bajarImagen} disabled={generando}
          title="Imagen PNG con el flujo entre CD a la izquierda y el recorrido día a día a la derecha, con el turno elegido">{generando ? 'Generando…' : 'Descargar imagen'}</button>}
        {h && h.fechas.length > 0 && <button type="button" className="ghost" onClick={() => descargar([['CD', 'Ubicación', ...h.fechas], ...h.ubicaciones.map((u) => [u.cd, u.ubicacion, ...u.qty.map((v) => v ?? '')]), ['', 'Total', ...h.total]], `historia_sku_${sku}.csv`)}>Descargar CSV</button>}
        <button type="button" className="ghost" onClick={cerrar}>Cerrar</button></div>}>
      {!h ? <Cargando error={d.error} /> : !h.fechas.length ? <p className="empty">Sin fotos de stock en el período.</p> : <>
        {h.abc && <p className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center', margin: '0 0 10px' }}>
          <b>Clasificación ABC / XYZ:</b> <Abc m={h.abc.total} metodo={h.abc.metodo} /> <span className="muted">todos los CD</span>
          {Object.entries(h.abc.porCd).map(([c, m]) => <span key={c} style={{ whiteSpace: 'nowrap' }}><span className="muted">· {c}</span> <Abc m={m} metodo={h.abc.metodo} /></span>)}
          <span className="hint" style={{ margin: 0 }}>· XYZ por {h.abc.metodo === 'historia' ? 'variabilidad mensual' : 'rotación (ventas / stock)'}; la clasificación vigente de Sloting, ABC / XYZ</span>
        </p>}
        {h.flujos.length > 0 && (() => {
          return <>
            <div className="row spread" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <h4 className="dash-sub" style={{ margin: 0 }}>Flujo entre CD{nomT} <small>solo movimientos internos (traslados): de dónde a dónde y cuántas unidades; pasa el mouse por cada banda</small></h4>
              <div className="seg-inv" role="group" aria-label="Turno">
                {[['todos', 'Todos', null], ...TURNOS.map(([t, nom, , c]) => [t || 'sin', nom, c])].map(([v, t, c]) => {
                  const L = deT(v), u = L.reduce((a, f) => a + f.qty, 0);
                  return <button key={v} type="button" aria-pressed={tSel === v} disabled={!L.length && v !== 'todos'} onClick={() => setTSel(v)}
                    title={v === 'todos' ? 'Todos los traslados' : `${t}: ${N(L.length)} movimientos`}>
                    {c && <i style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 4, background: `var(${c})`, marginRight: 5 }} />}{t} <small className="muted">{N(u)} u.</small></button>;
                })}
              </div>
            </div>
            {traslados.length ? <div ref={refFlujo}><Flujo key={tSel} F={traslados} cds={cds} /></div> :<p className="empty">{todos.length ? 'No hay traslados en este turno.' : nomA ? `El SKU no tuvo traslados${nomA} en el período.` : 'El SKU no tuvo traslados en el período (solo entradas o salidas).'}</p>}
            <p className="hint" style={{ marginTop: 4 }}>El turno (AM 06–14 h, PM 14–22 h, Noche 22–06 h) sale del registro de almacenamiento del WMS en la ubicación de destino; {N(todos.filter((f) => f.turno).length)} de {N(todos.length)} traslados lo tienen. Los demás (reubicaciones que no pasan por almacenamiento) quedan en «Sin registro».</p>
            <h4 className="dash-sub" style={{ marginTop: 14 }}>Recorrido día a día{nomT} <small>traslados CD → CD de cada día y el stock con que quedó cada CD</small></h4>
            <Recorrido h={{ ...h, flujos: traslados }} cds={cds} />
          </>;
        })()}
        <h4 className="dash-sub" style={{ marginTop: 14 }}>Trazabilidad por ubicación: de dónde a dónde y cuánto</h4>
        <Trazabilidad h={h} />
        <h4 className="dash-sub" style={{ marginTop: 14 }}>Ubicaciones por día</h4>
        <p className="hint" style={{ marginTop: -4 }}>Cada celda es la cantidad del SKU en la ubicación ese día; vacía, no estaba.</p>
        <div className="tscroll val-det mov-hist" style={{ maxHeight: 480, overflow: 'auto' }}><table>
          <thead><tr><th>CD</th><th>Ubicación</th>{h.fechas.map((f) => <th key={f} className="num">{dm(f)}</th>)}</tr></thead>
          <tbody>
            {h.ubicaciones.map((u) => (
              <tr key={`${u.cd}|${u.ubicacion}`}><td>{u.cd}</td><td>{u.ubicacion}</td>
                {u.qty.map((v, i) => <td key={i} className={`num ${v === null ? '' : 'mov-si'}`}>{v === null ? '' : N(v)}</td>)}</tr>))}
            <tr className="tot"><td /><td><b>Total</b></td>{h.total.map((v, i) => <td key={i} className="num"><b>{N(v)}</b></td>)}</tr>
          </tbody>
        </table></div>
        <p className="hint">De una foto a la siguiente, lo que baja en una ubicación se empareja con lo que sube en otra: primero cantidades iguales (también traslados parciales), luego las ubicaciones que quedaron vacías. Una baja sin destino es salida (venta o picking); lo que sube sin origen es entrada.</p>
      </>}
    </Card>
  );
}

export default function InventarioMovimientos() {
  const [filtro, setFiltro] = useRecordado('inventario:movimientos:filtro', { desde: '', hasta: '', cd: '', zona: '', depto: '', buscar: '', alcance: '', veces: '' });
  const [busca, setBusca] = useState(() => filtro.buscar || '');
  const [sku, setSku] = useRecordado('inventario:movimientos:sku', '');
  const [clase, setClase] = useRecordado('inventario:movimientos:clase', '');
  const d = useCarga(() => api.get(`/continuidad/inventario/movimientos?${new URLSearchParams(filtro)}`), [filtro]);
  const r = d.data;
  if (!r) return <><PageHead title="Movimientos de SKU" /><Cargando error={d.error} />{!d.error && <p className="hint">La primera vez se comparan todas las fotos de stock; puede tardar unos segundos.</p>}</>;
  const set = (k) => (e) => setFiltro({ ...filtro, desde: filtro.desde || r.desde || '', hasta: filtro.hasta || r.hasta || '', [k]: e.target.value });
  const T = r.tot;
  const ver = (s) => { setSku(s); setTimeout(() => document.getElementById('mov-historia')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50); };
  const linkSku = (v) => <button type="button" className="link mono" onClick={() => ver(v)} title="Ver la historia del SKU">{v}</button>;

  const porDia = T && {
    labels: r.porDia.map((x) => dm(x.fecha)),
    datasets: Object.entries(CLASE).map(([k, [t, c]]) => ({ label: t, data: r.porDia.map((x) => x[k]), backgroundColor: css(c), borderRadius: 3, borderSkipped: false, maxBarThickness: 38 }))
  };
  const frec = T && {
    labels: r.frec.map((x) => (x.n === 5 ? '5 o más' : x.n === 1 ? '1 vez' : `${x.n} veces`)),
    datasets: [{ label: 'SKU', data: r.frec.map((x) => x.skus), backgroundColor: css('--blue'), borderRadius: 4, borderSkipped: false, maxBarThickness: 44 }]
  };
  const kpi = (k, v, n, title) => <div className="kpi" title={title}><dt>{k}</dt><dd>{v}</dd>{n && <small className="muted" style={{ display: 'block', fontSize: 12 }}>{n}</small>}</div>;

  return (
    <>
      <PageHead title="Movimientos de SKU" sub={r.fotos >= 2 ? `Cambios de ubicación comparando la Base de stock de cada día con la del día anterior. Hay ${N(r.fotos)} fotos de stock, del ${dmy(r.primera)} al ${dmy(r.ultima)}.` : 'Se necesitan al menos dos Bases de stock (inicio de la jornada) cargadas.'} />
      {r.fotos >= 2 && <>
        <div className="filters" style={{ alignItems: 'flex-end' }}>
          <label className="field" style={{ width: 'auto' }}><span>Desde</span><input type="date" value={filtro.desde || r.desde || ''} onChange={set('desde')} /></label>
          <label className="field" style={{ width: 'auto' }}><span>Hasta</span><input type="date" value={filtro.hasta || r.hasta || ''} onChange={set('hasta')} /></label>
          <label className="field" style={{ width: 'auto' }}><span>CD</span><select value={filtro.cd} onChange={set('cd')}><option value="">Todos</option>{r.cds.map((c) => <option key={c}>{c}</option>)}</select></label>
          <label className="field" style={{ width: 'auto' }}><span>Movimiento</span><select value={filtro.alcance} onChange={set('alcance')} title="Solo cambios de ubicación de un CD a otro, o solo dentro del mismo CD">
            <option value="">Todos</option><option value="entre">Entre CD</option><option value="mismo">Dentro del mismo CD</option></select></label>
          <label className="field" style={{ width: 'auto' }}><span>{filtro.alcance === 'entre' ? 'Veces que cambió de CD' : 'Veces que cambió'}</span>
            <select value={filtro.veces} onChange={set('veces')} title="Cuántas veces cambió de ubicación el SKU en el período (con Movimiento «Entre CD», cuántas veces pasó de un CD a otro). Es el mismo conteo del gráfico «SKU por cantidad de cambios».">
              <option value="">Todas</option>{(r.frec || []).map((x) => <option key={x.n} value={x.n}>{x.n === 5 ? '5 o más' : x.n === 1 ? '1 vez' : `${x.n} veces`} ({N(x.skus)} SKU)</option>)}</select></label>
          <label className="field" style={{ width: 'auto' }}><span>Zona</span><select value={filtro.zona} onChange={set('zona')} title="Las 3 primeras letras de la ubicación"><option value="">Todas</option>{r.zonas.map((z) => <option key={z}>{z}</option>)}</select></label>
          <label className="field" style={{ width: 'auto' }}><span>Depto</span><select value={filtro.depto} onChange={set('depto')} style={{ maxWidth: 240 }}><option value="">Todos</option>{r.deptos.map((x) => <option key={x}>{x}</option>)}</select></label>
          <label className="field" style={{ width: 'auto' }}><span>SKU o descripción</span>
            <input type="search" placeholder="Enter para buscar" value={busca} style={{ width: 190 }}
              onChange={(e) => { setBusca(e.target.value); if (!e.target.value) setFiltro({ ...filtro, buscar: '' }); }}
              onKeyDown={(e) => e.key === 'Enter' && setFiltro({ ...filtro, buscar: busca.trim() })} /></label>
          {(filtro.desde || filtro.cd || filtro.zona || filtro.depto || filtro.buscar || filtro.alcance || filtro.veces) && <button type="button" className="ghost" onClick={() => { setBusca(''); setFiltro({ desde: '', hasta: '', cd: '', zona: '', depto: '', buscar: '', alcance: '', veces: '' }); }}>Quitar filtros</button>}
        </div>
        {r.alcance && <p className="hint">Mostrando solo cambios de ubicación {r.alcance === 'entre' ? 'de un CD a otro' : 'dentro del mismo CD'}: los almacenamientos y las ubicaciones vaciadas no se cuentan con este filtro.</p>}
        {r.saltos.length > 0 && <p className="hint">Días sin foto de stock: {r.saltos.map((s) => `${dm(s.desde)} → ${dm(s.hasta)}`).join(' · ')}. Los cambios de esos días se ven juntos en la foto siguiente.</p>}

        {!T || !(T.traslado + T.almacenamiento + T.vaciada) ? <p className="empty">Sin movimientos entre el {dmy(r.desde)} y el {dmy(r.hasta)} con estos filtros.</p> : <>
          <dl className="kpis">
            {kpi('Cambios de ubicación', N(T.traslado), `${N(r.pares)} ${r.pares === 1 ? 'día comparado' : 'días comparados'} · ${N(div(T.traslado, r.pares))} por día`, CLASE.traslado[2])}
            {kpi('SKU que cambiaron', N(T.skusCambio), `${(div(T.traslado, T.skusCambio) || 0).toFixed(1).replace('.', ',')} cambios por SKU`)}
            {kpi('Entre CD', N(T.entreCd), 'el SKU pasa de un CD a otro')}
            {kpi('Almacenamientos', N(T.almacenamiento), 'ubicación nueva con stock nuevo', CLASE.almacenamiento[2])}
            {kpi('Ubicaciones vaciadas', N(T.vaciada), 'venta o picking', CLASE.vaciada[2])}
            {kpi('Ubicaciones con movimiento', N(T.ubicaciones))}
          </dl>

          <div className="grid" style={{ marginTop: 12 }}>
            <Card className="s8" title="Movimientos por día" hint="Por día de la foto: lo que cambió desde la foto anterior.">
              <Grafico apilado alto={270} label="Movimientos por día" datos={porDia} />
            </Card>
            <Card className="s4" title="SKU por cantidad de cambios" hint="Cuántas veces cambió de ubicación cada SKU en el período.">
              <Grafico alto={270} leyenda={false} label="SKU por cantidad de cambios de ubicación" datos={frec} />
            </Card>
          </div>

          <Card title="Por CD">
            <TablaOrden filas={r.porCd} inicial={['traslado', -1]} clave={(x) => x.cd} cols={[
              ['cd', 'CD'], ['traslado', 'Cambios de ubicación', true, N], ['skus', 'SKU que cambiaron', true, N], ['entreCd', 'Entre CD', true, N],
              ['almacenamiento', 'Almacenamientos', true, N], ['vaciada', 'Ubicaciones vaciadas', true, N]]} />
          </Card>

          {r.matriz && <MatrizMov M={{ ...r.matriz, dias: r.pares }} metodo={r.matriz.metodo || 'rotacion'} clase={clase} setClase={setClase} />}

          <Card title={`SKU con más cambios de ubicación${r.veces ? ` · ${r.veces === 5 ? '5 o más' : r.veces === 1 ? '1 vez' : `${r.veces} veces`}${r.alcance === 'entre' ? ' de CD' : ''}` : ''}${clase ? ` · clase ${clase}` : ''}`} hint={`${N(r.totalSkus)} SKU cambiaron de ${r.alcance === 'entre' ? 'CD' : 'ubicación'}${r.veces ? ` ${r.veces === 5 ? '5 o más veces' : r.veces === 1 ? '1 vez' : `${r.veces} veces`}` : ''}${r.totalSkus > r.skus.length ? ` (se muestran los ${N(r.skus.length)} con más cambios)` : ''}. Clic en el SKU para ver su historia.`}
            actions={<button type="button" className="ghost" onClick={() => descargar([['SKU', 'Descripción', 'Depto', 'ABC / XYZ', 'CD', 'Cambios de ubicación', 'Días con cambios', 'Entre CD', 'Ubicaciones distintas', 'Almacenamientos', 'Vaciadas', 'Último cambio'],
              ...r.skus.map((x) => [x.sku, x.desc, x.depto, x.abc || '', x.cds, x.cambios, x.dias, x.entreCd, x.ubicaciones, x.almacenamiento, x.vaciada, x.ultimo])], `movimientos_sku_${r.desde}_${r.hasta}.csv`)}>Descargar CSV</button>}>
            {clase && <p className="hint">Filtrado por la clase {clase}: {N(r.skus.filter((x) => (x.abc || '—') === clase).length)} SKU del ranking. <button type="button" className="link" onClick={() => setClase('')}>Quitar filtro</button></p>}
            <TablaOrden filas={clase ? r.skus.filter((x) => (x.abc || '—') === clase) : r.skus} inicial={['cambios', -1]} max={100} clave={(x) => x.sku} cols={[
              ['sku', 'SKU', false, linkSku], ['desc', 'Descripción', false, (v) => <span style={{ fontSize: 12.5 }}>{v || '—'}</span>], ['depto', 'Depto', false, (v) => <span style={{ fontSize: 12.5 }}>{v || '—'}</span>], ['abc', 'ABC / XYZ', false, (v) => <Abc m={v} />], ['cds', 'CD'],
              ['cambios', 'Cambios', true, (v) => <b>{N(v)}</b>], ['dias', 'Días con cambios', true, N], ['entreCd', 'Entre CD', true, N], ['ubicaciones', 'Ubic. distintas', true, N],
              ['almacenamiento', 'Almac.', true, N], ['vaciada', 'Vaciadas', true, N], ['ultimo', 'Último cambio', false, (v) => (v ? dm(v) : '—')]]} />
          </Card>

          <div id="mov-historia">{sku && <Historia sku={sku} desde={r.desde} hasta={r.hasta} alcance={filtro.alcance} cerrar={() => setSku('')} />}</div>

          <p className="hint">Resolución diaria: si un SKU se movió dos veces en el mismo día, se ve solo dónde quedó. La clase (cambio de ubicación, almacenamiento o vaciada) se deduce del stock total del SKU en todos los CD: {Object.values(CLASE).map(([t, , a]) => `${t}: ${a.charAt(0).toLowerCase()}${a.slice(1)}`).join(' ')}</p>
        </>}
      </>}
    </>
  );
}
