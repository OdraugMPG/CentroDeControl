// Auditoría · Reporte gerencial descargable (Excel): resumen con hallazgos y acciones, dashboards con gráficos (reclamos,
// situación del caso, desviaciones del proceso y origen del picking), tablas dinámicas y las dos bases (reclamos y
// auditoría del proceso en Active).
import ExcelJS from 'exceljs';
import { q, pool } from '../db.js';
import { agregarGraficos } from '../lib/xlsxGraficos.js';
import { agregarTablasDinamicas } from '../lib/xlsxDinamica.js';
import { reclamosCalculados } from './auditoria.js';
import { alertas, porEmpresa, TIPOS } from './alertasProceso.js';
import { mapaEmpresas, anotarTexto, nombreEmpresa } from './usuariosEmpresa.js';

const AZUL = '1F3864', ROJO = 'C0392B', AMARILLO = 'E5A100', VERDE = '1E8C7A', GRIS = '7F8C9B', CELESTE = '2E75B6', FONDO = 'F2F4F8';
const dmy = (f) => (f ? `${String(f).slice(8, 10)}-${String(f).slice(5, 7)}-${String(f).slice(0, 4)}` : '—');
const dm = (f) => `${String(f).slice(8, 10)}-${String(f).slice(5, 7)}`;
const fechaXl = (f) => (f ? new Date(`${String(f).slice(0, 10)}T00:00:00Z`) : null);
const num = (v) => Number(v || 0).toLocaleString('es-CL', { maximumFractionDigits: 1 });
const pctTxt = (v) => `${num(v * 100)}%`;
const lunes = (f) => { const d = new Date(`${String(f).slice(0, 10)}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10); };
const relleno = (c) => ({ type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${c}` } });
const linea = { style: 'thin', color: { argb: 'FFD9DDE5' } };

function titulo(ws, texto, sub, ancho = 16) {
  ws.mergeCells(1, 1, 1, ancho);
  Object.assign(ws.getCell('A1'), { value: texto, font: { size: 18, bold: true, color: { argb: 'FFFFFFFF' } }, fill: relleno(AZUL), alignment: { vertical: 'middle', indent: 1 } });
  ws.getRow(1).height = 32;
  ws.mergeCells(2, 1, 2, ancho);
  Object.assign(ws.getCell('A2'), { value: sub, font: { size: 10, color: { argb: `FF${GRIS}` } } });
}

/** Tabla con encabezado desde la fila `f` y la columna 1. Devuelve { desde, hasta } de las filas de datos */
function tabla(ws, f, encabezados, filas, formatos = []) {
  encabezados.forEach((h, i) => Object.assign(ws.getCell(f, i + 1), { value: h, font: { bold: true, color: { argb: 'FFFFFFFF' } }, fill: relleno(AZUL), alignment: { vertical: 'middle', wrapText: true } }));
  filas.forEach((l, j) => l.forEach((v, i) => {
    const c = ws.getCell(f + 1 + j, i + 1);
    c.value = v; c.border = { bottom: linea }; c.alignment = { vertical: 'top', wrapText: typeof v === 'string' && v.length > 40 };
    if (formatos[i]) c.numFmt = formatos[i];
  }));
  return { desde: f + 1, hasta: f + Math.max(filas.length, 1) };
}
const seccion = (ws, f, texto) => { Object.assign(ws.getCell(f, 1), { value: texto, font: { bold: true, size: 13, color: { argb: `FF${AZUL}` } } }); };

/** Gráfico de barras sobre una tabla de la hoja: categorías en la columna 1 */
function grafico(hoja, t, filas, series, tit, fila, { horizontal = false, apilado = false, etiquetas = true, alto = 17, colIni = 7, colFin = 17 } = {}) {
  return {
    hoja, titulo: tit, horizontal, apilado, etiquetas,
    cat: { col: 1, desde: t.desde, hasta: t.hasta, valores: filas.map((x) => String(x[0])) },
    series: series.map(([col, nombre, color]) => ({ nombre, col, color, valores: filas.map((x) => x[col - 1]) })),
    desde: { col: colIni - 1, fila: fila - 1 }, hasta: { col: colFin, fila: fila - 1 + alto },
  };
}

