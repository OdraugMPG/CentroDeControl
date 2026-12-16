// Por almacenar · Tracking: por qué cada iLPN de la foto de pendientes sigue sin almacenar, con sus movimientos en Active.
// Flujo normal: ASN → recepción del LPI → paletizar en un pallet interno (PINT) → ALM_PICKDROP (el pallet queda en una zona
// intermedia: PER, PIA, ALM, TRI…) → ALM_USER (cada LPI a su ubicación final). La causa sale del último paso registrado del LPI
// o de su PINT (los movimientos del pallet cuentan para sus LPI desde que se paletizaron):
//  - En pick-drop sin almacenamiento final · Pallet almacenado a medias (otros LPI del mismo PINT ya no están pendientes)
//  - Paletizado sin llevar a pick-drop · Recibido sin paletizar ni ubicar
//  - ALM_USER registrado en el seguimiento de actividad y sigue en la extracción de pendientes (almacenado físicamente, no sistémicamente)
// Las dos fuentes son Active: la extracción de pendientes por almacenar (foto) y el seguimiento de la actividad del almacén.
//  - Con movimientos de salida (pick o empaque) y sigue pendiente · iLPN dividido o modificado
//  - Sin movimiento en Active: anterior a los datos de Active, o extraído / desplanificado sin tomar (0INA)
import { q } from '../db.js';
import { cat } from '../lib/catalogos.js';
import { fechaOperativa } from '../lib/turnos.js';
import { mapaEmpresas } from './usuariosEmpresa.js';
import { libro } from '../gestion/services/tareas.js';

const SISTEMA = /^(system|parimheuser|sys|integra|interfaz|batch)/i;
const FINAL = new Set(['ALM_USER', 'Almacenamiento_OSR', 'ALM_SYSTEM']);
const r1 = (x) => (x === null || x === undefined ? null : Math.round(x * 10) / 10);
const hDe = (f) => new Date(f.replace(' ', 'T')).getTime();

// causas en el orden en que se muestran, con su explicación
export const CAUSAS = [
  ['pickdrop', 'En pick-drop sin almacenamiento final', 'El pallet o el LPI se dejó en la zona intermedia (ALM_PICKDROP) y no tiene ALM_USER: sigue en tránsito o se guardó físicamente sin registrarlo.'],
  ['medias', 'Pallet almacenado a medias', 'Otros LPI del mismo PINT ya se almacenaron y este quedó en el pick-drop: sobró del pallet o se guardó sin escanear.'],
  ['paletizado', 'Paletizado sin llevar a pick-drop', 'Se paletizó en un PINT pero el pallet no tiene movimiento a la zona intermedia.'],
  ['recibido', 'Recibido sin paletizar ni ubicar', 'Solo tiene la recepción: no se paletizó ni se movió.'],
  ['transito', 'Almacenado en una ubicación de tránsito', 'El ALM_USER se hizo a una ubicación de la zona de pendientes (la misma donde sigue en la extracción): quedó mal almacenado.'],
  ['descuadre', 'Con ALM_USER y sigue pendiente', 'El seguimiento de actividad registra un ALM_USER a una ubicación final, pero en la extracción de pendientes sigue por almacenar: puede estar almacenado físicamente pero no sistémicamente (el almacenamiento no se confirmó, se revirtió o se hizo sobre otro LPI).'],
  ['salida', 'Con movimientos de salida y sigue pendiente', 'Tiene pick o empaque en el seguimiento de actividad (salió a un pedido) y en la extracción de pendientes sigue por almacenar.'],
  ['dividido', 'iLPN dividido o modificado', 'Su último movimiento es un Split o una modificación del iLPN: puede haber quedado un remanente sin ubicar.'],
  ['mermaina', 'Extracción por merma en 0INA', 'Sin movimientos en el seguimiento de actividad, en 0INA y con registro en la base de merma (faltante, extravío, «Ext para cumplir»…): stock extraído por pérdida en alguna etapa del proceso.'],
  ['ina', 'Extraído o desplanificado sin tomar (0INA)', 'Sin movimientos en Active: inventario extraído o desplanificado que quedó en 0INA y nadie lo tomó.'],
  ['sinmov', 'Sin movimiento en Active', 'No tiene movimientos en los archivos de Active cargados.'],
  ['anterior', 'Anterior a los datos de Active', 'Se creó antes del primer día cargado de Active: no se puede ver su recorrido.'],
  ['otro', 'Otro movimiento', 'Su último movimiento no calza con los pasos del almacenamiento.'],
];
const NOMBRE = Object.fromEntries(CAUSAS.map(([k, n]) => [k, n]));

// ¿La extracción fue para cumplir un pedido? La extracción no trae la orden: se deduce de la base de merma y de los picks de
// pedido en Active del mismo SKU cerca de la hora de la extracción (6 h antes en la misma ubicación, o 6 h después en cualquiera)
export const VINCULOS = [
  ['cumplir', 'Para cumplir un pedido (merma «Ext para cumplir»)', 'La base de merma registra el iLPN con motivo «Ext para cumplir»: se extrajo para completar un pedido.'],
  ['pickUbic', 'Tras un pick de pedido en la misma ubicación', 'En las 6 h anteriores un pedido pickeó el mismo SKU en la ubicación de donde se extrajo: lo más probable es que el picker no encontró la unidad (o la cantidad) y la ubicación se regularizó.'],
  ['demanda', 'Pick de pedido del SKU en las 6 h siguientes', 'Sin pick previo en esa ubicación, pero un pedido pickeó el mismo SKU (en otra ubicación o en la misma) en las 6 h siguientes: posible extracción para abastecer el pedido.'],
  ['sin', 'Sin pick de pedido cerca: ajuste o limpieza', 'Ningún pedido pickeó ese SKU 6 h antes en esa ubicación ni 6 h después: extracción por conteo, ajuste o limpieza de la ubicación, no por un pedido.'],
  ['anterior', 'Anterior a los datos de Active', 'Se extrajo antes del primer día cargado de Active: no se pueden ver los picks.'],
];
const VINC = Object.fromEntries(VINCULOS.map(([k, n]) => [k, n]));

