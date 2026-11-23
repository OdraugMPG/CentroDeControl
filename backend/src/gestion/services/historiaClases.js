// Optimización ABC: evolución de cómo se reparten las clases en cada CD, Base por Base.
// Cada Base se clasifica con la configuración guardada en ABC / XYZ y la demanda conocida hasta ese día; se resume una vez
// por Base y configuración en abc_hist_cd. El cálculo de las Bases que faltan corre en segundo plano.
import { q } from '../db.js';
import { leerParametros } from './parametros.js';
import { filasDeCarga } from './stock.js';
import { clasificacionActual } from './abcXyz.js';
import { TODOS } from '../engine/abcXyz.js';

/** Configuración vigente de la clasificación: si cambia, la historia se calcula de nuevo. */
async function claveConfig() {
  const [{ rows }, p] = await Promise.all([q('SELECT criterio, xyz_metodo, fuente, tipo_picking FROM abc_xyz LIMIT 1'), leerParametros()]);
  const g = rows[0] || {};
  return [g.criterio || 'unidades', g.xyz_metodo || 'rotacion', g.fuente || 'picking', g.tipo_picking || 'todos', p.abcA, p.abcB, p.xyzRotX, p.xyzSemX, p.xyzSemY].join('|');
}

/** Ubicaciones y unidades por clase en cada CD (mismo criterio que la tabla de Optimización ABC). */
function distribucion(filas, clase) {
  const sk = new Map(), skuEnUb = new Map(), porCd = new Map();
  const cdDe = (cd) => porCd.get(cd) || porCd.set(cd, { cd, skus: 0, uni: 0, uniA: 0, uniB: 0, uniC: 0, ubic: 0, ubicA: 0, ubicB: 0, ubicC: 0, ubicCz: 0 }).get(cd);
  for (const r of filas) {
    const k = r.cd + '|' + r.sku;
    let x = sk.get(k);
    if (!x) { const c = clase.get(r.sku); x = { cd: r.cd, abc: c?.abc || 'C', matriz: c?.matriz || 'CZ', uni: 0, ubic: new Set() }; sk.set(k, x); }
    x.uni += r.qty;
    x.ubic.add(r.ubic);
    const ku = r.cd + '|' + r.ubic;
    if (!skuEnUb.has(ku)) skuEnUb.set(ku, new Set());
    skuEnUb.get(ku).add(r.sku);
  }
  const claseUb = new Map();
  for (const x of sk.values()) {
    const c = cdDe(x.cd);
    c.skus++; c.uni += x.uni; c['uni' + x.abc] += x.uni;
    for (const u of x.ubic) { const ku = x.cd + '|' + u; if (!claseUb.has(ku) || x.abc < claseUb.get(ku)) claseUb.set(ku, x.abc); }
  }
  for (const [ku, a] of claseUb) {
    const c = cdDe(ku.split('|')[0]);
    c.ubic++; c['ubic' + a]++;
    if ([...skuEnUb.get(ku)].every((s) => (clase.get(s)?.matriz || 'CZ') === 'CZ')) c.ubicCz++;
  }
  return [...porCd.values()];
}

let calculando = null;
/** Calcula en segundo plano las Bases que faltan para la configuración. */
function completar(config, faltan) {
  if (calculando) return;
  calculando = (async () => {
    for (const c of faltan) {
      try {
        const d = await clasificacionActual(c.fecha);
        if (d.carga.id !== c.id) continue;
        const clase = new Map(d.grupos.get(TODOS).map((x) => [x.sku, x]));
        const filas = (await filasDeCarga(c.id)).filter((r) => r.cd && r.sku && r.ubic && r.qty > 0);
        const l = distribucion(filas, clase);
        const col = (k) => l.map((x) => x[k]);
        await q(`INSERT INTO abc_hist_cd (carga_id, config, cd, skus, uni, uni_a, uni_b, uni_c, ubic, ubic_a, ubic_b, ubic_c, ubic_cz)
          SELECT $1, $2, * FROM unnest($3::text[], $4::int[], $5::numeric[], $6::numeric[], $7::numeric[], $8::numeric[], $9::int[], $10::int[], $11::int[], $12::int[], $13::int[])
          ON CONFLICT (carga_id, config, cd) DO UPDATE SET skus = EXCLUDED.skus, uni = EXCLUDED.uni, uni_a = EXCLUDED.uni_a, uni_b = EXCLUDED.uni_b, uni_c = EXCLUDED.uni_c,
            ubic = EXCLUDED.ubic, ubic_a = EXCLUDED.ubic_a, ubic_b = EXCLUDED.ubic_b, ubic_c = EXCLUDED.ubic_c, ubic_cz = EXCLUDED.ubic_cz`,
        [c.id, config, col('cd'), col('skus'), col('uni'), col('uniA'), col('uniB'), col('uniC'), col('ubic'), col('ubicA'), col('ubicB'), col('ubicC'), col('ubicCz')]);
      } catch (e) {
        console.error(`[historia ABC] Base del ${c.fecha}: ${e.message}`);
      }
    }
  })().finally(() => { calculando = null; });
}

/** Evolución por Base y CD; `pendientes` = Bases que aún se están calculando (la vista vuelve a preguntar). */
export async function historiaClases() {
  const config = await claveConfig();
  const { rows: cargas } = await q("SELECT DISTINCT ON (fecha) id, fecha::text AS fecha FROM cargas WHERE tipo = 'INICIO' ORDER BY fecha, id DESC");
  const { rows: hechas } = await q('SELECT DISTINCT carga_id FROM abc_hist_cd WHERE config = $1', [config]);
  const ya = new Set(hechas.map((r) => r.carga_id));
  const faltan = cargas.filter((c) => !ya.has(c.id)).reverse();   // primero las más recientes
  if (faltan.length) completar(config, faltan);
  const { rows } = await q(`SELECT c.fecha::text AS fecha, h.cd, h.skus, h.uni::float AS uni, h.uni_a::float AS "uniA", h.uni_b::float AS "uniB", h.uni_c::float AS "uniC",
      h.ubic, h.ubic_a AS "ubicA", h.ubic_b AS "ubicB", h.ubic_c AS "ubicC", h.ubic_cz AS "ubicCz"
    FROM abc_hist_cd h JOIN cargas c ON c.id = h.carga_id WHERE h.config = $1 AND h.carga_id = ANY($2::int[]) ORDER BY c.fecha, h.cd`, [config, cargas.map((c) => c.id)]);
  const [criterio, metodo, fuente, tipo] = config.split('|');
  return { config: { criterio, metodo, fuente, tipo }, filas: rows, bases: cargas.length, pendientes: faltan.length };
}
