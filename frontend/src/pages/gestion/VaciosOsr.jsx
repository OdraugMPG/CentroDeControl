// Sloting → Evolución OSR → Totes vacíos: seguimiento del recall de totes vacíos del OSR con la foto diaria de KiSoft
// (carga en Datos). Primero el diagnóstico (¿los vacíos de un día siguen vacíos al día siguiente?), luego el arrastre día a
// día, por flujo, la antigüedad de los vacíos y las posiciones que se pueden liberar. Por defecto se analiza el flujo
// goods-to-man (vacíos guardados en el OSR); dispatch son totes del despacho que rotan solos.
import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, qs, fmt, pct, fFecha, urlApi } from './api.js';
import { toast } from './ui.jsx';
import { useRecordado } from '../../lib/recordar.js';

const DSEM = ['do', 'lu', 'ma', 'mi', 'ju', 'vi', 'sá'];
const diaCorto = (iso) => `${DSEM[new Date(iso + 'T12:00:00').getDay()]} ${iso.slice(8, 10)}-${iso.slice(5, 7)}`;
const pctN = (v) => (v === null || v === undefined ? '—' : pct(v));
const tile = (k, v, cls = '', n = '') => <div className={'kpi ' + cls}><div className="k">{k}</div><div className="v">{v}</div>{n && <div className="n">{n}</div>}</div>;
const C_SIGUEN = 'var(--bad)', C_NUEVOS = 'var(--warn)', C_BASE = 'var(--muted)';
const conHora = (iso, h) => `${diaCorto(iso)}${h ? ` ${h}` : ''}`;