// tipo de extracción según la columna PROCESS de la extracción de pendientes
function tipoExtraccion(p) {
  const s = String(p || '').replace(/::\d+$/, '');
  if (!s) return 'Sin dato';
  if (/unplanAndTransfer/i.test(s)) return 'Desplanificar y transferir';
  if (/inventoryTransfer/i.test(s)) return 'Transferencia de inventario';
  if (/UndoInventory/i.test(s)) return 'Deshacer inventario';
  if (/CycleCount|InvAdj/i.test(s)) return 'Ajuste por conteo cíclico (sistema)';
  if (/storageLocationAssignment/i.test(s)) return 'Asignación de ubicación';
  if (/LpnCreation/i.test(s)) return 'Creación de LPN';
  return s;
}
// CD, zona y piso de una ubicación: exacta en el maestro; si no, por el prefijo del pasillo; OSR y RCI por su nombre
function ubicarEn(maestro, u) {
  if (!u) return null;
  const k = String(u).replace(/-/g, '').toUpperCase(), p = k.slice(0, 3);
  const e = maestro.exacta.get(k);
  if (e) return { cd: e.cd || 'Sin CD', zona: e.zona || p, piso: e.operacion || '—' };
  if (p === 'OSR' || p === 'RCI') return { cd: p, zona: p, piso: p };
  const x = maestro.prefijo.get(p);
  return x ? { cd: x.cd, zona: p, piso: x.operacion || '—' } : { cd: 'Fuera del maestro', zona: p, piso: '—' };
}

async function base() {
  const { rows: [carga] } = await q(`SELECT id, archivo, cargado_en, corte FROM cargas WHERE tipo = 'pendiente' ORDER BY id DESC LIMIT 1`);
  if (!carga) return null;
  const { rows: P } = await q(`SELECT ilpn, sku, descripcion, qty, zona, ubicacion, origen, asn, cd, desc_depto, empresa_usuario, costo_lpn::float8 AS costo,
      otros->>'PINT' AS pint_foto, to_char(COALESCE(fecha_creac, fecha_mod), 'YYYY-MM-DD HH24:MI:SS') AS creado,
      otros->>'DESDE' AS desde, otros->>'CREATED_BY' AS creado_por, process,
      to_char(COALESCE(fecha_mod, fecha_creac), 'YYYY-MM-DD') AS fecha   -- = columnas AÑO/MES/DIA de la base (fecha de FECHA_MOD)
    FROM alm_pendiente WHERE carga_id = $1 AND ilpn IS NOT NULL`, [carga.id]);
  const lpis = [...new Set(P.map((x) => x.ilpn))];
  const sel = `contenedor, pale, usuario, trx, tipo_trx, ubic_ant, ubic_obj, cantidad::float8 AS c, to_char(fecha_act, 'YYYY-MM-DD HH24:MI:SS') AS f`;
  const { rows: M } = await q(`SELECT ${sel} FROM actividad_alm WHERE contenedor = ANY($1) ORDER BY fecha_act`, [lpis]);
  // PINT de cada LPI: el de la foto o el último paletizado en Active
  const pintDe = new Map();
  for (const x of M) if (x.trx === 'Paletizar_iLPN' && /^PINT/i.test(x.pale || '')) pintDe.set(x.contenedor, { pint: x.pale, f: x.f });
  for (const x of P) if (x.pint_foto && !pintDe.has(x.ilpn)) pintDe.set(x.ilpn, { pint: x.pint_foto, f: null });
  const pints = [...new Set([...pintDe.values()].map((x) => x.pint))];
  // movimientos de los pallets y todos los LPI que se paletizaron en ellos
  const [{ rows: MP }, { rows: LP }, { rows: [cob] }, emp, c, { rows: ME }, { rows: [mc] }] = await Promise.all([
    pints.length ? q(`SELECT ${sel} FROM actividad_alm WHERE contenedor = ANY($1) ORDER BY fecha_act`, [pints]) : { rows: [] },
    pints.length ? q(`SELECT DISTINCT pale AS pint, contenedor AS lpi FROM actividad_alm WHERE pale = ANY($1) AND trx = 'Paletizar_iLPN'`, [pints]) : { rows: [] },
    q(`SELECT to_char(min(fecha_act), 'YYYY-MM-DD') AS desde, to_char(max(fecha_act), 'YYYY-MM-DD HH24:MI') AS hasta FROM actividad_alm`),
    mapaEmpresas(), cat(),
    // base de merma: registros de los LPI pendientes (extracciones por faltante, extravío, «Ext para cumplir»…)
    q(`SELECT lpn, sku, motivo, zona, area, ubicacion, cantidad::float8 AS cantidad, empresa, generador, num_acta, to_char(fecha, 'YYYY-MM-DD HH24:MI:SS') AS f
      FROM merma WHERE lpn = ANY($1) ORDER BY fecha`, [lpis]),
    q(`SELECT id, archivo, cargado_en, hasta FROM merma_carga ORDER BY id DESC LIMIT 1`),
  ]);
  // picks de pedido del SKU de cada extracción: el último en la misma ubicación en las 6 h previas y el primero en las 6 h siguientes
  const { rows: PK } = await q(`WITH o AS (SELECT ilpn, sku, replace(upper(otros->>'DESDE'), '-', '') AS ub, COALESCE(fecha_creac, fecha_mod) AS f
      FROM alm_pendiente WHERE carga_id = $1 AND origen = 'EXTRACCIÓN' AND ilpn IS NOT NULL AND sku IS NOT NULL AND COALESCE(fecha_creac, fecha_mod) IS NOT NULL)
    SELECT o.ilpn, a.orden AS a_orden, a.usuario AS a_usuario, a.contenedor AS a_tote, a.ubic_ant AS a_ubic, to_char(a.fecha_act, 'YYYY-MM-DD HH24:MI:SS') AS a_f,
      d.orden AS d_orden, d.usuario AS d_usuario, d.contenedor AS d_tote, d.ubic_ant AS d_ubic, to_char(d.fecha_act, 'YYYY-MM-DD HH24:MI:SS') AS d_f
    FROM o
    LEFT JOIN LATERAL (SELECT orden, usuario, contenedor, ubic_ant, fecha_act FROM actividad_alm x WHERE x.tipo_trx = 'Pick' AND x.orden IS NOT NULL AND x.sku = o.sku
        AND x.fecha_act BETWEEN o.f - interval '6 hour' AND o.f AND replace(upper(x.ubic_ant), '-', '') = o.ub ORDER BY x.fecha_act DESC LIMIT 1) a ON true
    LEFT JOIN LATERAL (SELECT orden, usuario, contenedor, ubic_ant, fecha_act FROM actividad_alm x WHERE x.tipo_trx = 'Pick' AND x.orden IS NOT NULL AND x.sku = o.sku
        AND x.fecha_act > o.f AND x.fecha_act <= o.f + interval '6 hour' ORDER BY x.fecha_act LIMIT 1) d ON true`, [carga.id]);
  const pkDe = new Map(PK.map((x) => [x.ilpn, x]));
  // maestro de ubicaciones: CD, zona y piso de la ubicación de origen de cada extracción (exacta o por el prefijo del pasillo)
  const ubics = new Set(P.map((x) => x.desde).filter(Boolean));
  for (const x of ME) if (x.ubicacion) ubics.add(x.ubicacion);
  for (const x of M) { if (x.ubic_ant) ubics.add(x.ubic_ant); }
  const sinGuion = [...ubics].map((u) => String(u).replace(/-/g, '').toUpperCase());
  const [{ rows: UM }, { rows: UP }] = await Promise.all([
    q(`SELECT ubicacion, upper(trim(cd)) AS cd, zona, operacion, pasillo FROM gestion.ubic_maestro WHERE ubicacion = ANY($1)`, [sinGuion]),
    q(`SELECT left(ubicacion, 3) AS p, min(upper(trim(cd))) AS cd, min(operacion) AS operacion FROM gestion.ubic_maestro WHERE cd IS NOT NULL GROUP BY 1`),
  ]);
  const maestro = { exacta: new Map(UM.map((x) => [x.ubicacion, x])), prefijo: new Map(UP.map((x) => [x.p, x])) };
  return { carga, P, M, MP, LP, pintDe, cob, emp, c, ME, mc: mc || null, maestro, pkDe };
}

