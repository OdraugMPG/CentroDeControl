// Auditoría · Resumen de reclamos (vista gerencial, sin tablas): indicadores y gráficos de los reclamos con los filtros de arriba
// y de los faltantes dentro del CD por turno, empresa y usuario (diagnóstico con Active) y, abajo, la vista 360 (desviación en Active → reclamo del cliente → cobro a la agencia). Cada tarjeta abre su detalle
// («Ver detalle» lleva a la pestaña con las tablas; algunos gráficos filtran o abren la ficha 360 del SKU al hacer clic).
import { useState } from 'react';
import { useCarga } from '../../lib/contexto.jsx';
import { api } from '../../lib/api.js';
import { Kpis, Card, Cargando } from '../../components/ui.jsx';
import Grafico from '../../components/Grafico.jsx';
import { N, css, dm, dmy } from '../../lib/fmt.js';

const mill = (v) => `$${((v || 0) / 1e6).toLocaleString('es-CL', { maximumFractionDigits: 1 })} M`;
const pct = (v) => `${((v || 0) * 100).toLocaleString('es-CL', { maximumFractionDigits: 1 })}%`;
const MESES = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
const nomMes = (m) => `${MESES[Number(m.slice(5, 7)) - 1]} ${m.slice(2, 4)}`;
const corto = (s, n = 30) => (s && s.length > n ? `${s.slice(0, n - 1)}…` : s);
const sinDatos = (t) => <p className="empty">{t}</p>;

/** Barras horizontales de un ranking: top «max» y el resto en «Otros». alClic recibe la fila. */
function Ranking({ filas, valor = 'n', etiqueta = 'k', color = '--blue', max = 8, label, alto, formato, alClic, colorDe }) {
  const top = filas.slice().sort((a, b) => b[valor] - a[valor]);
  const vis = top.slice(0, max);
  const resto = top.slice(max).reduce((s, x) => s + (x[valor] || 0), 0);
  if (resto > 0) vis.push({ [etiqueta]: `Otros (${top.length - max})`, [valor]: resto, otros: true });
  const datos = {
    labels: vis.map((x) => x[etiqueta] || '—'),
    datasets: [{ label, data: vis.map((x) => x[valor]), backgroundColor: vis.map((x) => css(x.otros ? '--slate' : colorDe ? colorDe(x) : color)), borderRadius: 4, borderSkipped: false, maxBarThickness: 22 }],
  };
  const opciones = {
    scales: { y: { ticks: { callback(v) { return corto(this.getLabelForValue(v)); } } } },
    plugins: { tooltip: { callbacks: { label: (c) => `${label}: ${formato ? formato(c.parsed.x) : N(c.parsed.x)}` } } },
    ...(alClic && {
      onClick: (_, els) => { const x = els[0] && vis[els[0].index]; if (x && !x.otros) alClic(x); },
      onHover: (e, els) => { e.native.target.style.cursor = els.length && !vis[els[0].index]?.otros ? 'pointer' : 'default'; },
    }),
  };
  return <Grafico horizontal leyenda={false} alto={alto || Math.max(150, vis.length * 30 + 30)} label={label} datos={datos} opciones={opciones} />;
}

const COL_SKU = { 'Pickeado y con stock hoy': '--teal', 'Pickeado, sin stock hoy': '--yellow', 'Pickeado en 2 o más CD': '--yellow', 'Sin picking en la ventana y sin stock hoy': '--red', 'Sin picking en la ventana, con stock hoy': '--red' };

