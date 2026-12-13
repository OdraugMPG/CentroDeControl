// Auditoría · Reclamos de clientes por falta de SKU (despacho incompleto / equivocado).
// Carga: el archivo de reclamos (Código, Estado, Fecha reclamo, Fecha Cierre, Fecha compromiso, Id externo, Orden de compra,
// Guía de despacho, Cartón ID / oLPN / Bulto, SKU, Creado Por, Tipo reclamo, SubTipo reclamo, Responsable, Mensaje del
// cliente y Descripción del caso). Cada reclamo se guarda por su Código: una carga nueva lo actualiza (estado, cierre…).
// La columna SKU (o ITEM) puede traer varios SKU separados por coma: se separan uno por fila, con las veces que se repiten.
// Cruces: la última Base de stock (descripción, depto, Logística OSR y stock por CD hoy) y el picking por CD (venta_cd) del
// SKU en los días previos a la entrega comprometida: el CD donde se pickeó es el CD probable de preparación.
import { conEmpresas } from './usuariosEmpresa.js';
import { q, tx } from '../db.js';
import { leerLibro, buscarTablas, normHeader, soloFecha } from '../import/excel.js';
import { filasDeCarga, ultimaCargaInicio } from '../gestion/services/stock.js';
import { libro } from '../gestion/services/tareas.js';
import { trazabilidad } from './actividadActive.js';

const LOTE = 2000;
const VENTANA = 7;   // días de picking antes de la fecha de referencia
const bad = (m, status = 400) => Object.assign(new Error(m), { status });
const t = (v) => (v === null || v === undefined ? '' : String(v).trim());
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const masDias = (f, n) => { const d = new Date(`${f}T12:00:00`); d.setDate(d.getDate() + n); return iso(d); };
const dias = (a, b) => Math.round((new Date(`${b}T12:00:00`) - new Date(`${a}T12:00:00`)) / 86400000);

// Códigos, OC y guías son números largos: si Excel los guardó como número se escriben sin notación científica
function id(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isInteger(v) ? BigInt(v).toString() : String(v);
  const s = t(v).replace(/\.0+$/, '');
  return s || null;
}
/** Separa una celda con varios valores (coma, punto y coma, barra o salto de línea) */
const partes = (v) => (v === null || v === undefined ? [] : (typeof v === 'number' ? [id(v)] : String(v).split(/[,;|/\n\r]+/)))
  .map((x) => t(x).replace(/\.0+$/, '').toUpperCase()).filter(Boolean);
const clase = (s) => (/^\d{5,12}$/.test(s) ? 'SKU' : /^MK/.test(s) ? 'Marketplace' : 'Otro');