function analizar(B) {
  const { carga, P, M, MP, LP, pintDe, cob, emp, c, ME, maestro, pkDe } = B;
  const mermaDe = new Map();
  for (const x of ME) (mermaDe.get(x.lpn) || mermaDe.set(x.lpn, []).get(x.lpn)).push(x);
  const corte = new Date(carga.corte).getTime();
  const pendientes = new Set(P.map((x) => x.ilpn));
  const movLpi = new Map(), movPint = new Map();
  for (const x of M) (movLpi.get(x.contenedor) || movLpi.set(x.contenedor, []).get(x.contenedor)).push(x);
  for (const x of MP) (movPint.get(x.contenedor) || movPint.set(x.contenedor, []).get(x.contenedor)).push(x);
  const lpisDe = new Map();
  for (const x of LP) (lpisDe.get(x.pint) || lpisDe.set(x.pint, new Set()).get(x.pint)).add(x.lpi);
  for (const [l, { pint }] of pintDe) (lpisDe.get(pint) || lpisDe.set(pint, new Set()).get(pint)).add(l);
  const turnos = c.turnos.slice().sort((a, b) => a.orden - b.orden);
  const turnoDe = (f) => { const h = new Date(f.replace(' ', 'T')).getHours(); return turnos.find((t) => (h - t.hora_inicio + 24) % 24 < t.duracion_h)?.id || 'Sin turno'; };
  const empresa = (u) => (u ? emp.get(u.toLowerCase()) || 'Sin empresa' : '—');

  const filas = P.map((x) => {
    const pi = pintDe.get(x.ilpn);
    // recorrido: movimientos propios + los del pallet desde que el LPI se paletizó
    const propios = movLpi.get(x.ilpn) || [];
    const delPallet = pi ? (movPint.get(pi.pint) || []).filter((m) => !pi.f || m.f >= pi.f) : [];
    // solo lo ocurrido hasta la foto de pendientes (lo posterior no explica por qué estaba pendiente en ese momento)
    const mov = [...propios, ...delPallet.map((m) => ({ ...m, delPallet: true }))].filter((m) => hDe(m.f) <= corte).sort((a, b) => a.f.localeCompare(b.f));
    const ult = mov[mov.length - 1] || null;
    const ultHum = [...mov].reverse().find((m) => m.usuario && !SISTEMA.test(m.usuario)) || null;
    const lpisPallet = pi ? lpisDe.get(pi.pint) || new Set() : new Set();
    const almacenadosPallet = [...lpisPallet].filter((l) => !pendientes.has(l)).length;
    let causa;
    if (!mov.length) causa = x.creado && cob.desde && x.creado.slice(0, 10) < cob.desde ? 'anterior' : x.zona === '0INA' ? 'ina' : 'sinmov';
    else if (FINAL.has(ult.trx)) causa = 'descuadre';
    else if (ult.trx === 'ALM_PICKDROP') causa = almacenadosPallet > 0 ? 'medias' : 'pickdrop';
    else if (/^Paletizar_iLPN/.test(ult.trx || '')) causa = 'paletizado';
    else if (/^(Receive)$/.test(ult.tipo_trx || '') || /^Recepcion|^Devolucion/.test(ult.trx || '')) causa = 'recibido';
    else if (/^(Pick|Pack)/.test(ult.tipo_trx || '') || /Outbound|Palletize Olpn/.test(ult.tipo_trx || '')) causa = mov.some((m) => FINAL.has(m.trx)) ? 'descuadre' : 'salida';
    else if (/Split|Modify/i.test(ult.tipo_trx || '')) causa = 'dividido';
    else causa = 'otro';
    // si alguna vez tuvo almacenamiento final y luego solo pasos de sistema, se considera descuadre
    // almacenamiento final hacia la misma zona donde sigue en la extracción de pendientes (zona de tránsito): mal almacenado
    if (causa === 'descuadre') {
      const fin = [...mov].reverse().find((m) => FINAL.has(m.trx));
      const dest = String(fin?.ubic_obj || '').replace(/-/g, '').toUpperCase(), foto = String(x.ubicacion || '').replace(/-/g, '').toUpperCase();
      if (dest && (dest === foto || (x.zona && dest.startsWith(String(x.zona).toUpperCase()) && /^[A-Z0-9]{3}00/.test(dest)))) causa = 'transito';
    }
    // merma del LPI: el último registro (de preferencia del mismo SKU)
    const ml = mermaDe.get(String(x.ilpn).toUpperCase()) || [];
    const mr = [...ml].reverse().find((m) => m.sku === x.sku) || ml[ml.length - 1] || null;
    if (causa === 'ina' && mr) causa = 'mermaina';
    // origen de la extracción: ubicación DESDE; si falta, la de la base de merma o la anterior del primer movimiento en Active
    let ext = null;
    if (x.origen === 'EXTRACCIÓN') {
      const primero = propios.find((m) => m.ubic_ant);
      const [u, fuente] = x.desde ? [x.desde, 'DESDE'] : mr?.ubicacion ? [mr.ubicacion, 'Base de merma'] : primero ? [primero.ubic_ant, 'Active'] : [null, 'Sin ubicación'];
      const ub = ubicarEn(maestro, u);
      ext = { ubic: u, fuente, cd: ub?.cd || 'Sin ubicación de origen', zona: ub ? `${ub.cd} · ${ub.zona}` : 'Sin ubicación de origen', piso: ub ? `${ub.cd} · ${ub.piso}` : 'Sin ubicación de origen',
        tipo: tipoExtraccion(x.process), usuario: x.creado_por || null, empresa: x.creado_por ? (SISTEMA.test(x.creado_por) ? 'Sistema' : empresa(x.creado_por)) : '—' };
      // vínculo con un pedido: merma «Ext para cumplir», pick previo en la misma ubicación, pick posterior del SKU o ninguno
      const pk = pkDe.get(x.ilpn) || {};
      const k = mr && /cumplir/i.test(mr.motivo || '') ? 'cumplir' : pk.a_orden ? 'pickUbic' : pk.d_orden ? 'demanda'
        : x.creado && cob.desde && x.creado.slice(0, 10) < cob.desde ? 'anterior' : 'sin';
      const [orden, picker, tote, ubicPick, fPick] = pk.a_orden ? [pk.a_orden, pk.a_usuario, pk.a_tote, pk.a_ubic, pk.a_f] : pk.d_orden ? [pk.d_orden, pk.d_usuario, pk.d_tote, pk.d_ubic, pk.d_f] : [];
      ext.pedido = { k, txt: VINC[k], orden: orden || null, picker: picker || null, empPicker: picker ? empresa(picker) : null, tote: tote || null, ubic: ubicPick || null, f: fPick || null,
        antes: !!pk.a_orden, mismoUsuario: !!picker && !!x.creado_por && picker.toLowerCase() === x.creado_por.toLowerCase() };
    }
    // paso por DZI: quién la dejó en una ubicación DZI (último movimiento hacia DZI) y quién la sacó de DZI (a ALM u otro destino)
    const esDzi = (u) => /^DZI/i.test(String(u || '').replace(/-/g, ''));
    let iD = -1;
    for (let i = mov.length - 1; i >= 0; i--) if (esDzi(mov[i].ubic_obj) && !esDzi(mov[i].ubic_ant)) { iD = i; break; }
    if (iD < 0) for (let i = mov.length - 1; i >= 0; i--) if (esDzi(mov[i].ubic_obj)) { iD = i; break; }
    const sal = iD >= 0 ? mov.slice(iD + 1).find((m) => esDzi(m.ubic_ant) && m.ubic_obj && !esDzi(m.ubic_obj)) : null;
    const paso = (m) => (m ? { usuario: m.usuario || null, empresa: m.usuario ? (SISTEMA.test(m.usuario) ? 'Sistema' : empresa(m.usuario)) : '—', turno: turnoDe(m.f), f: m.f, trx: m.trx,
      ubic: m.ubic_obj || null, desde: m.ubic_ant || null, aAlm: /^ALM/i.test(String(m.ubic_obj || '')), delPallet: !!m.delPallet } : null);
    let dzi = paso(iD >= 0 ? mov[iD] : null);
    if (dzi) dzi.fuente = 'Movimiento a DZI';
    // sin movimiento hacia DZI pero está (o estuvo) en DZI: la recepción la deja en la DZI del andén (Active no registra el destino);
    // si tampoco hay recepción en la actividad, quien creó el iLPN según la extracción de pendientes (CREATED_BY)
    const enDzi = esDzi(x.ubicacion) || x.zona === 'DZI' || mov.some((m) => esDzi(m.ubic_ant));
    if (!dzi && enDzi) {
      const rec = mov.find((m) => /^(Receive)$/.test(m.tipo_trx || '') || /^Recepcion|^Devolucion/.test(m.trx || ''));
      if (rec) { dzi = paso(rec); dzi.ubic = esDzi(x.ubicacion) ? x.ubicacion : 'DZI (andén)'; dzi.fuente = 'Recepción en Active'; }
      else if (x.creado_por) {
        dzi = { usuario: x.creado_por, empresa: SISTEMA.test(x.creado_por) ? 'Sistema' : empresa(x.creado_por), turno: x.creado ? turnoDe(x.creado) : null, f: x.creado || null,
          trx: 'Creación del iLPN', ubic: esDzi(x.ubicacion) ? x.ubicacion : 'DZI', desde: null, aAlm: false, delPallet: false, fuente: 'CREATED_BY de la extracción' };
      }
    }
    const dziSale = paso(sal);
    const edad = x.creado ? (corte - hDe(x.creado)) / 3600000 : null;
    const detenido = ult ? (corte - hDe(ult.f)) / 3600000 : null;
    return {
      ilpn: x.ilpn, sku: x.sku, descripcion: x.descripcion, qty: x.qty || 0, costo: x.costo || 0, zona: x.zona, ubicacion: x.ubicacion, origen: x.origen, asn: x.asn, cd: x.cd,
      depto: x.desc_depto, pint: pi?.pint || null, lpisPallet: lpisPallet.size, almacenadosPallet, causa, causaTxt: NOMBRE[causa],
      creado: x.creado, fecha: x.fecha, edad: r1(edad), movs: mov.length,
      ultTrx: ult?.trx || null, ultUbic: ult ? ult.ubic_obj || ult.ubic_ant : null, ultF: ult?.f || null, detenido: r1(detenido), ultPallet: !!ult?.delPallet,
      usuario: ultHum?.usuario || null, empresa: empresa(ultHum?.usuario), turno: ultHum ? turnoDe(ultHum.f) : null,
      fechaOp: ultHum ? fechaOperativa(hDe(ultHum.f), c) : null,
      merma: mr ? mr.motivo || 'Sin motivo' : null, mermaF: mr?.f || null, mermaZona: mr?.zona || null, mermaArea: mr?.area || null, mermaEmpresa: mr?.empresa || null,
      mermaGenerador: mr?.generador || null, mermaActa: mr?.num_acta || null, mermaN: ml.length,
      ext, dzi, dziSale,
    };
  });
  return filas;
}