/** Reclamos con los filtros de la página */
function BloqueReclamos({ r, ir, filtrar }) {
  const t = r.tot;
  const ver = (k) => <button type="button" className="link muted" onClick={() => ir(k)}>Ver detalle</button>;
  const porDia = {
    labels: r.porDia.map((x) => dm(x.fecha)),
    datasets: [
      { label: 'Abiertos', data: r.porDia.map((x) => x.abiertos), backgroundColor: css('--red'), borderRadius: 3, borderSkipped: false, maxBarThickness: 32 },
      { label: 'Cerrados', data: r.porDia.map((x) => x.cerrados), backgroundColor: css('--teal'), borderRadius: 3, borderSkipped: false, maxBarThickness: 32 },
    ],
  };
  return (
    <>
      <Kpis items={[['Reclamos', N(t.reclamos)], ['Abiertos', N(t.abiertos), t.abiertos ? 'warn' : ''], ['Abiertos hace más de 7 días', N(t.abiertos7), t.abiertos7 ? 'bad' : ''],
        ['Días promedio al cierre', t.diasCierre === null ? '—' : t.diasCierre.toFixed(1)], ['SKU distintos', N(t.skus)], ['SKU en 2 o más reclamos', N(t.recurrentes), t.recurrentes ? 'warn' : ''],
        ['Con SERNAC', N(t.sernac), t.sernac ? 'bad' : '']]} />
      <div className="grid" style={{ marginTop: 12 }}>
        <Card className="s8" title="Reclamos por fecha de reclamo" actions={ver('reclamos')}>
          {r.porDia.length ? <Grafico apilado alto={250} label="Reclamos abiertos y cerrados por fecha de reclamo" datos={porDia} /> : sinDatos('Sin reclamos con estos filtros.')}
        </Card>
        <Card className="s4" title="CD de picking de los SKU reclamados" actions={ver('reclamos')}>
          {r.porCd.length ? <Ranking filas={r.porCd} label="Líneas SKU" color="--blue" alto={250} /> : sinDatos('Sin datos.')}
          <p className="muted" style={{ fontSize: 12, margin: '6px 0 0' }}>CD donde se pickeó el SKU en los {r.ventana} días previos a la entrega (CD probable de preparación).</p>
        </Card>
        <Card className="s4" title="Situación del caso" actions={ver('reclamos')}>
          {r.porSituacion.length ? <Ranking filas={r.porSituacion} label="Reclamos" color="--violet" alClic={(x) => filtrar('situacion', x.k)} /> : sinDatos('Sin datos.')}
          <p className="muted" style={{ fontSize: 12, margin: '6px 0 0' }}>Leída de la descripción del caso. Haz clic en una barra para ver esos reclamos.</p>
        </Card>
        <Card className="s4" title="Situación del SKU en el sistema" actions={ver('skus')}>
          {r.porEstadoSku.length ? <Ranking filas={r.porEstadoSku} label="Líneas SKU" colorDe={(x) => COL_SKU[x.k] || '--blue'} /> : sinDatos('Sin datos.')}
          <p className="muted" style={{ fontSize: 12, margin: '6px 0 0' }}>Rojo: sin picking del SKU en la ventana (posible quiebre o no salió del CD).</p>
        </Card>
        <Card className="s4" title="Departamentos con más reclamos" actions={ver('skus')}>
          {r.porDepto.length ? <Ranking filas={r.porDepto} label="Líneas SKU" color="--teal" /> : sinDatos('Sin datos.')}
        </Card>
      </div>
    </>
  );
}

/** Faltantes dentro del CD (diagnóstico con Active): turno, empresa y usuario de la etapa donde faltó. Misma consulta que la pestaña
 *  Causas (comparte su caché). */
function BloquePersonas({ q, ir }) {
  const d = useCarga(() => api.get(`/auditoria/reclamos/diagnostico?${q}&estacion=EMO08`), [q]);
  const r = d.data;
  const ver = <button type="button" className="link muted" onClick={() => ir('causas')}>Ver detalle</button>;
  const titulo = <h3 style={{ margin: '22px 0 4px' }}>Faltantes dentro del CD: turno, empresa y usuario</h3>;
  if (!r) return <>{titulo}<Cargando error={d.error} /></>;
  const g = r.gerencial;
  if (r.sinDatos || r.sinActividad || !g) return <>{titulo}{sinDatos('Carga la actividad de Active para ver en qué turno, empresa y usuario se producen los faltantes.')}</>;
  if (!g.base) return <>{titulo}{sinDatos('Con estos filtros no hay reclamos con faltante dentro del CD.')}</>;
  const neutro = (k) => /^(Sin |Despacho)/.test(k);
  return (
    <>
      {titulo}
      <p className="hint" style={{ margin: '0 0 8px' }}>{N(g.base)} SKU reclamados cuyo faltante se produjo en el CD (pick, putwall, empaque o despacho), según el recorrido en Active. Se cuenta el turno y el usuario de la etapa donde faltó.</p>
      <div className="grid">
        <Card className="s3" title="Por turno" actions={ver}>
          <Ranking filas={g.porTurno} label="SKU con faltante" colorDe={(x) => (neutro(x.k) ? '--slate' : '--violet')} />
        </Card>
        <Card className="s4" title="Por empresa" actions={ver}>
          <Ranking filas={g.porEmpresa} label="SKU con faltante" colorDe={(x) => (neutro(x.k) ? '--slate' : '--blue')} />
          <p className="muted" style={{ fontSize: 12, margin: '6px 0 0' }}>Empresa del usuario según la base de usuarios. En despacho no hay un responsable único.</p>
        </Card>
        <Card className="s5" title="Usuarios con más faltantes" actions={ver}>
          {g.porUsuario.length ? <Ranking filas={g.porUsuario.map((x) => ({ ...x, k: `${x.k} · ${x.empresa}` }))} label="SKU con faltante" color="--red" max={10} />
            : sinDatos('Sin usuarios identificados.')}
          <p className="muted" style={{ fontSize: 12, margin: '6px 0 0' }}>Cantidad de SKU reclamados, sin considerar su volumen de trabajo: la concentración contra lo esperado está en Causas.</p>
        </Card>
      </div>
    </>
  );
}

