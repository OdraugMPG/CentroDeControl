// Alarma de cartones detenidos (Flujo de pedidos): un cartón está detenido cuando lleva en su etapa actual más de
// cartonAlertaMin (rojo) o cartonAvisoMin (amarillo) desde su último movimiento (F_MOD). Solo aplica a las fases del área
// (Picking, Consolidación y Empaque), no a Despacho, y no a Picking pendiente, donde la espera es la cola normal de la ola. Se calcula sobre la foto en vivo (snapshot) que ya tiene la aplicación.

export const ETAPA_EXCLUIDA = '01_Picking_Pendiente';
export const FASES_ALARMA = ['Picking', 'Consolidación', 'Empaque'];
const CLAVE_ACK = 'alarmaCartones:ack';
const CLAVE_SONADOS = 'alarmaCartones:sonados';
const CLAVE_SONIDO = 'alarmaCartones:sonido';

const leer = (k, def) => { try { const v = localStorage.getItem(k); return v === null ? def : JSON.parse(v); } catch { return def; } };
const guardar = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* sin almacenamiento */ } };

/** Cartones detenidos de la foto: por cartón y etapa, por operación y por celda (operación × etapa) */
export function cartonesDetenidos(snap, parametros = {}, etapas = []) {
  const rojoMin = Number(parametros.cartonAlertaMin) || 120, avisoMin = Number(parametros.cartonAvisoMin) || 90;
  const vacio = { rojoMin, avisoMin, cartones: [], rojos: [], amarillos: [], porOp: {}, porCelda: {}, claves: new Map() };
  if (!snap?.pedidos?.length || !snap.corte) return vacio;
  // un cartón en una etapa: su último movimiento es el F_MOD más reciente de sus tareas (sin cartón, se agrupa por orden)
  const faseDe = new Map((etapas || []).map((e) => [e.area, e.fase]));
  const aplica = (a) => a !== ETAPA_EXCLUIDA && FASES_ALARMA.includes(faseDe.get(a));
  const g = new Map();
  for (const r of snap.pedidos) {
    if (!r.t || !aplica(r.area)) continue;
    const carton = r.carton || null, id = carton || `Orden ${r.orden || '—'}`;
    const k = `${id}|${r.area}`;
    const o = g.get(k) || g.set(k, { k, carton, id, area: r.area, t: 0, qty: 0, ops: new Set(), ordenes: new Set() }).get(k);
    o.t = Math.max(o.t, r.t); o.qty += r.qty || 0; o.ops.add(r.operacion || '(sin operación)'); if (r.orden) o.ordenes.add(r.orden);
  }
  const cartones = [...g.values()].map((o) => ({ ...o, min: Math.round((snap.corte - o.t) / 60000), ops: [...o.ops], ordenes: [...o.ordenes] }))
    .filter((o) => o.min >= avisoMin).map((o) => ({ ...o, nivel: o.min >= rojoMin ? 'rojo' : 'amarillo' }))
    .sort((a, b) => b.min - a.min);
  const porOp = {}, porCelda = {};
  for (const c of cartones) for (const op of c.ops) {
    const x = porOp[op] || (porOp[op] = { rojo: 0, amarillo: 0, max: 0 });
    x[c.nivel]++; x.max = Math.max(x.max, c.min);
    const ce = porCelda[`${op}|${c.area}`] || (porCelda[`${op}|${c.area}`] = { rojo: 0, amarillo: 0, max: 0 });
    ce[c.nivel]++; ce.max = Math.max(ce.max, c.min);
  }
  return { rojoMin, avisoMin, cartones, rojos: cartones.filter((c) => c.nivel === 'rojo'), amarillos: cartones.filter((c) => c.nivel === 'amarillo'),
    porOp, porCelda, claves: new Map(cartones.map((c) => [c.k, c])) };
}

// ---- reconocimiento («Entendido») y cartones que ya sonaron: se guardan en este navegador ----
export const pendientesDeAck = (rojos) => { const ack = new Set(leer(CLAVE_ACK, [])); return rojos.filter((c) => !ack.has(c.k)); };
export const reconocer = (rojos) => guardar(CLAVE_ACK, rojos.map((c) => c.k));
/** Rojos que aún no han sonado en este navegador */
export const sinSonar = (rojos) => { const ya = new Set(leer(CLAVE_SONADOS, [])); return rojos.filter((c) => !ya.has(c.k)); };
/** Marca los rojos actuales como sonados (la lista se limpia a los rojos actuales) */
export const marcarSonados = (rojos) => guardar(CLAVE_SONADOS, rojos.map((c) => c.k));

// ---- sonido: tono generado por el navegador (sin archivos). El navegador exige un clic previo para reproducir audio ----
export const sonidoActivo = () => leer(CLAVE_SONIDO, false) === true;
let ctx = null;
const audio = () => {
  if (!ctx) { const A = window.AudioContext || window.webkitAudioContext; if (!A) return null; ctx = new A(); }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  return ctx;
};
// tras recargar la página, el primer clic en cualquier parte reactiva el audio
if (typeof document !== 'undefined') document.addEventListener('pointerdown', () => { if (sonidoActivo()) audio(); }, { once: true, capture: true });
/** El sonido está activado pero el navegador aún no lo permite (falta un clic en la página tras recargarla) */
export const audioBloqueado = () => sonidoActivo() && (!ctx || ctx.state !== 'running');
export function activarSonido(si) { guardar(CLAVE_SONIDO, !!si); if (si) { audio(); sonar(1); } }
/** Tres pulsos de dos tonos (≈1,5 s); veces = repeticiones del patrón */
export function sonar(veces = 1) {
  const c = sonidoActivo() ? audio() : null;
  if (!c || c.state !== 'running') return false;
  let t = c.currentTime + 0.05;
  for (let v = 0; v < veces; v++) for (let i = 0; i < 3; i++) for (const [f, d] of [[880, 0.16], [660, 0.16]]) {
    const o = c.createOscillator(), gn = c.createGain();
    o.type = 'square'; o.frequency.value = f;
    gn.gain.setValueAtTime(0.0001, t); gn.gain.exponentialRampToValueAtTime(0.18, t + 0.02); gn.gain.exponentialRampToValueAtTime(0.0001, t + d);
    o.connect(gn).connect(c.destination); o.start(t); o.stop(t + d + 0.02);
    t += d + 0.04;
  }
  return true;
}