const agrupar = (filas, key, extra) => {
  const m = new Map();
  for (const x of filas) {
    const k = key(x) ?? '—';
    const o = m.get(k) || m.set(k, { k, ilpns: 0, u: 0, costo: 0, edadU: 0, porCausa: {}, sk: new Set(), mer: { ilpns: 0, u: 0, costo: 0, sk: new Set() } }).get(k);
    o.ilpns++; o.u += x.qty; o.costo += x.costo; o.edadU += (x.edad || 0) * x.qty; o.porCausa[x.causa] = (o.porCausa[x.causa] || 0) + 1;
    if (x.sku) o.sk.add(x.sku);
    if (x.merma) { o.mer.ilpns++; o.mer.u += x.qty; o.mer.costo += x.costo; if (x.sku) o.mer.sk.add(x.sku); }
    if (extra) extra(o, x);
  }
  // skus: SKU distintos; merma: lo mismo solo de los iLPN con registro en la base de merma
  return [...m.values()].map(({ edadU, sk, mer, ...o }) => ({ ...o, skus: sk.size, merma: { ilpns: mer.ilpns, u: mer.u, costo: mer.costo, skus: mer.sk.size }, edadProm: o.u ? r1(edadU / o.u) : null }))
    .sort((a, b) => b.ilpns - a.ilpns);
};

