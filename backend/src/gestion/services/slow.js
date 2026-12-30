import XLSX from 'xlsx';
import { q, tx } from '../db.js';
import { leerParametros } from './parametros.js';
import { filasDeCarga, ultimaCargaInicio } from './stock.js';
import { detalleSlowMoving, simular, opcionesFiltros, nomTramo } from '../engine/slowMoving.js';
import { buscarCol } from '../engine/base.js';
import { up, num, cmp, hoyIso } from '../engine/util.js';
import { skuKey } from './participacionCd.js';
import { libro } from './tareas.js';

const cache = new Map();

async function detalle() {
  const carga = await ultimaCargaInicio();
  if (!carga) throw Object.assign(new Error('Carga primero una Base de stock.'), { status: 400 });
  const p = await leerParametros();
  const key = carga.id + '|' + p.tramos;
  if (!cache.has(key)) {
    cache.clear();
    cache.set(key, { carga, ...detalleSlowMoving(await filasDeCarga(carga.id), { corte: carga.fecha, tramos: p.tramosArr }) });
  }
  return { ...cache.get(key), p };
}

/** Base de stock vigente por SKU y CD (con sus ubicaciones): la usa también Sloting → Sim_Traspaso. */
export const baseVigente = detalle;

export async function opciones() {
  const d = await detalle();
  return { carga: d.carga, ...opcionesFiltros(d.detalle), tramos: d.p.tramosArr, hayVentas: d.hayVentas, hayCosto: d.hayCosto, destino: d.p.smDestino };
}

export async function simularSlow(filtros, limite = 500) {
  const d = await detalle();
  const r = simular(d.detalle, filtros);
  const { rows: cola } = await q("SELECT cd, count(*)::int AS n FROM sm_cola WHERE estado = 'EN COLA' AND tipo = 'SM' GROUP BY cd ORDER BY cd");
  return { carga: d.carga, total: r.total, porCD: r.porCD, filas: r.seleccion.length, detalle: r.seleccion.slice(0, limite).map(({ filas, ...x }) => x), cola };
}

/** Excel del simulador con los filtros aplicados: todos los SKU (no solo los que muestra la vista) y sus ubicaciones. */
export async function archivoSlow(filtros = {}) {
  const d = await detalle();
  const r = simular(d.detalle, filtros);
  const fecha = d.carga.fecha instanceof Date ? d.carga.fecha.toISOString().slice(0, 10) : String(d.carga.fecha).slice(0, 10);
  const sku = [['Mes almac.', 'CD', 'SKU', 'Descripción', 'Depto', 'Temporada', 'Unidades', 'Ventas', 'Días último almac.', 'Valor', 'Tramo', 'Ubicaciones', 'Libera', 'Lista de ubicaciones'],
    ...r.seleccion.map((x) => [x.mes, x.cd, x.sku, x.desc, x.depto, x.temporada, x.uni, x.ventas, x.dias ?? '', Math.round(x.valor), x.tramoNom, x.nUb, x.libera, x.ubic.join(', ')])];
  const ubic = [['CD', 'SKU', 'Descripción', 'Depto', 'Temporada', 'Mes almac.', 'Piso', 'Zona pasillo', 'Ubicación', 'Unidades', 'Tramo'],
    ...r.seleccion.flatMap((x) => x.filas.map((f) => [x.cd, x.sku, x.desc, x.depto, x.temporada, x.mes, f.piso || '', f.zp || '', f.ubic || '', f.qty, x.tramoNom]))];
  const cd = [['CD', 'SKU', 'Unidades', 'Valor', 'Ubicaciones', 'Libera'], ...r.porCD.map((c) => [c.cd, c.skus, c.unidades, Math.round(c.valor), c.ubicaciones, c.libera])];
  return {
    buffer: libro([['Por SKU', sku, [10, 10, 14, 36, 26, 18, 10, 9, 10, 12, 20, 11, 8, 40]], ['Por ubicación', ubic, [10, 14, 36, 26, 18, 10, 8, 12, 18, 10, 20]], ['Por CD', cd, [12, 9, 11, 14, 12, 9]]]),
    nombre: 'SlowMoving_' + fecha + '.xlsx',
  };
}

