// Operación · CTL: los CTL pendientes de todas las bodegas (tabla 100.dbo.CTL_PENDIENTES_TODES del servidor de reportes, la
// misma de la consulta «CTL» del Excel). Una fila por ASN con su CTL, solicitud, bodega, local de procedencia, tipo (T / C),
// unidades, fecha y hora (FECPRO + HORPRO) y usuario. Es una tabla chica (decenas de filas): se lee en vivo, con 5 min de caché.
// Cada ASN se cruza con lo almacenado (ALM_USER) y con la foto de pendientes por almacenar, para ver si el CTL sigue abierto
// aunque la mercadería ya se recibió o almacenó en Active.
import { q } from '../db.js';
import { leerVistaCct } from '../import/pedidosSql.js';

const VISTA = () => (process.env.CTL_SQL_VISTA || '').trim() || 'dbo.CTL_PENDIENTES_TODES';
const BASE = () => (process.env.CTL_SQL_DB || '').trim() || '100';
const CACHE_MS = 5 * 60e3;
let cache = null;

const txt = (v) => (v === null || v === undefined ? null : String(v).trim() || null);
const num = (v) => (v === null || v === undefined || v === '' ? 0 : Number(v) || 0);
// FECPRO (AAAAMMDD) + HORPRO (HHMMSS, sin ceros a la izquierda) → 'AAAA-MM-DD HH:MM:SS'
function fechaDe(fecpro, horpro) {
  const f = String(fecpro || '').replace(/\D/g, '');
  if (f.length !== 8) return null;
  const h = String(horpro ?? '').replace(/\D/g, '').padStart(6, '0').slice(-6);
  return `${f.slice(0, 4)}-${f.slice(4, 6)}-${f.slice(6, 8)} ${h.slice(0, 2)}:${h.slice(2, 4)}:${h.slice(4, 6)}`;
}
const hDe = (s) => (s ? new Date(s.replace(' ', 'T')).getTime() : null);

export const SITUACIONES = [
  ['almacenado', 'Almacenado completo', 'Todo lo del ASN ya está almacenado en Active: el CTL sigue abierto sin necesidad.'],
  ['parcial', 'Almacenado parcial', 'Una parte del ASN está almacenada y otra no (o sigue por almacenar).'],
  ['por_almacenar', 'Recibido, por almacenar', 'El ASN está en la foto de pendientes por almacenar, sin almacenamiento aún.'],
  ['sin_recepcion', 'Sin recepción registrada', 'No aparece en lo almacenado ni en lo pendiente por almacenar: aún no se recibe (o no tiene iLPN con ASN).'],
];

async function leer(fresco) {
  if (!fresco && cache && Date.now() - cache.t < CACHE_MS) return cache;
  const t0 = Date.now();
  const { filas } = await leerVistaCct(VISTA(), '', BASE());
  cache = { t: Date.now(), segundos: Math.round((Date.now() - t0) / 100) / 10, filas };
  return cache;
}

/**
 * CD al que corresponde lo que está en la foto de pendientes por almacenar, por ASN y SKU:
 *  1. stock: el SKU se almacena donde ya tiene stock, el CD con más unidades del SKU en la Base de stock vigente;
 *  2. depto: SKU nuevo (sin stock), el CD asignado a su depto, el CD con más unidades del depto en la Base (sin el OSR,
 *     que se abastece por demanda);
 *  3. active: si no hay ninguno de los dos, la columna CD de la foto de pendientes, si viene.
 * Devuelve Map asn → [{ cd, u, fuentes: { stock, depto, active, sin } }] de mayor a menor (unidades por fuente).
 */