function resumir(filas) {
  const pallets = agrupar(filas.filter((x) => x.pint), (x) => x.pint, (o, x) => {
    o.lpis = Math.max(o.lpis || 0, x.lpisPallet); o.almacenados = Math.max(o.almacenados || 0, x.almacenadosPallet);
    if (!o.ultF || (x.ultF && x.ultF > o.ultF)) Object.assign(o, { ultF: x.ultF, ultTrx: x.ultTrx, ultUbic: x.ultUbic, usuario: x.usuario, empresa: x.empresa, detenido: x.detenido });
    o.zona = o.zona || x.zona;
  }).map((o) => ({ ...o, causa: Object.entries(o.porCausa).sort((a, b) => b[1] - a[1])[0][0] }));
  const asns = agrupar(filas.filter((x) => x.asn), (x) => x.asn, (o, x) => { o.origen = o.origen || x.origen; o.min = !o.min || (x.creado && x.creado < o.min) ? x.creado : o.min; o.pints = (o.pints || new Set()).add(x.pint || '—'); })
    .map((o) => ({ ...o, pints: [...o.pints].filter((p) => p !== '—').length, causa: Object.entries(o.porCausa).sort((a, b) => b[1] - a[1])[0][0] }));
  const porCausa = CAUSAS.map(([k, nombre, ayuda]) => {
    const l = filas.filter((x) => x.causa === k);
    const u = l.reduce((s, x) => s + x.qty, 0);
    return { k, nombre, ayuda, ilpns: l.length, u, costo: l.reduce((s, x) => s + x.costo, 0), edadProm: u ? r1(l.reduce((s, x) => s + (x.edad || 0) * x.qty, 0) / u) : null,
      conMerma: l.filter((x) => x.merma).length, skus: new Set(l.map((x) => x.sku).filter(Boolean)).size };
  }).filter((x) => x.ilpns);
  const conMov = filas.filter((x) => x.usuario);
  const conMerma = filas.filter((x) => x.merma);
  const cuenta = (o, k, v) => { o[k] = o[k] || {}; o[k][v || '—'] = (o[k][v || '—'] || 0) + 1; };
  const E = filas.filter((x) => x.ext);
  return {
    porCausa,
    // origen de las extracciones (origen EXTRACCIÓN): CD, zona y piso de la ubicación de donde salió, tipo y quién la hizo
    ext: {
      tot: { ilpns: E.length, u: E.reduce((s, x) => s + x.qty, 0), costo: E.reduce((s, x) => s + x.costo, 0), skus: new Set(E.map((x) => x.sku).filter(Boolean)).size,
        conUbic: E.filter((x) => x.ext.ubic).length, conCd: E.filter((x) => !/^(Sin|Fuera)/.test(x.ext.cd)).length },
      porCd: agrupar(E, (x) => x.ext.cd),
      porCdTipo: agrupar(E, (x) => `${x.ext.cd}|${x.ext.tipo}`),
      porZona: agrupar(E, (x) => x.ext.zona),
      porPiso: agrupar(E, (x) => x.ext.piso),
      porTipo: agrupar(E, (x) => x.ext.tipo),
      porEmpresa: agrupar(E, (x) => x.ext.empresa),
      porUsuario: agrupar(E.filter((x) => x.ext.usuario), (x) => x.ext.usuario, (o, x) => { o.empresa = x.ext.empresa; }).slice(0, 60),
      porFuente: agrupar(E, (x) => x.ext.fuente),
      // ¿para cumplir un pedido? en el orden de VINCULOS, con su explicación
      porPedido: (() => { const g = agrupar(E, (x) => x.ext.pedido.k); return VINCULOS.map(([k, nombre, ayuda]) => ({ ...(g.find((x) => x.k === k) || {}), k: nombre, clave: k, ayuda })).filter((x) => x.ilpns); })(),
      // extracciones con un pedido cerca (las más recientes primero), para ver el pedido y el picker
      conPedido: E.filter((x) => x.ext.pedido.orden).sort((a, b) => String(b.creado).localeCompare(String(a.creado))).slice(0, 300)
        .map((x) => ({ ilpn: x.ilpn, sku: x.sku, descripcion: x.descripcion, qty: x.qty, zona: x.zona, creado: x.creado, desde: x.ext.ubic, extrae: x.ext.usuario, empExtrae: x.ext.empresa,
          vinculo: x.ext.pedido.txt, orden: x.ext.pedido.orden, picker: x.ext.pedido.picker, empPicker: x.ext.pedido.empPicker, ubicPick: x.ext.pedido.ubic, fPick: x.ext.pedido.f,
          mismoUsuario: x.ext.pedido.mismoUsuario, merma: x.merma })),
      nConPedido: E.filter((x) => x.ext.pedido.orden).length,
    },
    // base de merma: motivo del registro, zona del proceso donde se detectó y zona donde está pendiente
    porMotivoMerma: agrupar(conMerma, (x) => x.merma, (o, x) => { cuenta(o, 'zonas', x.zona); cuenta(o, 'proceso', x.mermaZona); }),
    porZonaMerma: agrupar(conMerma, (x) => x.mermaZona || '—'),
    porZonaConMerma: agrupar(filas, (x) => x.zona || '(vacío)', (o, x) => { o.conMerma = (o.conMerma || 0) + (x.merma ? 1 : 0); }),
    porZona: agrupar(filas, (x) => x.zona || '(vacío)'),
    // por día de la base (AÑO/MES/DIA = fecha de FECHA_MOD), en orden de fecha
    porDia: agrupar(filas.filter((x) => x.fecha), (x) => x.fecha, (o, x) => {
      // unidades y costo de cada origen en el día (barras por origen)
      const k = x.origen || '(vacío)'; o.porOrigen = o.porOrigen || {};
      const g = o.porOrigen[k] || (o.porOrigen[k] = { u: 0, costo: 0, ilpns: 0 }); g.u += x.qty; g.costo += x.costo; g.ilpns++;
    }).sort((a, b) => a.k.localeCompare(b.k)),
    porOrigen: agrupar(filas, (x) => x.origen || '(vacío)'),
    porUsuario: agrupar(conMov, (x) => x.usuario, (o, x) => { o.empresa = x.empresa; }).slice(0, 60),
    porEmpresa: agrupar(conMov, (x) => x.empresa),
    porTurno: agrupar(conMov, (x) => x.turno),
    pallets, asns,
    // paso por DZI: quién asignó la ubicación DZI y quién la pasó a ALM (u otro destino)
    dzi: (() => {
      const D = filas.filter((x) => x.dzi), S = D.filter((x) => x.dziSale), A = S.filter((x) => x.dziSale.aAlm);
      const tot = (l) => ({ ilpns: l.length, u: l.reduce((s, x) => s + x.qty, 0), costo: l.reduce((s, x) => s + x.costo, 0), skus: new Set(l.map((x) => x.sku).filter(Boolean)).size });
      return {
        tot: tot(D), salen: tot(S), aAlm: tot(A), siguen: tot(D.filter((x) => !x.dziSale)),
        asigna: agrupar(D, (x) => x.dzi.usuario || '(sin usuario)', (o, x) => { o.empresa = x.dzi.empresa; }).slice(0, 60),
        pasaAlm: agrupar(A, (x) => x.dziSale.usuario || '(sin usuario)', (o, x) => { o.empresa = x.dziSale.empresa; }).slice(0, 60),
        fuente: agrupar(D, (x) => x.dzi.fuente || '—'),
        destino: agrupar(S, (x) => (x.dziSale.aAlm ? 'ALM' : String(x.dziSale.ubic || '').replace(/-/g, '').slice(0, 3) || '—')),
        empAsigna: agrupar(D, (x) => x.dzi.empresa), empPasa: agrupar(A, (x) => x.dziSale.empresa),
      };
    })(),
  };
}

