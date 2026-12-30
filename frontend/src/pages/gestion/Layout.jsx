import React, { useEffect, useState } from 'react';
import { api, fmt, fFecha, urlApi, qs } from './api.js';
import { toast, useCarga, IrACarga } from './ui.jsx';
import Vista3D from './Layout3D.jsx';
import RecorridoLayout from './RecorridoLayout.jsx';
import { useRecordado } from '../../lib/recordar.js';

// Layout (Sloting): simulación de almacenamiento en SHELVING 3 con las ubicaciones del cronograma de inventario.
const pc = (a, b, d = 0) => (b > 0 ? fmt((100 * a) / b, d) + '%' : '—');
const tono = (m) => 'm-' + ('ABC'.indexOf(m[0]) + 'XYZ'.indexOf(m[1]));
const NOM_CAP = { observada: 'Observada por ubicación', fija: 'Fija', libre: 'Sin límite' };

/** Lista de departamentos con buscador y casillas (marcados = excluidos). */
function Deptos({ deptos, valor, onCambio }) {
  const [b, setB] = useState('');
  const t = b.trim().toUpperCase();
  const l = t ? deptos.filter((x) => x.depto.toUpperCase().includes(t)) : deptos;
  const alt = (d) => onCambio(valor.includes(d) ? valor.filter((x) => x !== d) : [...valor, d]);
  return (
    <div>
      <input type="search" placeholder="Buscar depto…" value={b} onChange={(e) => setB(e.target.value)} style={{ width: '100%', marginBottom: 6 }} />
      <div style={{ maxHeight: 210, overflowY: 'auto', border: '1px solid var(--line)', borderRadius: 6, padding: '4px 8px' }}>
        {l.map((x) => (
          <label key={x.depto} className="flt-op" style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13, padding: '2px 0' }}>
            <input type="checkbox" checked={valor.includes(x.depto)} onChange={() => alt(x.depto)} />{x.depto} <span className="muted">· {fmt(x.skus)} SKU</span>
          </label>
        ))}
        {!l.length && <p className="note">Sin coincidencias.</p>}
      </div>
    </div>
  );
}

/** Barra apilada de cupos por clase (más vacío). */
function Cupos({ clases, orden, total }) {
  const usados = orden.reduce((t, m) => t + (clases[m] || 0), 0) + (clases.otros || 0);
  if (!total) return <span className="muted">—</span>;
  return (
    <div className="apil" role="img" aria-label={`${pc(usados, total)} de los cupos usados`}>
      {orden.map((m) => clases[m] > 0 && <i key={m} className={tono(m)} style={{ flex: `${clases[m]} 1 0` }} title={`${m}: ${fmt(clases[m])} cupos`}>{(100 * clases[m]) / total >= 9 ? m : ''}</i>)}
      {clases.otros > 0 && <i className="m-n" style={{ flex: `${clases.otros} 1 0` }} title={`Otras clases (se quedan): ${fmt(clases.otros)} cupos`} />}
      {total - usados > 0 && <i style={{ flex: `${total - usados} 1 0`, background: 'transparent', border: '1px dashed var(--line)' }} title={`Libre: ${fmt(total - usados)} cupos`} />}
    </div>
  );
}