/** Deja en cola una tarea por ubicación de cada SKU seleccionado; entran a la próxima asignación diaria. */
export async function generarColaSlow(filtros, destino) {
  const d = await detalle();
  const r = simular(d.detalle, filtros);
  const dst = (destino || d.p.smDestino || 'ZONA SLOW MOVING').trim();
  let n = 0;
  await tx(async (c) => {
    for (const x of r.seleccion) {
      for (const f of x.filas) {
        const ya = await c.query("SELECT 1 FROM sm_cola WHERE cd=$1 AND sku=$2 AND ubicacion=$3 AND estado='EN COLA'", [x.cd, x.sku, f.ubic]);
        if (ya.rowCount) continue;
        await c.query('INSERT INTO sm_cola (cd, sku, descripcion, depto, temporada, mes, piso, zona, ubicacion, unidades, destino) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
          [x.cd, x.sku, x.desc, x.depto, x.temporada, x.mes, f.piso, f.zp, f.ubic, f.qty, dst]);
        n++;
      }
    }
  });
  return { tareas: n, skus: r.seleccion.length };
}

export async function colaSlow() {
  const { rows } = await q("SELECT * FROM sm_cola WHERE estado = 'EN COLA' AND tipo = 'SM' ORDER BY cd, id");
  return rows;
}
export async function vaciarColaSlow(cd, tipo = 'SM') {
  const r = await q("DELETE FROM sm_cola WHERE estado = 'EN COLA' AND tipo = $1" + (cd ? ' AND cd = $2' : ''), cd ? [tipo, cd] : [tipo]);
  return { eliminadas: r.rowCount };
}

// ---------------------------------------------------------------------------------------------
// Validación de un listado slow moving (SKU | QTY): stock del SKU en la Base vigente, por CD y por ubicación,
// y diferencia contra el QTY del listado. El listado cargado se guarda en parametros (JSON).
// ---------------------------------------------------------------------------------------------
const CLAVE_VAL = 'slowValidar';
export const ESTADOS_VAL = { CUADRA: 'Cuadra', MAYOR: 'Sistema mayor', MENOR: 'Sistema menor', SIN: 'Sin stock en la Base' };
const errVal = (m) => Object.assign(new Error(m), { status: 400 });

export async function cargarListadoSlow(buffer, archivo) {
  const wb = XLSX.read(buffer, { type: 'buffer', dense: true });
  const m = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: '' });
  let f = -1, cS = 0, cQ = 1;
  for (let i = 0; i < Math.min(10, m.length); i++) {
    const s = buscarCol(m[i], 'SKU|COD SKU|CODIGO SKU|CODIGO|PRODUCTO'), qn = buscarCol(m[i], 'QTY|CANTIDAD|UNIDADES|STOCK|UNID');
    if (s >= 0 && qn >= 0) { f = i; cS = s; cQ = qn; break; }
  }
  // sin encabezado reconocible: columna A = SKU, columna B = QTY
  const filas = new Map();
  for (const r of m.slice(f + 1)) {
    const sku = skuKey(r[cS]);
    if (!sku || (f < 0 && !/\d/.test(sku))) continue;
    filas.set(sku, (filas.get(sku) || 0) + num(r[cQ]));
  }
  if (!filas.size) throw errVal('El listado no trae SKU: debe tener las columnas SKU y QTY.');
  const valor = { archivo, cargado: hoyIso(), filas: [...filas].map(([sku, qty]) => ({ sku, qty })) };
  await q('INSERT INTO parametros (clave, valor) VALUES ($1,$2) ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor', [CLAVE_VAL, JSON.stringify(valor)]);
  return { archivo, skus: filas.size, unidades: [...filas.values()].reduce((s, x) => s + x, 0) };
}

export async function borrarListadoSlow() {
  await q('DELETE FROM parametros WHERE clave = $1', [CLAVE_VAL]);
  return { ok: true };
}

