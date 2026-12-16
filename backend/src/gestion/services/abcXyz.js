import { q, tx } from '../db.js';
import { leerParametros } from './parametros.js';
import { filasDeCarga, cargaHasta } from './stock.js';
import { leerHistorico, mesesHasta, clasificar, resumir, curvaPareto, TODOS } from '../engine/abcXyz.js';
import { cmp, txt } from '../engine/util.js';

const cache = new Map();
let versionHist = 0;

const umbrales = (p) => ({ a: p.abcA, b: p.abcB, x: p.xyzX, y: p.xyzY, r: p.xyzRotX, sx: p.xyzSemX, sy: p.xyzSemY });

async function infoHistoria() {
  const { rows } = await q("SELECT min(mes) AS desde, max(mes) AS hasta, count(DISTINCT mes)::int AS meses, count(DISTINCT sku)::int AS skus, bool_or(cd = '') AS sin_cd FROM ventas_hist");
  return rows[0].hasta ? rows[0] : null;
}

/** Historia de la ventana XYZ: los últimos `n` meses hasta el último mes cargado. En `total`, la suma de los CD por SKU. */
async function historia(n) {
  const info = await infoHistoria();
  if (!info) return { info: null, meses: [], hist: new Map(), total: new Map() };
  const meses = mesesHasta(info.hasta, n);
  const { rows } = await q('SELECT cd, sku, mes, unidades FROM ventas_hist WHERE mes >= $1 AND mes <= $2', [meses[0], meses[meses.length - 1]]);
  const hist = new Map(), total = new Map();
  const sumar = (m, k, mes, u) => { if (!m.has(k)) m.set(k, new Map()); m.get(k).set(mes, (m.get(k).get(mes) || 0) + u); };
  for (const r of rows) {
    sumar(hist, r.cd + '|' + r.sku, r.mes, r.unidades);
    sumar(total, '|' + r.sku, r.mes, r.unidades);
  }
  return { info, meses, hist, total };
}

/** Criterio de la clase ABC: unidades, valor (unidades x costo) o líneas de picking (frecuencia). */
const normCriterio = (c) => (c === 'valor' || c === 'lineas' ? c : 'unidades');
// SKU como lo guarda el picking por CD (sin ".0" ni ceros a la izquierda)
const skuKey = (s) => txt(s).replace(/\.0+$/, '').replace(/^0+(?=\d)/, '');
const DIAS_DEMANDA = 60;   // igual que la VENTAS de la Base: 2 meses
const masDias = (iso, n) => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const entreDias = (a, b) => Math.round((new Date(b + 'T12:00:00') - new Date(a + 'T12:00:00')) / 864e5);

/** Período del picking por CD para una Base: hasta 60 días antes del día de la Base (no cuentan el picking de ese día ni las fechas futuras). */
async function periodoPicking(carga) {
  const base = String(carga.fecha).slice(0, 10);
  const { rows: [r] } = await q('SELECT min(fecha)::text AS min, max(fecha)::text AS hasta, count(*)::int AS n FROM venta_cd WHERE fecha < $1', [base]);
  if (!r?.hasta) return null;
  const ini = masDias(r.hasta, -(DIAS_DEMANDA - 1));
  const desde = r.min > ini ? r.min : ini;
  const dias = entreDias(desde, r.hasta) + 1;
  return { base, desde, hasta: r.hasta, dias, escala: DIAS_DEMANDA / dias, semanas: Math.max(1, Math.floor(dias / 7)), atraso: entreDias(r.hasta, base) - 1, version: `${r.hasta}|${r.n}` };
}

/** Tipo de picking: 'TAREA', 'ETIQUETA' o null (todos). */
const normTipo = (t) => (['TAREA', 'ETIQUETA'].includes(String(t || '').toUpperCase()) ? String(t).toUpperCase() : null);

/** Demanda del picking por CD en el período (solo los CD de la Base: VE y otros quedan fuera), total por SKU y por semana.
 *  Con un tipo de picking, solo ese tipo; `presentes` son los SKU con picking de cualquier tipo (los demás usan la Base). */