/** Las tres bases juntas: desviación en Active, reclamo y cobro (no usa los filtros de reclamos) */
function Bloque360({ ir, ver360 }) {
  const d = useCarga(() => api.get('/auditoria/cobros/panorama'), []);
  const [txt, setTxt] = useState('');
  const r = d.data;
  const buscar = (
    <form className="row" style={{ gap: 6, alignItems: 'center' }} onSubmit={(e) => { e.preventDefault(); if (txt.trim()) ver360(txt.trim()); }}>
      <input type="search" value={txt} onChange={(e) => setTxt(e.target.value)} placeholder="SKU o LPN" aria-label="Ver la ficha 360 de un SKU o LPN" style={{ width: 170 }} />
      <button type="submit" className="btn">Ver ficha 360</button>
    </form>
  );
  const head = <div className="row spread" style={{ alignItems: 'center', gap: 8, flexWrap: 'wrap', margin: '22px 0 8px' }}>
    <h3 style={{ margin: 0 }}>Vista 360: desviación en el proceso → reclamo → cobro</h3>{buscar}</div>;
  if (!r) return <>{head}<Cargando error={d.error} /></>;
  if (r.sinDatos) return <>{head}{sinDatos('Carga el acta de cobro en la pestaña Cobros para ver las tres bases juntas.')}</>;
  const t = r.tot;
  const labels = r.porMes.map((x) => nomMes(x.m));
  const barra = (label, data, color) => ({ labels, datasets: [{ label, data, backgroundColor: css(color), borderRadius: 4, borderSkipped: false, maxBarThickness: 40 }] });
  const linea = { labels, datasets: [{ type: 'line', label: '% de órdenes con desviación', data: r.porMes.map((x) => x.pctDesvio), borderColor: css('--yellow'), backgroundColor: css('--yellow'), borderWidth: 2, pointRadius: 4, tension: 0.25 }] };
  const tres = r.grupos[0], sinRec = r.grupos[1];
  const mayor = r.porEmpresa.find((x) => x.k !== 'Sin empresa');
  const verCob = <button type="button" className="link muted" onClick={() => ir('cobros')}>Ver detalle</button>;
  const verAl = <button type="button" className="link muted" onClick={() => ir('alertas')}>Ver detalle</button>;
  return (
    <>
      {head}
      <p className="hint" style={{ margin: '0 0 8px' }}>Del {dmy(r.desde)} al {dmy(r.hasta)} (período del acta de cobro; no usa los filtros de reclamos). Reclamos hasta el {dmy(r.hastaReclamos)} y Active hasta el {dmy(r.hastaActive)}.</p>
      <Kpis items={[['Órdenes con desviación (Active)', N(t.desvios), 'warn'], ['Reclamos de clientes', N(t.reclamos)], ['…por despacho incompleto o equivocado', N(t.reclamosDespacho), 'bad'],
        ['Cobrado a agencias', mill(t.emitido)], ['Pendiente de recuperar', mill(t.pendiente), 'bad'], ['Pendiente sin empresa', mill(t.sinEmpresa), t.sinEmpresa ? 'warn' : '']]} />
      <Card title="Conclusiones">
        <ul style={{ margin: 0, paddingLeft: 18, lineHeight: 1.7 }}>
          <li><b>{mill(r.pendConDesvio)} de lo pendiente ({pct(t.pendiente ? r.pendConDesvio / t.pendiente : 0)})</b> corresponde a productos que además tuvieron una desviación en el proceso.</li>
          <li><b>{N(tres.skus)} productos aparecen en las tres bases</b> (desviación, reclamo y cobro), con {mill(tres.pendiente)} pendientes. Son los primeros a revisar.</li>
          <li><b>{N(sinRec.skus)} productos tienen desviación y cobro pero ningún reclamo</b> ({mill(sinRec.pendiente)}): la pérdida se está cobrando sin que el cliente haya reclamado.</li>
          <li><b>{mill(t.sinEmpresa)} pendientes no tienen empresa asignada</b>{mayor ? <>; la agencia con más pendiente es {mayor.k} ({mill(mayor.pendiente)})</> : ''}.</li>
        </ul>
      </Card>
      <div className="grid" style={{ marginTop: 12 }}>
        <Card className="s3" title="Órdenes con desviación" actions={verAl}><Grafico leyenda={false} alto={190} label="Órdenes con desviación por mes" datos={barra('Órdenes con desviación', r.porMes.map((x) => x.desvios), '--yellow')} /></Card>
        <Card className="s3" title="% de órdenes con desviación" actions={verAl}>
          <Grafico leyenda={false} alto={190} label="Porcentaje de órdenes pickeadas con desviación por mes" datos={linea}
            opciones={{ scales: { y: { ticks: { callback: (v) => pct(v) } } }, plugins: { tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${pct(c.parsed.y)}` } } } }} />
        </Card>
        <Card className="s3" title="Reclamos por despacho" actions={<button type="button" className="link muted" onClick={() => ir('reclamos')}>Ver detalle</button>}>
          <Grafico leyenda={false} alto={190} label="Reclamos por despacho incompleto o equivocado por mes" datos={barra('Reclamos', r.porMes.map((x) => x.recDesp), '--red')} /></Card>
        <Card className="s3" title="Pendiente de cobro ($ M)" actions={verCob}>
          <Grafico leyenda={false} alto={190} label="Pendiente de cobro por mes en millones" datos={barra('Pendiente ($ M)', r.porMes.map((x) => Math.round(x.pendiente / 1e5) / 10), '--blue')} /></Card>
      </div>
      <p className="muted" style={{ fontSize: 12, margin: '4px 0 0' }}>El último mes está incompleto.</p>
      <div className="grid" style={{ marginTop: 12 }}>
        <Card className="s4" title="Cómo se cruzan las tres bases">
          <Ranking filas={r.grupos} valor="skus" label="SKU" max={6} colorDe={(x) => (x === r.grupos[0] ? '--red' : '--violet')} />
          <p className="muted" style={{ fontSize: 12, margin: '6px 0 0' }}>SKU según en qué bases aparece en el período. Indica relación por producto, no que sea la misma unidad.</p>
        </Card>
        <Card className="s4" title="Quién debe (pendiente)" actions={verCob}>
          <Ranking filas={r.porEmpresa} valor="pendiente" label="Pendiente" formato={mill} colorDe={(x) => (x.k === 'Sin empresa' ? '--yellow' : '--blue')} />
        </Card>
        <Card className="s4" title={`Productos críticos (${N(r.nCriticos)} en las tres bases)`}>
          {r.criticos.length ? <Ranking filas={r.criticos.map((x) => ({ ...x, k: `${x.sku} · ${x.desc || ''}` }))} valor="pendiente" label="Pendiente" formato={mill} color="--red" max={10} alClic={(x) => ver360(x.sku)} />
            : sinDatos('Ningún producto aparece en las tres bases.')}
          <p className="muted" style={{ fontSize: 12, margin: '6px 0 0' }}>Los 10 con más pendiente. Haz clic en uno para abrir su ficha 360.</p>
        </Card>
      </div>
    </>
  );
}

export default function ResumenReclamos({ r, q, ir, filtrar, ver360 }) {
  return <><BloqueReclamos r={r} ir={ir} filtrar={filtrar} /><BloquePersonas q={q} ir={ir} /><Bloque360 ir={ir} ver360={ver360} /></>;
}