/** Origen del picking (CD) de cada orden del período, según la ubicación de donde se pickeó */
async function origenes(desde, hasta) {
  const cn = await pool.connect();
  try {
    await cn.query('BEGIN');
    await cn.query("SET LOCAL work_mem = '256MB'");
    await cn.query(`CREATE TEMP TABLE _org ON COMMIT DROP AS
      WITH m AS (SELECT left(ubicacion, 3) AS p, min(upper(trim(cd))) AS cd FROM gestion.ubic_maestro WHERE cd IS NOT NULL GROUP BY 1),
      x AS (SELECT DISTINCT a.orden, CASE WHEN a.ubic_ant IS NULL THEN 'Sin ubicación' WHEN upper(left(a.ubic_ant, 3)) IN ('OSR', 'RCI') THEN upper(left(a.ubic_ant, 3))
              ELSE coalesce(m.cd, upper(left(a.ubic_ant, 3))) END AS cd
            FROM actividad_alm a LEFT JOIN m ON m.p = left(a.ubic_ant, 3)
            WHERE a.fecha_act >= $1::date - 2 AND a.fecha_act < $2::date + 2 AND a.tipo_trx = 'Pick' AND a.cantidad > 0 AND a.orden IS NOT NULL)
      SELECT orden, CASE WHEN count(*) > 2 THEN 'Varios CD (3 o más)' ELSE string_agg(cd, ' + ' ORDER BY cd) END AS origen FROM x GROUP BY 1`.replace(/\$1/g, `'${desde}'`).replace(/\$2/g, `'${hasta}'`));
    await cn.query('CREATE INDEX ON _org (orden)');
    const per = `o.f_pick >= '${desde}'::date AND o.f_pick < '${hasta}'::date + 1`;
    const alguna = `(${TIPOS.map((x) => `o.${x.col}`).join(' OR ')})`;
    const { rows: resumen } = await cn.query(`SELECT coalesce(g.origen, 'Sin ubicación') AS k, count(*)::int AS ordenes, count(*) FILTER (WHERE ${alguna})::int AS desvios
      FROM actividad_orden o LEFT JOIN _org g ON g.orden = o.orden WHERE ${per} GROUP BY 1 ORDER BY 2 DESC`);
    const { rows: base } = await cn.query(`WITH rec AS (SELECT DISTINCT a.orden FROM reclamo r CROSS JOIN LATERAL unnest(r.cartones) c JOIN actividad_carton a ON a.contenedor = upper(trim(c)) WHERE a.orden IS NOT NULL)
      SELECT o.orden, to_char(o.f_pick, 'YYYY-MM-DD') AS fecha, to_char(o.f_pick, 'HH24:MI') AS hora, o.turno, coalesce(o.flujo, 'Otro') AS flujo, coalesce(g.origen, 'Sin ubicación') AS origen,
        ${TIPOS.map((x) => `o.${x.col}`).join(', ')}, o.faltan::int AS faltan, o.skus, o.cartones, o.muros, o.estaciones, o.pickers, o.ops_putwall, o.ops_salida, o.empacadores,
        EXISTS (SELECT 1 FROM rec WHERE rec.orden = o.orden) AS reclamo
      FROM actividad_orden o LEFT JOIN _org g ON g.orden = o.orden WHERE ${per} AND ${alguna} ORDER BY o.f_pick`);
    await cn.query('COMMIT');
    return { resumen, base };
  } catch (e) {
    await cn.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    cn.release();
  }
}

const PESOS = '"$"#,##0';
const plata = (v) => `$${Math.round(v || 0).toLocaleString('es-CL')}`;

/** Costo unitario por SKU: el de la Base de stock más reciente que lo traiga y, si no está, la mediana del acta de cobro */
async function costos(skus) {
  if (!skus.length) return new Map();
  const { rows: cargas } = await q('SELECT DISTINCT id FROM gestion.cargas ORDER BY id DESC LIMIT 15');
  const { rows: st } = await q(`SELECT DISTINCT ON (sku) sku, costo::float8 AS c FROM gestion.stock
    WHERE carga_id = ANY($1) AND sku = ANY($2) AND costo > 0 ORDER BY sku, carga_id DESC`, [cargas.map((x) => x.id), skus]);
  const m = new Map(st.map((x) => [x.sku, x.c]));
  const faltan = skus.filter((s) => !m.has(s));
  if (faltan.length) {
    const { rows } = await q(`SELECT sku, percentile_cont(0.5) WITHIN GROUP (ORDER BY emitido / cantidad)::float8 AS c FROM acta_cobro
      WHERE sku = ANY($1) AND cantidad > 0 AND emitido / cantidad > 1 GROUP BY 1`, [faltan]);
    for (const x of rows) m.set(x.sku, x.c);
  }
  return m;
}

// usuarios que intervienen en el tramo donde se produce cada desviación
const TRAMO = { cero: ['pickers'], putwall: ['pickers', 'ops_putwall'], salida: ['ops_putwall', 'ops_salida'], empaque: ['ops_salida', 'empacadores'], carga: ['empacadores'] };

/**
 * Las órdenes que no llegaron a armar un cartón no traen usuarios en el resumen: se buscan en sus movimientos de Active
 */
async function completarUsuarios(ordenes) {
  const campos = ['pickers', 'ops_putwall', 'ops_salida', 'empacadores'];
  const sin = new Map(ordenes.filter((x) => campos.every((c) => !x[c]?.length)).map((x) => [x.orden, x]));
  if (!sin.size) return;
  const de = (cond) => `array_agg(DISTINCT usuario) FILTER (WHERE ${cond})`;
  const { rows } = await q(`SELECT orden, ${de("tipo_trx = 'Pick' AND cantidad > 0")} AS pickers, ${de("trx = 'Transaccion_Ubicar_Panal'")} AS ops_putwall,
      ${de("trx LIKE 'Transaccion_Salida_Panal%'")} AS ops_salida, ${de("trx IN ('Pack From Tote', 'Empa_Tote_Mono')")} AS empacadores
    FROM actividad_alm WHERE orden = ANY($1) AND usuario !~* '^(system|parimheuser|sys|integra|interfaz|batch)' GROUP BY 1`, [[...sin.keys()]]);
  for (const r of rows) for (const c of campos) sin.get(r.orden)[c] = r[c];
}