const OSR_CD = () => (process.env.CD_OSR || 'OSR').toUpperCase();
async function cdsPendientes(asns) {
  if (!asns.length) return new Map();
  const { rows: P } = await q(`SELECT asn, sku, NULLIF(trim(cd), '') AS cd, substring(coalesce(depto, desc_depto, '') from '^[0-9]+') AS dep, SUM(qty)::int AS u
     FROM alm_pendiente WHERE carga_id = (SELECT max(id) FROM cargas WHERE tipo = 'pendiente') AND asn = ANY($1) GROUP BY 1, 2, 3, 4`, [asns]);
  const skus = [...new Set(P.map((x) => x.sku).filter(Boolean))];
  const ultima = `(SELECT id FROM gestion.cargas WHERE tipo = 'INICIO' ORDER BY fecha DESC, id DESC LIMIT 1)`;
  const vacio = { rows: [] };
  const [{ rows: S }, { rows: D }] = await Promise.all([
    skus.length ? q(`SELECT DISTINCT ON (sku) sku, cd FROM (SELECT sku, cd, SUM(qty) AS u FROM gestion.stock WHERE carga_id = ${ultima} AND sku = ANY($1) AND qty > 0 GROUP BY 1, 2) s
      ORDER BY sku, u DESC`, [skus]).catch(() => vacio) : vacio,
    q(`SELECT DISTINCT ON (dep) dep, cd FROM (SELECT substring(depto from '^[0-9]+') AS dep, cd, SUM(qty) AS u FROM gestion.stock
        WHERE carga_id = ${ultima} AND qty > 0 AND upper(cd) <> $1 GROUP BY 1, 2) s WHERE dep IS NOT NULL ORDER BY dep, u DESC`, [OSR_CD()]).catch(() => vacio),
  ]);
  const cdSku = new Map(S.map((x) => [x.sku, x.cd])), cdDep = new Map(D.map((x) => [x.dep, x.cd]));
  const out = new Map();
  for (const x of P) {
    const [cd, fuente] = cdSku.has(x.sku) ? [cdSku.get(x.sku), 'stock'] : x.dep && cdDep.has(x.dep) ? [cdDep.get(x.dep), 'depto'] : x.cd ? [x.cd, 'active'] : ['Sin CD', 'sin'];
    const m = out.get(x.asn) || out.set(x.asn, new Map()).get(x.asn);
    const o = m.get(cd) || m.set(cd, { cd, u: 0, fuentes: {} }).get(cd);
    o.u += x.u || 0; o.fuentes[fuente] = (o.fuentes[fuente] || 0) + (x.u || 0);
  }
  return new Map([...out].map(([asn, m]) => [asn, [...m.values()].sort((a, b) => b.u - a.u)]));
}