async function demandaPicking(per, cds, tipo = null) {
  const [{ rows }, { rows: sem }] = await Promise.all([
    q('SELECT cd, sku, tipo, sum(unidades)::float AS u, sum(lineas)::float AS l FROM venta_cd WHERE fecha BETWEEN $1 AND $2 AND cd = ANY($3) GROUP BY 1, 2, 3', [per.desde, per.hasta, cds]),
    q(`SELECT cd, sku, (($2::date - fecha) / 7)::int AS b, sum(unidades)::float AS u FROM venta_cd
       WHERE fecha > $2::date - $1::int * 7 AND fecha <= $2 AND cd = ANY($3) AND ($4::text IS NULL OR tipo = $4) GROUP BY 1, 2, 3`, [per.semanas, per.hasta, cds, tipo]),
  ]);
  const porCd = new Map(), total = new Map(), semM = new Map(), presentes = new Set();
  for (const r of rows) {
    presentes.add(r.sku);
    if (tipo && r.tipo !== tipo) continue;
    const c = porCd.get(r.cd + '|' + r.sku) || { u: 0, l: 0 };
    c.u += r.u; c.l += r.l;
    porCd.set(r.cd + '|' + r.sku, c);
    const t = total.get(r.sku) || { u: 0, l: 0 };
    t.u += r.u; t.l += r.l;
    total.set(r.sku, t);
  }
  const add = (k, b, u) => { let a = semM.get(k); if (!a) { a = new Array(per.semanas).fill(0); semM.set(k, a); } a[per.semanas - 1 - b] += u; };
  for (const r of sem) { add(r.cd + '|' + r.sku, r.b, r.u); add(TODOS + '|' + r.sku, r.b, r.u); }
  return { ...per, porCd, total, sem: semM, presentes, fallback: !tipo, key: skuKey };
}

/** Clasificación por CD y consolidada (TODOS), con caché por carga, criterio, método, umbrales y fuente de la demanda.
 *  Fuente 'picking' (por defecto): el picking por CD de los últimos 60 días; si no hay picking cargado, la VENTAS de la Base. */
async function calcular(criterio, metodoPedido, fecha, fuentePedida = 'picking', tipoPedido = null) {
  const carga = await cargaHasta(fecha);
  if (!carga) throw Object.assign(new Error(fecha ? `No hay una Base de stock cargada hasta el ${String(fecha).split('-').reverse().join('-')}.` : 'Carga primero una Base de stock en Asignación del día.'), { status: 400 });
  const p = await leerParametros();
  const u = umbrales(p);
  const n = Math.max(3, Math.round(p.xyzMeses) || 6);
  const h = await historia(n);
  const per = await periodoPicking(carga);
  const fuente = fuentePedida === 'base' || !per ? 'base' : 'picking';
  const tipo = fuente === 'picking' ? normTipo(tipoPedido) : null;
  // sin historia cargada, XYZ por rotación; la variabilidad semanal sale del picking
  const metodo = metodoPedido === 'historia' && h.info ? 'historia' : metodoPedido === 'semanal' && fuente === 'picking' ? 'semanal' : 'rotacion';
  const key = [carga.id, criterio, metodo, JSON.stringify(u), n, versionHist, fuente, fuente === 'picking' ? per.version : '', tipo || ''].join('|');
  if (!cache.has(key)) {
    const filasBase = await filasDeCarga(carga.id);
    const demanda = fuente === 'picking' ? await demandaPicking(per, [...new Set(filasBase.map((r) => r.cd).filter(Boolean))], tipo) : null;
    const opt = { criterio, metodo, meses: h.meses, u, demanda };
    const filas = [...clasificar(filasBase, { ...opt, hist: h.total, consolidado: true }), ...clasificar(filasBase, { ...opt, hist: h.hist })];
    const grupos = new Map();
    for (const x of filas) { if (!grupos.has(x.cd)) grupos.set(x.cd, []); grupos.get(x.cd).push(x); }
    const todos = grupos.get(TODOS) || [];
    // hasta 3 clasificaciones (la Base vigente y las de jornadas anteriores que se estén consultando)
    if (cache.size >= 3) cache.delete(cache.keys().next().value);
    cache.set(key, {
      carga, metodo, grupos, historia: h.info ? { ...h.info, ventana: h.meses } : null, umbrales: u, fuente, tipoPicking: tipo,
      demanda: demanda && { desde: per.desde, hasta: per.hasta, dias: per.dias, escala: per.escala, semanas: per.semanas, atraso: per.atraso,
        skusPicking: todos.filter((x) => x.fuente === 'picking').length, skusBase: todos.filter((x) => x.fuente === 'base' && x.ventas > 0).length },
      hayVentas: fuente === 'picking' || filasBase.some((r) => r.ventas !== null && r.ventas !== undefined),
      hayCosto: filasBase.some((r) => r.costo > 0),
    });
  }
  return { ...cache.get(key), picking: per };
}