async function calcularListado() {
  const { rows } = await q('SELECT valor FROM parametros WHERE clave = $1', [CLAVE_VAL]);
  if (!rows.length) return null;
  const lst = typeof rows[0].valor === 'string' ? JSON.parse(rows[0].valor) : rows[0].valor;
  const d = await detalle();
  const porSku = new Map();
  for (const x of d.detalle) {
    const k = skuKey(x.sku);
    if (!porSku.has(k)) porSku.set(k, []);
    porSku.get(k).push(x);
  }
  const cds = [...new Set(d.detalle.map((x) => x.cd))].sort(cmp);
  const lista = lst.filas.map(({ sku, qty }) => {
    const enCd = porSku.get(sku) || [];
    const stock = enCd.reduce((s, x) => s + x.uni, 0);
    const mayor = [...enCd].sort((a, b) => b.uni - a.uni)[0];
    const dias = enCd.reduce((m, x) => (x.dias !== null && (m === null || x.dias < m) ? x.dias : m), null);
    return {
      sku, qty, desc: mayor?.desc || '', depto: mayor?.depto || '', temporada: mayor?.temporada || '', stock, dif: stock - qty,
      unidades: Object.fromEntries(enCd.map((x) => [x.cd, x.uni])), nUb: enCd.reduce((s, x) => s + x.nUb, 0), nCds: enCd.length,
      ventas: enCd.reduce((mx, x) => Math.max(mx, x.ventas || 0), 0), dias, tramo: mayor?.tramoNom || '', valor: enCd.reduce((s, x) => s + x.valor, 0),
      estado: !stock ? ESTADOS_VAL.SIN : stock === qty ? ESTADOS_VAL.CUADRA : stock > qty ? ESTADOS_VAL.MAYOR : ESTADOS_VAL.MENOR,
      ubicaciones: enCd.flatMap((x) => x.filas.map((u) => ({ cd: x.cd, piso: u.piso, zp: u.zp, ubic: u.ubic, qty: u.qty, tramo: x.tramoNom, dias: x.dias }))),
    };
  });
  const porCd = cds.map((cd) => {
    const l = lista.filter((x) => x.unidades[cd]);
    return { cd, skus: l.length, unidades: l.reduce((s, x) => s + x.unidades[cd], 0), ubicaciones: l.reduce((s, x) => s + x.ubicaciones.filter((u) => u.cd === cd).length, 0) };
  }).filter((c) => c.skus);
  const porEstado = Object.values(ESTADOS_VAL).map((estado) => {
    const l = lista.filter((x) => x.estado === estado);
    return { estado, skus: l.length, qty: l.reduce((s, x) => s + x.qty, 0), stock: l.reduce((s, x) => s + x.stock, 0) };
  });
  const sum = (k) => lista.reduce((s, x) => s + x[k], 0);
  return { carga: d.carga, archivo: lst.archivo, cargado: lst.cargado, cds: porCd.map((c) => c.cd), lista, porCd, porEstado,
    tot: { skus: lista.length, qty: sum('qty'), stock: sum('stock'), conStock: lista.filter((x) => x.stock > 0).length, ubic: sum('nUb'), valor: sum('valor') } };
}

/** Resultado para la vista: totales, por CD, por estado y los primeros 500 SKU (filtro por estado, CD o texto). */
export async function validarListadoSlow({ estado = '', cd = '', buscar = '' } = {}) {
  const r = await calcularListado();
  if (!r) return { sinListado: true };
  const b = up(buscar);
  const sel = r.lista.filter((x) => (!estado || x.estado === estado) && (!cd || x.unidades[cd]) && (!b || x.sku.includes(b) || up(x.desc).includes(b)));
  sel.sort((a, z) => Math.abs(z.dif) - Math.abs(a.dif) || cmp(a.sku, z.sku));
  const { lista, ...resto } = r;
  return { ...resto, filtrados: sel.length, detalle: sel.slice(0, 500).map((x) => ({ ...x, ubicaciones: x.ubicaciones.slice(0, 30) })) };
}

