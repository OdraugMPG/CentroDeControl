// Ingreso al OSR de todos los SKU con Logística OSR = "Y": cuánto sube la participación del OSR y qué cuesta según los
// días de cobertura (unidades a mover, totes y ubicaciones, si caben en el OSR y cuántos reabastecimientos por día pide).
// Usa la venta de Participación por CD (solo SKU «Y») y la capacidad del OSR cargada en Datos. Con los mismos días de
// cobertura calcula el recall: lo que está en el OSR sobre su venta diaria x días y los totes que libera.
import React, { useState } from 'react';
import { api, qs, urlApi, fmt, pct, fFecha } from './api.js';
import { IrACarga, toast } from './ui.jsx';
import Grafico from '../../components/Grafico.jsx';
import { css } from '../../lib/fmt.js';
import { useRecordado } from '../../lib/recordar.js';
import { NOM_TEMP } from './ParticipacionCd.jsx';
import { Gerencial as RecallGerencial, Ocupacion as UsoTotes } from './RecallTotes.jsx';
import CaminoOsr from './CaminoOsr.jsx';
import CategoriasOsr from './CategoriasOsr.jsx';

/** Vistas de Abastecimiento OSR → Optimización de totes (foto de KiSoft por compartimento, criterios por defecto del recall). */
function TotesKisoft() {
  const [r, setR] = useState(null);
  const [error, setError] = useState('');
  React.useEffect(() => { api.post('/api/optimizacion/osr/recall', {}).then(setR).catch((e) => setError(e.message)); }, []);
  if (error) return <div className="alert warn" style={{ marginTop: 14 }}>No se pudo leer la ocupación de totes: {error}</div>;
  if (!r) return <p className="note">Cargando la ocupación de totes…</p>;
  if (!r.cargada) return <div className="alert warn" style={{ marginTop: 14 }}>Falta el stock del OSR por compartimento (extracción de KiSoft). <IrACarga id="osrslots" etiqueta="Cargar archivo (en Datos)" /></div>;
  return (
    <div style={{ marginTop: 16 }}>
      <p className="note" style={{ margin: '0 0 6px' }}>Foto de KiSoft del {fFecha(r.fecha)} ({r.archivo}) · mismos cálculos de Abastecimiento OSR → Optimización de totes, con sus criterios por defecto.</p>
      {r.esc && <RecallGerencial r={r} />}
      <div style={{ marginTop: 14 }}><UsoTotes r={r} /></div>
    </div>
  );
}

const TIPOS = [['TAREA', 'Tarea'], ['ETIQUETA', 'Etiqueta'], ['TODOS', 'Ambos']];
const ALMAC = [['AUTO', 'Automático'], ['HALF', 'Solo half'], ['QUARTER', 'Solo quarter']];
const PRESETS = [3, 5, 7, 10, 14, 21, 30];
const COLOR_CD = { OSR: '--teal', CD1: '--blue', CD2: '--violet', RCI: '--yellow', 'SHELVING 3': '--green', VE: '--red' };
const colCd = (cd) => css(COLOR_CD[cd] || '--slate');
const pts = (a, b) => `${b >= a ? '+' : ''}${fmt((b - a) * 100, 1)} pts`;
const TIPOS_TOTE = [['QUARTER', 'Quarter', 'mezQ', '--teal'], ['HALF', 'Half', 'mezH', '--blue'], ['ENTERO', 'Full', 'mezF', '--violet']];
const ESTADO = { ENTRA: ['good', 'Entra'], 'NO CABE': ['bad', 'No cabe'], 'SIN STOCK': ['warn', 'Sin stock'] };

const PESTANAS = [['sim', 'Simulación del ingreso'], ['meta', 'Camino al 85 %'], ['cat', 'Dashboard por categoría']];

/** Ingreso OSR «Y» con sus dos vistas: la simulación del ingreso y recall, y el camino a la meta de participación. */
export default function IngresoOsrY() {
  const [vista, setVista] = useRecordado('ingresoY:vista', 'sim');
  const tabs = <div className="chips" style={{ marginBottom: 10 }}>{PESTANAS.map(([k, t]) => <button key={k} className="chip" aria-pressed={vista === k} onClick={() => setVista(k)}>{t}</button>)}</div>;
  return vista === 'meta' ? <CaminoOsr tabs={tabs} /> : vista === 'cat' ? <CategoriasOsr tabs={tabs} /> : <SimulacionY tabs={tabs} />;
}