/** Vacíos por foto: los que siguen vacíos desde la foto anterior (abajo) + los nuevos vacíos (arriba). */
function Arrastre({ serie, h, setH }) {
  if (!serie.length) return null;
  const max = Math.max(1, ...serie.map((d) => d.vacios)) * 1.1;
  const paso = [1, 2, 5, 10, 20, 50, 100, 200, 250, 500, 1000, 2000, 5000, 10000].find((p) => max / p <= 6) || 20000;
  const ticks = [];
  for (let t = 0; t <= max; t += paso) ticks.push(t);
  const n = serie.length, ancho = 100 / n;
  const sel = h !== null ? h : n - 1, d = serie[sel];
  const pasoX = Math.max(1, Math.ceil(n / 12));
  const alto = (v) => `${(v / max) * 100}%`;
  return (
    <div className="eo-graf">
      <div className="row spread" style={{ alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 4 }}>
        <h4 style={{ margin: 0 }}>Totes vacíos por día: cuántos vienen del día anterior</h4>
        <div className="legend eo-ley">
          <span><i style={{ background: C_SIGUEN }} />Siguen vacíos desde la foto anterior</span>
          <span><i style={{ background: C_NUEVOS }} />Nuevos vacíos</span>
          <span><i style={{ background: C_BASE }} />Primera foto</span>
        </div>
      </div>
      <div className="eo-lee" aria-live="polite">
        <b>{conHora(d.fecha, d.horario)}</b> · {fmt(d.vacios)} vacíos
        {d.siguen !== null ? <> · <span style={{ color: C_SIGUEN }}>●</span> {fmt(d.siguen)} siguen de los {fmt(d.vaciosAnt)} del {conHora(d.ant, d.horarioAnt)} (<b>{pct(d.pctSiguen)}</b>) · salieron {fmt(d.usados)} · <span style={{ color: C_NUEVOS }}>●</span> {fmt(d.nuevos)} nuevos</> : ' · primera foto cargada'}
      </div>
      <div className="ho-plot eo-plot">
        <div className="ho-y">{ticks.map((t) => <span key={t} style={{ bottom: alto(t) }}>{fmt(t)}</span>)}</div>
        <div className="ho-area" onMouseLeave={() => setH(null)} style={{ position: 'relative' }}>
          {ticks.map((t) => <div key={t} style={{ position: 'absolute', left: 0, right: 0, bottom: alto(t), borderTop: '1px solid var(--line)', opacity: 0.6 }} />)}
          {serie.map((x, i) => (
            <div key={x.fecha} onMouseEnter={() => setH(i)} title={`${conHora(x.fecha, x.horario)}: ${fmt(x.vacios)} vacíos`}
              style={{ position: 'absolute', left: `${i * ancho}%`, width: `${ancho}%`, top: 0, bottom: 0, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', alignItems: 'center', opacity: h === null || h === i ? 1 : 0.55 }}>
              {x.siguen === null
                ? <div style={{ width: 'max(4px, 55%)', height: alto(x.vacios), background: C_BASE, borderRadius: '4px 4px 0 0' }} />
                : <>
                  <div style={{ width: 'max(4px, 55%)', height: alto(x.nuevos), background: C_NUEVOS, borderRadius: '4px 4px 0 0', borderBottom: x.siguen ? '2px solid var(--panel)' : 0 }} />
                  <div style={{ width: 'max(4px, 55%)', height: alto(x.siguen), background: C_SIGUEN }} />
                </>}
            </div>))}
        </div>
        <div className="ho-x">{serie.map((x, i) => (i % pasoX === 0 || i === h) &&
          <span key={x.fecha} style={{ left: `${(i + 0.5) * ancho}%` }} className={i === h ? 'on' : ''}>{conHora(x.fecha, x.horario)}</span>)}</div>
      </div>
    </div>
  );
}

export default function VaciosOsr({ desde, hasta }) {
  const [f, setF] = useRecordado('evolucionOsr:vacios', { fecha: '', colchon: 2, flujo: '' });
  const [r, setR] = useState(null);
  const [cargando, setCargando] = useState(false);
  const [h, setH] = useState(null);
  const p = { ...f, desde, hasta };
  React.useEffect(() => {
    setCargando(true);
    const t = setTimeout(() => api.get('/api/osr/vacios' + qs(p)).then(setR).catch((e) => toast(e.message, true)).finally(() => setCargando(false)), 200);
    return () => clearTimeout(t);
  }, [JSON.stringify(p)]);

  if (!r) return <p className="note">{cargando ? 'Calculando…' : ''}</p>;
  if (!r.cargada) return (
    <div className="alert">Aún no hay fotos de totes vacíos del OSR. Cárgalas en <Link to="/cargas#carga-osrvacios">Datos, Totes vacíos del OSR</Link>, una por día con su fecha: con dos o más fotos se ve si los vacíos salen del OSR (recall) o se acumulan.</div>);
  const d = r.dia, I = r.impacto, D = r.diagnostico;
  const fl = r.flujo === 'TODOS' ? 'todos los flujos' : r.flujo;
  const pares = r.serie.filter((x) => x.siguen !== null);
  const viejos = r.fotos3 ?? null;
  return (
    <>
      <div className="row" style={{ alignItems: 'flex-end', gap: 14, flexWrap: 'wrap', margin: '4px 0 12px' }}>
        <div><label className="lbl" htmlFor="tv-fl">Container flow type</label>
          <select id="tv-fl" value={r.flujo} onChange={(e) => setF({ ...f, flujo: e.target.value })}>
            {r.flujos.map((x) => <option key={x.flujo} value={x.flujo}>{x.flujo}{x.flujo === r.flujoRecall ? ' (vacíos guardados, recall)' : ''}</option>)}
            {!r.flujos.some((x) => x.flujo === r.flujo) && r.flujo !== 'TODOS' && <option value={r.flujo}>{r.flujo}</option>}
            <option value="TODOS">Todos los flujos</option></select></div>
        <div><label className="lbl" htmlFor="tv-f">Foto del</label>
          <select id="tv-f" value={r.fecha} onChange={(e) => setF({ ...f, fecha: e.target.value })}>{[...r.fechas].reverse().map((x) => <option key={x} value={x}>{diaCorto(x)} {x.slice(0, 4)}</option>)}</select></div>
        <div><label className="lbl" htmlFor="tv-c">Colchón para el ingreso (días)</label>
          <input id="tv-c" type="number" min="0" step="0.5" style={{ width: 90 }} value={f.colchon} onChange={(e) => setF({ ...f, colchon: e.target.value })} /></div>
        <a className="btn sm" href={urlApi('/api/osr/vacios/excel' + qs(p))}>Descargar reporte Excel</a>
        <Link className="note" to="/cargas#carga-osrvacios">Cargar otra foto</Link>
        {cargando && <span className="note">Calculando…</span>}
      </div>

      {D ? (
        <div className={`alert ${D.nivel === 'good' ? '' : 'warn'}`} style={{ borderLeft: `4px solid var(--${D.nivel})`, marginBottom: 12 }}>
          <b style={{ color: `var(--${D.nivel})` }}>Recall de totes vacíos: {D.estado.toLowerCase()}.</b> {D.texto.replace(/^[^:]+: [^.]+\. /, '')}
          {D.mixto && <div className="note" style={{ margin: '4px 0 0' }}>Hay fotos de distinto horario (AM y PM): entre una PM y una AM pasa medio día menos de operación.</div>}
        </div>
      ) : <div className="alert" style={{ marginBottom: 12 }}>Carga una segunda foto para medir si los vacíos de un día siguen vacíos al día siguiente.</div>}

      <div className="grid-kpi kpi-linea" style={{ marginBottom: 12 }}>
        {tile('Arrastre al día siguiente', D ? pct(D.arrastre) : '—', D ? D.nivel : '', D ? `de los vacíos de un día siguen vacíos al siguiente (${fFecha(D.desde)} al ${fFecha(D.hasta)})` : '')}
        {tile('Vacíos salidos (recall o uso)', D ? fmt(D.salieron) : '—', D ? (D.nivel === 'good' ? 'good' : 'bad') : '', D ? `en ${fmt(D.dias)} días · ${fl}` : '')}
        {tile('Totes vacíos', fmt(d.vacios), '', D ? `al ${fFecha(r.fecha)} · eran ${fmt(D.ini)} el ${fFecha(D.desde)}` : `al ${fFecha(r.fecha)}`)}
        {tile('Acumulación por día', D ? `${D.porDia >= 0 ? '+' : '−'}${fmt(Math.abs(D.porDia))}` : '—', D && D.porDia > 0 ? 'bad' : 'good', D ? `${D.acumulado >= 0 ? '+' : '−'}${fmt(Math.abs(D.acumulado))} totes en el período` : '')}
        {tile('De las posiciones del OSR', pctN(d.pctPos), d.pctPos > 0.03 ? 'warn' : '', I ? `${fmt(d.vacios)} de ${fmt(I.positions)} posiciones sin stock` : 'carga la capacidad del OSR para verlo')}
        {tile('Posiciones que se pueden liberar', r.exceso === null ? '—' : fmt(r.exceso), r.exceso > 0 ? 'bad' : 'good', r.recomendado !== null ? `sobre un colchón de ${fmt(r.recomendado)} (${fmt(Number(r.colchon), 1)} días × ${fmt(r.usoDia, 1)} usados por día)` : '')}
      </div>
      {I && r.exceso !== null && I.ocupSinExceso !== null && <p className="note" style={{ marginTop: 0 }}>
        Ocupación del OSR (capacidad del {fFecha(I.cargado)}): <b>{pct(I.ocup)}</b> hoy → <b>{pct(I.ocupSinExceso)}</b> liberando los {fmt(r.exceso)} vacíos sobre el colchón (los que llevan más días vacíos primero).</p>}
      {d.conStock > 0 && <div className="alert warn">{fmt(d.conStock)} totes del archivo de vacíos aparecen con stock en la foto de KiSoft por compartimento del mismo día: revisar con la operación.</div>}

      <Arrastre serie={r.serie} h={h} setH={setH} />

      <h3 style={{ margin: '18px 0 8px' }}>Arrastre día a día · {fl}</h3>
      <div className="tbl" style={{ maxHeight: 360 }}>
        <table>
          <thead><tr><th>Desde la foto</th><th>Hasta la foto</th><th className="num">Vacíos al inicio</th><th className="num">Siguen vacíos</th><th className="num">% arrastre</th>
            <th className="num" title="Vacíos de la foto anterior que ya no están vacíos: salieron del OSR (recall) o se usaron para ingresar stock">Salieron</th>
            <th className="num" title="Totes que se vaciaron desde la foto anterior">Nuevos vacíos</th><th className="num">Vacíos al final</th><th className="num">% posiciones OSR</th></tr></thead>
          <tbody>{[...pares].reverse().map((x) => (
            <tr key={x.fecha} className={x.fecha === r.fecha ? 'sel' : ''}>
              <td>{conHora(x.ant, x.horarioAnt)}</td><td>{conHora(x.fecha, x.horario)}</td><td className="num">{fmt(x.vaciosAnt)}</td>
              <td className="num" style={{ color: C_SIGUEN }}><b>{fmt(x.siguen)}</b></td><td className="num"><b>{pct(x.pctSiguen)}</b></td>
              <td className="num" style={{ color: 'var(--good)' }}>{fmt(x.usados)}</td><td className="num">{fmt(x.nuevos)}</td><td className="num"><b>{fmt(x.vacios)}</b></td><td className="num">{pctN(x.pctPos)}</td>
            </tr>))}</tbody>
        </table>
      </div>

      <h3 style={{ margin: '18px 0 8px' }}>Arrastre por flujo</h3>
      <div className="tbl" style={{ maxHeight: 300 }}>
        <table>
          <thead><tr><th>Desde</th><th>Hasta</th><th>Container flow type</th><th className="num">Vacíos al inicio</th><th className="num">Siguen vacíos</th><th className="num">% arrastre</th><th className="num">Salieron</th><th className="num">Nuevos</th><th className="num">Vacíos al final</th></tr></thead>
          <tbody>{[...r.arrastreFlujo].reverse().map((x) => (
            <tr key={x.b + x.flujo} className={x.flujo === r.flujo ? 'sel' : ''}>
              <td>{diaCorto(x.a)}</td><td>{diaCorto(x.b)}</td><td>{x.flujo}</td><td className="num">{fmt(x.na)}</td><td className="num">{fmt(x.siguen)}</td>
              <td className="num"><b style={{ color: x.pct >= 0.9 ? 'var(--bad)' : x.pct >= 0.5 ? 'var(--warn)' : 'var(--good)' }}>{pctN(x.pct)}</b></td>
              <td className="num">{fmt(x.salen)}</td><td className="num">{fmt(x.nuevos)}</td><td className="num">{fmt(x.nb)}</td></tr>))}</tbody>
        </table>
      </div>
      <p className="note">goods-to-man = vacíos guardados en el OSR (a los que aplica el recall). dispatch = totes del flujo de despacho: rotan solos y no indican recall. Mezclar los dos flujos esconde la acumulación.</p>

      <div className="row" style={{ gap: 18, flexWrap: 'wrap', alignItems: 'flex-start', marginTop: 16 }}>
        <div>
          <h3 style={{ margin: '0 0 8px' }}>Cuánto llevan vacíos · {diaCorto(r.fecha)}</h3>
          <table className="ho-res" style={{ minWidth: 0 }}>
            <thead><tr><th>Días vacío</th><th className="num">Totes</th><th className="num">%</th></tr></thead>
            <tbody>{r.tramos.map((t) => <tr key={t.k}><td>{t.nom}</td><td className="num"><b>{fmt(t.n)}</b></td><td className="num">{r.total ? pct(t.n / r.total) : '—'}</td></tr>)}</tbody>
          </table>
          {viejos !== null && <p className="note">{fmt(viejos)} vacíos sin interrupción en 3 fotos seguidas o más.</p>}
        </div>
        <div>
          <h3 style={{ margin: '0 0 8px' }}>Por tipo de ubicación</h3>
          <table className="ho-res" style={{ minWidth: 0 }}>
            <thead><tr><th>Stock location type</th><th className="num">Totes</th></tr></thead>
            <tbody>{r.porTipo.map((x) => <tr key={x.tipo}><td>{x.tipo}</td><td className="num">{fmt(x.n)}</td></tr>)}</tbody>
          </table>
        </div>
        <div>
          <h3 style={{ margin: '0 0 8px' }}>Por zona</h3>
          <table className="ho-res" style={{ minWidth: 0 }}>
            <thead><tr><th>Zone</th><th className="num">Totes</th></tr></thead>
            <tbody>{r.porZona.slice(0, 12).map((x) => <tr key={x.zona}><td>{x.zona}</td><td className="num">{fmt(x.n)}</td></tr>)}</tbody>
          </table>
        </div>
      </div>
      <p className="note">Días vacío = desde la primera foto seguida en que el tote aparece vacío hasta la foto elegida. Los que están vacíos desde la primera foto cargada ({fFecha(r.primeraFoto)}) pueden llevar más días.</p>

      <h3 style={{ margin: '18px 0 8px' }}>Totes vacíos · {diaCorto(r.fecha)} · los que llevan más días primero</h3>
      <div className="tbl" style={{ maxHeight: 420 }}>
        <table>
          <thead><tr><th className="num">#</th><th>Load unit number</th><th>Stock location type</th><th>Size</th><th>Zone</th><th>Container flow type</th><th>Vacío desde</th><th className="num">Días vacío</th><th>Liberar</th></tr></thead>
          <tbody>{r.detalle.map((x, i) => (
            <tr key={x.lu}><td className="num">{i + 1}</td><td className="mono">{x.lu}</td><td>{x.tipo}</td><td>{x.tam}</td><td>{x.zona || x.zonaPref || '—'}</td><td>{x.flujo}</td>
              <td>{fFecha(x.desde)}{x.desdePrimera ? ' o antes' : ''}</td><td className="num"><b>{fmt(x.dias)}</b></td>
              <td>{r.exceso && i < r.exceso ? <span className="pill bad">Liberar</span> : <span className="muted">Colchón</span>}</td></tr>))}</tbody>
        </table>
      </div>
      {r.total > r.detalle.length && <p className="note">Se muestran {fmt(r.detalle.length)} de {fmt(r.total)}; el Excel trae todos.</p>}
      <p className="note">Arrastre = vacíos de una foto que siguen vacíos en la siguiente ÷ vacíos de la foto anterior. Recall: arrastre de 90% o más = no se está haciendo; 50% a 90% = se hace en parte; menos de 50% = se está haciendo. Salieron = vacíos que ya no lo están (recall o uso en el ingreso). Colchón = vacíos usados por día × días de colchón; los que pasan de ahí ocupan una posición del OSR sin stock.</p>
    </>
  );
}