/** Clasificación vigente para otros módulos: el criterio, método y fuente de la última guardada, o unidades + rotación con el picking. */
export async function clasificacionActual(fecha) {
  const { rows } = await q('SELECT criterio, xyz_metodo, fuente, tipo_picking FROM abc_xyz LIMIT 1');
  return calcular(normCriterio(rows[0]?.criterio), rows[0]?.xyz_metodo || 'rotacion', fecha, rows[0]?.fuente || 'picking', rows[0]?.tipo_picking);
}

/** Resumen por departamento: SKU, unidades, venta, clases ABC y celdas ABC-XYZ de cada depto (la clase es la del ámbito). */
function porDepto(filas) {
  const m = new Map();
  for (const x of filas) {
    let d = m.get(x.depto);
    if (!d) { d = { depto: x.depto, skus: 0, stock: 0, metrica: 0, ventas: 0, sinVenta: 0, abc: {}, celdas: {} }; m.set(x.depto, d); }
    d.skus++; d.stock += x.stock; d.metrica += x.metrica; d.ventas += x.ventas;
    if (!(x.ventas > 0)) d.sinVenta++;
    const a = (d.abc[x.abc] ??= { skus: 0, stock: 0, metrica: 0 });
    a.skus++; a.stock += x.stock; a.metrica += x.metrica;
    const c = (d.celdas[x.matriz] ??= { skus: 0, stock: 0 });
    c.skus++; c.stock += x.stock;
  }
  return [...m.values()].sort((a, b) => b.metrica - a.metrica || b.stock - a.stock || cmp(a.depto, b.depto));
}

/** Clasificación de un CD (o TODOS), con matriz, curva de Pareto, apertura por CD, resumen por depto y detalle filtrable por depto y celda. */
export async function abcXyz({ cd, criterio = 'unidades', metodo, celda, depto, sku, fuente, tipo, limite = 1000 }) {
  criterio = normCriterio(criterio);
  const d = await calcular(criterio, metodo, undefined, fuente, tipo);
  const cds = [...d.grupos.keys()].filter((c) => c !== TODOS).sort(cmp);
  const cdSel = d.grupos.has(cd) ? cd : TODOS;
  const todoCd = d.grupos.get(cdSel);
  // filtro por SKU (código exacto o, si no hay, parte del código o de la descripción): se aplica a todos los reportes.
  // La clase de cada SKU sigue siendo la del ámbito completo.
  const buscar = String(sku || '').trim().toUpperCase();
  let delSku = todoCd;
  if (buscar) {
    const exacto = todoCd.filter((x) => String(x.sku).toUpperCase() === buscar);
    delSku = exacto.length ? exacto : todoCd.filter((x) => String(x.sku).toUpperCase().includes(buscar) || String(x.desc || '').toUpperCase().includes(buscar));
  }
  // el depto filtra lo que se muestra
  const delCd = depto ? delSku.filter((x) => x.depto === depto) : delSku;
  const sel = celda ? delCd.filter((x) => x.matriz === celda) : delCd;
  // con un solo SKU encontrado, su clase en la vista consolidada y en cada CD donde aparece
  let skuCds = null;
  if (buscar && delCd.length === 1) {
    const s = String(delCd[0].sku);
    skuCds = [TODOS, ...cds].map((c) => {
      const x = (d.grupos.get(c) || []).find((r) => String(r.sku) === s);
      return x && { cd: c, abc: x.abc, xyz: x.xyz, matriz: x.matriz, ventas: x.ventas, lineas: x.lineas, fuente: x.fuente, metrica: x.metrica, stock: x.stock, rot: x.rot, posicion: x.posicion, pctAcum: x.pctAcum, promMes: x.promMes, cv: x.cv };
    }).filter(Boolean);
  }
  // lista del selector de depto: siempre todos los deptos del ámbito
  const cuenta = new Map();
  for (const x of todoCd) cuenta.set(x.depto, (cuenta.get(x.depto) || 0) + 1);
  const { rows: g } = await q('SELECT count(*)::int AS n, max(actualizado_en) AS en, max(criterio) AS criterio, max(xyz_metodo) AS metodo, max(fuente) AS fuente FROM abc_xyz');
  return {
    carga: d.carga, cds, cd: cdSel, criterio, metodo: d.metodo, fuente: d.fuente, tipoPicking: d.tipoPicking, demanda: d.demanda, picking: d.picking, historia: d.historia, umbrales: d.umbrales, hayVentas: d.hayVentas, hayCosto: d.hayCosto,
    depto: depto || '', deptos: porDepto(delSku), listaDeptos: [...cuenta].map(([depto, skus]) => ({ depto, skus })), sku: buscar, skuCds, skusBusqueda: delCd.length,
    resumen: resumir(delCd), pareto: curvaPareto(delCd), sinVenta: delCd.filter((x) => !(x.ventas > 0)).length,
    filas: sel.length, detalle: sel.slice(0, limite).map(({ stockCd, stockPiso, ...x }) => x), guardado: g[0].n ? g[0] : null,
  };
}

