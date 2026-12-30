// Subir la participación del OSR por depto: parte de la apertura por departamento de Participación por CD (misma venta, mismos
// filtros por defecto: picking TAREA, temporada según la fecha, solo SKU con Logística OSR = Y) y, para cada depto bajo el
// target, toma los SKU aptos sin OSR que esa simulación elige para llegar al target (los de más venta en otros CD primero).
// De cada SKU se sube al OSR su venta diaria x días de cobertura, con tope en el stock disponible fuera de OSR (sobre un
// stock de seguridad opcional), tomado de las ubicaciones con más unidades (sin los CD buffer). Se guarda en compartimentos de
// tote (capacidad por depto: percentil 90 de las unidades por tote del OSR). Si las posiciones libres hasta el target de
// ocupación no alcanzan, entran primero los deptos más lejos del target (o los de más venta) y, dentro, los SKU de más venta.
// Al ingresar un SKU se supone que el OSR pasa a despachar toda su venta (igual que en Participación por CD).
// Mínimo a extraer por SKU (opcional): si lo que se subiría de un SKU es menos que esa cantidad, no se extrae (evita traslados
// chicos) y queda «BAJO EL MÍNIMO», como en Abastecimiento en evento.
import { calcularParticipacion } from './participacionCd.js';
import { diasPeriodo } from './pickingOsr.js';
import { baseSku } from './abastecimientoOsr.js';
import { capacidadTotes, empaque } from './potencialOsr.js';
import { capacidadOsr } from './totesOsr.js';
import { leerParametros } from './parametros.js';
import { up, cmp, fmtFecha } from '../engine/util.js';
import { libro } from './tareas.js';

const LIMITE = 500;
export const PRIORIDAD = { BRECHA: 'Primero los deptos más lejos del target', VENTA: 'Primero los deptos que más venden' };
const num0 = (v, d) => (v === undefined || v === null || v === '' || !(Number(v) >= 0) ? d : Number(v));
const esSi = (v, d) => (v === undefined || v === null || v === '' ? d : v === true || v === 'true' || v === '1');