export default function Layout() {
  const [dest, setDest] = useRecordado('layout:destino', '');
  const [op, err] = useCarga(() => api.get('/api/layout/opciones' + qs({ cd: dest })), [dest]);
  const [f, setF] = useRecordado('layout:parametros', null);
  const [r, setR] = useState(null);
  const [calc, setCalc] = useState(false);
  const [ver, setVer] = useRecordado('layout:vista', 'movs');
  const [ver3d, setVer3d] = useState(true);
  useEffect(() => {
    // al cambiar de CD destino se reinicia lo propio del CD (origen, estados, piso); se conservan clases, exclusiones y capacidad
    if (op && (!f || f.cdDestino !== op.cdDestino)) setF((p) => ({ clases: p?.clases || op.clasesDef, excluidos: p?.excluidos || op.excluidos,
      capacidad: p?.capacidad || 6, capModo: p?.capModo || 'observada', capUnidades: p?.capUnidades || Math.round(op.capMediana || 30), unidadesModo: p?.unidadesModo || 'una', modo: p?.modo || 'reordenar',
      minOrigen: p?.minOrigen ?? 0, cdDestino: op.cdDestino, estados: op.estadosDef, pisoPrimero: op.pisos[0] || '', prioridad: op.linea ? (p?.prioridad || 'linea') : 'piso',
      cdsOrigen: op.cds.filter((c) => c.toUpperCase() !== op.cdOsr && !op.buffers.includes(c.toUpperCase())) }));
  }, [op]);
  const clave = JSON.stringify(f);
  // los parámetros de la simulación quedan guardados para el Recorrido de picking (misma clase simulada en las dos pantallas)
  useEffect(() => { if (f) try { sessionStorage.setItem('cc:layout:params', clave); } catch { /* sin almacenamiento */ } }, [clave]);
  useEffect(() => {
    if (!f) return undefined;
    setCalc(true);
    const t = setTimeout(() => api.post('/api/layout/simular', { ...f, vista3d: ver3d }).then((x) => { setR(x); setCalc(false); }).catch((e) => { toast(e.message, true); setCalc(false); }), 350);
    return () => clearTimeout(t);
  }, [clave, ver3d]);
  if (err) return <><div className="top"><h1>Layout</h1></div><div className="alert warn">{err}</div></>;
  if (!op || !f || f.cdDestino !== op.cdDestino) return <p className="muted">Cargando…</p>;
  const set = (k) => (v) => setF({ ...f, [k]: v });
  const alt = (k, v) => set(k)(f[k].includes(v) ? f[k].filter((x) => x !== v) : [...f[k], v]);
  const guardadoIgual = JSON.stringify([...f.excluidos].sort()) === JSON.stringify([...op.excluidos].sort());
  const guardarExcl = async () => { try { await api.post('/api/layout/excluidos', { deptos: f.excluidos }); op.excluidos = [...f.excluidos]; toast(`Departamentos excluidos guardados (${f.excluidos.length}).`); setF({ ...f }); } catch (e) { toast(e.message, true); } };
  const T = r?.total;
  const orden = r?.clases || f.clases;

  return (
    <>
      <div className="top">
        <div>
          <h1>Layout · simulación de {op.cdLayout}</h1>
          <div className="sub">Base del {fFecha(op.carga.fecha)} · {fmt(op.ubicaciones)} ubicaciones de {op.cdLayout} {op.espacio === 'maestro' ? `del maestro de ubicaciones (${op.maestro?.archivo || ''})` : op.espacio === 'cronograma' ? 'del cronograma de inventario' : '(sin ubicaciones cargadas)'} · clases de la clasificación guardada en ABC / XYZ ({op.fuente === 'picking' ? 'demanda del picking por CD' : 'venta de la Base'}). Solo simulación: no genera tareas.</div>
        </div>
        {r && <a className="btn" href={urlApi('/api/layout/excel' + qs({ p: JSON.stringify(f) }))}>Exportar a Excel</a>}
      </div>

      <div className="sec">
        <div className="row spread" style={{ gap: 12, alignItems: 'flex-start' }}>
          <div>
            <span className="lbl">CD destino</span>
            <div className="chips">{op.destinos.map((x) => <button key={x.cd} className="chip" aria-pressed={x.cd === op.cdDestino} onClick={() => { setR(null); setDest(x.cd); }}>{x.cd}{x.ubicaciones ? ` · ${fmt(x.ubicaciones)}` : ''}</button>)}</div>
            <p className="note" style={{ marginBottom: 0 }}>{op.maestro
              ? `Maestro de ubicaciones: ${op.maestro.archivo} (${fmt(op.maestro.filas)} ubicaciones${op.maestro.cargado ? `, cargado el ${fFecha(op.maestro.cargado.slice(0, 10))}` : ''}).${op.espacio === 'cronograma' ? ` ${op.cdLayout} no está en el maestro: se usan sus ubicaciones del cronograma de inventario.` : ''}`
              : 'Sin maestro de ubicaciones cargado: el espacio sale del cronograma de inventario.'}</p>
            {!op.enBase && <div className="alert warn" style={{ marginTop: 8 }}>{op.cdLayout} no aparece en la Base de stock con ese nombre: no se ve lo que hoy guarda. Revisa que la columna CD del maestro use el mismo nombre que la Base.</div>}
          </div>
          <IrACarga id="ubicaciones" etiqueta="Cargar maestro de ubicaciones (en Datos)" />
        </div>
        {op.estados.length > 0 && <>
          <span className="lbl" style={{ marginTop: 12, display: 'block' }}>Ubicaciones utilizables (ESTADO)</span>
          <div className="chips">{op.estados.map((e) => <button key={e.estado} className="chip" aria-pressed={f.estados.includes(e.estado)} onClick={() => alt('estados', e.estado)}>{e.estado} · {fmt(e.n)}</button>)}</div>
          <p className="note" style={{ marginBottom: 0 }}>{fmt(op.estados.filter((e) => f.estados.includes(e.estado)).reduce((t, e) => t + e.n, 0))} de {fmt(op.ubicacionesTotal)} ubicaciones de {op.cdLayout} se usan en la simulación. Por defecto quedan fuera los estados bloqueados o inactivos.</p>
        </>}
      </div>

      <div className="sec flt">
        <div>
          <span className="lbl">Clases que se almacenan en {op.cdLayout}</span>
          <div className="chips">{op.clases.map((m) => <button key={m} className="chip" aria-pressed={f.clases.includes(m)} onClick={() => alt('clases', m)}><span className={'pill ' + tono(m)} style={{ marginRight: 4 }}>{m}</span></button>)}</div>
          <span className="lbl" style={{ marginTop: 12, display: 'block' }}>CD de origen</span>
          <div className="chips">{op.cds.map((c) => <button key={c} className="chip" aria-pressed={f.cdsOrigen.includes(c)} onClick={() => alt('cdsOrigen', c)}>{c}{c.toUpperCase() === op.cdOsr ? ' (automático)' : op.buffers.includes(c.toUpperCase()) ? ' (buffer)' : ''}</button>)}</div>
          <label className="flt-campo" style={{ marginTop: 10 }}>Mínimo de unidades del SKU en el origen
            <input className="w70" type="number" min="0" value={f.minOrigen} onChange={(e) => set('minOrigen')(e.target.value)} /></label>
          <p className="note" style={{ marginBottom: 0 }}>{Number(f.minOrigen) > 0 ? `Solo se extrae un SKU de un CD de origen si ahí tiene ${fmt(Number(f.minOrigen))} unidades o más; con menos, se queda en su lugar.` : 'Sin mínimo: se extrae desde el origen cualquier cantidad.'}</p>
          <span className="lbl" style={{ marginTop: 12, display: 'block' }}>Modo</span>
          <div className="chips">
            <button className="chip" aria-pressed={f.modo === 'reordenar'} onClick={() => set('modo')('reordenar')}>Reordenar todo {op.cdLayout}</button>
            <button className="chip" aria-pressed={f.modo === 'mantener'} onClick={() => set('modo')('mantener')}>Mantener lo actual y agregar</button>
          </div>
          <p className="note" style={{ marginBottom: 0 }}>{f.modo === 'reordenar' ? `Se arma ${op.cdLayout} de nuevo: lo que hoy no es de las clases elegidas sale y las clases elegidas se ubican por prioridad.` : `Lo que hoy está en ${op.cdLayout} se queda en su ubicación; solo se agrega en el espacio libre.`}</p>
        </div>
        <div>
          <span className="lbl">Espacio</span>
          <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <label className="flt-campo">SKU por ubicación <input className="w70" type="number" min="1" max="100" value={f.capacidad} onChange={(e) => set('capacidad')(e.target.value)} /></label>
            {f.prioridad === 'piso' && <label className="flt-campo">Llenar primero
              <select value={f.pisoPrimero} onChange={(e) => set('pisoPrimero')(e.target.value)}>{op.pisos.map((p) => <option key={p}>{p}</option>)}</select></label>}
          </div>
          <span className="lbl" style={{ marginTop: 12, display: 'block' }}>Prioridad de llenado</span>
          <div className="chips">
            {op.linea && <button className="chip" aria-pressed={f.prioridad === 'linea'} onClick={() => set('prioridad')('linea')}>Cerca de la línea transportadora</button>}
            <button className="chip" aria-pressed={f.prioridad === 'piso'} onClick={() => set('prioridad')('piso')}>Por piso y pasillo</button>
          </div>
          <p className="note" style={{ marginBottom: 0 }}>{f.prioridad === 'linea' ? (op.linea?.tipo === 'pasillo' ? `La línea transportadora a empaque pasa por el medio del pasillo ${String(op.linea.pasillo).padStart(2, '0')} de cada zona, en todos los pisos: las clases de mayor prioridad (AX → CZ) quedan en ese pasillo y luego en los más cercanos.` : `La línea está después de ${op.pisos[op.pisos.length - 1] || 'el último piso'} (hacia el 2.º nivel): las clases de mayor prioridad (AX → CZ) quedan en las bahías más cercanas y en los niveles más bajos.`) : 'El piso elegido primero, luego por pasillo, bahía y nivel.'}</p>
          <span className="lbl" style={{ marginTop: 12, display: 'block' }}>Capacidad de unidades por ubicación</span>
          <div className="chips">{Object.entries(NOM_CAP).map(([k, t]) => <button key={k} className="chip" aria-pressed={f.capModo === k} onClick={() => set('capModo')(k)}>{t}</button>)}</div>
          {f.capModo === 'fija' && <label className="flt-campo" style={{ marginTop: 6 }}>Unidades por ubicación <input className="w70" type="number" min="1" value={f.capUnidades} onChange={(e) => set('capUnidades')(e.target.value)} /></label>}
          <p className="note">{f.capModo === 'observada' ? `Lo máximo que tuvo cada ubicación en las Bases cargadas (sin historia: ${fmt(op.capMediana)} u., la mediana). No hay cubicaje.` : f.capModo === 'fija' ? 'Las mismas unidades en todas las ubicaciones.' : 'Solo limita la cantidad de SKU por ubicación.'}</p>
          <span className="lbl" style={{ display: 'block' }}>Unidades de cada SKU</span>
          <div className="chips">
            <button className="chip" aria-pressed={f.unidadesModo === 'una'} onClick={() => set('unidadesModo')('una')}>Una ubicación por SKU</button>
            <button className="chip" aria-pressed={f.unidadesModo === 'todo'} onClick={() => set('unidadesModo')('todo')}>Todo el stock</button>
          </div>
          <p className="note" style={{ marginBottom: 0 }}>{f.unidadesModo === 'una' ? 'Cara de picking: cada SKU en una ubicación con lo que cabe en su cupo; el resto queda de reserva en su CD de origen.' : 'Todo el stock del SKU entra a SH3, siguiendo en las ubicaciones siguientes si no cabe en una.'}</p>
        </div>
        <div>
          <span className="lbl">Departamentos excluidos (no se mueven a {op.cdLayout})</span>
          <Deptos deptos={op.deptos} valor={f.excluidos} onCambio={set('excluidos')} />
          <div className="row" style={{ marginTop: 8, alignItems: 'center', gap: 8 }}>
            <button className="btn sm primary" disabled={guardadoIgual} onClick={guardarExcl}>Guardar exclusiones</button>
            {f.excluidos.length > 0 && <button className="btn sm" onClick={() => set('excluidos')([])}>Quitar todos</button>}
            <span className="note" style={{ margin: 0 }}>{guardadoIgual ? `${f.excluidos.length} guardados para todos los usuarios.` : 'Hay cambios sin guardar (la simulación ya los usa).'}</span>
          </div>
        </div>
      </div>

      {!r ? <p className="muted">Simulando…</p> : <div style={{ opacity: calc ? 0.55 : 1, transition: 'opacity .15s' }}>
        <div className="grid-kpi">
          <div className="kpi"><div className="k">SKU candidatos</div><div className="v">{fmt(T.candidatos)}</div><div className="n">de las clases {orden.join(', ')}</div></div>
          <div className="kpi good"><div className="k">SKU que entran</div><div className="v">{fmt(T.ubicados)}</div><div className="n">{pc(T.ubicados, T.candidatos)} · {fmt(T.uni)} unidades en {op.cdLayout}</div></div>
          <div className={'kpi' + (T.noCaben ? ' warn' : '')}><div className="k">No caben</div><div className="v">{fmt(T.noCaben)}</div><div className="n">SKU sin espacio en {op.cdLayout}</div></div>
          <div className="kpi"><div className="k">Ubicaciones usadas</div><div className="v">{fmt(T.usadas)}</div><div className="n">de {fmt(T.ubicaciones)} · {fmt(T.vacias)} vacías · cupos {pc(T.cuposUsados, T.cupos)}</div></div>
          <div className="kpi"><div className="k">Movimientos</div><div className="v">{fmt(T.movs)}</div><div className="n">{fmt(T.ingresos)} ingresos · {fmt(T.reubic)} dentro de {op.cdLayout}</div></div>
        </div>
        <div className="grid-kpi">
          <div className="kpi"><div className="k">Unidades a mover</div><div className="v">{fmt(T.uniMovidas)}</div><div className="n">{T.capUnidades ? `${pc(T.uniSh3, T.capUnidades)} de la capacidad de unidades` : 'sin límite de unidades'}</div></div>
          <div className="kpi"><div className="k">Quedan de reserva</div><div className="v">{fmt(T.reserva)}</div><div className="n">unidades en su CD de origen</div></div>
          <div className="kpi"><div className="k">Salen de {op.cdLayout}</div><div className="v">{fmt(T.salen)}</div><div className="n">SKU de otras clases · {fmt(T.uniSalen)} unidades</div></div>
          <div className="kpi"><div className="k">Se quedan fijos</div><div className="v">{fmt(T.fijos)}</div><div className="n">SKU en {op.cdLayout} {r.reordenar ? 'de deptos excluidos y de seguridad' : '(lo actual)'}{T.segFijos ? ` · ${fmt(T.segFijos)} de seguridad (${fmt(T.ubicSeg)} ubic. de acceso restringido)` : ''}</div></div>
          <div className="kpi"><div className="k">Retenidos por depto</div><div className="v">{fmt(T.retenidos)}</div><div className="n">SKU de las clases que no se mueven · {fmt(T.uniRetenidos)} u.</div></div>
          {T.segRetenidos > 0 && <div className="kpi"><div className="k">Retenidos por seguridad</div><div className="v">{fmt(T.segRetenidos)}</div><div className="n">SKU en zonas de seguridad de otros CD que no se mueven · {fmt(T.uniSegRetenidos)} u.</div></div>}
          {T.minOrigen > 0 && <div className="kpi"><div className="k">Bajo el mínimo en origen</div><div className="v">{fmt(T.bajoMinimo)}</div><div className="n">SKU con menos de {fmt(T.minOrigen)} u. en su CD · {fmt(T.uniBajoMinimo)} u. en {fmt(T.ubicBajoMinimo)} ubicaciones se quedan</div></div>}
        </div>

        <div className="sec">
          <div className="row spread" style={{ marginBottom: ver3d ? 8 : 0 }}>
            <h2 style={{ margin: 0 }}>Vista 3D de {op.cdLayout}</h2>
            <button className="btn sm" onClick={() => setVer3d(!ver3d)}>{ver3d ? 'Ocultar vista 3D' : 'Ver en 3D'}</button>
          </div>
          {ver3d && (r.vista ? <Vista3D key={r.dest} datos={r.vista} clases={orden} lineaPiso={r.prioridad === 'linea' ? r.lineaPiso : ''} lineaPasillo={r.linea?.tipo === 'pasillo' ? r.linea.pasillo : null} skus={r.vistaSku} /> : <p className="muted">Preparando la vista 3D…</p>)}
        </div>

        <RecorridoLayout f={f} r={r} orden={orden} />

        <div className="grid-2">
          <div className="sec">
            <h2>Por clase</h2>
            <div className="tbl"><table>
              <thead><tr><th>Clase</th><th className="num">Candidatos</th><th className="num">Entran</th><th className="num">No caben</th><th className="num">Unidades</th><th>Desde</th></tr></thead>
              <tbody>{r.porClase.map((c) => (
                <tr key={c.matriz}><td><span className={'pill ' + tono(c.matriz)}>{c.matriz}</span></td><td className="num">{fmt(c.candidatos)}</td><td className="num">{fmt(c.ubicados)}</td>
                  <td className="num">{c.noCaben ? <b>{fmt(c.noCaben)}</b> : '0'}</td><td className="num">{fmt(c.uni)}</td>
                  <td className="note" style={{ margin: 0 }}>{Object.entries(c.desde).sort((a, b) => b[1] - a[1]).map(([cd, n]) => `${cd} ${fmt(n)}`).join(' · ')}</td></tr>))}</tbody>
            </table></div>
            <p className="note">Orden de llegada: {orden.join(' → ')} (de AX a CZ); dentro de cada clase, por mayor venta. Un SKU en varios CD cuenta en cada uno en "Desde".</p>
          </div>
          <div className="sec">
            <h2>Por CD de origen</h2>
            <div className="tbl"><table>
              <thead><tr><th>CD</th><th className="num">SKU</th><th className="num">Unidades</th><th className="num">Movimientos</th><th className="num">Ubicaciones de origen</th><th className="num">Quedan vacías</th></tr></thead>
              <tbody>{r.porOrigen.map((c) => (
                <tr key={c.cd}><td>{c.cd}</td><td className="num">{fmt(c.skus)}</td><td className="num">{fmt(c.uni)}</td><td className="num">{fmt(c.movs)}</td><td className="num">{fmt(c.ubic)}</td><td className="num"><b>{fmt(c.liberadas)}</b></td></tr>))}</tbody>
            </table></div>
            <p className="note">Quedan vacías: ubicaciones de origen de las que salen todos sus SKU (espacio que se libera).</p>
            {r.retenidosDepto.length > 0 && <p className="note">Retenidos por depto excluido: {r.retenidosDepto.slice(0, 6).map((x) => `${x.depto} (${fmt(x.skus)})`).join(' · ')}{r.retenidosDepto.length > 6 ? '…' : ''}</p>}
          </div>
        </div>

        <div className="sec">
          <h2>Layout por pasillo</h2>
          <div className="row" style={{ gap: 12, margin: '0 0 8px', fontSize: 12.5, flexWrap: 'wrap' }}>
            {orden.map((m) => <span key={m} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><i className={tono(m)} style={{ width: 14, height: 14, borderRadius: 3, display: 'inline-block' }} />{m}</span>)}
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><i className="m-n" style={{ width: 14, height: 14, borderRadius: 3, display: 'inline-block' }} />Otras clases (se quedan)</span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><i style={{ width: 14, height: 14, borderRadius: 3, display: 'inline-block', border: '1px dashed var(--line)' }} />Libre</span>
          </div>
          <div className="tbl" style={{ maxHeight: 560 }}><table>
            <thead><tr><th>Piso</th><th>Pasillo</th><th className="num">Ubicaciones</th><th style={{ minWidth: 320 }}>Cupos de SKU por clase</th><th className="num">Cupos</th><th className="num">Unidades</th><th className="num">Vacías</th></tr></thead>
            <tbody>{r.porPasillo.map((p, i) => {
              const otros = Object.entries(p.clases).filter(([m]) => !orden.includes(m)).reduce((t, [, n]) => t + n, 0);
              const nuevoPiso = i === 0 || r.porPasillo[i - 1].piso !== p.piso;
              return (
                <tr key={`${p.piso}|${p.pasillo}`} style={nuevoPiso && i ? { borderTop: '2px solid var(--line)' } : undefined}>
                  <td>{nuevoPiso ? <b>{p.piso}</b> : ''}</td><td className="mono">{p.pasillo}</td><td className="num">{fmt(p.ubic)}</td>
                  <td><Cupos clases={{ ...p.clases, otros }} orden={orden} total={p.cupos} /></td>
                  <td className="num">{fmt(p.usados)} / {fmt(p.cupos)}</td>
                  <td className="num">{fmt(p.uni)}{p.capU ? <span className="muted"> ({pc(p.uni, p.capU)})</span> : ''}</td>
                  <td className="num">{fmt(p.vacias)}</td></tr>);
            })}</tbody>
          </table></div>
          <p className="note">Orden de llenado: {r.prioridad === 'linea' ? `por cercanía a la línea de transporte (después de ${r.lineaPiso})` : `${f.pisoPrimero} primero, luego por pasillo y ubicación`}. Cupos = ubicaciones × {r.cap} SKU. Unidades entre paréntesis: % de la capacidad de unidades del pasillo.</p>
        </div>

        <div className="sec">
          <div className="row spread" style={{ marginBottom: 8 }}>
            <div className="chips">
              <button className="chip" aria-pressed={ver === 'movs'} onClick={() => setVer('movs')}>Movimientos ({fmt(T.movs)})</button>
              <button className="chip" aria-pressed={ver === 'nc'} onClick={() => setVer('nc')}>No caben ({fmt(T.noCaben)})</button>
              <button className="chip" aria-pressed={ver === 'sal'} onClick={() => setVer('sal')}>Salen de {op.cdLayout} ({fmt(T.salen)})</button>
              <button className="chip" aria-pressed={ver === 'dep'} onClick={() => setVer('dep')}>Por depto</button>
            </div>
            <span className="note" style={{ margin: 0 }}>Se muestran los primeros; el Excel trae todo.</span>
          </div>
          <div className="tbl" style={{ maxHeight: 520 }}>
            {ver === 'movs' && <table>
              <thead><tr><th>Tipo</th><th>SKU</th><th>Descripción</th><th>Depto</th><th>Clase</th><th>Origen</th><th className="num">Mover</th><th className="num">Reserva</th><th>Destino {op.cdLayout}</th></tr></thead>
              <tbody>{r.movimientos.map((m, i) => (
                <tr key={i}><td className="note" style={{ margin: 0 }}>{m.tipo}</td><td className="mono">{m.sku}</td><td className="wrap">{m.desc}</td><td>{m.depto}</td><td><span className={'pill ' + tono(m.matriz)}>{m.matriz}</span></td>
                  <td>{m.origenCd} · <span className="mono">{m.origen}</span></td><td className="num">{fmt(m.uni)}</td><td className="num">{m.total - m.uni ? fmt(m.total - m.uni) : '—'}</td><td className="mono">{m.destino.split(' · ').slice(0, 2).join(' · ')}{m.destino.split(' · ').length > 2 ? '…' : ''}</td></tr>))}</tbody>
            </table>}
            {ver === 'nc' && <table>
              <thead><tr><th>SKU</th><th>Descripción</th><th>Depto</th><th>Clase</th><th className="num">Venta 2m</th><th className="num">Unidades</th><th>CD</th></tr></thead>
              <tbody>{r.noCaben.map((x) => <tr key={x.sku}><td className="mono">{x.sku}</td><td className="wrap">{x.desc}</td><td>{x.depto}</td><td><span className={'pill ' + tono(x.matriz)}>{x.matriz}</span></td><td className="num">{fmt(x.ventas)}</td><td className="num">{fmt(x.uni)}</td><td>{x.cds}</td></tr>)}</tbody>
            </table>}
            {ver === 'sal' && <table>
              <thead><tr><th>SKU</th><th>Descripción</th><th>Depto</th><th>Clase</th><th className="num">Unidades</th><th>Ubicaciones {op.cdLayout}</th></tr></thead>
              <tbody>{r.salen.map((x) => <tr key={x.sku}><td className="mono">{x.sku}</td><td className="wrap">{x.desc}</td><td>{x.depto}</td><td><span className={'pill ' + tono(x.matriz)}>{x.matriz}</span></td><td className="num">{fmt(x.uni)}</td><td className="mono note" style={{ margin: 0 }}>{x.ubic.join(', ')}</td></tr>)}</tbody>
            </table>}
            {ver === 'dep' && <table>
              <thead><tr><th>Depto</th><th className="num">SKU que entran</th><th className="num">Unidades</th></tr></thead>
              <tbody>{r.porDepto.map((x) => <tr key={x.depto}><td>{x.depto}</td><td className="num">{fmt(x.skus)}</td><td className="num">{fmt(x.uni)}</td></tr>)}</tbody>
            </table>}
          </div>
        </div>
      </div>}
    </>
  );
}