/** Guarda la clasificación de todos los CD y la consolidada (cd = 'TODOS'), reemplazando la anterior. */
export async function guardarAbcXyz(criterio = 'unidades', metodo, fuente, tipo) {
  criterio = normCriterio(criterio);
  const d = await calcular(criterio, metodo, undefined, fuente, tipo);
  const filas = [...d.grupos.values()].flat();
  const cols = ['cd', 'sku', 'abc', 'xyz', 'matriz', 'metrica', 'pct_acum', 'cv', 'rotacion'];
  const tipos = ['text', 'text', 'text', 'text', 'text', 'numeric', 'numeric', 'numeric', 'numeric'];
  const n = cols.length;
  await tx(async (c) => {
    await c.query('DELETE FROM abc_xyz');
    for (let i = 0; i < filas.length; i += 5000) {
      const lote = filas.slice(i, i + 5000);
      const arrays = [lote.map((x) => x.cd), lote.map((x) => x.sku), lote.map((x) => x.abc), lote.map((x) => x.xyz), lote.map((x) => x.matriz),
        lote.map((x) => x.metrica), lote.map((x) => Math.round(x.pctAcum * 100) / 100), lote.map((x) => x.cv), lote.map((x) => x.rot)];
      await c.query(`INSERT INTO abc_xyz (${cols.join(',')}, criterio, xyz_metodo, carga_id, fuente, tipo_picking) SELECT *, $${n + 1}::text, $${n + 2}::text, $${n + 3}::int, $${n + 4}::text, $${n + 5}::text FROM unnest(${tipos.map((t, j) => `$${j + 1}::${t}[]`).join(',')})`,
        [...arrays, criterio, d.metodo, d.carga.id, d.fuente, d.tipoPicking]);
    }
  });
  return { skus: d.grupos.get(TODOS).length, cds: d.grupos.size - 1, metodo: d.metodo, fuente: d.fuente, tipoPicking: d.tipoPicking };
}

/** Carga (o completa) la historia de ventas mensuales: un mes ya cargado para el mismo CD y SKU se reemplaza. */
export async function cargarHistoria(buffer, archivo) {
  const h = leerHistorico(buffer, archivo);
  await tx(async (c) => {
    for (let i = 0; i < h.filas.length; i += 5000) {
      const lote = h.filas.slice(i, i + 5000);
      await c.query(`INSERT INTO ventas_hist (cd, sku, mes, unidades) SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::numeric[])
        ON CONFLICT (cd, sku, mes) DO UPDATE SET unidades = EXCLUDED.unidades`,
      [lote.map((f) => f.cd), lote.map((f) => f.sku), lote.map((f) => f.mes), lote.map((f) => f.unidades)]);
    }
  });
  versionHist++;
  return { filas: h.filas.length, meses: h.meses, formato: h.formato, skus: new Set(h.filas.map((f) => f.sku)).size };
}

export async function borrarHistoria() {
  const r = await q('DELETE FROM ventas_hist');
  versionHist++;
  return { eliminadas: r.rowCount };
}