// ---------- análisis de la Descripción del caso (y del Mensaje del cliente) ----------
// Cada regla marca una situación; la principal es la primera que coincide en este orden (de la más grave a la más general).
const SITUACIONES = [
  ['Caja vacía o intervenida', /caja (llego )?vacia|caja .{0,20}vacia|sobre vacio|llego vacia|vino vacia|intervenid|piedra|sin (el )?producto (en su interior|adentro|dentro)|abierta y sin/],
  ['Entrega cruzada (etiqueta de otro cliente)', /cruzad|otro cliente|doble etiqueta|no corresponde a su nombre|a nombre de otra persona|etiqueta .{0,40}(otro|otra|no corresponde)/],
  ['Producto equivocado', /(?<!lugar |direccion |domicilio )equivocad|no corresponde a (lo|su) (compra|pedid|solicitad)|producto (distinto|diferente)|otro modelo|otro color|otra marca|otro diseno|en (su )?lugar de (?!retiro|entrega|despacho)|en vez de|numero incorrecto|talla/],
  ['Falta un bulto o parte del producto', /(solo|unicamente) (recibio|entregaron|llego|llegaron|recibe|vino) (1|un|una|dos|2) (bulto|caja|carton)|\d+ (bultos|cajas|cartones) de \d|de los (tres|3|dos|2) (bultos|cartones|cajas|idcarton)|bulto (faltante|correspondiente)|respaldo|sin la base|la base|patas|parte interior|piezas|colchon|1 de 2 cajas|dos cajas|2 cajas/],
  ['Faltan unidades del SKU', /faltaron \d+ unidad|\d+ unidad(es)? faltante|\d+ de (las )?\d+|(solo|unicamente) (venia|llego|recibio|le llego) (una|1|dos|2) unidad|compr[oa] (dos|2|tres|3|cuatro|4|\d+) (unidades|und)|le falt(o|aron) (una|1|dos|2) unidad|falta (una|1) unidad/],
  ['Desconoce la entrega / pedido no recibido', /desconoce (la )?entrega|no (he|ha) recibido (nada|su compra|mi compra|mi pedido|el pedido|su pedido)|no entregado|quien recibio|lugar equivocado|direccion equivocada|conserjeria|figura (como )?entregad.{0,40}(no|nada)/],
  ['Sin evidencia de entrega del transporte', /(no (hay|se visualiza|se encuentra|muestra|refleja|se ve|adjuntaron)|sin)\s.{0,40}evidencia|evidencia.{0,50}(no (muestra|refleja|se ve|corresponde)|solo (muestra|se visualiza|hay))|calce de entregado|figura (como )?entregad|aparece entregad|dejo como entregado/],
  ['Multicartón / multi SKU por revisar', /multi ?(carton|sku|bulto|s sku)|multis ?sku|multicarton|multibulto/],
  ['Revisar sobrantes o si quedó en bodega', /sobrante|quedo (en )?(sus )?bodega|se quedo .{0,20}bodega|levantamiento ciclico|inventario ciclico|camaras de embalaje|empacado|embalaje/],
  ['Faltante de SKU informado', /falt|no (venia|venian|llego|llegaron|iba|iban|se encontraba|recibio|recibe|incluia)\b/],
  ['Retiro o retorno pendiente', /retiro|retorno|recogido|intercambio/],
  ['Atraso o nueva fecha de entrega', /nueva fecha|\beta\b|atras|plazo|demora/],
  ['Cancelación o reembolso', /reembols|cancel|bloque|anula|devolucion del dinero/],
  ['Cambio de dirección o de fecha', /cambi(ar|o|a|e) (de )?(la )?(direccion|fecha|domicilio)|nueva direccion/],
];
const SIN_DETALLE = 'Sin situación detectada';
const sinTilde = (v) => String(v || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
function analizar(r) {
  const txt = sinTilde(`${r.descripcion || ''} ${r.mensaje || ''}`);
  const et = SITUACIONES.filter(([, re]) => re.test(txt)).map(([k]) => k);
  return { situacion: et[0] || SIN_DETALLE, etiquetas: et.join(' · '), sernac: /sernac/.test(txt) };
}
// Unidades que la descripción dice que faltan de un SKU («SKU 390910999 // faltaron 15 unidades»)
function unidadesEnTexto(txt, sku) {
  const i = txt.indexOf(sku);
  if (i < 0) return null;
  // solo si el número va junto a «faltaron», «falta», «solo llegó/recibió» (no el contenido del producto, p. ej. «25 Unidades»)
  const m = txt.slice(i, i + 90).match(/(?:faltaron|faltan|falta|faltante de|solo (?:llego|llegaron|recibio|venia)|recibio solo)\s+(\d{1,3})\s*(?:unidad|und|u\.)|(\d{1,3})\s*(?:unidades|und)\s+faltante/);
  return m ? Number(m[1] || m[2]) : null;
}
// Situación de cada SKU en el sistema (cruce con picking y stock)
function estadoSku(x) {
  if (x.clase !== 'SKU') return 'No es SKU (MK / RETORNO)';
  const conStock = (x.stockHoy || 0) > 0;
  if (!x.nCdsPick) return conStock ? 'Sin picking en la ventana, con stock hoy' : 'Sin picking en la ventana y sin stock hoy';
  if (x.nCdsPick > 1) return 'Pickeado en 2 o más CD';
  return conStock ? 'Pickeado y con stock hoy' : 'Pickeado, sin stock hoy';
}

// Columnas del archivo: nombre normalizado exacto o que empieza igual (los encabezados varían un poco entre extracciones)
const COLS = {
  codigo: ['CODIGO', 'CODIGO_RECLAMO'], estado: ['ESTADO'], fecha_reclamo: ['FECHA_RECLAMO'], fecha_cierre: ['FECHA_CIERRE'],
  fecha_compromiso: ['FECHA_COMPROMISO'], id_externo: ['ID_EXTERNO'], oc: ['ORDEN_DE_COMPRA', 'OC'], guia: ['GUIA'],
  carton: ['CARTON', 'OLPN'], sku: ['SKU', 'ITEM'], creado_por: ['CREADO_POR', 'CREADO'], tipo: ['TIPO_RECLAMO'],
  subtipo: ['SUBTIPO_RECLAMO', 'SUBTIPO'], responsable: ['RESPONSABLE'], mensaje: ['MENSAJE'], descripcion: ['DESCRIPCION'],
};
function mapear(head) {
  const m = {};
  for (const [k, opts] of Object.entries(COLS)) {
    m[k] = opts.map((o) => head.find((h) => h === o)).find(Boolean) || opts.map((o) => head.find((h) => h.startsWith(o))).find(Boolean) || null;
  }
  return m;
}

export async function importarReclamos(buffer, archivo, { usuario = null } = {}) {
  const hojas = await leerLibro(buffer, archivo);
  const tablas = buscarTablas(hojas, ['CODIGO']).map((x) => ({ ...x, m: mapear(Object.keys(x.filas[0] || {})) })).filter((x) => x.m.sku);
  if (!tablas.length) throw bad('No encontré las columnas Código y SKU (o ITEM). Usa el archivo de reclamos de clientes.');
  const tb = tablas.sort((a, b) => b.filas.length - a.filas.length)[0];
  const m = tb.m, g = (r, k) => (m[k] ? r[m[k]] : null);
  const porCodigo = new Map();
  let sinCodigo = 0, duplicados = 0, codigosNumericos = 0;
  for (const r of tb.filas) {
    const cod = id(g(r, 'codigo'));
    if (!cod) { sinCodigo++; continue; }
    if (typeof g(r, 'codigo') === 'number') codigosNumericos++;
    if (porCodigo.has(cod)) duplicados++;
    const lista = partes(g(r, 'sku')), veces = new Map();
    for (const s of lista) veces.set(s, (veces.get(s) || 0) + 1);
    porCodigo.set(cod, {
      codigo: cod, estado: t(g(r, 'estado')) || null, fecha_reclamo: soloFecha(g(r, 'fecha_reclamo')), fecha_cierre: soloFecha(g(r, 'fecha_cierre')),
      fecha_compromiso: soloFecha(g(r, 'fecha_compromiso')), id_externo: id(g(r, 'id_externo')), oc: id(g(r, 'oc')), guia: id(g(r, 'guia')),
      cartones: partes(g(r, 'carton')), skus_texto: t(g(r, 'sku')) || null, creado_por: t(g(r, 'creado_por')).replace(/\s+/g, ' ') || null,
      tipo: t(g(r, 'tipo')) || null, subtipo: t(g(r, 'subtipo')) || null, responsable: t(g(r, 'responsable')) || null,
      mensaje: t(g(r, 'mensaje')) || null, descripcion: t(g(r, 'descripcion')) || null,
      skus: [...veces].map(([sku, n]) => ({ sku, clase: clase(sku), veces: n })),
    });
  }
  const recs = [...porCodigo.values()];
  if (!recs.length) throw bad('El archivo no trae reclamos con Código.');
  const lineas = recs.flatMap((r) => r.skus.map((s) => ({ codigo: r.codigo, ...s })));
  const fechas = recs.map((r) => r.fecha_reclamo).filter(Boolean).sort();
  const resumen = {
    hoja: tb.hoja, reclamos: recs.length, sinCodigo, duplicados, codigosNumericos,
    lineasSku: lineas.length, skus: new Set(lineas.filter((x) => x.clase === 'SKU').map((x) => x.sku)).size,
    conVariosSku: recs.filter((r) => r.skus.length > 1).length, sinSku: recs.filter((r) => !r.skus.length).length,
    marketplace: lineas.filter((x) => x.clase === 'Marketplace').length, otros: lineas.filter((x) => x.clase === 'Otro').length,
    desde: fechas[0] || null, hasta: fechas[fechas.length - 1] || null,
    columnasFaltantes: Object.keys(COLS).filter((k) => !m[k]),
  };
  return tx(async (c) => {
    const { rows: prev } = await c.query('SELECT codigo, estado FROM reclamo WHERE codigo = ANY($1)', [recs.map((r) => r.codigo)]);
    const antes = new Map(prev.map((x) => [x.codigo, x.estado]));
    resumen.nuevos = recs.filter((r) => !antes.has(r.codigo)).length;
    resumen.actualizados = recs.length - resumen.nuevos;
    resumen.cerradosAhora = recs.filter((r) => antes.has(r.codigo) && /cerrad/i.test(r.estado || '') && !/cerrad/i.test(antes.get(r.codigo) || '')).length;
    const { rows: [carga] } = await c.query(
      `INSERT INTO reclamo_carga (archivo, hoja, cargado_por, filas, nuevos, actualizados, resumen) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [archivo, tb.hoja, usuario, tb.filas.length, resumen.nuevos, resumen.actualizados, resumen]);
    const C = ['codigo', 'estado', 'fecha_reclamo', 'fecha_cierre', 'fecha_compromiso', 'id_externo', 'oc', 'guia', 'skus_texto', 'creado_por', 'tipo', 'subtipo', 'responsable', 'mensaje', 'descripcion'];
    const TIPO = { fecha_reclamo: 'date', fecha_cierre: 'date', fecha_compromiso: 'date' };
    const sql = `INSERT INTO reclamo (carga_id, primera_carga, cartones, ${C.join(', ')})
      SELECT $1, $1, string_to_array(nullif(u.cart, ''), '|'), ${C.map((k) => `u.${k}`).join(', ')}
      FROM unnest($2::text[], ${C.map((k, i) => `$${i + 3}::${TIPO[k] || 'text'}[]`).join(', ')}) AS u(cart, ${C.join(', ')})
      ON CONFLICT (codigo) DO UPDATE SET carga_id = EXCLUDED.carga_id, cartones = EXCLUDED.cartones, actualizado = now(),
        ${C.filter((k) => k !== 'codigo').map((k) => `${k} = EXCLUDED.${k}`).join(', ')}`;
    for (let i = 0; i < recs.length; i += LOTE) {
      const l = recs.slice(i, i + LOTE);
      await c.query(sql, [carga.id, l.map((r) => r.cartones.join('|')), ...C.map((k) => l.map((r) => r[k]))]);
    }
    await c.query('DELETE FROM reclamo_sku WHERE codigo = ANY($1)', [recs.map((r) => r.codigo)]);
    for (let i = 0; i < lineas.length; i += LOTE) {
      const l = lineas.slice(i, i + LOTE);
      await c.query('INSERT INTO reclamo_sku (codigo, sku, clase, veces) SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::int[])',
        [l.map((x) => x.codigo), l.map((x) => x.sku), l.map((x) => x.clase), l.map((x) => x.veces)]);
    }
    return { carga, resumen };
  });
}

export async function cargasReclamos() {
  const { rows } = await q('SELECT id, archivo, cargado_por, cargado_en, filas, nuevos, actualizados, resumen FROM reclamo_carga ORDER BY id DESC LIMIT 30');
  return rows;
}

// ---------- consulta con cruces ----------
const cerrado = (e) => /cerrad/i.test(e || '');
const sumar = (m, k, f) => { const o = m.get(k) || m.set(k, f()).get(k); return o; };

export { calcular as reclamosCalculados, SITUACIONES };
async function calcular(p = {}) {
  const hoy = iso(new Date());
  const ventana = Math.min(30, Math.max(1, Number(p.ventana) || VENTANA));
  const { rows: R } = await q(`SELECT codigo, estado, fecha_reclamo::text, fecha_cierre::text, fecha_compromiso::text, id_externo, oc, guia, cartones,
      skus_texto, creado_por, tipo, subtipo, responsable, mensaje, descripcion FROM reclamo ORDER BY fecha_reclamo DESC NULLS LAST, codigo DESC`);
  if (!R.length) return { sinDatos: true, cargas: await cargasReclamos() };
  const { rows: S } = await q('SELECT codigo, sku, clase, veces FROM reclamo_sku');
  const skusDe = new Map();
  for (const s of S) sumar(skusDe, s.codigo, () => []).push(s);

  // Base de stock: la última cargada (descripción, depto, Logística OSR y stock por CD hoy)
  const base = await ultimaCargaInicio();
  const todos = new Set(S.filter((s) => s.clase === 'SKU').map((s) => s.sku));
  const info = new Map();
  if (base) for (const x of await filasDeCarga(base.id)) {
    if (!todos.has(x.sku)) continue;
    const o = sumar(info, x.sku, () => ({ desc: x.desc, depto: x.depto, log: x.logOsr, cds: {} }));
    if (x.qty > 0) o.cds[x.cd] = (o.cds[x.cd] || 0) + Number(x.qty);
  }
  // Picking por CD del SKU en la ventana previa a la fecha de referencia (entrega comprometida o, si es posterior, el reclamo)
  const ref = (r) => (r.fecha_compromiso && r.fecha_reclamo ? (r.fecha_compromiso < r.fecha_reclamo ? r.fecha_compromiso : r.fecha_reclamo) : r.fecha_compromiso || r.fecha_reclamo);
  const refs = R.map(ref).filter(Boolean).sort();
  const pick = new Map(); // sku -> [{fecha, cd, tipo, u}]
  let cobertura = null;
  if (refs.length && todos.size) {
    const { rows: V } = await q(`SELECT fecha::text AS fecha, upper(trim(cd)) AS cd, upper(tipo) AS tipo, sku, sum(unidades)::float8 AS u FROM gestion.venta_cd
      WHERE sku = ANY($1) AND fecha BETWEEN $2::date AND $3::date GROUP BY 1, 2, 3, 4`, [[...todos], masDias(refs[0], -ventana), refs[refs.length - 1]]);
    for (const v of V) sumar(pick, v.sku, () => []).push(v);
    const { rows: [cv] } = await q('SELECT min(fecha)::text AS desde, max(fecha)::text AS hasta FROM gestion.venta_cd');
    cobertura = cv;
  }

  // filtros
  const b = t(p.buscar).toUpperCase();
  // la búsqueda también acepta el número de orden de Active: se traduce a los cartones de esa orden
  const cartOrden = new Set();
  if (/^\d{6,12}$/.test(b)) {
    const { rows: co } = await q(`SELECT DISTINCT contenedor FROM actividad_alm WHERE orden = $1 AND contenedor ~ '^[A-Z]{3}[0-9]'`, [b]);
    for (const x of co) cartOrden.add(x.contenedor.toUpperCase());
  }
  const subtipos = new Set(t(p.subtipo).split('|').map((x) => x.trim()).filter(Boolean));
  const situs = new Set(t(p.situacion).split('|').map((x) => x.trim()).filter(Boolean));
  for (const r of R) Object.assign(r, analizar(r));
  const pasa = (r) => (!p.desde || (r.fecha_reclamo && r.fecha_reclamo >= p.desde)) && (!p.hasta || (r.fecha_reclamo && r.fecha_reclamo <= p.hasta))
    && (!p.estado || (p.estado === 'Abierto' ? !cerrado(r.estado) : cerrado(r.estado)))
    && (!subtipos.size || subtipos.has(r.subtipo)) && (!situs.size || situs.has(r.situacion)) && (!p.responsable || r.responsable === p.responsable) && (!p.creador || r.creado_por === p.creador)
    && (!b || [r.codigo, r.oc, r.guia, r.id_externo, r.skus_texto, ...(r.cartones || [])].some((v) => t(v).toUpperCase().includes(b)) || t(r.descripcion).toUpperCase().includes(b)
      || (r.cartones || []).some((c) => cartOrden.has(t(c).toUpperCase())));

  const reclamos = [], detalle = [];
  for (const r of R) {
    if (!pasa(r)) continue;
    const f = ref(r), sk = skusDe.get(r.codigo) || [];
    const texto = sinTilde(`${r.descripcion || ''} ${r.mensaje || ''}`);
    const lin = sk.map((s) => {
      const i = info.get(s.sku);
      const cds = {};
      let pu = 0;
      if (f && s.clase === 'SKU') for (const v of pick.get(s.sku) || []) if (v.fecha >= masDias(f, -ventana) && v.fecha <= f) { cds[v.cd] = (cds[v.cd] || 0) + v.u; pu += v.u; }
      const orden = Object.entries(cds).sort((a, b2) => b2[1] - a[1]);
      const o = {
        codigo: r.codigo, sku: s.sku, clase: s.clase, veces: s.veces, desc: i?.desc || null, depto: i?.depto || null, log: i?.log || null,
        stockHoy: i ? Object.values(i.cds).reduce((a, x) => a + x, 0) : null, stockCds: i ? Object.entries(i.cds).sort((a, b2) => b2[1] - a[1]).map(([cd, u]) => `${cd} ${Math.round(u)}`).join(' · ') : '',
        cdPick: orden[0]?.[0] || (s.clase === 'SKU' ? 'Sin picking' : '—'), pctCdPick: pu ? orden[0][1] / pu : null, cdsPick: orden.map(([cd, u]) => `${cd} ${Math.round(u)}`).join(' · '), nCdsPick: orden.length, uPick: pu,
        mencionado: texto.includes(s.sku.toLowerCase()), uTexto: unidadesEnTexto(texto, s.sku.toLowerCase()),
      };
      o.estadoSku = estadoSku(o);
      return o;
    });
    const abierto = !cerrado(r.estado);
    const rec = {
      ...r, cartones: (r.cartones || []).join(', '), nSkus: sk.length, skus: sk.map((s) => s.veces > 1 ? `${s.sku} ×${s.veces}` : s.sku).join(', '),
      abierto, antiguedad: abierto && r.fecha_reclamo ? dias(r.fecha_reclamo, hoy) : null,
      diasCierre: !abierto && r.fecha_reclamo && r.fecha_cierre ? dias(r.fecha_reclamo, r.fecha_cierre) : null,
      cdsPick: [...new Set(lin.filter((x) => x.clase === 'SKU').map((x) => x.cdPick))].join(', '),
    };
    reclamos.push(rec);
    for (const x of lin) detalle.push({ ...x, estado: r.estado, abierto, fecha_reclamo: r.fecha_reclamo, fecha_compromiso: r.fecha_compromiso, oc: r.oc, guia: r.guia, cartones: rec.cartones, subtipo: r.subtipo, responsable: r.responsable, creado_por: r.creado_por,
      tipo: r.tipo, mensaje: r.mensaje, descripcion: r.descripcion, situacion: r.situacion, etiquetas: r.etiquetas, sernac: r.sernac, antiguedad: rec.antiguedad, nSkus: sk.length });
    if (!sk.length) detalle.push({ codigo: r.codigo, sku: '—', clase: 'Sin SKU', veces: 0, cdPick: '—', nCdsPick: 0, estadoSku: 'Reclamo sin SKU', estado: r.estado, abierto, fecha_reclamo: r.fecha_reclamo, fecha_compromiso: r.fecha_compromiso, oc: r.oc, guia: r.guia, cartones: rec.cartones, subtipo: r.subtipo, responsable: r.responsable, creado_por: r.creado_por, tipo: r.tipo, mensaje: r.mensaje, descripcion: r.descripcion, situacion: r.situacion, etiquetas: r.etiquetas, sernac: r.sernac, antiguedad: rec.antiguedad, nSkus: 0 });
  }

  // agregados
  const grupo = (lista, key) => {
    const m = new Map();
    for (const r of lista) { const o = sumar(m, key(r) || 'Sin dato', () => ({ k: key(r) || 'Sin dato', n: 0, abiertos: 0 })); o.n++; if (r.abierto) o.abiertos++; }
    return [...m.values()].sort((a, b2) => b2.n - a.n);
  };
  const skuM = new Map();
  for (const x of detalle) {
    if (x.clase !== 'SKU') continue;
    const o = sumar(skuM, x.sku, () => ({ sku: x.sku, desc: x.desc, depto: x.depto, log: x.log, stockHoy: x.stockHoy, stockCds: x.stockCds, reclamos: 0, unidades: 0, abiertos: 0, cds: {} }));
    o.reclamos++; o.unidades += x.veces; if (x.abierto) o.abiertos++; o.cds[x.cdPick] = (o.cds[x.cdPick] || 0) + 1;
  }
  const topSkus = [...skuM.values()].map((o) => ({ ...o, cdPick: Object.entries(o.cds).sort((a, b2) => b2[1] - a[1]).map(([cd, n]) => n > 1 ? `${cd} (${n})` : cd).join(', ') }))
    .sort((a, b2) => b2.reclamos - a.reclamos || b2.unidades - a.unidades);
  const porCd = grupo(detalle.filter((x) => x.clase === 'SKU'), (x) => x.cdPick).map((o) => ({ ...o, multi: detalle.filter((x) => x.cdPick === o.k && x.nCdsPick > 1).length }));
  const porDiaM = new Map();
  for (const r of reclamos) { if (!r.fecha_reclamo) continue; const o = sumar(porDiaM, r.fecha_reclamo, () => ({ fecha: r.fecha_reclamo, abiertos: 0, cerrados: 0 })); o[r.abierto ? 'abiertos' : 'cerrados']++; }
  const cierres = reclamos.filter((r) => r.diasCierre !== null);
  const abiertos = reclamos.filter((r) => r.abierto);
  const tot = {
    reclamos: reclamos.length, abiertos: abiertos.length, cerrados: reclamos.length - abiertos.length,
    lineas: detalle.filter((x) => x.clase !== 'Sin SKU').length, skus: skuM.size, conVariosSku: reclamos.filter((r) => r.nSkus > 1).length, sinSku: reclamos.filter((r) => !r.nSkus).length,
    noSku: detalle.filter((x) => x.clase !== 'SKU' && x.clase !== 'Sin SKU').length, recurrentes: topSkus.filter((x) => x.reclamos > 1).length,
    diasCierre: cierres.length ? cierres.reduce((a, r) => a + r.diasCierre, 0) / cierres.length : null,
    abiertos7: abiertos.filter((r) => r.antiguedad > 7).length, sernac: reclamos.filter((r) => r.sernac).length, sinPicking: detalle.filter((x) => x.cdPick === 'Sin picking').length,
  };
  const opciones = {
    subtipos: [...new Set(R.map((r) => r.subtipo).filter(Boolean))].sort(), responsables: [...new Set(R.map((r) => r.responsable).filter(Boolean))].sort(),
    creadores: [...new Set(R.map((r) => r.creado_por).filter(Boolean))].sort(),
    situaciones: [...SITUACIONES.map(([k]) => k), SIN_DETALLE].filter((k) => R.some((r) => r.situacion === k)),
  };
  return {
    hoy, ventana, base: base ? { fecha: String(base.fecha instanceof Date ? iso(base.fecha) : base.fecha).slice(0, 10), archivo: base.archivo } : null, cobertura,
    tot, opciones, reclamos, detalle, topSkus, porCd,
    porDia: [...porDiaM.values()].sort((a, b2) => a.fecha.localeCompare(b2.fecha)),
    porSituacion: grupo(reclamos, (r) => r.situacion).map((o) => ({ ...o, sernac: reclamos.filter((r) => r.situacion === o.k && r.sernac).length })),
    porEstadoSku: grupo(detalle.filter((x) => x.clase === 'SKU'), (x) => x.estadoSku),
    porSubtipo: grupo(reclamos, (r) => r.subtipo), porResponsable: grupo(reclamos, (r) => r.responsable), porCreador: grupo(reclamos, (r) => r.creado_por),
    porDepto: grupo(detalle.filter((x) => x.clase === 'SKU'), (x) => x.depto),
    cargas: await cargasReclamos(),
  };
}

export async function reclamos(p = {}) {
  const r = await calcular(p);
  if (r.sinDatos) return r;
  const LIM = 400;
  return { ...r, nReclamos: r.reclamos.length, reclamos: r.reclamos.slice(0, LIM), nDetalle: r.detalle.length, detalle: r.detalle.slice(0, LIM), topSkus: r.topSkus.slice(0, 200), limite: LIM };
}

/** Líneas de reclamo (una por SKU) con la trazabilidad de sus cartones en Active */
async function trazaDe(r) {
  const lin = r.detalle.filter((x) => x.clase === 'SKU' && x.cartones);
  const t = await trazabilidad(lin.map((x) => ({ codigo: x.codigo, sku: x.sku, cartones: x.cartones.split(',').map((c) => c.trim().toUpperCase()).filter(Boolean) })));
  const m = new Map(t.lineas.map((x) => [`${x.codigo}|${x.sku}`, x]));
  const filas = lin.map((x) => ({ ...m.get(`${x.codigo}|${x.sku}`), codigo: x.codigo, sku: x.sku, cartones: x.cartones, estado: x.estado, abierto: x.abierto, fecha_reclamo: x.fecha_reclamo, oc: x.oc, situacion: x.situacion, estadoSku: x.estadoSku, desc: x.desc }));
  const enc = filas.filter((x) => x.encontrado);
  return {
    cargado: t.cargado, filas,
    tot: { lineas: filas.length, encontradas: enc.length, sinActividad: filas.length - enc.length, noEmpacado: enc.filter((x) => x.skuEmpacado === false).length,
      empacado: enc.filter((x) => x.skuEmpacado === true).length, cancelados: enc.filter((x) => x.cancelado).length, mismoTurno: enc.filter((x) => x.mismoDiaTurno === true).length,
      conAlertas: enc.filter((x) => x.alertas).length, usuariosProm: enc.filter((x) => x.usuariosEntre).length ? enc.reduce((a, x) => a + (x.usuariosEntre || 0), 0) / enc.filter((x) => x.usuariosEntre).length : null },
  };
}

export async function trazabilidadReclamos(p = {}) {
  const r = await calcular(p);
  if (r.sinDatos) return { sinDatos: true };
  const t = await trazaDe(r);
  const LIM = 500;
  // primero las encontradas en Active
  t.filas.sort((a, b) => (b.encontrado ? 1 : 0) - (a.encontrado ? 1 : 0) || String(b.fecha_reclamo).localeCompare(String(a.fecha_reclamo)));
  return { ...t, n: t.filas.length, filas: t.filas.slice(0, LIM), limite: LIM };
}

export async function archivoReclamos(p = {}) {
  const r = await calcular(p);
  if (r.sinDatos) throw bad('Aún no hay reclamos cargados.', 404);
  const tz = await conEmpresas(await trazaDe(r));
  const pc = (v) => (v === null || v === undefined ? '' : Math.round(v * 1000) / 10);
  const rec = [['Código', 'Estado', 'Fecha reclamo', 'Fecha cierre', 'Fecha compromiso', 'Días abierto', 'Días al cierre', 'Id externo', 'Orden de compra', 'Guía de despacho', 'Cartones', 'SKU (original)', 'N° SKU', 'CD de picking', 'Creado por', 'Tipo reclamo', 'Subtipo', 'Responsable', 'Situación del caso', 'Otras situaciones detectadas', 'SERNAC', 'Mensaje del cliente', 'Descripción del caso'],
    ...r.reclamos.map((x) => [x.codigo, x.estado, x.fecha_reclamo, x.fecha_cierre, x.fecha_compromiso, x.antiguedad ?? '', x.diasCierre ?? '', x.id_externo, x.oc, x.guia, x.cartones, x.skus_texto, x.nSkus, x.cdsPick, x.creado_por, x.tipo, x.subtipo, x.responsable, x.situacion, x.etiquetas, x.sernac ? 'Sí' : '', x.mensaje, x.descripcion])];
  const det = [['Código', 'Estado', 'Fecha reclamo', 'Fecha compromiso', 'Orden de compra', 'Guía de despacho', 'Cartones', 'SKU', 'Clase', 'Veces en el reclamo', 'Descripción', 'Depto', 'Logística OSR',
    `CD de picking (${r.ventana} días antes)`, '% del picking en ese CD', 'Picking por CD (u.)', `Stock hoy (Base ${r.base?.fecha || '—'})`, 'Stock por CD hoy', 'Situación del SKU en el sistema', 'SKU nombrado en la descripción', 'Unidades faltantes según la descripción', 'Situación del caso', 'Otras situaciones detectadas', 'SERNAC', 'Subtipo', 'Responsable', 'Creado por', 'Descripción del caso'],
    ...r.detalle.map((x) => [x.codigo, x.estado, x.fecha_reclamo, x.fecha_compromiso, x.oc, x.guia, x.cartones, x.sku, x.clase, x.veces, x.desc, x.depto, x.log, x.cdPick, pc(x.pctCdPick), x.cdsPick, x.stockHoy ?? '', x.stockCds, x.estadoSku, x.mencionado ? 'Sí' : '', x.uTexto ?? '', x.situacion, x.etiquetas, x.sernac ? 'Sí' : '', x.subtipo, x.responsable, x.creado_por, x.descripcion])];
  const sk = [['SKU', 'Descripción', 'Depto', 'Logística OSR', 'Reclamos', 'Unidades reclamadas', 'Abiertos', 'CD de picking (reclamos)', 'Stock hoy', 'Stock por CD hoy'],
    ...r.topSkus.map((x) => [x.sku, x.desc, x.depto, x.log, x.reclamos, x.unidades, x.abiertos, x.cdPick, x.stockHoy ?? '', x.stockCds])];
  const cd = [['CD de picking', 'Líneas SKU reclamadas', 'De reclamos abiertos', 'Pickeado en más de un CD'], ...r.porCd.map((x) => [x.k, x.n, x.abiertos, x.multi])];
  return {
    buffer: libro([['Reclamos', rec, [22, 9, 12, 12, 12, 8, 8, 13, 13, 16, 18, 24, 6, 16, 26, 12, 20, 18, 30, 40, 8, 50, 80]], ['Detalle por SKU', det, [22, 9, 12, 12, 13, 16, 18, 12, 11, 8, 34, 22, 8, 16, 10, 26, 10, 26, 30, 10, 10, 30, 40, 8, 20, 18, 26, 80]],
      ['SKU reclamados', sk, [12, 34, 22, 8, 9, 10, 9, 22, 10, 26]], ['Por CD', cd, [18, 14, 14, 16]],
      ...(tz.cargado ? [['Trazabilidad Active', [['Código', 'Estado', 'Fecha reclamo', 'SKU', 'Cartón', 'Encontrado en Active', 'Orden (Active)', 'SKU reclamado empacado en el cartón', 'SKU empacados en el cartón',
        'Pick', 'Pack', 'LOAD', 'Turno del Pick', 'Turno del LOAD', 'Mismo día y turno', 'Usuarios entre Pack y LOAD', 'Quiénes', 'Cancelado', 'Detalle cancelación', 'Alertas', 'Situación del caso'],
        ...tz.filas.map((x) => [x.codigo, x.estado, x.fecha_reclamo, x.sku, x.cartones, x.encontrado ? 'Sí' : 'No', x.orden || '', x.skuEmpacado === true ? 'Sí' : x.skuEmpacado === false ? 'No' : '', x.skusEmpacados || '',
          x.pick || '', x.pack || '', x.load || '', x.turnoPick || '', x.turnoLoad || '', x.mismoDiaTurno === true ? 'Sí' : x.mismoDiaTurno === false ? 'No' : '', x.usuariosEntre ?? '', x.listaUsuarios || '',
          x.cancelado ? 'Sí' : '', x.detalleCancel || '', x.alertas || '', x.situacion || ''])], [22, 9, 12, 12, 16, 9, 14, 10, 24, 30, 26, 26, 16, 16, 9, 9, 30, 9, 26, 50, 30]]] : [])]),
    nombre: `Reclamos_clientes_${r.hoy}.xlsx`,
  };
}