/** Excel: resumen, por SKU (stock por CD y diferencia) y por ubicación. */
export async function archivoListadoSlow({ estado = '', cd = '', buscar = '' } = {}) {
  const r = await calcularListado();
  if (!r) throw errVal('Carga primero el listado de SKU a validar.');
  // mismos filtros de la tabla de la pantalla (estado, CD y búsqueda) en las hojas por SKU y por ubicación
  const b = up(buscar);
  if (estado || cd || b) r.lista = r.lista.filter((x) => (!estado || x.estado === estado) && (!cd || x.unidades[cd]) && (!b || x.sku.includes(b) || up(x.desc).includes(b)));
  const fecha = r.carga.fecha instanceof Date ? r.carga.fecha.toISOString().slice(0, 10) : String(r.carga.fecha).slice(0, 10);
  const resumen = [
    ['Validación de listado slow moving'], ['Listado', r.archivo], ['Base de stock', fecha], [],
    ['SKU del listado', r.tot.skus], ['SKU con stock en la Base', r.tot.conStock], ['Unidades del listado (QTY)', r.tot.qty], ['Stock en la Base', r.tot.stock],
    ['Diferencia (Base − listado)', r.tot.stock - r.tot.qty], ['Ubicaciones', r.tot.ubic], [],
    ['Estado', 'SKU', 'QTY listado', 'Stock Base'], ...r.porEstado.map((e) => [e.estado, e.skus, e.qty, e.stock]), [],
    ['CD', 'SKU', 'Unidades', 'Ubicaciones'], ...r.porCd.map((c) => [c.cd, c.skus, c.unidades, c.ubicaciones]),
  ];
  const porSku = [['SKU', 'Descripción', 'Depto', 'Temporada', 'QTY listado', ...r.cds.map((cd) => 'Stock ' + cd), 'Stock Base', 'Diferencia', 'Estado', 'N° CD', 'Ubicaciones',
    'Ventas', 'Días último almac.', 'Tramo', 'Valor'],
  ...r.lista.map((x) => [x.sku, x.desc, x.depto, x.temporada, x.qty, ...r.cds.map((cd) => x.unidades[cd] || 0), x.stock, x.dif, x.estado, x.nCds, x.nUb, x.ventas, x.dias ?? '', x.tramo, Math.round(x.valor)])];
  const ubic = [['SKU', 'Descripción', 'QTY listado', 'CD', 'Piso', 'Zona pasillo', 'Ubicación', 'Unidades', 'Tramo', 'Días último almac.'],
    ...r.lista.flatMap((x) => (x.ubicaciones.length ? x.ubicaciones : [{ cd: 'SIN STOCK' }]).map((u) => [x.sku, x.desc, x.qty, u.cd, u.piso || '', u.zp || '', u.ubic || '', u.qty || 0, u.tramo || '', u.dias ?? '']))];
  return {
    buffer: libro([['Resumen', resumen, [30, 16, 12, 12]], ['Por SKU', porSku, [14, 36, 22, 14, 10, ...r.cds.map(() => 11), 11, 11, 18, 7, 10, 9, 10, 22, 12]],
      ['Por ubicación', ubic, [14, 36, 10, 10, 8, 12, 18, 10, 22, 10]]]),
    nombre: 'Validacion_SlowMoving_' + fecha + '.xlsx',
  };
}