const cache = { t: 0, id: null, r: null };
async function calcular() {
  const B = await base();
  if (!B) return null;
  const id = `${B.carga.id}|${B.mc?.id || 0}`;   // se recalcula con una foto nueva o una base de merma nueva
  if (cache.r && cache.id === id && Date.now() - cache.t < 5 * 60000) return cache.r;
  const filas = analizar(B);
  const r = { carga: B.carga, cobertura: B.cob, mermaCarga: B.mc, causas: CAUSAS.map(([k, nombre, ayuda]) => ({ k, nombre, ayuda })), filas, ...resumir(filas) };
  Object.assign(cache, { t: Date.now(), id, r });
  return r;
}

// rango de fechas de la base (columnas AÑO/MES/DIA = fecha de FECHA_MOD): desde / hasta 'YYYY-MM-DD', ambos incluidos
const pasaFecha = (x, p) => (!p.desde && !p.hasta) || (!!x.fecha && (!p.desde || x.fecha >= p.desde) && (!p.hasta || x.fecha <= p.hasta));
// merma: 'con', 'sin' o un motivo de la base de merma
const pasaMerma = (x, m) => !m || (m === 'con' ? !!x.merma : m === 'sin' ? !x.merma : x.merma === m);
// zona y origen: uno o varios separados por «|»
const listaDe = (v) => { const l = String(v || '').split('|').map((x) => x.trim()).filter(Boolean); return l.length ? new Set(l) : null; };
const zonasDe = (p) => listaDe(p.zona);
const pasaOrigen = (x, p) => { const o = listaDe(p.origen); return !o || o.has(x.origen || '(vacío)'); };
// empresa (una o varias con «|»): la del usuario que hizo la extracción o la del último movimiento
const pasaEmpresa = (x, p) => { const o = listaDe(p.empresa); return !o || o.has(x.empresa) || (!!x.ext && o.has(x.ext.empresa)); };
// CD de origen de la extracción (uno o varios con «|»): deja solo las extracciones de esos CD
const pasaCdOrigen = (x, p) => { const o = listaDe(p.cdOrigen); return !o || (!!x.ext && o.has(x.ext.cd)); };
// vínculo de la extracción con un pedido (una clave de VINCULOS): deja solo las extracciones con ese vínculo
const pasaPedido = (x, p) => !p.pedido || x.ext?.pedido?.k === p.pedido;
const pasaTodo = (x, p, zonas) => (!p.causa || x.causa === p.causa) && (!zonas || zonas.has(x.zona || '(vacío)')) && pasaMerma(x, p.merma) && pasaFecha(x, p) && pasaOrigen(x, p)
  && pasaCdOrigen(x, p) && pasaEmpresa(x, p) && pasaPedido(x, p);