/**
 * Unidades con diferencia y su valor por turno, empresa y usuario. Pone en cada orden `valor`. Las unidades de una orden se
 * reparten en partes iguales entre los usuarios del tramo, así los totales por usuario y por empresa suman el total.
 */
async function valorizar(ordenes) {
  await completarUsuarios(ordenes);
  const skusDe = (x) => String(x.skus || '').split(',').map((s) => s.trim()).filter(Boolean);
  const [C, { rows: gente }] = await Promise.all([
    costos([...new Set(ordenes.flatMap(skusDe))]),
    q('SELECT usuario, nombre, empresa FROM usuario_empresa'),
  ]);
  const G = new Map(gente.map((x) => [x.usuario, x]));
  const tot = { ordenes: ordenes.length, unidades: 0, valor: 0, sinCosto: 0 };
  const turnos = new Map(), empresas = new Map(), usuarios = new Map();
  const grupo = (m, k, extra) => m.get(k) || m.set(k, { k, ordenes: 0, unidades: 0, valor: 0, turnos: {}, ...extra }).get(k);
  const sumar = (g, u, v) => { g.unidades += u; g.valor += v; };
  for (const x of ordenes) {
    const unidades = Number(x.faltan) || 0;
    const precios = skusDe(x).map((s) => C.get(s)).filter(Boolean);
    x.valor = precios.length ? Math.round((unidades * precios.reduce((s, v) => s + v, 0)) / precios.length) : 0;
    tot.unidades += unidades; tot.valor += x.valor;
    if (!precios.length) tot.sinCosto += unidades;
    const turno = x.turno || '—';
    const g = grupo(turnos, turno);
    g.ordenes++; sumar(g, unidades, x.valor);
    const quienes = [...new Set(TIPOS.filter((tp) => x[tp.col]).flatMap((tp) => TRAMO[tp.k].flatMap((c) => x[c] || [])))];
    const partes = quienes.length || 1;
    const deEmpresa = new Set();
    for (const u of quienes.length ? quienes : [null]) {
      const p = u ? G.get(u.toLowerCase()) : null;
      const empresa = !u ? 'Sin usuario registrado' : p ? nombreEmpresa(p.empresa) : 'No está en la base';
      const gu = grupo(usuarios, u || 'Sin usuario registrado', { nombre: p?.nombre || '', empresa });
      gu.ordenes++; sumar(gu, unidades / partes, x.valor / partes);
      sumar(gu.turnos[turno] || (gu.turnos[turno] = { unidades: 0, valor: 0 }), unidades / partes, x.valor / partes);
      sumar(grupo(empresas, empresa), unidades / partes, x.valor / partes);
      deEmpresa.add(empresa);
    }
    for (const e of deEmpresa) empresas.get(e).ordenes++;
  }
  const lista = (m) => [...m.values()].sort((p, s) => s.valor - p.valor || s.unidades - p.unidades);
  return { tot, turnos: lista(turnos), empresas: lista(empresas), usuarios: lista(usuarios) };
}