// ---------------------------------------------------------------------------------------------
// Dashboard gerencial del slow moving: los mismos filtros del simulador sobre la Base vigente, abierto por CD, tramo,
// depto, temporada y mes de último almacenamiento, con los SKU de mayor valor. La evolución usa un resumen de cada Base.
// ---------------------------------------------------------------------------------------------
// Antigüedad (días desde el último almacenamiento de cada ubicación) y cobertura (días de stock al ritmo de venta actual)
const EDADES = [[30, '0-30 d'], [60, '31-60 d'], [90, '61-90 d'], [180, '91-180 d'], [365, '181-365 d'], [Infinity, '> 1 año']];
const COBERTURAS = [[30, 'Hasta 30 d'], [90, '31-90 d'], [180, '91-180 d'], [365, '181-365 d'], [Infinity, 'Más de 1 año']];
const DIAS_VENTA = 60;   // la VENTAS de la Base es la venta de 2 meses
const tramoDe = (d, lista) => (d === null || d === undefined ? lista.length : lista.findIndex(([m]) => d <= m));
const cuenta = () => ({ skus: 0, uni: 0, valor: 0, pos: 0, libera: 0, vd: 0, vdV: 0, ud: 0, udU: 0, pd: 0, pdN: 0 });
/** Suma un SKU-CD: unidades, valor, posiciones y su antigüedad ponderada (por valor, por unidades y por posición). */
function sumar(a, x) {
  a.skus++; a.uni += x.uni; a.valor += x.valor; a.pos += x.nUb; a.libera += x.libera;
  const cu = x.uni > 0 ? x.valor / x.uni : 0;
  for (const f of x.filas) {
    if (f.dias === null) continue;
    a.vd += f.qty * cu * f.dias; a.vdV += f.qty * cu; a.ud += f.qty * f.dias; a.udU += f.qty; a.pd += f.dias; a.pdN++;
  }
  return a;
}
/** Totales con antigüedad promedio (días), capital-mes (valor × meses) y posiciones-mes. */
const cerrar = (a) => ({ skus: a.skus, uni: a.uni, valor: a.valor, pos: a.pos, libera: a.libera,
  edadValor: a.vdV > 0 ? a.vd / a.vdV : null, edadUni: a.udU > 0 ? a.ud / a.udU : null, edadPos: a.pdN > 0 ? a.pd / a.pdN : null,
  capitalMes: a.vd / 30, posMes: a.pd / 30 });

/**
 * Dashboard gerencial del slow moving: tiempo de ocupación (antigüedad de cada ubicación desde su último almacenamiento)
 * e inmovilización (capital-mes y cobertura). "Selección" = los filtros del simulador; "ámbito" = los mismos filtros sin
 * ventas, tramo ni unidades (todo el stock de esos CD, deptos, temporadas y meses), para comparar.
 */