async function calcular(params = {}) {
  const p = await leerParametros();
  const osr = up(p.cdOsr);
  const soloOsr = esSi(params.soloOsr, true);
  const d = await calcularParticipacion({ tipo: 'TAREA', temporada: 'AUTO', logOsr: 'Y', ...params, soloOsr, modo: 'depto', depto: '' });
  if (d.sinDatos) return { sinDatos: true };
  if (d.cdObj !== osr) return { aplica: false, cdObj: d.cdObj, osr };
  const cob = num0(params.cob, 7) || 7;
  const ssDias = num0(params.ssDias, 0);
  const minSku = Math.floor(num0(params.minSku, 0));
  const prioridad = params.prioridad in PRIORIDAD ? params.prioridad : 'BRECHA';
  const modoTote = ['AUTO', 'HALF', 'QUARTER', 'ENTERO'].includes(params.tote) ? params.tote : 'AUTO';
  let ocupMax = Number(params.ocupMax);
  if (!(ocupMax > 0)) ocupMax = 0.85;
  if (ocupMax > 1) ocupMax /= 100;
  const depSel = new Set(String(params.deptos || '').split('|').map((x) => x.trim()).filter(Boolean));
  const buffer = new Set(String(p.cdsBuffer || '').split('|').map(up).filter(Boolean));

  const [dias, base, cap] = await Promise.all([diasPeriodo(d, params), baseSku(), capacidadOsr({ target: ocupMax }).catch(() => ({ cargada: false }))]);
  const caps = await capacidadTotes(base.carga, osr, base.skus);
  const espacio = cap.cargada
    ? { cargada: true, positions: cap.tot.positions, occupied: cap.tot.occupied, ocup: cap.tot.ocup, libre: cap.tot.libre, hastaMeta: Math.max(0, cap.tot.hastaTarget), ocupMax }
    : { cargada: false, ocupMax };
  // sinTope: sin límite de espacio (lo usa el plan de abastecimiento en evento, que descuenta el espacio de todas las fuentes juntas)
  const tope = espacio.cargada && !params.sinTope ? espacio.hastaMeta : Infinity;

  // deptos bajo el target (con brecha) y, si se eligieron, solo esos
  const bajos = d.deptos.filter((x) => x.brecha > 0.5 && (!depSel.size || depSel.has(x.key) || depSel.has(x.nom)));
  const ordenDep = prioridad === 'VENTA'
    ? (a, b) => b.u - a.u || cmp(a.nom, b.nom)
    : (a, b) => (d.target - a.pct) - (d.target - b.pct) < 0 ? 1 : (d.target - a.pct) - (d.target - b.pct) > 0 ? -1 : b.u - a.u;
  bajos.sort(ordenDep);

  const filas = [];
  let usados = 0, nro = 0;
  // Criterio del resumen de Participación por CD: la venta que sale de otros CD viene de (1) SKU aptos que no están en OSR
  // (se ingresan) y (2) SKU que ya están en OSR pero no tienen stock para toda su venta (se refuerzan). Los de (2) se suben
  // solo hasta cubrir los días de cobertura y no ocupan posiciones nuevas: van a la ubicación que el SKU ya tiene en OSR.
  const refuerzo = esSi(params.refuerzo, false);
  for (const dep of bajos) {
    const lista = [...dep.sel.map((x) => ({ x, tipo: 'NUEVO' })), ...(refuerzo ? (dep.enOsr || []).map((x) => ({ x, tipo: 'REFUERZO' })) : [])]
      .sort((a, c) => c.x.otros - a.x.otros || cmp(a.x.sku, c.x.sku));
    for (const { x, tipo } of lista) {
      const b = x.b;
      const ventaDia = x.u / dias;
      const stockOsr = b?.osr || 0;
      const objetivo = Math.max(1, Math.ceil(ventaDia * cob));
      const necesita = tipo === 'REFUERZO' ? Math.max(0, objetivo - stockOsr) : objetivo;
      const origen = (b?.origen || []).filter((o) => !buffer.has(up(o.cd)) && o.qty > 0);
      const fuera = origen.reduce((s, o) => s + o.qty, 0);
      const ss = Math.ceil(ventaDia * ssDias);
      const disponible = Math.max(0, fuera - ss);
      const subir = Math.min(necesita, disponible);
      const capT = Math.max(1, caps.porDepto.get(b?.depto) || caps.global);
      const e = subir > 0 && tipo === 'NUEVO' ? empaque(subir, capT, modoTote) : { comps: { ENTERO: 0, HALF: 0, QUARTER: 0 }, totes: 0, almac: tipo === 'REFUERZO' && subir > 0 ? 'Ubicación existente' : '' };
      let estado;
      if (tipo === 'REFUERZO' && necesita <= 0) estado = 'YA CUBIERTO';
      else if (!(subir > 0)) estado = fuera > 0 ? 'SIN STOCK SOBRE EL SS' : 'SIN STOCK FUERA';
      else if (minSku > 0 && subir < minSku) estado = 'BAJO EL MÍNIMO';
      else if (usados + e.totes > tope + 1e-9) estado = 'SIN ESPACIO';
      else { estado = subir < necesita ? (tipo === 'REFUERZO' ? 'REFORZAR (PARCIAL)' : 'SUBIR (PARCIAL)') : (tipo === 'REFUERZO' ? 'REFORZAR' : 'SUBIR'); usados += e.totes; }
      const sube = estado.startsWith('SUBIR') || estado.startsWith('REFORZAR');
      // venta que pasa a salir de OSR: el SKU nuevo despacha toda su venta; el reforzado, la parte que cubre el stock que se sube
      const gana = !sube ? 0 : tipo === 'REFUERZO' ? x.otros * Math.min(1, subir / Math.max(1, necesita)) : x.otros;
      const toma = [];
      if (sube) {
        let resta = subir;
        for (const o of [...origen].sort((a, c) => c.qty - a.qty || cmp(a.ubic, c.ubic))) {
          if (resta <= 0) break;
          const t = Math.min(o.qty, resta);
          toma.push({ cd: up(o.cd), ubic: o.ubic, stock: o.qty, qty: t });
          resta -= t;
        }
      }
      filas.push({ prioridad: ++nro, depto: dep.key, deptoNom: dep.nom, sku: x.sku, desc: x.desc, matriz: b?.matriz || '', cdPrincipal: x.cdPrincipal,
        tipo, stockOsr, log: b?.log || '', gana, u: x.u, otros: x.otros, ventaDia, necesita, fuera, ss, subir: sube ? subir : 0, cob: sube && ventaDia > 0 ? subir / ventaDia : null,
        subirNec: subir, cap: capT, almac: sube ? e.almac : '', totes: sube ? e.totes : 0, totesNec: e.totes, comps: e.comps, estado, acumTotes: usados, toma });
    }
  }

  const deptos = bajos.map((dep) => {
    const l = filas.filter((f) => f.depto === dep.key), s = l.filter((f) => f.subir > 0);
    const sum = (a, k) => a.reduce((t, f) => t + f[k], 0);
    const gana = sum(s, 'gana');
    const pctCon = dep.u ? (dep.obj + gana) / dep.u : 0;
    const estado = pctCon >= d.target - 1e-9 ? 'LLEGA AL TARGET'
      : l.some((f) => f.estado === 'SIN ESPACIO') ? 'PARCIAL · SIN ESPACIO'
        : l.some((f) => f.estado === 'BAJO EL MÍNIMO') ? 'PARCIAL · BAJO EL MÍNIMO'
        : !dep.alcanza ? 'NO ALCANZA CON APTOS'
          : l.some((f) => f.estado.startsWith('SIN STOCK')) ? 'PARCIAL · SIN STOCK' : 'PARCIAL';
    return { key: dep.key, cod: dep.cod, nom: dep.nom, enLista: dep.enLista, u: dep.u, pct: dep.pct, brecha: dep.brecha, pctMax: dep.pctRes,
      skus: l.length, skusSube: s.length, gana, pctCon, unidades: sum(s, 'subir'), totes: sum(s, 'totes'), sinEspacio: l.filter((f) => f.estado === 'SIN ESPACIO').length,
      sinStock: l.filter((f) => f.estado.startsWith('SIN STOCK')).length, bajoMin: l.filter((f) => f.estado === 'BAJO EL MÍNIMO').length, estado };
  });

  const sube = filas.filter((f) => f.subir > 0);
  const sumF = (a, k) => a.reduce((t, f) => t + f[k], 0);
  const porCdM = new Map();
  for (const f of sube) for (const o of f.toma) {
    const c = porCdM.get(o.cd) || { cd: o.cd, skus: new Set(), unidades: 0, ubic: 0 };
    c.skus.add(f.sku); c.unidades += o.qty; c.ubic++; porCdM.set(o.cd, c);
  }
  const porCd = [...porCdM.values()].map((c) => ({ ...c, skus: c.skus.size })).sort((a, b) => b.unidades - a.unidades);
  const picking = sube.flatMap((f) => f.toma.map((o) => ({ cd: o.cd, ubic: o.ubic, sku: f.sku, desc: f.desc, depto: f.deptoNom, unidades: o.qty, stock: o.stock, saldo: o.stock - o.qty, prioridad: f.prioridad })))
    .sort((a, b) => cmp(a.cd, b.cd) || cmp(a.ubic, b.ubic) || a.prioridad - b.prioridad).map((l, i) => ({ nro: i + 1, ...l }));
  const gana = sumF(sube, 'gana');
  const tot = {
    deptosBajo: bajos.length, deptosLlegan: deptos.filter((x) => x.estado === 'LLEGA AL TARGET').length,
    skus: filas.length, skusSube: sube.length, unidades: sumF(sube, 'subir'), totes: Math.ceil(sumF(sube, 'totes')), totesNec: Math.ceil(sumF(filas.filter((f) => f.totesNec), 'totesNec')),
    sinEspacio: filas.filter((f) => f.estado === 'SIN ESPACIO').length, sinStock: filas.filter((f) => f.estado.startsWith('SIN STOCK')).length,
    bajoMin: filas.filter((f) => f.estado === 'BAJO EL MÍNIMO').length, uBajoMin: sumF(filas.filter((f) => f.estado === 'BAJO EL MÍNIMO'), 'subirNec'),
    nuevos: sube.filter((f) => f.tipo === 'NUEVO').length, refuerzos: sube.filter((f) => f.tipo === 'REFUERZO').length, uNuevos: sumF(sube.filter((f) => f.tipo === 'NUEVO'), 'subir'), uRefuerzos: sumF(sube.filter((f) => f.tipo === 'REFUERZO'), 'subir'),
    cubiertos: filas.filter((f) => f.estado === 'YA CUBIERTO').length, ubicaciones: picking.length, pctHoy: d.sim.pct, pctCon: d.sim.u ? (d.sim.obj + gana) / d.sim.u : 0, gana, ventaDiaGana: gana / dias,
  };
  return {
    aplica: true, osr, cdObj: d.cdObj, target: d.target, dias, info: d.info, baseCarga: d.baseCarga, temporada: d.temporada,
    conf: { refuerzo, cob, ssDias, minSku, prioridad, tote: modoTote, ocupMax, soloOsr, deptosSel: [...depSel], capGlobal: caps.global },
    opcDeptos: d.deptos.filter((x) => x.brecha > 0.5).map((x) => ({ depto: x.key, nom: x.nom, osr: x.enLista, pct: x.pct })).sort((a, b) => cmp(a.nom, b.nom)),
    espacio, tot, deptos, porCd, filas, picking,
  };
}