export async function reporteGerencial(p = {}) {
  const A = await alertas({ desde: p.desde, hasta: p.hasta });
  if (A.sinDatos) throw Object.assign(new Error('Las alertas del proceso aún se están calculando: intenta en unos minutos.'), { status: 404 });
  const [M, R, O] = await Promise.all([alertas({ desde: p.desde, hasta: p.hasta, flujo: 'Multi' }), reclamosCalculados(p.rq ? Object.fromEntries(new URLSearchParams(String(p.rq))) : {}), origenes(A.desde, A.hasta)]);   // rq: los filtros de la pantalla de reclamos
  if (R.sinDatos) throw Object.assign(new Error('No hay reclamos cargados.'), { status: 404 });

  const V = await valorizar(O.base);
  const parte = (v) => (V.tot.valor ? v / V.tot.valor : 0);

  const wb = new ExcelJS.Workbook();
  const graficos = [];
  const hoja = (n, anchos, opciones = {}) => {
    const ws = wb.addWorksheet(n, { views: [{ showGridLines: false, ...opciones }], pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 } });
    anchos.forEach((w, i) => { ws.getColumn(i + 1).width = w; });
    return ws;
  };

  // ---------------- cifras ----------------
  const reclamos = R.reclamos;
  const fechas = reclamos.map((x) => x.fecha_reclamo).filter(Boolean).map((x) => String(x).slice(0, 10)).sort();
  const rDesde = fechas[0], rHasta = fechas[fechas.length - 1];
  const semanas = new Map();
  for (const x of reclamos) {
    if (!x.fecha_reclamo) continue;
    const k = lunes(x.fecha_reclamo);
    const o = semanas.get(k) || semanas.set(k, { inc: 0, otros: 0 }).get(k);
    if (x.subtipo === 'Despacho Incompleto') o.inc++; else o.otros++;
  }
  const sem = [...semanas].sort((a, b) => a[0].localeCompare(b[0]));
  const [antes, ultima] = [sem[sem.length - 2], sem[sem.length - 1]];
  const alza = antes && antes[1].inc ? ultima[1].inc / antes[1].inc - 1 : null;
  const incompletos = reclamos.filter((x) => x.subtipo === 'Despacho Incompleto').length;
  const abiertos = reclamos.filter((x) => x.abierto).length;
  const situ = [...R.porSituacion].sort((a, b) => b.n - a.n);
  const subt = [...R.porSubtipo].sort((a, b) => b.n - a.n);
  const T = A.tot;
  const multi = A.porFlujo.find((x) => x.k === 'Multi') || { ordenes: 0, con_desvio: 0, pct: 0 };
  const tipos = A.tipos;
  const vecesMulti = new Map(M.tipos.map((x) => [x.k, x.casos >= 30 ? x.veces : null]));
  const turnos = [...M.turnos].sort((a, b) => b.pct - a.pct);
  const cdRec = [...R.porCd].sort((a, b) => b.n - a.n);
  const origen = O.resumen.filter((x) => x.ordenes >= 100).slice(0, 10).map((x) => ({ ...x, pct: x.desvios / x.ordenes }));
  const origenTop = [...O.resumen].sort((a, b) => b.desvios - a.desvios)[0];

  // ---------------- 1. Resumen gerencial ----------------
  {
    const ws = hoja('Resumen gerencial', [26, 22, 22, 22, 22, 22]);
    ws.pageSetup.fitToHeight = 1;
    titulo(ws, 'Reporte gerencial · Reclamos y desviaciones del proceso', `Reclamos del ${dmy(rDesde)} al ${dmy(rHasta)} · Proceso en Active: pedidos del ${dmy(A.desde)} al ${dmy(A.hasta)}`, 6);
    const kpi = (f, c, t, v, color = AZUL) => {
      Object.assign(ws.getCell(f, c), { value: t, font: { size: 10, color: { argb: `FF${GRIS}` } }, fill: relleno(FONDO), alignment: { horizontal: 'center', vertical: 'bottom', wrapText: true } });
      Object.assign(ws.getCell(f + 1, c), { value: v, font: { size: 20, bold: true, color: { argb: `FF${color}` } }, fill: relleno(FONDO), alignment: { horizontal: 'center', vertical: 'middle' } });
    };
    [['Reclamos', num(reclamos.length)], ['Reclamos abiertos', num(abiertos), AMARILLO], ['Despacho incompleto', num(incompletos)],
      ['Incompletos, última semana vs anterior', alza === null ? '—' : `${alza >= 0 ? '+' : ''}${Math.round(alza * 100)}%`, alza > 0 ? ROJO : VERDE],
      ['Órdenes con desviación en el proceso', num(T.con_desvio), ROJO], ['% de las órdenes Multi con desviación', pctTxt(multi.pct), ROJO]].forEach(([t, v, c], i) => kpi(4, i + 1, t, v, c));
    ws.getRow(4).height = 30; ws.getRow(5).height = 34;
    seccion(ws, 7, 'Hallazgos principales');
    const putw = tipos.find((x) => x.k === 'putwall');
    const hallazgos = [
      ultima && antes ? `Los reclamos por despacho incompleto pasaron de ${antes[1].inc} (semana del ${dm(antes[0])}) a ${ultima[1].inc} (semana del ${dm(ultima[0])})${alza === null ? '' : `: ${alza >= 0 ? '+' : ''}${Math.round(alza * 100)}%`}.` : null,
      subt[0] ? `El principal motivo de reclamo es «${subt[0].k}»: ${num(subt[0].n)} de ${num(reclamos.length)} (${pctTxt(subt[0].n / reclamos.length)}).` : null,
      situ[0] ? `Según la descripción del caso, la situación más repetida es «${situ[0].k}»: ${num(situ[0].n)} reclamos.` : null,
      `Los errores del proceso están en las órdenes Multi: ${num(multi.con_desvio)} de ${num(T.con_desvio)} órdenes con desviación. 1 de cada ${num(multi.pct ? Math.round(1 / multi.pct) : 0)} órdenes Multi la tiene.`,
      putw && T.con_desvio ? `Donde más se generan es entre el picking y el putwall: ${num(putw.ordenes)} órdenes (${pctTxt(putw.ordenes / T.con_desvio)} de las con desviación).` : null,
      turnos.length > 1 ? `El turno ${turnos[0].k} tiene desviación en ${pctTxt(turnos[0].pct)} de sus órdenes Multi, contra ${pctTxt(turnos[turnos.length - 1].pct)} del turno ${turnos[turnos.length - 1].k}.` : null,
      origenTop ? `Por origen del picking, el mayor número de desviaciones sale de «${origenTop.k}»: ${num(origenTop.desvios)} órdenes (${pctTxt(origenTop.desvios / origenTop.ordenes)} de las suyas).` : null,
      V.tot.unidades ? `Las diferencias del período suman ${num(V.tot.unidades)} unidades, valorizadas a costo en ${plata(V.tot.valor)}. El turno ${V.turnos[0]?.k} concentra ${pctTxt(parte(V.turnos[0]?.valor || 0))} de ese valor.` : null,
    ].filter(Boolean);
    let f = 8;
    for (const h of hallazgos) {
      ws.mergeCells(f, 1, f, 6);
      Object.assign(ws.getCell(f, 1), { value: `•  ${h}`, alignment: { wrapText: true, vertical: 'top', indent: 1 } });
      ws.getRow(f).height = h.length > 125 ? 32 : 18;
      f++;
    }
    f++; seccion(ws, f, 'Acciones recomendadas'); f++;
    const acciones = [
      ['Inmediato', 'Revisar las órdenes con empaque o carga incompleta y avisar a Servicio al Cliente antes de que reclamen.', 'Calidad / Servicio al Cliente'],
      ['Esta semana', 'Contar el tote al ubicar en el putwall; si falta una unidad, no cerrar la celda.', 'Operaciones (Putwall)'],
      ['Esta semana', `Barrido de celdas del putwall al cierre de cada turno, partiendo por el turno ${turnos[0]?.k || ''}.`, 'Jefes de turno'],
      ['2 semanas', 'No cerrar el cartón si las unidades no cuadran y confirmar que todos los cartones de una orden se carguen.', 'Empaque / Despacho'],
      ['Semanal', 'Seguimiento de las desviaciones y reclamos con este reporte.', 'Jefatura de Operaciones'],
    ];
    [['Plazo', 1, 1], ['Acción', 2, 5], ['Responsable sugerido', 6, 6]].forEach(([t, a, b]) => { if (b > a) ws.mergeCells(f, a, f, b); Object.assign(ws.getCell(f, a), { value: t, font: { bold: true, color: { argb: 'FFFFFFFF' } }, fill: relleno(AZUL) }); });
    for (const [plazo, accion, resp] of acciones) {
      f++; ws.mergeCells(f, 2, f, 5);
      [[1, plazo], [2, accion], [6, resp]].forEach(([c, v]) => Object.assign(ws.getCell(f, c), { value: v, border: { bottom: linea }, alignment: { wrapText: true, vertical: 'top' } }));
      ws.getRow(f).height = 30;
    }
    f += 2; ws.mergeCells(f, 1, f, 6);
    Object.assign(ws.getCell(f, 1), { value: 'Una «desviación» es una diferencia de unidades entre dos etapas registradas en Active. Es una señal para revisar; no prueba por sí sola que el producto haya faltado.', font: { italic: true, size: 9, color: { argb: `FF${GRIS}` } }, alignment: { wrapText: true } });
    ws.getRow(f).height = 26;
  }

  // ---------------- 2. Dashboard de reclamos ----------------
  {
    const n = 'Reclamos', ws = hoja(n, [34, 20, 18, 12, 3, 3]);
    titulo(ws, 'Dashboard de reclamos', `${num(reclamos.length)} reclamos del ${dmy(rDesde)} al ${dmy(rHasta)}`, 17);
    seccion(ws, 4, 'Reclamos por semana');
    const f1 = sem.map(([k, v]) => [dm(k), v.inc, v.otros, v.inc + v.otros]);
    const t1 = tabla(ws, 5, ['Semana del', 'Despacho incompleto', 'Otros motivos', 'Total'], f1, [null, '#,##0', '#,##0', '#,##0']);
    graficos.push(grafico(n, t1, f1, [[2, 'Despacho incompleto', ROJO], [3, 'Otros motivos', GRIS]], 'Reclamos por semana', 4, { apilado: true, etiquetas: false }));
    const ini = Math.max(t1.hasta + 3, 24);
    seccion(ws, ini, 'Reclamos por motivo');
    const f2 = subt.slice(0, 10).map((x) => [x.k || 'Sin dato', x.n, x.n / reclamos.length, x.abiertos]);
    const t2 = tabla(ws, ini + 1, ['Motivo', 'Reclamos', '% del total', 'Abiertos'], f2, [null, '#,##0', '0.0%', '#,##0']);
    graficos.push(grafico(n, t2, f2, [[2, 'Reclamos', CELESTE]], 'Reclamos por motivo', ini, { horizontal: true }));
  }

  // ---------------- 3. Situación del caso ----------------
  {
    const n = 'Situación del caso', ws = hoja(n, [46, 12, 12, 12, 10, 3]);
    titulo(ws, 'Situación del caso', 'Qué le pasó al cliente, según la descripción de cada reclamo', 17);
    const filas = situ.map((x) => [x.k, x.n, x.n / reclamos.length, x.abiertos, x.sernac]);
    const t = tabla(ws, 5, ['Situación del caso', 'Reclamos', '% del total', 'Abiertos', 'SERNAC'], filas, [null, '#,##0', '0.0%', '#,##0', '#,##0']);
    graficos.push(grafico(n, t, filas, [[2, 'Reclamos', ROJO]], 'Reclamos por situación del caso', 4, { horizontal: true, alto: Math.max(22, filas.length + 6) }));
  }

  // ---------------- 4. Desviaciones ----------------
  {
    const n = 'Desviaciones', ws = hoja(n, [34, 20, 14, 16, 18, 3]);
    titulo(ws, 'Desviaciones del proceso · dónde se generan los errores', `${num(T.ordenes)} órdenes pickeadas del ${dmy(A.desde)} al ${dmy(A.hasta)} · ${num(T.con_desvio)} con desviación`, 17);
    seccion(ws, 4, 'Dónde se generan los errores');
    const f1 = tipos.map((x) => [x.nombre, x.ordenes, T.con_desvio ? x.ordenes / T.con_desvio : 0, x.etapa, vecesMulti.get(x.k) ?? '—']);
    const t1 = tabla(ws, 5, ['Desviación', 'Órdenes', '% de las órdenes con desviación', 'Etapa', 'Veces más reclamos (vs Multi sin desviación)'], f1, [null, '#,##0', '0.0%', null, '0.0"×"']);
    graficos.push(grafico(n, t1, f1, [[2, 'Órdenes', ROJO]], 'Órdenes con desviación por etapa', 4, { horizontal: true }));
    seccion(ws, 23, 'Apertura por tipo de orden');
    const f2 = A.porFlujo.map((x) => [x.k, x.ordenes, x.con_desvio, x.pct, x.faltan]);
    const t2 = tabla(ws, 24, ['Tipo de orden', 'Órdenes', 'Con desviación', '% con desviación', 'Unidades con diferencia'], f2, [null, '#,##0', '#,##0', '0.0%', '#,##0']);
    graficos.push(grafico(n, t2, f2, [[3, 'Con desviación', ROJO]], 'Órdenes con desviación por tipo de orden', 23));
    seccion(ws, 42, 'Por turno (solo órdenes Multi)');
    const f3 = M.turnos.map((x) => [x.k, x.ordenes, x.desvios, x.pct]);
    const t3 = tabla(ws, 43, ['Turno', 'Órdenes Multi', 'Con desviación', '% con desviación'], f3, [null, '#,##0', '#,##0', '0.0%']);
    graficos.push(grafico(n, t3, f3, [[3, 'Con desviación', AMARILLO]], 'Órdenes Multi con desviación por turno', 42));
    seccion(ws, 61, 'Evolución por día');
    const f4 = A.dias.map((x) => [dm(x.d), x.putwall, x.empaque, x.salida, x.carga + x.cero]);
    const t4 = tabla(ws, 62, ['Día', 'No llega al putwall', 'No se empaca completo', 'Queda en el putwall', 'Carga menor o pick en cero'], f4, [null, '#,##0', '#,##0', '#,##0', '#,##0']);
    graficos.push(grafico(n, t4, f4, [[2, 'No llega al putwall', ROJO], [3, 'No se empaca completo', AMARILLO], [4, 'Queda en el putwall', CELESTE], [5, 'Carga menor o pick en cero', VERDE]], 'Desviaciones por día de pick', 61, { apilado: true, etiquetas: false, alto: 20 }));
  }

  // ---------------- 5. Origen del picking ----------------
  {
    const n = 'Origen del picking', ws = hoja(n, [30, 18, 16, 18, 3, 3]);
    titulo(ws, 'Origen del picking', 'De qué CD sale el producto: en las órdenes con desviación y en los SKU reclamados', 17);
    seccion(ws, 4, `Desviaciones del proceso por origen (${dm(A.desde)} al ${dm(A.hasta)})`);
    const f1 = origen.map((x) => [x.k, x.ordenes, x.desvios, x.pct]);
    const t1 = tabla(ws, 5, ['Origen del picking', 'Órdenes', 'Con desviación', '% con desviación'], f1, [null, '#,##0', '#,##0', '0.0%']);
    graficos.push(grafico(n, t1, f1, [[3, 'Con desviación', ROJO]], 'Órdenes con desviación por origen del picking', 4, { horizontal: true }));
    const ini = Math.max(t1.hasta + 3, 24);
    seccion(ws, ini, 'SKU reclamados por CD donde se pickeó');
    const totCd = cdRec.reduce((s, x) => s + x.n, 0) || 1;
    const f2 = cdRec.slice(0, 10).map((x) => [x.k === 'Sin picking' ? 'Sin picking registrado' : x.k, x.n, x.n / totCd, x.abiertos]);
    const t2 = tabla(ws, ini + 1, ['CD de picking', 'Líneas SKU reclamadas', '% del total', 'Abiertas'], f2, [null, '#,##0', '0.0%', '#,##0']);
    graficos.push(grafico(n, t2, f2, [[2, 'Líneas SKU reclamadas', CELESTE]], 'SKU reclamados por CD de picking', ini, { horizontal: true }));
    ws.mergeCells(t2.hasta + 1, 1, t2.hasta + 1, 4);
    Object.assign(ws.getCell(t2.hasta + 1, 1), { value: `CD de picking del reclamo: donde se pickeó el SKU en los ${R.ventana} días previos a la entrega. «Sin picking registrado» incluye reclamos anteriores al picking cargado.`, font: { italic: true, size: 9, color: { argb: `FF${GRIS}` } }, alignment: { wrapText: true, vertical: 'top' } });
    ws.getRow(t2.hasta + 1).height = 38;
  }

  // ---------------- Apertura valorizada: turno, empresa y usuario ----------------
  {
    const n = 'Apertura valorizada', ws = hoja(n, [30, 18, 18, 18, 18, 3]);
    titulo(ws, 'Unidades con diferencia y valor · por turno, empresa y usuario', `Pedidos del ${dmy(A.desde)} al ${dmy(A.hasta)} · ${num(V.tot.unidades)} unidades con diferencia · ${plata(V.tot.valor)} a costo`, 17);
    seccion(ws, 4, 'Por turno de pick');
    const f1 = V.turnos.map((x) => [x.k, x.ordenes, x.unidades, x.valor, parte(x.valor)]);
    const t1 = tabla(ws, 5, ['Turno', 'Órdenes con desviación', 'Unidades con diferencia', 'Valorizado ($)', '% del valor'], f1, [null, '#,##0', '#,##0', PESOS, '0.0%']);
    graficos.push(grafico(n, t1, f1, [[4, 'Valorizado ($)', ROJO]], 'Valor de las diferencias por turno ($)', 4));
    const i2 = Math.max(t1.hasta + 3, 23);
    seccion(ws, i2, 'Por empresa');
    const f2 = V.empresas.map((x) => [x.k, x.ordenes, Math.round(x.unidades), Math.round(x.valor), parte(x.valor)]);
    const t2 = tabla(ws, i2 + 1, ['Empresa', 'Órdenes en que participa', 'Unidades atribuidas', 'Valorizado ($)', '% del valor'], f2, [null, '#,##0', '#,##0', PESOS, '0.0%']);
    graficos.push(grafico(n, t2, f2, [[4, 'Valorizado ($)', CELESTE]], 'Valor atribuido por empresa ($)', i2, { horizontal: true }));
    const i3 = Math.max(t2.hasta + 3, i2 + 19);
    seccion(ws, i3, 'Por usuario (los 25 de mayor valor)');
    const f3 = V.usuarios.filter((x) => x.k !== 'Sin usuario registrado').slice(0, 25).map((x) => [x.k, x.empresa, x.ordenes, Math.round(x.unidades), Math.round(x.valor)]);
    const t3 = tabla(ws, i3 + 1, ['Usuario', 'Empresa', 'Órdenes en que participa', 'Unidades atribuidas', 'Valorizado ($)'], f3, [null, null, '#,##0', '#,##0', PESOS]);
    graficos.push(grafico(n, { desde: t3.desde, hasta: Math.min(t3.hasta, t3.desde + 14) }, f3.slice(0, 15), [[5, 'Valorizado ($)', AMARILLO]], 'Los 15 usuarios de mayor valor atribuido ($)', i3, { horizontal: true, alto: 24 }));
    const nota = Math.max(t3.hasta + 2, i3 + 26);
    ws.mergeCells(nota, 1, nota, 5);
    Object.assign(ws.getCell(nota, 1), { value: `Valor = unidades con diferencia × costo unitario del SKU (Base de stock; si no está, acta de cobro). Si la orden tiene varios SKU con diferencia se usa su costo promedio. ${num(V.tot.sinCosto)} unidades no tienen costo y suman $0. Por usuario y empresa: las unidades de cada orden se reparten en partes iguales entre quienes intervinieron en el tramo donde se produjo la diferencia. Es una distribución para priorizar la revisión; no prueba responsabilidad ni es un monto a cobrar. La lista completa está en la hoja «Detalle por usuario».`, font: { italic: true, size: 9, color: { argb: `FF${GRIS}` } }, alignment: { wrapText: true, vertical: 'top' } });
    ws.getRow(nota).height = 80;
  }

  // ---------------- 6 y 7. Tablas dinámicas (las calcula Excel al abrir) ----------------
  const hojaTd = (n, tit, sub) => {
    const ws = hoja(n, [44, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16, 16], { showGridLines: true });
    titulo(ws, tit, sub, 8);
  };
  hojaTd('TD Apertura por tipo', 'Tabla dinámica · Dónde se generan los errores por tipo de orden', 'Cantidad de desviaciones por tipo de orden (una orden con dos desviaciones cuenta dos veces). Filtra arriba por turno u origen, o arrastra campos en «Campos de tabla dinámica».');
  hojaTd('TD Origen picking', 'Tabla dinámica · Errores por origen del picking', 'Cantidad de desviaciones según el CD de donde se pickeó y el turno. Filtra arriba por desviación o tipo de orden.');

  // ---------------- 8. Base de reclamos ----------------
  const base = (n, columnas, filas, anchos, formatos = {}) => {
    const ws = hoja(n, anchos, { state: 'frozen', ySplit: 1, showGridLines: true });
    ws.addRow(columnas);
    ws.getRow(1).eachCell((c) => { c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = relleno(AZUL); c.alignment = { vertical: 'middle', wrapText: true }; });
    ws.addRows(filas);
    for (const [i, f] of Object.entries(formatos)) ws.getColumn(Number(i)).numFmt = f;
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: filas.length + 1, column: columnas.length } };
  };
  base('Base reclamos',
    ['Código', 'Estado', 'Fecha reclamo', 'Motivo', 'Situación del caso', 'SKU', 'Producto', 'Departamento', 'Origen del picking (CD)', 'Situación del SKU', 'Stock hoy', 'OC', 'Cartones', 'Responsable', 'SERNAC', 'Descripción del caso'],
    R.detalle.map((x) => [x.codigo, x.estado, fechaXl(x.fecha_reclamo), x.subtipo, x.situacion, x.sku, x.desc || '', x.depto || '', x.cdPick, x.estadoSku, x.stockHoy ?? '', x.oc || '', Array.isArray(x.cartones) ? x.cartones.join(', ') : x.cartones || '', x.responsable || '', x.sernac ? 'Sí' : '', String(x.descripcion || '').slice(0, 1000)]),
    [22, 10, 13, 24, 34, 13, 34, 22, 18, 30, 9, 14, 24, 20, 8, 80], { 3: 'dd-mm-yyyy' });

  // ---------------- 9. Base de auditoría ----------------
  const COLS = ['Orden', 'Fecha pick', 'Hora', 'Turno', 'Tipo de orden', 'Desviación', 'Etapa', 'Origen del picking', 'Unidades con diferencia', 'Tiene reclamo', 'SKU', 'Cartones', 'Muro putwall', 'Estación empaque', 'Picker', 'Ubica en putwall', 'Saca del putwall', 'Empacador', 'Valorizado ($)'];
  const txt = (l) => (l || []).join(', ');
  const emp = await mapaEmpresas();
  const per = (l) => anotarTexto(txt(l), emp);
  // una fila por orden y desviación; las unidades de la orden van solo en su primera fila para que se puedan sumar
  const filasAud = O.base.flatMap((x) => TIPOS.filter((t) => x[t.col]).map((t, i) => [x.orden, fechaXl(x.fecha), x.hora, x.turno, x.flujo, t.nombre, t.etapa, x.origen, i ? 0 : x.faltan, x.reclamo ? 'Sí' : 'No', x.skus || '', txt(x.cartones), txt(x.muros), txt(x.estaciones), per(x.pickers), per(x.ops_putwall), per(x.ops_salida), per(x.empacadores), i ? 0 : x.valor]));
  base('Base auditoría', COLS, filasAud, [13, 12, 7, 8, 15, 30, 18, 24, 12, 9, 28, 30, 12, 16, 34, 30, 30, 30, 15], { 2: 'dd-mm-yyyy', 19: PESOS });

  const nombresTurno = V.turnos.map((x) => x.k).sort();
  base('Detalle por usuario',
    ['Usuario', 'Nombre', 'Empresa', 'Órdenes en que participa', 'Unidades atribuidas', 'Valorizado ($)', ...nombresTurno.flatMap((k) => [`Unidades turno ${k}`, `Valorizado turno ${k}`])],
    V.usuarios.map((x) => [x.k, x.nombre, x.empresa, x.ordenes, Math.round(x.unidades * 10) / 10, Math.round(x.valor), ...nombresTurno.flatMap((k) => [Math.round((x.turnos[k]?.unidades || 0) * 10) / 10, Math.round(x.turnos[k]?.valor || 0)])]),
    [22, 34, 22, 14, 14, 16, ...nombresTurno.flatMap(() => [16, 18])],
    { 4: '#,##0', 5: '#,##0.0', 6: PESOS, ...Object.fromEntries(nombresTurno.flatMap((_, i) => [[7 + i * 2, '#,##0.0'], [8 + i * 2, PESOS]])) });

  // ---------------- 10. Por empresa ----------------
  const PE = await porEmpresa({ desde: A.desde, hasta: A.hasta });
  const we = hoja('Por empresa', [22, 11, 22, 15, 16, 14, 18, 18, 14]);
  we.addRow(['Empresa', 'Personas', 'Órdenes en que participa', 'Con desviación', '% con desviación', ...PE.roles.map(([, n]) => `% ${n}`)]);
  we.getRow(1).eachCell((c) => { c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${AZUL}` } }; c.alignment = { wrapText: true, vertical: 'middle' }; });
  for (const x of PE.filas) {
    const fila = we.addRow([x.k, x.personas, x.ordenes, x.desvios, x.pct ?? '', ...PE.roles.map(([k]) => x[k] ?? '')]);
    fila.eachCell((c, i) => { if (i >= 2) c.numFmt = i >= 5 ? '0.0%' : '#,##0'; });
  }
  we.addRow([]);
  we.addRow(['Una orden en la que trabajan dos empresas cuenta para las dos. Indica dónde revisar primero; no prueba responsabilidad.']);

  let buffer = await agregarGraficos(Buffer.from(await wb.xlsx.writeBuffer()), graficos);
  buffer = await agregarTablasDinamicas(buffer, { hoja: 'Base auditoría', columnas: COLS, filas: filasAud }, [
    { hoja: 'TD Apertura por tipo', nombre: 'TD_Tipo', fila: 7, filas: ['Desviación'], columnas: ['Tipo de orden'], filtros: ['Turno', 'Origen del picking'], valor: 'Orden', titulo: 'Desviaciones' },
    { hoja: 'TD Origen picking', nombre: 'TD_Origen', fila: 7, filas: ['Origen del picking'], columnas: ['Turno'], filtros: ['Desviación', 'Tipo de orden'], valor: 'Orden', titulo: 'Desviaciones' },
  ]);
  return { buffer, nombre: `Reporte_gerencial_${A.desde}_${A.hasta}.xlsx` };
}