export async function dashboardSlow(f = {}) {
  const d = await detalle();
  const sel = simular(d.detalle, f).seleccion;
  const amb = simular(d.detalle, { ...f, ventas: '*', tramos: [], unidades: null }).seleccion;
  const enSel = new Set(sel);
  // cobertura del SKU: su stock en todos los CD / venta diaria (la VENTAS de la Base es del SKU)
  const porSku = new Map();
  for (const x of d.detalle) { const s = porSku.get(x.sku) || { uni: 0, ventas: 0 }; s.uni += x.uni; s.ventas = Math.max(s.ventas, x.ventas || 0); porSku.set(x.sku, s); }
  const cobDe = (x) => { const s = porSku.get(x.sku); return s && s.ventas > 0 ? s.uni / (s.ventas / DIAS_VENTA) : null; };

  // antigüedad por ubicación (cada fila SKU-ubicación en su tramo), separando lo que rota de lo inmovilizado (sin venta)
  const edades = [...EDADES.map(([, n]) => n), 'Sin fecha'].map((nombre) => ({ nombre, rota: { uni: 0, valor: 0, pos: 0 }, inmov: { uni: 0, valor: 0, pos: 0 }, sel: { uni: 0, valor: 0, pos: 0 } }));
  // matriz antigüedad × cobertura (valor, unidades y posiciones)
  const cobCols = [...COBERTURAS.map(([, n]) => n), 'Sin venta'];
  const matriz = edades.map(() => cobCols.map(() => ({ uni: 0, valor: 0, pos: 0 })));
  for (const x of amb) {
    const cu = x.uni > 0 ? x.valor / x.uni : 0;
    const cob = cobDe(x), ci = cob === null ? COBERTURAS.length : tramoDe(cob, COBERTURAS);
    for (const fl of x.filas) {
      const ei = tramoDe(fl.dias, EDADES);
      const v = fl.qty * cu;
      for (const g of [edades[ei][x.ventas > 0 ? 'rota' : 'inmov'], matriz[ei][ci], ...(enSel.has(x) ? [edades[ei].sel] : [])]) { g.uni += fl.qty; g.valor += v; g.pos++; }
    }
  }

  // por CD y por depto: ámbito y selección
  const grupo = (lista, clave) => {
    const m = new Map();
    for (const x of lista) { const k = clave(x); if (!m.has(k)) m.set(k, cuenta()); sumar(m.get(k), x); }
    return m;
  };
  const cdA = grupo(amb, (x) => x.cd), cdS = grupo(sel, (x) => x.cd);
  const porCd = [...cdA.keys()].sort(cmp).map((cd) => ({ cd, ambito: cerrar(cdA.get(cd)), sel: cerrar(cdS.get(cd) || cuenta()) }))
    .sort((a, b) => b.sel.capitalMes - a.sel.capitalMes);
  const dpS = grupo(sel, (x) => x.depto), dpA = grupo(amb, (x) => x.depto);
  const deptos = [...dpS].map(([depto, a]) => ({ depto, sel: cerrar(a), ambito: cerrar(dpA.get(depto) || cuenta()) })).sort((a, b) => b.sel.capitalMes - a.sel.capitalMes);

  const tSel = cerrar(sel.reduce((a, x) => sumar(a, x), cuenta()));
  const tAmb = cerrar(amb.reduce((a, x) => sumar(a, x), cuenta()));
  const rota = amb.filter((x) => x.ventas > 0);
  const cobRota = (() => {   // cobertura del stock que rota, ponderada por valor (mediana)
    const l = rota.map((x) => [cobDe(x), x.valor]).filter(([c]) => c !== null).sort((a, b) => a[0] - b[0]);
    const tot = l.reduce((s, [, v]) => s + v, 0);
    let ac = 0;
    for (const [c, v] of l) { ac += v; if (ac >= tot / 2) return c; }
    return null;
  })();
  const sumaDe = (l) => l.reduce((a, x) => sumar(a, x), cuenta());
  return {
    carga: d.carga, hayCosto: d.hayCosto, tramos: d.p.tramosArr,
    sel: tSel, ambito: tAmb, rota: cerrar(sumaDe(rota)), inmov: cerrar(sumaDe(amb.filter((x) => !(x.ventas > 0)))), cobRota,
    edades, cobCols, matriz, porCd,
    deptos: deptos.slice(0, 12), nDeptos: deptos.length,
    topSku: [...sel].map((x) => ({ x, a: cerrar(sumar(cuenta(), x)) })).sort((p, q) => q.a.capitalMes - p.a.capitalMes || q.x.valor - p.x.valor).slice(0, 20)
      .map(({ x, a }) => ({ cd: x.cd, sku: x.sku, desc: x.desc, depto: x.depto, temporada: x.temporada, uni: x.uni, valor: x.valor, edad: a.edadValor, capitalMes: a.capitalMes,
        cob: cobDe(x), pos: x.nUb, libera: x.libera, ventas: x.ventas })),
  };
}