/** Tracking de lo pendiente: resumen por causa, pallet (PINT), ASN, usuario, empresa y turno. Filtros: causa, zona (varias con «|»), buscar. */
export async function trackingAlmacenar(p = {}) {
  const r = await calcular();
  if (!r) return { cargado: false };
  const b = String(p.buscar || '').trim().toUpperCase();
  const zonas = zonasDe(p);
  const filtra = (x) => pasaTodo(x, p, zonas) && (!b || [x.ilpn, x.pint, x.asn, x.sku, x.usuario].some((v) => String(v || '').toUpperCase().includes(b)));
  const filas = r.filas.filter(filtra);
  const res = p.causa || p.zona || p.origen || p.cdOrigen || p.empresa || p.merma || p.pedido || p.desde || p.hasta || b ? resumir(filas) : r;
  const M = filas.filter((x) => x.merma);
  const tot = { ilpns: filas.length, u: filas.reduce((s, x) => s + x.qty, 0), costo: filas.reduce((s, x) => s + x.costo, 0),
    conMov: filas.filter((x) => x.movs).length, pallets: new Set(filas.map((x) => x.pint).filter(Boolean)).size, asns: new Set(filas.map((x) => x.asn).filter(Boolean)).size,
    conMerma: M.length, uMerma: M.reduce((s, x) => s + x.qty, 0), costoMerma: M.reduce((s, x) => s + x.costo, 0),
    skus: new Set(filas.map((x) => x.sku).filter(Boolean)).size, skusMerma: new Set(M.map((x) => x.sku).filter(Boolean)).size, skusSinMerma: new Set(filas.filter((x) => !x.merma).map((x) => x.sku).filter(Boolean)).size };
  const LIM = 500;
  return {
    cargado: true, carga: r.carga, cobertura: r.cobertura, causas: r.causas, tot, vinculos: VINCULOS.map(([k, nombre, ayuda]) => ({ k, nombre, ayuda })),
    zonas: r.porZona.map((x) => x.k),   // todas las zonas de la foto (opciones del filtro, sin filtrar)
    origenes: r.porOrigen.map((x) => x.k), cdsOrigen: r.ext.porCd.map((x) => x.k),
    empresas: [...new Set([...r.porEmpresa.map((x) => x.k), ...r.ext.porEmpresa.map((x) => x.k)])].filter((k) => k && k !== '—').sort(),
    rangoCreado: (() => { const fs = r.filas.map((x) => x.fecha).filter(Boolean).sort(); return fs.length ? [fs[0], fs[fs.length - 1]] : null; })(),
    mermaCarga: r.mermaCarga, motivosMerma: r.porMotivoMerma.map((x) => x.k),
    porMotivoMerma: res.porMotivoMerma, porZonaMerma: res.porZonaMerma, porZonaConMerma: res.porZonaConMerma,
    porCausa: res.porCausa, porZona: res.porZona, porDia: res.porDia, ext: res.ext, dzi: res.dzi, porOrigen: res.porOrigen, porUsuario: res.porUsuario, porEmpresa: res.porEmpresa, porTurno: res.porTurno,
    pallets: res.pallets.slice(0, 300), nPallets: res.pallets.length, asns: res.asns.slice(0, 300), nAsns: res.asns.length,
    n: filas.length, limite: LIM, filas: filas.sort((a, b) => (b.edad || 0) - (a.edad || 0)).slice(0, LIM),
  };
}

/** Ficha de un LPI, PINT o ASN: sus LPI pendientes y todos los movimientos en Active (los del pallet incluidos) */
export async function fichaTracking(texto) {
  const t = String(texto || '').trim().toUpperCase();
  if (!t) return { vacio: true };
  const r = await calcular();
  const pend = (r?.filas || []).filter((x) => x.ilpn === t || x.pint === t || x.asn === t);
  // contenedores a mirar: el buscado, sus LPI pendientes, sus pallets y los LPI de esos pallets
  const conts = new Set([t, ...pend.map((x) => x.ilpn), ...pend.map((x) => x.pint).filter(Boolean)]);
  const { rows: delPallet } = await q(`SELECT DISTINCT contenedor FROM actividad_alm WHERE pale = ANY($1) AND trx = 'Paletizar_iLPN'`, [[...conts].filter((c) => /^PINT/.test(c))]);
  for (const x of delPallet) conts.add(x.contenedor);
  const { rows: mov } = await q(`SELECT to_char(fecha_act, 'YYYY-MM-DD HH24:MI:SS') AS f, trx, tipo_trx, contenedor, pale, ubic_ant, ubic_obj, usuario, sku, cantidad::float8 AS c
    FROM actividad_alm WHERE contenedor = ANY($1) ORDER BY fecha_act LIMIT 2000`, [[...conts]]);
  const emp = await mapaEmpresas();
  const { rows: merma } = await q(`SELECT to_char(fecha, 'YYYY-MM-DD HH24:MI:SS') AS f, lpn, sku, descripcion, motivo, zona, area, cantidad::float8 AS cantidad, ubicacion, empresa, generador, num_acta
    FROM merma WHERE lpn = ANY($1) OR (sku = $2) ORDER BY fecha DESC LIMIT 200`, [[...conts], /^\d{6,}$/.test(t) ? t : '-']);
  const pendientes = new Set((r?.filas || []).map((x) => x.ilpn));
  const lpis = [...new Set(mov.filter((x) => /^LP|^CDO|^VIN/.test(x.contenedor || '')).map((x) => x.contenedor))]
    .map((l) => ({ lpi: l, pendiente: pendientes.has(l), ult: [...mov].reverse().find((m) => m.contenedor === l) }));
  return {
    buscar: t, pendientes: pend, merma,
    lpis: lpis.map((x) => ({ lpi: x.lpi, pendiente: x.pendiente, ultTrx: x.ult?.trx, ultUbic: x.ult ? x.ult.ubic_obj || x.ult.ubic_ant : null, ultF: x.ult?.f, usuario: x.ult?.usuario })),
    movimientos: mov.map((x) => ({ ...x, empresa: x.usuario ? emp.get(x.usuario.toLowerCase()) || '' : '' })),
  };
}