export async function subirParticipacion(params = {}) {
  const r = await calcular(params);
  if (!r.aplica) return r;
  const { filas, picking, ...x } = r;
  const dep = String(params.depto || '');
  const est = String(params.estado || '');
  const tip = String(params.subida || '');
  const sel = filas.filter((f) => (!dep || f.depto === dep || f.deptoNom === dep) && (!est || f.estado === est) && (!tip || f.tipo === tip));
  return { ...x, nFilas: sel.length, filas: sel.slice(0, LIMITE).map(({ toma, comps, ...f }) => ({ ...f, ubic: toma.length })), nPicking: picking.length, picking: picking.slice(0, LIMITE) };
}

export async function archivoSubirParticipacion(params = {}) {
  const r = await calcular(params);
  if (r.sinDatos) throw Object.assign(new Error('Carga primero el archivo de venta por CD (Participación por CD).'), { status: 400 });
  if (!r.aplica) throw Object.assign(new Error(`El CD objetivo de Participación (${r.cdObj}) no es el OSR (${r.osr}).`), { status: 400 });
  // mismos filtros de la tabla de la pantalla (depto, estado y tipo de subida): se aplican a la lista de SKU y a su picking
  const dep = String(params.depto || ''), est = String(params.estado || ''), tip = String(params.subida || '');
  const F = dep || est || tip ? r.filas.filter((f) => (!dep || f.depto === dep || f.deptoNom === dep) && (!est || f.estado === est) && (!tip || f.tipo === tip)) : r.filas;
  const enF = new Set(F.map((f) => f.sku));
  const P = F === r.filas ? r.picking : r.picking.filter((l) => enF.has(l.sku));
  const R = (v, n = 4) => Math.round(v * 10 ** n) / 10 ** n;
  const e = r.espacio, t = r.tot, c = r.conf;
  const resumen = [
    [`SUBIR LA PARTICIPACIÓN DEL ${r.osr} POR DEPTO · venta del ${fmtFecha(params.desde || r.info.desde)} al ${fmtFecha(params.hasta || r.info.hasta)} (${r.dias} días)`],
    [`Target ${R(r.target * 100, 1)}% · cobertura ${c.cob} días · stock de seguridad fuera ${c.ssDias} días · ${c.minSku > 0 ? `mínimo a extraer ${c.minSku} u. por SKU` : 'sin mínimo a extraer'} · ${PRIORIDAD[c.prioridad]} · ${c.soloOsr ? 'solo deptos OSR' : 'todos los deptos'}${c.deptosSel.length ? ` · deptos: ${c.deptosSel.join(', ')}` : ''}`],
    [],
    ['Deptos bajo el target', t.deptosBajo], ['Deptos que llegan al target', t.deptosLlegan],
    ['SKU a ingresar (aptos sin OSR)', t.nuevos], ['SKU a reforzar (ya en OSR)', t.refuerzos], ['SKU que se suben', t.skusSube], ['Unidades a subir', t.unidades], ['Totes', t.totes], ['Ubicaciones de origen', t.ubicaciones],
    ['SKU sin espacio', t.sinEspacio], ['SKU sin stock fuera', t.sinStock], ['SKU bajo el mínimo a extraer', t.bajoMin], ['Unidades de los SKU bajo el mínimo (no se suben)', t.uBajoMin],
    [`% ${r.osr} hoy (deptos del alcance)`, R(t.pctHoy)], [`% ${r.osr} con el ingreso`, R(t.pctCon)],
    ...(e.cargada ? [[`Posiciones libres en ${r.osr}`, e.libre], [`Hasta el target de ocupación (${R(e.ocupMax * 100, 0)}%)`, e.hastaMeta], ['Ocupación hoy', R(e.ocup)]] : [['Capacidad del OSR', 'sin cargar: no se limita por espacio']]),
  ];
  const deps = [['Cod.', 'Depto', 'Lista OSR', 'Unidades vendidas', `% ${r.osr} hoy`, 'Unid. faltan p/ target', 'SKU a ingresar', 'SKU que se suben', 'Unidades a subir', 'Totes', `% ${r.osr} con ingreso`, '% máximo aptos', 'SKU sin espacio', 'SKU sin stock', 'SKU bajo el mínimo', 'Estado'],
    ...r.deptos.map((x) => [x.cod, x.nom, x.enLista ? 'SI' : 'NO', x.u, R(x.pct), Math.round(x.brecha), x.skus, x.skusSube, x.unidades, R(x.totes, 2), R(x.pctCon), R(x.pctMax), x.sinEspacio, x.sinStock, x.bajoMin, x.estado])];
  const skus = [['Prioridad', 'Tipo', 'Depto', 'SKU', 'Descripción', 'Clase', 'Logística OSR', 'Unid. vendidas', 'Unid. otros CD', 'CD principal', 'Venta/día', 'Stock en OSR', 'Necesita (cobertura)', 'Stock fuera', 'Stock seguridad', 'A subir', 'Cobertura (días)', 'Capacidad tote', 'Almacenamiento', 'Totes', 'Estado'],
    ...F.map((f) => [f.prioridad, f.tipo === 'REFUERZO' ? 'Reforzar (ya en OSR)' : 'Ingresar (nuevo en OSR)', f.deptoNom, f.sku, f.desc, f.matriz, f.log, f.u, f.otros, f.cdPrincipal, R(f.ventaDia, 2), f.stockOsr, f.necesita, f.fuera, f.ss, f.subir, f.cob === null ? '' : R(f.cob, 1), f.cap, f.almac, R(f.totes, 2), f.estado])];
  const pick = [['Nro', 'CD origen', 'Ubicación', 'SKU', 'Descripción', 'Depto', 'Unid. a mover', 'Stock en la ubicación', 'Saldo', 'Prioridad SKU'],
    ...P.map((l) => [l.nro, l.cd, l.ubic, l.sku, l.desc, l.depto, l.unidades, l.stock, l.saldo, l.prioridad])];
  const porCd = [['CD origen', 'SKU', 'Unidades', 'Ubicaciones'], ...r.porCd.map((x) => [x.cd, x.skus, x.unidades, x.ubic])];
  return {
    buffer: libro([['Resumen', resumen, [44, 16]], ['Deptos', deps, [7, 30, 9, 12]], ['SKU', skus, [9, 26, 12, 36]], ['Lista de traslado', pick, [6, 12, 18, 12, 36, 24]], ['Por CD origen', porCd, [14, 10, 12, 12]]]),
    nombre: `subir_participacion_${r.osr}_${new Date().toISOString().slice(0, 10)}.xlsx`,
  };
}

// para el plan de abastecimiento en evento (planEvento.js)
export { calcular as calcularSubirParticipacion };