export async function ctlPendientes({ fresco = false } = {}) {
  const L = await leer(fresco);
  const ahora = Date.now();
  const base = L.filas.map((r) => {
    const fecha = fechaDe(r.FECPRO, r.HORPRO);
    return {
      asn: txt(r.NUMASN), solicitud: txt(r.NUMSOL), ctl: txt(r.NUMCTL), bodega: txt(r.CODBOD), local: txt(r.LOCAL), localOrigen: txt(r.LOCPRO),
      tipo: txt(r.INDPRO), estado: txt(r.ESTPRO), u: num(r.CANUNI ?? r.QTY), fecha, horas: fecha ? Math.max(0, (ahora - hDe(fecha)) / 3600e3) : null, usuario: txt(r.USUPRO),
    };
  });
  // cruce con Active: lo almacenado (ALM_USER) y la última foto de pendientes por almacenar, por ASN
  const asns = [...new Set(base.map((x) => x.asn).filter(Boolean))];
  const [{ rows: A }, { rows: P }] = asns.length ? await Promise.all([
    q(`SELECT asn, COUNT(DISTINCT lpn)::int AS lpn, SUM(qty)::int AS u, to_char(max(f_mod), 'YYYY-MM-DD HH24:MI') AS ult FROM recepcion_almacenado WHERE asn = ANY($1) GROUP BY 1`, [asns]),
    q(`SELECT asn, COUNT(DISTINCT ilpn)::int AS ilpn, SUM(qty)::int AS u, string_agg(DISTINCT zona, ', ') AS zonas FROM alm_pendiente
       WHERE carga_id = (SELECT max(id) FROM cargas WHERE tipo = 'pendiente') AND asn = ANY($1) GROUP BY 1`, [asns]),
  ]) : [{ rows: [] }, { rows: [] }];
  const alm = new Map(A.map((x) => [x.asn, x])), pen = new Map(P.map((x) => [x.asn, x]));
  const pendCd = await cdsPendientes(asns);
  const filas = base.map((x) => {
    const a = alm.get(x.asn), p = pen.get(x.asn);
    const uA = a?.u || 0, uP = p?.u || 0;
    const sit = uA >= x.u && x.u > 0 && !uP ? 'almacenado' : uA > 0 ? 'parcial' : uP > 0 ? 'por_almacenar' : 'sin_recepcion';
    // por almacenar = lo que falta del ASN (unidades − almacenado); de eso, parte está en la foto de pendientes y el resto no aparece en Active
    const faltaU = Math.max(0, x.u - uA);
    return { ...x, almU: uA, almLpn: a?.lpn || 0, almUlt: a?.ult || null, penU: uP, penIlpn: p?.ilpn || 0, penZonas: p?.zonas || null,
      faltaU, enPendU: Math.min(uP, faltaU), sinRastroU: Math.max(0, faltaU - uP), sit, pendCd: pendCd.get(x.asn) || [] };
  }).sort((a, b) => (b.horas ?? 0) - (a.horas ?? 0));

  const agrupar = (clave) => {
    const m = new Map();
    for (const x of filas) {
      const k = clave(x) ?? '(sin dato)';
      const o = m.get(k) || m.set(k, { k, asn: 0, u: 0, ctl: new Set(), horasMax: 0, sit: {} }).get(k);
      o.asn++; o.u += x.u; o.ctl.add(x.ctl); o.horasMax = Math.max(o.horasMax, x.horas || 0); o.sit[x.sit] = (o.sit[x.sit] || 0) + 1;
    }
    return [...m.values()].map((o) => ({ ...o, ctl: o.ctl.size })).sort((a, b) => b.u - a.u);
  };
  // un CTL agrupa varios ASN: fecha más antigua, unidades, situación de sus ASN
  const porCtl = new Map();
  for (const x of filas) {
    const o = porCtl.get(x.ctl) || porCtl.set(x.ctl, { ctl: x.ctl, tipo: x.tipo, bodega: x.bodega, locales: new Set(), usuarios: new Set(), asn: 0, u: 0, almU: 0, penU: 0, faltaU: 0, enPendU: 0, sinRastroU: 0, fecha: x.fecha, horas: x.horas, sit: {} }).get(x.ctl);
    o.asn++; o.u += x.u; o.almU += Math.min(x.almU, x.u); o.penU += x.penU; o.faltaU += x.faltaU; o.enPendU += x.enPendU; o.sinRastroU += x.sinRastroU; o.locales.add(x.localOrigen); o.usuarios.add(x.usuario); o.sit[x.sit] = (o.sit[x.sit] || 0) + 1;
    if (x.fecha && (!o.fecha || x.fecha < o.fecha)) { o.fecha = x.fecha; o.horas = x.horas; }
    // CD de lo pendiente: suma de los CD de sus ASN
    o.cdMap ||= new Map();
    for (const c of x.pendCd) {
      const e = o.cdMap.get(c.cd) || o.cdMap.set(c.cd, { cd: c.cd, u: 0, fuentes: {} }).get(c.cd);
      e.u += c.u; for (const [f, u] of Object.entries(c.fuentes)) e.fuentes[f] = (e.fuentes[f] || 0) + u;
    }
  }
  for (const o of porCtl.values()) { o.pendCd = [...o.cdMap.values()].sort((a, b) => b.u - a.u); delete o.cdMap; }
  const tot = { asn: filas.length, ctl: porCtl.size, u: filas.reduce((s, x) => s + x.u, 0), horasMax: filas[0]?.horas ?? null,
    sit: Object.fromEntries(SITUACIONES.map(([k]) => [k, { asn: filas.filter((x) => x.sit === k).length, u: filas.filter((x) => x.sit === k).reduce((s, x) => s + x.u, 0) }])) };
  return {
    leido: L.t, segundos: L.segundos, vista: `${BASE()}.${VISTA()}`, situaciones: SITUACIONES.map(([k, n, a]) => ({ k, n, a })), tot, filas,
    porCtl: [...porCtl.values()].map((o) => ({ ...o, locales: [...o.locales].filter(Boolean).join(', '), usuarios: [...o.usuarios].filter(Boolean).join(', ') })).sort((a, b) => (b.horas ?? 0) - (a.horas ?? 0)),
    porTipo: agrupar((x) => x.tipo), porBodega: agrupar((x) => x.bodega), porLocal: agrupar((x) => x.localOrigen), porUsuario: agrupar((x) => x.usuario),
  };
}