export async function archivoTracking(p = {}) {
  const r = await calcular();
  if (!r) throw Object.assign(new Error('No hay foto de pendientes cargada.'), { status: 404 });
  const d = await trackingAlmacenar(p);
  const zonas = zonasDe(p);
  const filas = r.filas.filter((x) => pasaTodo(x, p, zonas));
  const det = [['iLPN', 'SKU', 'Descripción', 'Unidades', 'Costo', 'Zona', 'Ubicación (extracción pendientes)', 'Origen', 'ASN', 'CD', 'Depto', 'PINT', 'LPI del pallet', 'Ya almacenados del pallet',
    'Causa', 'Creado', 'Antigüedad (h)', 'Movimientos en Active', 'Último movimiento', 'Ubicación del último movimiento', 'Fecha último movimiento', 'Horas detenido', 'Último usuario', 'Empresa', 'Turno',
    'Merma: motivo', 'Merma: fecha', 'Merma: zona del proceso', 'Merma: área', 'Merma: empresa', 'Merma: generador', 'Merma: N° acta', 'Registros de merma del LPI',
    'Extracción: ubicación de origen', 'Extracción: fuente de la ubicación', 'Extracción: CD', 'Extracción: zona', 'Extracción: piso', 'Extracción: tipo', 'Extracción: usuario', 'Extracción: empresa',
    'Extracción: ¿para un pedido?', 'Pedido', 'Picker del pedido', 'Empresa del picker', 'Ubicación del pick', 'Fecha del pick', 'Picker = quien extrajo',
    'DZI: ubicación asignada', 'DZI: asignó (usuario)', 'DZI: empresa', 'DZI: fecha', 'DZI: movimiento', 'DZI: fuente', 'Salida de DZI: destino', 'Salida de DZI: usuario', 'Salida de DZI: empresa', 'Salida de DZI: fecha', 'Salida de DZI: movimiento'],
    ...filas.map((x) => [x.ilpn, x.sku, x.descripcion, x.qty, x.costo, x.zona, x.ubicacion, x.origen, x.asn, x.cd, x.depto, x.pint, x.lpisPallet || '', x.almacenadosPallet || '',
      x.causaTxt, x.creado, x.edad, x.movs, x.ultTrx, x.ultUbic, x.ultF, x.detenido, x.usuario, x.empresa, x.turno,
      x.merma || '', x.mermaF || '', x.mermaZona || '', x.mermaArea || '', x.mermaEmpresa || '', x.mermaGenerador || '', x.mermaActa || '', x.mermaN || '',
      x.ext?.ubic || '', x.ext?.fuente || '', x.ext?.cd || '', x.ext?.zona || '', x.ext?.piso || '', x.ext?.tipo || '', x.ext?.usuario || '', x.ext?.empresa || '',
      x.ext?.pedido?.txt || '', x.ext?.pedido?.orden || '', x.ext?.pedido?.picker || '', x.ext?.pedido?.empPicker || '', x.ext?.pedido?.ubic || '', x.ext?.pedido?.f || '',
      x.ext?.pedido?.orden ? (x.ext.pedido.mismoUsuario ? 'Sí' : 'No') : '',
      x.dzi?.ubic || '', x.dzi?.usuario || '', x.dzi ? x.dzi.empresa : '', x.dzi?.f || '', x.dzi?.trx || '', x.dzi?.fuente || '',
      x.dziSale?.ubic || (x.dzi ? 'sigue en DZI' : ''), x.dziSale?.usuario || '', x.dziSale ? x.dziSale.empresa : '', x.dziSale?.f || '', x.dziSale?.trx || ''])];
  const R = resumir(filas);
  const linea = (x) => [x.k, x.ilpns, x.u, x.skus, Math.round(x.costo), x.edadProm];
  const ori = [['Origen de las extracciones pendientes (origen EXTRACCIÓN)'], [], ['CD de origen', 'iLPN', 'Unidades', 'SKU', 'Costo', 'Antigüedad promedio (h)'], ...R.ext.porCd.map(linea), [],
    ['CD · zona de origen', 'iLPN', 'Unidades', 'SKU', 'Costo', 'Antigüedad promedio (h)'], ...R.ext.porZona.map(linea), [],
    ['Tipo de extracción', 'iLPN', 'Unidades', 'SKU', 'Costo', 'Antigüedad promedio (h)'], ...R.ext.porTipo.map(linea), [],
    ['Empresa que extrajo', 'iLPN', 'Unidades', 'SKU', 'Costo', 'Antigüedad promedio (h)'], ...R.ext.porEmpresa.map(linea), [],
    ['¿Para cumplir un pedido?', 'iLPN', 'Unidades', 'SKU', 'Costo', 'Antigüedad promedio (h)', 'Cómo se deduce'], ...R.ext.porPedido.map((x) => [...linea(x), x.ayuda])];
  const mer = [['Motivo de merma', 'iLPN pendientes', 'Unidades', 'Costo', 'Antigüedad promedio (h)', 'Zona donde está pendiente', 'Zona del proceso (merma)'],
    ...R.porMotivoMerma.map((x) => [x.k, x.ilpns, x.u, Math.round(x.costo), x.edadProm, Object.entries(x.zonas || {}).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(' · '),
      Object.entries(x.proceso || {}).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(' · ')])];
  const cau = [['Causa', 'Explicación', 'iLPN', 'Unidades', 'Costo', 'Antigüedad promedio (h)', 'Con registro de merma'], ...d.porCausa.map((x) => [x.nombre, x.ayuda, x.ilpns, x.u, Math.round(x.costo), x.edadProm, x.conMerma])];
  const pal = [['PINT', 'Zona', 'LPI del pallet', 'Ya almacenados', 'LPI pendientes', 'Unidades pendientes', 'Causa principal', 'Último movimiento', 'Ubicación', 'Fecha', 'Horas detenido', 'Usuario', 'Empresa'],
    ...resumir(filas).pallets.map((x) => [x.k, x.zona, x.lpis, x.almacenados, x.ilpns, x.u, NOMBRE[x.causa], x.ultTrx, x.ultUbic, x.ultF, x.detenido, x.usuario, x.empresa])];
  const asn = [['ASN', 'Origen', 'LPI pendientes', 'Pallets', 'Unidades', 'Causa principal', 'Creado (más antiguo)', 'Antigüedad promedio (h)'],
    ...resumir(filas).asns.map((x) => [x.k, x.origen, x.ilpns, x.pints, x.u, NOMBRE[x.causa], x.min, x.edadProm])];
  const usu = [['Usuario', 'Empresa', 'iLPN', 'Unidades', 'Antigüedad promedio (h)'], ...resumir(filas).porUsuario.map((x) => [x.k, x.empresa, x.ilpns, x.u, x.edadProm])];
  const dz = [['Asignó la ubicación DZI', 'Empresa', 'iLPN', 'Unidades', 'Costo'], ...R.dzi.asigna.map((x) => [x.k, x.empresa, x.ilpns, x.u, Math.round(x.costo)]), [],
    ['Pasó de DZI a ALM', 'Empresa', 'iLPN', 'Unidades', 'Costo'], ...R.dzi.pasaAlm.map((x) => [x.k, x.empresa, x.ilpns, x.u, Math.round(x.costo)])];
  return {
    buffer: libro([['Causas', cau, [44, 90, 8, 10, 14, 12]], ['Detalle iLPN', det, [14, 12, 34, 8, 12, 8, 18, 12, 16, 8, 22, 13, 8, 8, 40, 18, 10, 8, 22, 18, 18, 9, 14, 12, 8]],
      ['Merma', mer, [26, 10, 10, 14, 12, 50, 50]], ['Origen extracciones', ori, [36, 9, 10, 8, 14, 12]], ['Por PINT', pal, [13, 8, 9, 9, 9, 10, 40, 20, 18, 18, 9, 14, 12]], ['Por ASN', asn, [16, 12, 9, 8, 10, 40, 18, 10]], ['Por usuario', usu, [16, 14, 8, 10, 10]], ['DZI', dz, [24, 16, 8, 10, 14]]]),
    nombre: `Tracking_por_almacenar_${String(r.carga.archivo || '').replace(/\.[^.]+$/, '').replace(/[^\w-]+/g, '_')}.xlsx`,
  };
}