// ---------------------------------------------------------------------------------------------
// Venta por día de un SKU (búsqueda por SKU en ABC / XYZ): el picking por CD del mismo período que usa la clasificación
// (hasta 60 días antes de la Base, sin VE), día a día por CD y tipo de picking, con pedidos, promedio móvil y estadísticas.
// Los días sin venta del SKU cuentan como 0 solo si el archivo de picking trae ese día.
// ---------------------------------------------------------------------------------------------
const DIAS_SEMANA = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
export async function ventaDiariaSku({ sku, tipo } = {}) {
  const s = skuKey(sku);
  if (!s) throw Object.assign(new Error('Indica el SKU.'), { status: 400 });
  const carga = await cargaHasta();
  if (!carga) throw Object.assign(new Error('Carga primero una Base de stock.'), { status: 400 });
  const per = await periodoPicking(carga);
  if (!per) return { sinPicking: true };
  const t = normTipo(tipo);
  const [{ rows: fechas }, { rows }, { rows: ped }] = await Promise.all([
    q('SELECT DISTINCT fecha::text AS f FROM venta_cd WHERE fecha BETWEEN $1 AND $2 ORDER BY 1', [per.desde, per.hasta]),
    q(`SELECT fecha::text AS f, cd, tipo, sum(unidades)::float8 AS u, sum(lineas)::int AS l, max(descripcion) AS d FROM venta_cd
       WHERE sku = $1 AND fecha BETWEEN $2 AND $3 AND cd <> 'VE' AND ($4::text IS NULL OR tipo = $4) GROUP BY 1, 2, 3`, [s, per.desde, per.hasta, t]),
    q('SELECT fecha::text AS f, sum(pedidos)::int AS p FROM venta_cd_ped WHERE sku = $1 AND fecha BETWEEN $2 AND $3 GROUP BY 1', [s, per.desde, per.hasta]),
  ]);
  const pedDe = new Map(ped.map((x) => [x.f, x.p]));
  const dia = new Map(fechas.map(({ f }) => [f, { f, dow: new Date(f + 'T12:00:00').getDay(), u: 0, l: 0, pedidos: pedDe.get(f) || 0, porCd: {}, porTipo: {} }]));
  const porCd = new Map();
  let desc = '';
  for (const x of rows) {
    const o = dia.get(x.f);
    if (!o) continue;
    o.u += x.u; o.l += x.l; o.porCd[x.cd] = (o.porCd[x.cd] || 0) + x.u; o.porTipo[x.tipo] = (o.porTipo[x.tipo] || 0) + x.u;
    const c = porCd.get(x.cd) || porCd.set(x.cd, { cd: x.cd, u: 0, l: 0, dias: new Set() }).get(x.cd);
    c.u += x.u; c.l += x.l; if (x.u > 0) c.dias.add(x.f);
    if (x.d) desc = x.d;
  }
  const serie = [...dia.values()];
  const n = serie.length, tot = serie.reduce((a, x) => a + x.u, 0);
  const prom = n ? tot / n : 0;
  const sd = n ? Math.sqrt(serie.reduce((a, x) => a + (x.u - prom) ** 2, 0) / n) : 0;
  // promedio móvil de 7 días (de los días con archivo)
  serie.forEach((x, i) => { const v = serie.slice(Math.max(0, i - 6), i + 1); x.mm7 = v.reduce((a, y) => a + y.u, 0) / v.length; x.pico = sd > 0 && x.u > prom + 2 * sd; });
  const max = serie.reduce((m, x) => (!m || x.u > m.u ? x : m), null);
  const sumaUlt = (a, b) => serie.slice(Math.max(0, n - b), n - a).reduce((s2, x) => s2 + x.u, 0);
  const ult7 = sumaUlt(0, 7), prev7 = sumaUlt(7, 14);
  const porDow = DIAS_SEMANA.map((nom, i) => { const l = serie.filter((x) => x.dow === i); return { dia: nom, i, dias: l.length, u: l.reduce((a, x) => a + x.u, 0), prom: l.length ? l.reduce((a, x) => a + x.u, 0) / l.length : 0 }; });
  return {
    sku: s, desc, tipo: t, desde: per.desde, hasta: per.hasta, base: per.base, dias: n,
    cds: [...porCd.values()].sort((a, z) => z.u - a.u).map((c) => ({ cd: c.cd, u: c.u, l: c.l, diasVenta: c.dias.size, pct: tot ? c.u / tot : 0 })),
    tot: { u: tot, l: serie.reduce((a, x) => a + x.l, 0), pedidos: serie.reduce((a, x) => a + x.pedidos, 0), prom, sd, cv: prom ? sd / prom : null,
      diasVenta: serie.filter((x) => x.u > 0).length, max: max && max.u > 0 ? { f: max.f, u: max.u } : null, ult7, prev7, var7: prev7 ? ult7 / prev7 - 1 : null, picos: serie.filter((x) => x.pico).length },
    porDow: [...porDow.slice(1), porDow[0]],   // de lunes a domingo
    serie: serie.map(({ dow, ...x }) => x),
  };
}