function SimulacionY({ tabs }) {
  const [f, setF] = useRecordado('ingresoY:filtros', { tipo: 'TAREA', fechaBase: '', desde: '', hasta: '', temporada: 'AUTO', soloOsr: false, excluir: [], target: '', cob: 7, almac: 'AUTO', ocupMax: 85, ampliar: false, conRecall: true, minDejar: '', minReab: '', salidaN: true, salidaRev: false, mezQ: 50, mezH: 25, mezF: 25 });
  const [r, setR] = useState(null);
  const [cargando, setCargando] = useState(false);
  const [verSku, setVerSku] = useState(false);
  const [verRecall, setVerRecall] = useState(false);
  const cuerpo = { ...f, target: f.target === '' ? '' : Number(f.target) / 100, ocupMax: Number(f.ocupMax) / 100, cob: Number(f.cob) || 7, conRecall: f.conRecall !== false, minDejar: f.minDejar === '' ? 0 : Number(f.minDejar), minReab: f.minReab === '' ? 0 : Number(f.minReab) };
  React.useEffect(() => {
    setCargando(true);
    const t = setTimeout(() => api.post('/api/participacion/ingreso-y', cuerpo).then(setR).catch((e) => toast(e.message, true)).finally(() => setCargando(false)), 350);
    return () => clearTimeout(t);
  }, [JSON.stringify(f)]);
  const set = (k) => (v) => setF({ ...f, [k]: v });
  const altCd = (c) => setF({ ...f, excluir: f.excluir.includes(c) ? f.excluir.filter((x) => x !== c) : [...f.excluir, c] });
  const excel = urlApi('/api/participacion/ingreso-y/excel' + qs({ ...cuerpo, excluir: f.excluir.join(','), soloOsr: f.soloOsr ? '1' : '', ampliar: f.ampliar ? '1' : '', conRecall: f.conRecall !== false ? '1' : '0' }));

  const top = (<>{tabs}
    <div className="top">
      <h1>Ingreso OSR «Y»</h1>
      {r?.aplica && <a className="btn primary" href={excel}>Exportar a Excel</a>}
    </div></>
  );
  if (!r) return <>{top}<div className="sec"><p className="note">{cargando ? 'Calculando…' : ''}</p></div></>;
  if (r.sinDatos) return <>{top}<div className="sec"><div className="alert">Falta el Picking por CD. <IrACarga id="venta" etiqueta="Cargar venta (en Datos)" /></div></div></>;
  if (!r.aplica) return <>{top}<div className="sec"><div className="alert">El CD objetivo ({r.cdObj}) no es el OSR ({r.osr}).</div></div></>;

  const P = r.plan, E = r.espacio, PO = r.potencial, RC = r.recall, obj = r.cdObj, cob = r.conf.cob;
  const tile = (k, v, cls = '', n = '') => <div className={'kpi ' + cls}><div className="k">{k}</div><div className="v">{v}</div>{n && <div className="n">{n}</div>}</div>;
  const esc = r.escenarios;
  const selIdx = esc.findIndex((e) => e.cob === cob);
  const clicCob = (_, el) => { if (el?.length) set('cob')(esc[el[0].index].cob); };
  const colSel = (c) => esc.map((e) => css(e.cob === cob ? c : '--slate'));

  // totes por días de cobertura, contra los disponibles
  const gTotes = {
    labels: esc.map((e) => `${e.cob} días`),
    datasets: [
      ...(E.cargada ? [{ type: 'line', label: 'Totes disponibles', data: esc.map((e) => e.disponible), borderColor: css('--red'), backgroundColor: css('--red'), borderDash: [6, 4], borderWidth: 2, pointRadius: 0, pointHoverRadius: 0, order: 0 }] : []),
      { label: 'Totes que necesita', data: esc.map((e) => e.totes), backgroundColor: colSel('--teal'), borderRadius: 4, borderSkipped: false, maxBarThickness: 40, order: 1 },
    ],
  };
  const gRepos = {
    labels: esc.map((e) => `${e.cob} días`),
    datasets: [{ label: 'Reabastecimientos por día', data: esc.map((e) => Math.round(e.reposDia)), backgroundColor: colSel('--blue'), borderRadius: 4, borderSkipped: false, maxBarThickness: 40 }],
  };
  const gUnid = {
    labels: esc.map((e) => `${e.cob} días`),
    datasets: [{ label: 'Unidades a mover al OSR', data: esc.map((e) => Math.round(e.unidades)), backgroundColor: colSel('--violet'), borderRadius: 4, borderSkipped: false, maxBarThickness: 40 }],
  };
  const gPart = {
    labels: esc.map((e) => `${e.cob} días`),
    datasets: [
      { type: 'line', label: 'Con lo que cabe en el OSR', data: esc.map((e) => e.pctCabe * 100), borderColor: css('--teal'), backgroundColor: css('--teal'), borderWidth: 2, pointRadius: esc.map((_, i) => (i === selIdx ? 6 : 3)), tension: 0 },
      { type: 'line', label: 'Hoy', data: esc.map(() => r.hoy.pct * 100), borderColor: css('--slate'), backgroundColor: css('--slate'), borderWidth: 2, pointRadius: 0, pointHoverRadius: 0 },
      { type: 'line', label: `Target ${pct(r.target)}`, data: esc.map(() => r.target * 100), borderColor: css('--red'), backgroundColor: css('--red'), borderDash: [6, 4], borderWidth: 2, pointRadius: 0, pointHoverRadius: 0 },
    ],
  };
  const optPct = { scales: { y: { beginAtZero: false, suggestedMin: Math.max(0, Math.floor(r.hoy.pct * 10) * 10 - 10), suggestedMax: 100, ticks: { callback: (v) => `${v}%` } } },
    plugins: { tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${fmt(c.parsed.y, 1)}%` } } } };
  const optClic = { onClick: clicCob, onHover: (e, el) => { e.native.target.style.cursor = el.length ? 'pointer' : 'default'; } };

  // recall por días de cobertura
  const gRecall = {
    labels: esc.map((e) => `${e.cob} días`),
    datasets: [{ label: 'Unidades a sacar del OSR', data: esc.map((e) => Math.round(e.recall.unidades)), backgroundColor: colSel('--red'), borderRadius: 4, borderSkipped: false, maxBarThickness: 40 }],
  };
  const gRecallT = {
    labels: esc.map((e) => `${e.cob} días`),
    datasets: [
      { label: 'Totes que libera el recall', data: esc.map((e) => e.recall.totes), backgroundColor: colSel('--green'), borderRadius: 4, borderSkipped: false, maxBarThickness: 40, order: 1 },
      { type: 'line', label: 'Totes que pide el ingreso', data: esc.map((e) => e.totes), borderColor: css('--teal'), backgroundColor: css('--teal'), borderWidth: 2, pointRadius: 3, order: 0 },
    ],
  };
  const RD = RC.porDepto.slice(0, 12);
  const gRecDep = {
    labels: RD.map((d) => d.nom),
    datasets: [{ label: 'Totes que libera', data: RD.map((d) => d.totes), backgroundColor: css('--green'), borderRadius: 3, borderSkipped: false, maxBarThickness: 16 }],
  };
  const optRecDep = { plugins: { tooltip: { callbacks: { afterBody: (it) => { const d = RD[it[0].dataIndex]; return [`${fmt(d.skus)} SKU · ${fmt(d.unidades)} u. a sacar`]; } } } } };
  // participación por día: hoy vs con el ingreso
  const gDia = {
    labels: r.porDia.map((d) => fFecha(d.fecha).slice(0, 5)),
    datasets: [
      { type: 'line', label: `Con el ingreso (${cob} días)`, data: r.porDia.map((d) => d.pctNuevo * 100), borderColor: css('--teal'), backgroundColor: css('--teal'), borderWidth: 2, pointRadius: 0, pointHoverRadius: 4, tension: 0.2 },
      { type: 'line', label: 'Hoy', data: r.porDia.map((d) => d.pct * 100), borderColor: css('--slate'), backgroundColor: css('--slate'), borderWidth: 2, pointRadius: 0, pointHoverRadius: 4, tension: 0.2 },
      { type: 'line', label: `Target ${pct(r.target)}`, data: r.porDia.map(() => r.target * 100), borderColor: css('--red'), backgroundColor: css('--red'), borderDash: [6, 4], borderWidth: 2, pointRadius: 0, pointHoverRadius: 0 },
    ],
  };
  // participación por CD: hoy y con el ingreso
  const gCd = {
    labels: ['Hoy', `Con el ingreso`],
    datasets: r.porCd.map((c) => ({ label: c.cd, data: [c.pct * 100, c.pctNuevo * 100], backgroundColor: colCd(c.cd), borderRadius: 3, borderSkipped: false, maxBarThickness: 34 })),
  };
  const optCd = { scales: { x: { max: 100, ticks: { callback: (v) => `${v}%` } } }, plugins: { tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${fmt(c.parsed.x, 1)}%` } } } };
  // deptos: los que más suben
  const D = r.porDepto.filter((d) => d.mueve > 0).slice(0, 15);
  const gDep = {
    labels: D.map((d) => d.nom),
    datasets: [
      { label: 'Hoy', data: D.map((d) => d.pct * 100), backgroundColor: css('--slate'), borderRadius: 3, borderSkipped: false, maxBarThickness: 14 },
      { label: 'Con el ingreso', data: D.map((d) => d.pctNuevo * 100), backgroundColor: css('--teal'), borderRadius: 3, borderSkipped: false, maxBarThickness: 14 },
    ],
  };
  const optDep = { scales: { x: { max: 100, ticks: { callback: (v) => `${v}%` } } },
    plugins: { tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${fmt(c.parsed.x, 1)}%`, afterBody: (it) => { const d = D[it[0].dataIndex]; return [`${fmt(d.skus)} SKU · ${fmt(d.totes)} totes · ${fmt(d.unidades)} u. a mover`]; } } } } };

  const pRecall = RC.stock ? RC.unidades / RC.stock : 0;
  // ocupación del OSR con la mezcla de totes
  const O = r.ocupacion;
  const momentos = [
    ['Hoy (real)', O.real.totes, O.real.mezcla],
    ['Hoy con la mezcla', O.hoy.totes, O.mezcla],
    ...(r.conf.conRecall ? [['Después del recall', O.recall.totes, O.mezcla]] : []),
    [r.conf.conRecall ? 'Recall + ingreso' : 'Hoy + ingreso', O.final.totes, O.mezcla],
  ];
  const gOcup = O.positions ? {
    labels: momentos.map((m) => m[0]),
    datasets: TIPOS_TOTE.map(([k, nom, , c]) => ({ label: nom, data: momentos.map((m) => (m[2] ? (m[1] * m[2][k] / O.positions) * 100 : 0)), backgroundColor: css(c), borderRadius: 3, borderSkipped: false, maxBarThickness: 30 })),
  } : null;
  const optOcup = { scales: { x: { suggestedMax: 100, ticks: { callback: (v) => `${v}%` } } },
    plugins: { tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${fmt(c.parsed.x, 1)}% · ${fmt(momentos[c.dataIndex][1] * (momentos[c.dataIndex][2]?.[TIPOS_TOTE[c.datasetIndex][0]] || 0))} totes`,
      footer: (it) => { const m = momentos[it[0].dataIndex]; return `Total: ${fmt(m[1])} totes · ${fmt((m[1] / O.positions) * 100, 1)}% de ${fmt(O.positions)} posiciones`; } } } } };
  const gOcupEsc = O.positions ? {
    labels: esc.map((e) => `${e.cob} días`),
    datasets: [
      { type: 'line', label: r.conf.conRecall ? 'Recall + ingreso' : 'Hoy + ingreso', data: esc.map((e) => e.mezcla.ocup * 100), borderColor: css('--teal'), backgroundColor: css('--teal'), borderWidth: 2, pointRadius: esc.map((_, i) => (i === selIdx ? 6 : 3)) },
      ...(r.conf.conRecall ? [{ type: 'line', label: 'Solo recall', data: esc.map((e) => e.mezcla.recall * 100), borderColor: css('--green'), backgroundColor: css('--green'), borderWidth: 2, pointRadius: 3 }] : []),
      { type: 'line', label: `Ocupación máx. ${pct(O.ocupMax)}`, data: esc.map(() => O.ocupMax * 100), borderColor: css('--red'), backgroundColor: css('--red'), borderDash: [6, 4], borderWidth: 2, pointRadius: 0, pointHoverRadius: 0 },
    ],
  } : null;
  const NOM_TIPO = { QUARTER: 'quarter', HALF: 'half', ENTERO: 'full' };
  const clsOcup = (o) => (o === null ? '' : o <= O.ocupMax + 1e-9 ? 'good' : o <= 1 ? 'warn' : 'bad');
  const espTxt = !E.cargada ? 'sin capacidad del OSR cargada'
    : P.cabeTodo ? `caben: hay ${fmt(E.disponible)} disponibles` : `faltan ${fmt(P.faltan)}: hay ${fmt(E.disponible)} disponibles`;
  const primero = esc[0], ultimo = esc[esc.length - 1];

  return (
    <>
      {top}
      <div className="sec">
        <div className="row" style={{ alignItems: 'flex-end', gap: 14, flexWrap: 'wrap' }}>
          <div>
            <div className="lbl">Tipo de picking</div>
            <div className="chips">{TIPOS.map(([k, t]) => <button key={k} className="chip" aria-pressed={f.tipo === k} onClick={() => set('tipo')(k)}>{t}</button>)}</div>
          </div>
          <div>
            <div className="lbl">Fecha</div>
            <div className="chips">{[['picking', 'De picking'], ['salida', 'De salida al cliente']].map(([k, t]) => <button key={k} className="chip" aria-pressed={(f.fechaBase || r.fechaBase) === k} onClick={() => set('fechaBase')(k)}>{t}</button>)}</div>
          </div>
          <div><label className="lbl" htmlFor="iy-desde">Desde</label><input id="iy-desde" type="date" value={f.desde} min={r.info.desde || undefined} max={r.info.hasta || undefined} onChange={(e) => set('desde')(e.target.value)} /></div>
          <div><label className="lbl" htmlFor="iy-hasta">Hasta</label><input id="iy-hasta" type="date" value={f.hasta} min={r.info.desde || undefined} max={r.info.hasta || undefined} onChange={(e) => set('hasta')(e.target.value)} /></div>
          <div>
            <div className="lbl">Temporada</div>
            <div className="chips">
              <button className="chip" aria-pressed={f.temporada === 'AUTO'} onClick={() => set('temporada')('AUTO')}>Según la fecha{r.temporada ? ` (T + ${NOM_TEMP[r.temporada.actual]})` : ''}</button>
              <button className="chip" aria-pressed={f.temporada === ''} onClick={() => set('temporada')('')}>Todas</button>
            </div>
          </div>
          <div><label className="lbl" htmlFor="iy-target">Target {obj} %</label><input id="iy-target" type="number" className="w90" min="0" max="100" step="1" placeholder={fmt(r.target * 100, 0)} value={f.target} onChange={(e) => set('target')(e.target.value)} /></div>
          <label className="inline" style={{ fontSize: 13 }}><input type="checkbox" checked={f.soloOsr} onChange={(e) => set('soloOsr')(e.target.checked)} /> Solo deptos OSR</label>
          {cargando && <span className="note">Calculando…</span>}
        </div>
        <div className="row" style={{ alignItems: 'center', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
          <span className="lbl" style={{ margin: 0 }}>CD que entran en el total</span>
          <div className="chips">{r.info.cds.map((c) => <button key={c} className="chip" aria-pressed={!f.excluir.includes(c)} onClick={() => altCd(c)}>{c}</button>)}</div>
        </div>

        <div className="row" style={{ alignItems: 'flex-end', gap: 14, flexWrap: 'wrap', marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--line)' }}>
          <div>
            <label className="lbl" htmlFor="iy-cob">Días de cobertura en {obj}</label>
            <div className="row" style={{ gap: 8, alignItems: 'center' }}>
              <input id="iy-cob" type="range" min="1" max="30" step="1" value={Math.min(30, f.cob)} onChange={(e) => set('cob')(Number(e.target.value))} style={{ width: 160 }} aria-label="Días de cobertura" />
              <input type="number" className="w90" min="1" max="90" step="1" value={f.cob} onChange={(e) => set('cob')(Number(e.target.value) || 1)} aria-label="Días de cobertura (número)" />
            </div>
          </div>
          <div>
            <div className="lbl">Escenarios</div>
            <div className="chips">{PRESETS.map((n) => <button key={n} className="chip" aria-pressed={Number(f.cob) === n} onClick={() => set('cob')(n)}>{n} d</button>)}</div>
          </div>
          <div><label className="lbl" htmlFor="iy-reab" title="Cada SKU que se lleva al OSR recibe al menos estas unidades, aunque su venta x días de cobertura sea menor (si hay stock fuera del OSR)">Mínimo de reabastecimiento por SKU (u.)</label>
            <input id="iy-reab" type="number" className="w90" min="0" step="1" placeholder="0" value={f.minReab} onChange={(e) => set('minReab')(e.target.value)} /></div>
          <div>
            <div className="lbl">SKU a llevar</div>
            <div className="chips">
              <button className="chip" aria-pressed={!f.ampliar} onClick={() => set('ampliar')(false)} title={`Logística OSR = Y que hoy no están en ${obj}`}>Solo «Y» nuevos</button>
              <button className="chip" aria-pressed={f.ampliar} onClick={() => set('ampliar')(true)} title={`Además, los «Y» que ya están en ${obj} pero parte de su venta sale de otros CD: ampliar su stock`}>«Y» nuevos + ampliar los que ya están</button>
            </div>
          </div>
          <div>
            <div className="lbl">Ubicaciones nuevas en</div>
            <div className="chips">{ALMAC.map(([v, t]) => <button key={v} className="chip" aria-pressed={f.almac === v} onClick={() => set('almac')(v)}>{t}</button>)}</div>
          </div>
          <div>
            <div className="lbl">Espacio para el ingreso</div>
            <div className="chips">
              <button className="chip" aria-pressed={f.conRecall !== false} onClick={() => set('conRecall')(true)} title="Los totes que libera el recall (y el reempaque de lo que queda) se usan para el ingreso">Con recall</button>
              <button className="chip" aria-pressed={f.conRecall === false} onClick={() => set('conRecall')(false)} title="Solo posiciones libres y el reempaque de lo que ya está">Sin recall</button>
            </div>
          </div>
          <div><label className="lbl" htmlFor="iy-min" title="Recall: unidades que se dejan siempre en el OSR por SKU, aunque venda poco o nada">Recall: dejar mínimo por SKU (u.)</label><input id="iy-min" type="number" className="w90" min="0" step="1" placeholder="0" value={f.minDejar} onChange={(e) => set('minDejar')(e.target.value)} /></div>
          <div>
            <div className="lbl">Recall: salen completos</div>
            <div className="chips">
              <button className="chip" aria-pressed={f.salidaN !== false} onClick={() => set('salidaN')(f.salidaN === false)} title="SKU con Logística OSR = N que están en el OSR: se saca todo su stock">Logística OSR «N»</button>
              <button className="chip" aria-pressed={!!f.salidaRev} onClick={() => set('salidaRev')(!f.salidaRev)} title="SKU con Logística OSR = REVISION que están en el OSR: se saca todo su stock">«REVISION»</button>
            </div>
          </div>
          <div><label className="lbl" htmlFor="iy-ocup">Ocupación máx. {obj} %</label><input id="iy-ocup" type="number" className="w90" min="50" max="100" step="1" value={f.ocupMax} onChange={(e) => set('ocupMax')(e.target.value)} /></div>
        </div>
        <p className="note">Venta: {fFecha(f.desde || r.info.desde)} al {fFecha(f.hasta || r.info.hasta)} · {r.dias} días · picking {r.tipo === 'TODOS' ? 'tarea + etiqueta' : r.tipo.toLowerCase()} · solo SKU con Logística OSR = «Y» ({fmt(r.hoy.skusY)} SKU con venta). Cada SKU lleva al {obj} su venta diaria × los días de cobertura, hasta el stock que tiene fuera del {obj}.</p>

        <div className="grid-kpi kpi-5" style={{ marginTop: 12 }}>
          {tile(`Participación ${obj} hoy`, pct(r.hoy.pct), r.hoy.pct >= r.target - 1e-9 ? 'good' : 'bad', `${fmt(r.hoy.obj)} de ${fmt(r.hoy.u)} u. · target ${pct(r.target)}`)}
          {tile('Ingresando todos los «Y» nuevos', pct(PO.ingresar), PO.ingresar >= r.target - 1e-9 ? 'good' : 'warn', `${pts(r.hoy.pct, PO.ingresar)} · ${fmt(PO.skusIng)} SKU · ${fmt(PO.uIng)} u. que hoy salen de otros CD`)}
          {tile(`Alcanzable a ${cob} días`, pct(P.pctCabe), P.pctCabe >= r.target - 1e-9 ? 'good' : 'warn', `${fmt(P.skusCabe)} de ${fmt(P.skus)} SKU caben${P.sinStock ? ` · ${fmt(P.sinStock)} sin stock` : ''}${f.ampliar ? '' : ` · ampliando los que ya están: ${pct(PO.conAmpliar)}`}`)}
          {tile('Totes a habilitar', fmt(P.totes), !E.cargada ? '' : P.cabeTodo ? 'good' : 'bad', `${fmt(P.comps.QUARTER)} quarter · ${fmt(P.comps.HALF)} half · ${fmt(P.comps.ENTERO)} enteros · ${espTxt}`)}
          {tile('Reabastecimientos por día', fmt(P.reposDia), '', `${fmt(P.unidades)} u. a mover al ${obj} · ${fmt(P.uDia)} u./día pasan a pickearse en ${obj}`)}
        </div>
        <div className="grid-kpi kpi-5" style={{ marginTop: 10 }}>
          {tile(`Recall: SKU sobre ${cob} días`, fmt(RC.skus), RC.skus ? 'warn' : 'good', `stock en ${obj} mayor a su venta de ${cob} días${r.conf.minDejar ? ` (o a ${fmt(r.conf.minDejar)} u.)` : ''}`)}
          {tile('Unidades a sacar del OSR', fmt(RC.unidades), RC.unidades ? 'warn' : '', `${pct(pRecall)} del stock en ${obj} (${fmt(RC.stock)} u.)`)}
          {tile('Totes que libera el recall', fmt(RC.totes), 'good', `con el reempaque de lo que queda: ${fmt(RC.liberaTotal)} totes`)}
          {tile('Salen por Logística OSR', fmt(RC.porMarca.N.skus + RC.porMarca.REVISION.skus), RC.porMarca.N.skus ? 'bad' : '',
            r.conf.salidaN || r.conf.salidaRev ? `${[r.conf.salidaN && `«N» ${fmt(RC.porMarca.N.skus)}`, r.conf.salidaRev && `«REVISION» ${fmt(RC.porMarca.REVISION.skus)}`].filter(Boolean).join(' · ')} SKU completos · ${fmt(RC.porMarca.N.unidades + RC.porMarca.REVISION.unidades)} u. · ${fmt(RC.porMarca.N.totes + RC.porMarca.REVISION.totes)} totes` : 'no se están sacando (actívalo en «Recall: salen completos»)')}
          {tile('Sin venta en el período', fmt(RC.sinVenta), RC.sinVenta ? 'bad' : '', `SKU en ${obj} sin picking en ${fmt(RC.diasVenta)} días · ${fmt(RC.uSinVenta)} u.`)}
        </div>

        <h3 style={{ margin: '14px 0 6px' }}>Ocupación del {obj} con la mezcla de totes</h3>
        {O.positions ? (
          <>
            <div className="grid-kpi kpi-5">
              {tile('Hoy (real)', pct(O.real.ocup), clsOcup(O.real.ocup), `${fmt(O.real.totes)} de ${fmt(O.positions)} posiciones${O.real.mezcla ? ` · hoy: ${TIPOS_TOTE.map(([k, nom]) => `${nom} ${fmt(O.real.mezcla[k] * 100, 0)}%`).join(', ')}` : ''}`)}
              {tile('Hoy con la mezcla', pct(O.hoy.ocup), clsOcup(O.hoy.ocup), `${fmt(O.hoy.totes)} totes reempacando lo que hay · limita el ${NOM_TIPO[O.hoy.limita]}`)}
              {r.conf.conRecall && tile(`Después del recall (${cob} d)`, pct(O.recall.ocup), clsOcup(O.recall.ocup), `${fmt(O.recall.totes)} totes · limita el ${NOM_TIPO[O.recall.limita]}`)}
              {tile(r.conf.conRecall ? 'Recall + ingreso «Y»' : 'Hoy + ingreso «Y»', pct(O.final.ocup), clsOcup(O.final.ocup), `${fmt(O.final.totes)} totes: ${fmt(O.final.porTipo.QUARTER)} quarter · ${fmt(O.final.porTipo.HALF)} half · ${fmt(O.final.porTipo.ENTERO)} full`)}
              <fieldset className="kpi iy-mezcla">
                <legend className="k">Simulación por tipo de tote</legend>
                <div className="iy-mz">
                  {TIPOS_TOTE.map(([k, nom, campo]) => (
                    <label key={k}><span>{nom} %</span>
                      <input type="number" min="0" max="100" step="5" value={f[campo]} onChange={(e) => set(campo)(e.target.value)} aria-label={`${nom} %`} /></label>))}
                  <button className="btn sm" title="Volver a 50 / 25 / 25" onClick={() => setF({ ...f, mezQ: 50, mezH: 25, mezF: 25 })}>↺</button>
                </div>
              </fieldset>
            </div>
            <div className="viz-row" style={{ gridTemplateColumns: 'minmax(0,3fr) minmax(0,2fr)', marginTop: 12 }}>
              <div>
                <h4 style={{ margin: '0 0 6px' }}>% de las posiciones por tipo de tote</h4>
                <Grafico horizontal apilado alto={Math.max(170, momentos.length * 42 + 50)} label="Ocupación del OSR por tipo de tote en cada momento" datos={gOcup} opciones={optOcup} />
              </div>
              <div>
                <h4 style={{ margin: '0 0 6px' }}>Ocupación según los días de cobertura</h4>
                <Grafico alto={Math.max(170, momentos.length * 42 + 50)} label="Ocupación del OSR con la mezcla según los días de cobertura" datos={gOcupEsc} opciones={{ ...optPct, ...optClic, scales: { y: { beginAtZero: true, suggestedMax: 100, ticks: { callback: (v) => `${v}%` } } } }} />
              </div>
            </div>
            <p className="note">
              Cada posición del {obj} lleva un tote; con la mezcla, de cada 100 totes {fmt(O.mezcla.QUARTER * 100, 0)} son quarter (4 compartimentos), {fmt(O.mezcla.HALF * 100, 0)} half (2) y {fmt(O.mezcla.ENTERO * 100, 0)} full (1).
              {' '}Un compartimento chico puede ir en uno más grande (quarter en half o full), no al revés; por eso el tipo que más falta define cuántos totes se necesitan
              {O.final.limita ? ` (con recall + ingreso limita el ${NOM_TIPO[O.final.limita]}: usa ${fmt(O.final.ubicaciones)} de ${fmt(O.final.slots)} compartimentos)` : ''}.
              {' '}El stock se reparte en compartimentos según la capacidad de un tote por depto; lo que queda tras el recall y lo que ingresa se reempacan.
            </p>
          </>
        ) : <div className="alert warn">Carga la capacidad del {obj} por rack line (en Datos) para calcular el % de ocupación.</div>}

        <TotesKisoft />

        <div className="alert info" style={{ color: 'var(--ink)', marginTop: 12 }}>
          Con <b>{cob} días de cobertura</b> hay que llevar al {obj} <b>{fmt(P.skus)} SKU</b> ({fmt(P.porOla[0])} nuevos{P.porOla[1] ? `, ${fmt(P.porOla[1])} a ampliar` : ''}): <b>{fmt(P.unidades)} u.</b> en <b>{fmt(P.totes)} totes</b>.
          {' '}La participación pasa de <b>{pct(r.hoy.pct)}</b> a <b>{pct(P.pctCabe)}</b> ({pts(r.hoy.pct, P.pctCabe)}){P.pctCabe >= r.target - 1e-9 ? `, sobre el target de ${pct(r.target)}` : `, bajo el target de ${pct(r.target)}`}.
          {' '}De {primero.cob} a {ultimo.cob} días los totes van de {fmt(primero.totes)} a {fmt(ultimo.totes)} ({fmt(ultimo.totes - primero.totes)} más), mientras que los reabastecimientos bajan de {fmt(primero.reposDia)} a {fmt(ultimo.reposDia)} por día:
          {' '}{ultimo.totes - primero.totes < primero.totes * 0.25
            ? 'el espacio lo define la cantidad de SKU (cada uno ocupa al menos un quarter), no los días; más días de cobertura casi no piden totes y bajan mucho el reabastecimiento.'
            : 'más días de cobertura piden bastante más espacio; conviene equilibrarlos con la frecuencia de reabastecimiento.'}
          {P.limitados > 0 && ` ${fmt(P.limitados)} SKU no tienen stock fuera del ${obj} para cubrir los ${cob} días: se lleva lo que hay.`}
          {E.cargada && E.hastaMeta <= 0 && ` El ${obj} ya está en ${pct(E.ocup)} de ocupación (sobre el máximo de ${pct(E.ocupMax)}): el espacio sale de ${E.conRecall ? 'hacer recall y reempacar' : 'reempacar en half / quarter'} lo que ya está (${fmt(E.disponible - E.hastaMeta)} totes).`}
          {' '}<b>Recall:</b> {RC.porMarca.N.skus + RC.porMarca.REVISION.skus ? <>{fmt(RC.porMarca.N.skus + RC.porMarca.REVISION.skus)} SKU salen completos por su marca de Logística OSR ({fmt(RC.porMarca.N.unidades + RC.porMarca.REVISION.unidades)} u., {fmt(RC.porMarca.N.totes + RC.porMarca.REVISION.totes)} totes) y </> : ''}{fmt(RC.cobertura.skus)} SKU tienen en el {obj} más de {cob} días de venta; sacar <b>{fmt(RC.unidades)} u.</b> ({pct(pRecall)} del stock del {obj}) libera <b>{fmt(RC.totes)} totes</b>
          {RC.sinVenta ? `, de ellos ${fmt(RC.sinVenta)} SKU no tuvieron picking en el período (${fmt(RC.uSinVenta)} u.)` : ''}.
        </div>

        <div className="viz-row" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', marginTop: 16 }}>
          <div>
            <h3 style={{ margin: '0 0 6px' }}>Totes según los días de cobertura</h3>
            <Grafico alto={230} leyenda={E.cargada} label="Totes que necesita cada escenario de días de cobertura" datos={gTotes} opciones={optClic} />
          </div>
          <div>
            <h3 style={{ margin: '0 0 6px' }}>Reabastecimientos por día</h3>
            <Grafico alto={230} leyenda={false} label="Reabastecimientos por día según los días de cobertura" datos={gRepos} opciones={optClic} />
          </div>
          <div>
            <h3 style={{ margin: '0 0 6px' }}>Unidades a mover al {obj}</h3>
            <Grafico alto={230} leyenda={false} label="Unidades a mover según los días de cobertura" datos={gUnid} opciones={optClic} />
          </div>
          <div>
            <h3 style={{ margin: '0 0 6px' }}>Participación {obj} alcanzable</h3>
            <Grafico alto={230} label="Participación del OSR según los días de cobertura" datos={gPart} opciones={{ ...optPct, ...optClic }} />
          </div>
        </div>
        <p className="note">Clic en una barra para simular ese escenario. Totes disponibles = posiciones libres hasta la ocupación máxima ({E.cargada ? fmt(E.hastaMeta) : '—'}) + los que libera reempacar lo que ya está en {obj} ({fmt(E.libera)}). Si no cabe todo, entran primero los SKU que más participación suman por tote.</p>


        <h3 style={{ margin: '18px 0 6px' }}>Recall según los días de cobertura</h3>
        <div className="viz-row" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))' }}>
          <div>
            <h4 style={{ margin: '0 0 6px' }}>Unidades a sacar del {obj}</h4>
            <Grafico alto={220} leyenda={false} label="Unidades de recall según los días de cobertura" datos={gRecall} opciones={optClic} />
          </div>
          <div>
            <h4 style={{ margin: '0 0 6px' }}>Totes: lo que libera el recall y lo que pide el ingreso</h4>
            <Grafico alto={220} label="Totes que libera el recall y que pide el ingreso" datos={gRecallT} opciones={optClic} />
          </div>
          <div>
            <h4 style={{ margin: '0 0 6px' }}>Deptos con más recall ({cob} días)</h4>
            {RD.length ? <Grafico horizontal leyenda={false} alto={Math.max(180, RD.length * 26 + 40)} label="Totes que libera el recall por depto" datos={gRecDep} opciones={optRecDep} /> : <p className="note">Sin recall.</p>}
          </div>
        </div>
        <p className="note">Recall: stock del SKU en {obj} sobre su venta diaria × {cob} días{r.conf.minDejar ? ` (dejando al menos ${fmt(r.conf.minDejar)} u.)` : ''}. La venta diaria es todo su picking del período (tarea y etiqueta, todos los CD; {fmt(RC.diasVenta)} días). Totes según la distribución {E.fuenteRecall === 'DISTRIBUCION' ? 'FULL / HALF / QUARTER cargada' : 'estimada con la Base de stock'}; lo que queda se reempaca en half / quarter.</p>

        <div className="viz-row" style={{ gridTemplateColumns: 'minmax(0,3fr) minmax(0,2fr)', marginTop: 16 }}>
          <div>
            <h3 style={{ margin: '0 0 6px' }}>Participación {obj} por día de {r.fechaBase === 'salida' ? 'salida' : 'picking'}: hoy y con el ingreso</h3>
            {r.porDia.length ? <Grafico alto={260} label="Participación del OSR por día, hoy y con el ingreso" datos={gDia} opciones={optPct} /> : <p className="note">Sin días.</p>}
          </div>
          <div>
            <h3 style={{ margin: '0 0 6px' }}>Participación por CD</h3>
            <Grafico horizontal apilado alto={160} label="Participación por CD hoy y con el ingreso" datos={gCd} opciones={optCd} />
            <p className="note">{r.porCd.filter((c) => !c.obj && c.u - c.uNuevo > 0).map((c) => `${c.cd}: −${fmt(c.u - c.uNuevo)} u.`).join(' · ')}</p>
          </div>
        </div>

        <h3 style={{ margin: '18px 0 6px' }}>Deptos que más suben</h3>
        {D.length ? <Grafico horizontal alto={Math.max(180, D.length * 30 + 50)} label="Participación del OSR por depto, hoy y con el ingreso" datos={gDep} opciones={optDep} /> : <p className="note">Ningún depto cambia.</p>}

        <div className="row spread" style={{ margin: '18px 0 8px' }}>
          <h3 style={{ margin: 0 }}>SKU a llevar · {fmt(r.nSkus)}</h3>
          <button className="btn sm" onClick={() => setVerSku(!verSku)}>{verSku ? 'Ocultar detalle' : 'Ver detalle'}</button>
        </div>
        {verSku && (
          <>
            <div className="tbl" style={{ maxHeight: 420 }}>
              <table>
                <thead><tr><th>Acción</th><th>Estado</th><th>SKU</th><th>Descripción</th><th className="num">Otros CD</th><th>CD principal</th><th className="num">Venta/día</th><th className="num">Tener ({cob} d{r.conf.minReab ? `, mín. ${fmt(r.conf.minReab)}` : ''})</th>
                  <th className="num">Stock {obj}</th><th className="num">Stock fuera</th><th className="num">A mover</th><th className="num">Días que cubre</th><th>Ubicación nueva</th></tr></thead>
                <tbody>{r.skus.map((x) => {
                  const [cl, tx] = ESTADO[x.estado] || ['', x.estado];
                  return (
                    <tr key={x.sku}>
                      <td>{x.accion}</td><td><span className={'pill so-' + cl}>{tx}</span></td><td className="mono">{x.sku}</td>
                      <td className="wrap">{x.desc}<div className="note" style={{ margin: 0 }}>{x.depto}</div></td>
                      <td className="num"><b>{fmt(x.otros)}</b></td><td>{x.cdPrincipal}</td><td className="num">{fmt(x.ventaDia, 1)}</td><td className="num">{fmt(x.necesita)}</td>
                      <td className="num">{x.stockOsr === null ? '—' : fmt(x.stockOsr)}</td><td className="num">{x.stockFuera === null ? '—' : fmt(x.stockFuera)}</td>
                      <td className="num">{fmt(x.mover)}</td><td className="num" style={{ color: x.limitado ? 'var(--bad)' : undefined }}>{fmt(x.diasReales, 1)}</td><td>{x.almac || '—'}</td>
                    </tr>);
                })}</tbody>
              </table>
            </div>
            {r.nSkus > r.skus.length && <p className="note">Se muestran los {fmt(r.skus.length)} SKU de más venta en otros CD; el Excel trae los {fmt(r.nSkus)}.</p>}
          </>
        )}

        <div className="row spread" style={{ margin: '18px 0 8px' }}>
          <h3 style={{ margin: 0 }}>SKU para recall · {fmt(RC.skus)}</h3>
          <button className="btn sm" onClick={() => setVerRecall(!verRecall)}>{verRecall ? 'Ocultar detalle' : 'Ver detalle'}</button>
        </div>
        {verRecall && (
          <>
            <div className="tbl" style={{ maxHeight: 420 }}>
              <table>
                <thead><tr><th>Motivo</th><th>SKU</th><th>Descripción</th><th>Log. OSR</th><th className="num">Stock {obj}</th><th className="num">Venta/día</th><th className="num">Días que cubre</th><th className="num">Dejar ({cob} d)</th>
                  <th className="num">Sacar</th><th className="num">Totes hoy</th><th className="num">Totes después</th><th className="num">Libera</th></tr></thead>
                <tbody>{RC.lista.map((x) => (
                  <tr key={x.sku}>
                    <td>{x.motivo === 'Sobre la cobertura' ? x.motivo : <span className="pill so-bad">{x.motivo}</span>}</td>
                    <td className="mono">{x.sku}</td><td className="wrap">{x.desc}<div className="note" style={{ margin: 0 }}>{x.depto}</div></td><td>{x.log || '—'}</td>
                    <td className="num">{fmt(x.stock)}</td><td className="num">{fmt(x.ventaDia, 1)}</td>
                    <td className="num">{x.sinVenta ? <span className="pill so-bad">sin venta</span> : fmt(x.diasCubre, 0)}</td><td className="num">{fmt(x.objetivo)}</td>
                    <td className="num"><b>{fmt(x.exceso)}</b></td><td className="num">{fmt(x.totesHoy, 2)}</td><td className="num">{fmt(x.totesDesp, 2)}</td><td className="num"><b>{fmt(x.libera, 2)}</b></td>
                  </tr>))}</tbody>
              </table>
            </div>
            {RC.skus > RC.lista.length && <p className="note">Se muestran los {fmt(RC.lista.length)} SKU que más totes liberan; el Excel (hoja Recall) trae los {fmt(RC.skus)}.</p>}
          </>
        )}
      </div>
    </>
  );
}