// resumen de cada Base para la evolución (una vez por Base y por definición de tramos)
let calculando = null;
async function asegurarHistoria(p) {
  while (calculando) await calculando;
  const tr = p.tramosArr.join(',');
  const { rows: cargas } = await q("SELECT DISTINCT ON (fecha) id, fecha FROM cargas WHERE tipo = 'INICIO' ORDER BY fecha, id DESC");
  const { rows: hechas } = await q('SELECT DISTINCT carga_id FROM slow_hist WHERE tramos = $1', [tr]);
  const ya = new Set(hechas.map((x) => x.carga_id));
  const faltan = cargas.filter((c) => !ya.has(c.id));
  if (faltan.length) {
    calculando = (async () => {
      for (const c of faltan) {
        const det = detalleSlowMoving(await filasDeCarga(c.id), { corte: c.fecha, tramos: p.tramosArr }).detalle;
        const m = new Map();
        for (const x of det) {
          const k = [x.cd, x.depto, x.temporada, x.mes, x.tramo, x.ventas > 0].join('\u0001');
          let g = m.get(k);
          if (!g) { g = { cd: x.cd, depto: x.depto, temporada: x.temporada, mes: x.mes, tramo: x.tramo, conVenta: x.ventas > 0, skus: 0, unidades: 0, valor: 0, ubicaciones: 0, libera: 0 }; m.set(k, g); }
          g.skus++; g.unidades += x.uni; g.valor += x.valor; g.ubicaciones += x.nUb; g.libera += x.libera;
        }
        const l = [...m.values()];
        const col = (k) => l.map((g) => g[k]);
        await tx(async (cn) => {
          await cn.query('DELETE FROM slow_hist WHERE carga_id = $1 AND tramos = $2', [c.id, tr]);
          await cn.query(`INSERT INTO slow_hist (carga_id, tramos, cd, depto, temporada, mes, tramo, con_venta, skus, unidades, valor, ubicaciones, libera)
            SELECT $1, $2, * FROM unnest($3::text[], $4::text[], $5::text[], $6::text[], $7::smallint[], $8::boolean[], $9::int[], $10::numeric[], $11::numeric[], $12::int[], $13::int[])`,
          [c.id, tr, col('cd'), col('depto'), col('temporada'), col('mes'), col('tramo'), col('conVenta'), col('skus'), col('unidades'), col('valor'), col('ubicaciones'), col('libera')]);
        });
      }
    })();
    try { await calculando; } finally { calculando = null; }
  }
  return tr;
}

/** Evolución del slow moving entre las Bases cargadas, con los filtros del simulador (salvo el rango de unidades por SKU). */
export async function evolucionSlow(f = {}) {
  const p = await leerParametros();
  const tr = await asegurarHistoria(p);
  const lista = (v) => (Array.isArray(v) && v.length ? v.map(String) : null);
  const venta = f.ventas === '=0' || f.ventas === '0' ? false : f.ventas === '>0' ? true : null;
  const tramos = Array.isArray(f.tramos) && f.tramos.length ? f.tramos.map(Number) : null;
  const filtro = `h.tramos = $1 AND ($2::text[] IS NULL OR h.cd = ANY($2)) AND ($3::text[] IS NULL OR h.depto = ANY($3)) AND ($4::text[] IS NULL OR h.temporada = ANY($4))
    AND ($5::text[] IS NULL OR h.mes = ANY($5)) AND ($6::int[] IS NULL OR h.tramo = ANY($6)) AND ($7::boolean IS NULL OR h.con_venta = $7)`;
  const args = [tr, lista(f.cds), lista(f.deptos), lista(f.temporadas), lista(f.meses), tramos, venta];
  const [{ rows }, { rows: univ }] = await Promise.all([
    q(`SELECT c.fecha::text AS fecha, sum(h.skus)::int AS skus, sum(h.unidades)::float AS unidades, sum(h.valor)::float AS valor,
         sum(h.ubicaciones)::int AS ubicaciones, sum(h.libera)::int AS libera
       FROM slow_hist h JOIN cargas c ON c.id = h.carga_id WHERE ${filtro} GROUP BY 1 ORDER BY 1`, args),
    // stock total de los CD elegidos en cada Base (para el % slow moving)
    q(`SELECT c.fecha::text AS fecha, sum(h.skus)::int AS skus, sum(h.unidades)::float AS unidades, sum(h.valor)::float AS valor
       FROM slow_hist h JOIN cargas c ON c.id = h.carga_id WHERE h.tramos = $1 AND ($2::text[] IS NULL OR h.cd = ANY($2)) GROUP BY 1`, [tr, lista(f.cds)]),
  ]);
  const u = new Map(univ.map((x) => [x.fecha, x]));
  const um = f.unidades && typeof f.unidades === 'object' && (f.unidades.min !== '' && f.unidades.min != null || f.unidades.max !== '' && f.unidades.max != null);
  return { dias: rows.map((x) => ({ ...x, univ: u.get(x.fecha) || null })), sinUnidades: !!um };
}
