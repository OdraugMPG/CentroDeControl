import React, { useEffect, useMemo, useRef, useState } from 'react';
import { fmt } from './api.js';

// Vista 3D del layout del CD destino dibujada en canvas (proyección ortográfica, sin librerías): cada ubicación es un cubo
// en su pasillo, su bahía (con su lado), su nivel y su posición.
// Fila de datos: [ubicación, piso, pasillo, bahía, nivel, posición, clase simulada, SKU sim., unidades sim., capacidad,
//                 clase actual, SKU actuales, unidades actuales]
// clases de la matriz en orden de prioridad, de verde (AX) a rojo (CZ)
const ORDEN = ['AX', 'AY', 'AZ', 'BX', 'BY', 'BZ', 'CX', 'CY', 'CZ'];
const COL = { AX: '#1a7f4b', AY: '#3c9a52', AZ: '#73b35a', BX: '#a9c94f', BY: '#e0c341', BZ: '#e9a23b', CX: '#e47d36', CY: '#d35a33', CZ: '#b63a30' };
const COL_CAMBIO = { Mejora: '#2f9e5e', Igual: '#9aa3ad', Baja: '#cc4b3f', Nuevo: '#3b82d6', 'Se vacía': '#5b6470' };
const VISTAS = { general: { yaw: -0.62, pitch: 0.58 }, aerea: { yaw: 1.59, pitch: 1.38 }, pasillos: { yaw: -1.32, pitch: 0.3 } };
const MODOS = [['sim', 'Clase simulada'], ['act', 'Clase actual'], ['ocup', 'Ocupación de unidades'], ['cambio', 'Cambio de clase']];

const hexRgb = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const tono = (h, f) => { const [r, g, b] = hexRgb(h); const c = (v) => Math.round(f >= 1 ? v + (255 - v) * (f - 1) : v * f); return `rgb(${c(r)},${c(g)},${c(b)})`; };
const mezcla = (a, b, t) => { const x = hexRgb(a), y = hexRgb(b); return '#' + x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join(''); };
const dentro = (pt, poly) => {
  let ok = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) ok = !ok;
  }
  return ok;
};

const polyEn = (ctx, pts) => { ctx.beginPath(); pts.forEach(([a, b], i) => (i ? ctx.lineTo(a, b) : ctx.moveTo(a, b))); ctx.closePath(); };
/** Un cubo ya proyectado: caras [[puntos, factor de luz]], color base (null = vacío) y si es no utilizable. */
function pintarCubo(ctx, it, vacio) {
  if (it.noUtil) ctx.globalAlpha = 0.55;
  for (const [pts, f] of it.caras) {
    polyEn(ctx, pts);
    if (it.base) { ctx.fillStyle = tono(it.base, f); ctx.fill(); ctx.strokeStyle = tono(it.base, 0.62); ctx.lineWidth = 0.5; ctx.stroke(); }
    else { ctx.globalAlpha = 0.18; ctx.fillStyle = vacio; ctx.fill(); ctx.globalAlpha = 0.5; ctx.strokeStyle = vacio; ctx.lineWidth = 0.4; ctx.stroke(); ctx.globalAlpha = 1; }
  }
  ctx.globalAlpha = 1;
}
// ---- vista realista: estructura del rack (pilares azules, vigas naranjas) y cajas de cartón con la etiqueta de la clase ----
const AZUL_RACK = '#2f5fb3', NARANJA_VIGA = '#e8862a', CARTON = '#c99a62', BARRA = '#6b7280';
/** Caras visibles de una caja (x, y, z) → (x1, y1, z1) según el ángulo de la cámara, con su factor de luz. */
function carasCaja(P, sp, sy, cy, x, y, z, x1, y1, z1) {
  const c = [];
  if (sp > 0) c.push([[P(x, y1, z), P(x1, y1, z), P(x1, y1, z1), P(x, y1, z1)], 1.14]);
  if (sy > 0) c.push([[P(x1, y, z), P(x1, y1, z), P(x1, y1, z1), P(x1, y, z1)], 0.86]);
  else c.push([[P(x, y, z), P(x, y1, z), P(x, y1, z1), P(x, y, z1)], 0.86]);
  if (cy > 0) c.push([[P(x, y, z1), P(x1, y, z1), P(x1, y1, z1), P(x, y1, z1)], 0.72]);
  else c.push([[P(x, y, z), P(x1, y, z), P(x1, y1, z), P(x, y1, z)], 0.72]);
  return c;
}
/**
 * Una ubicación en la vista realista. Rack: pilares en el inicio y el fin del tramo y vigas bajo la repisa, adelante y atrás;
 * con stock, una caja de cartón con una etiqueta del color de la clase (o del modo elegido); vacía, solo la repisa.
 * Zonas de colgado: una barra con prendas del color de la clase.
 */
function pintarRealista(ctx, it, R) {
  const { P, sp, sy, cy, esc } = R, k = it.k;
  const x = k.x, y = k.y, z = k.z, x1 = x + k.dx / 0.86, zf = z, zb = z + 0.86;
  const lw = Math.max(0.7, Math.min(4, esc * 0.055));
  const seg = (a, b, col, w) => { ctx.strokeStyle = col; ctx.lineWidth = w; ctx.beginPath(); ctx.moveTo(...a); ctx.lineTo(...b); ctx.stroke(); };
  ctx.lineCap = 'butt';
  if (k.colgado) {
    const zm = z + 0.43;
    seg(P(x, y, zm), P(x, y + 1, zm), AZUL_RACK, lw);
    seg(P(x, y + 0.92, zm), P(x1, y + 0.92, zm), BARRA, lw * 0.9);
    if (it.base) {
      if (it.noUtil) ctx.globalAlpha = 0.55;
      for (let i = 0; i < 3; i++) {
        const xi = x + ((i + 0.5) * (x1 - x)) / 3, w = (x1 - x) / 7;
        polyEn(ctx, [P(xi - w, y + 0.88, zm - 0.2), P(xi + w, y + 0.88, zm - 0.2), P(xi + w * 1.3, y + 0.22, zm), P(xi - w * 1.3, y + 0.22, zm)]);
        ctx.fillStyle = tono(it.base, i % 2 ? 0.88 : 1.06); ctx.fill();
      }
      ctx.globalAlpha = 1;
    }
    return;
  }
  // repisa (plano de la viga) y vigas adelante y atrás
  // repisa: las no utilizables (estado del maestro) con un gris más marcado y sin caja
  polyEn(ctx, [P(x, y, zf), P(x1, y, zf), P(x1, y, zb), P(x, y, zb)]);
  ctx.fillStyle = it.noUtil ? 'rgba(150,158,168,.45)' : 'rgba(120,130,140,.12)'; ctx.fill();
  for (const zz of [zb, zf]) seg(P(x, y, zz), P(x1, y, zz), NARANJA_VIGA, lw * 0.85);
  // pilares en las cuatro esquinas del tramo (el siguiente tramo comparte los de su inicio)
  for (const zz of [zb, zf]) for (const xx of [x, x1]) seg(P(xx, y, zz), P(xx, y + 1, zz), AZUL_RACK, lw);
  if (!it.base || it.noUtil) return;
  // caja de cartón sobre la repisa
  const bx = x + 0.06, bx1 = x1 - 0.06, by = y + 0.03, by1 = y + 0.76, bz = z + 0.07, bz1 = zb - 0.07;
  for (const [pts, f] of carasCaja(P, sp, sy, cy, bx, by, bz, bx1, by1, bz1)) {
    polyEn(ctx, pts); ctx.fillStyle = tono(CARTON, f); ctx.fill();
    ctx.strokeStyle = tono(CARTON, 0.62); ctx.lineWidth = 0.5; ctx.stroke();
  }
  // cinta sobre la tapa y etiqueta con el color de la clase en la cara que mira a la cámara
  if (sp > 0) { const xm = (bx + bx1) / 2; seg(P(xm, by1, bz), P(xm, by1, bz1), '#e9cf9b', Math.max(0.6, lw * 0.6)); }
  const zl = cy > 0 ? bz1 : bz, lx = bx + (bx1 - bx) * 0.18, lx1 = bx1 - (bx1 - bx) * 0.18;
  polyEn(ctx, [P(lx, by + 0.16, zl), P(lx1, by + 0.16, zl), P(lx1, by + 0.52, zl), P(lx, by + 0.52, zl)]);
  ctx.fillStyle = it.base; ctx.fill();
  ctx.globalAlpha = 1;
}
const cajaDe = (caras) => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [pts] of caras) for (const [a, b] of pts) { if (a < x0) x0 = a; if (a > x1) x1 = a; if (b < y0) y0 = b; if (b > y1) y1 = b; }
  return [x0, y0, x1, y1];
};
// operario: medidas en unidades locales (90 de alto); x de -14 a 68 mirando a la derecha
const OP_ALTO = 90, OP_X0 = -14, OP_X1 = 68;
/**
 * Operario empujando un carro con cajas (de costado), con los pies en (a, b), h píxeles de alto, mirando a dir (1 derecha,
 * -1 izquierda). sw: balanceo del paso (-1 a 1). Pickeando: quieto y con un brazo arriba, hacia la repisa.
 */
function pintarOperario(ctx, a, b, h, dir, sw, pickeando, panel) {
  const s = h / OP_ALTO;
  ctx.save();
  ctx.translate(a, b); ctx.scale(dir * s, s);
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  const AZ = '#2563c9', AZO = '#1b3f86', CAMISA = '#2e7be0', PIEL = '#f2c6a0', NEGRO = '#2b2f36';
  const seg = (p, q, lw, c) => { ctx.strokeStyle = c; ctx.lineWidth = lw; ctx.beginPath(); ctx.moveTo(...p); ctx.lineTo(...q); ctx.stroke(); };
  // sombra en el suelo
  ctx.beginPath(); ctx.ellipse(26, 0, 44, 5, 0, 0, 2 * Math.PI); ctx.fillStyle = 'rgba(0,0,0,.18)'; ctx.fill();
  // carro: plataforma, ruedas y manilla
  ctx.beginPath(); ctx.rect(18, -11, 48, 6); ctx.fillStyle = AZ; ctx.fill(); ctx.strokeStyle = panel; ctx.lineWidth = 1.5; ctx.stroke();
  for (const x of [25, 59]) { ctx.beginPath(); ctx.arc(x, -3.6, 3.8, 0, 2 * Math.PI); ctx.fillStyle = NEGRO; ctx.fill(); ctx.strokeStyle = panel; ctx.lineWidth = 1.2; ctx.stroke(); }
  seg([19, -10], [19, -56], 5.5, panel); seg([19, -56], [14, -58], 5.5, panel);
  seg([19, -10], [19, -56], 3.2, AZO); seg([19, -56], [14, -58], 3.2, AZO);
  // cajas
  const caja = (x, y, w, hh) => {
    ctx.beginPath(); ctx.rect(x, y, w, hh); ctx.fillStyle = '#d8a866'; ctx.fill(); ctx.strokeStyle = '#8a6434'; ctx.lineWidth = 1.2; ctx.stroke();
    seg([x + w / 2, y + 1], [x + w / 2, y + hh * 0.38], 2.2, '#f1d19e');
  };
  caja(22, -33, 22, 22); caja(44, -29, 20, 18); caja(26, -52, 24, 19);
  // operario: piernas, torso, brazos (al manillar o arriba, hacia la repisa) y cabeza con gorro
  const paso = pickeando ? 0 : sw * 9;
  const cad = [0, -40], hom = [5, -66];
  const pies = [[4 + paso, 0], [-6 - paso, 0]];
  const manos = pickeando ? [[15, -88], [16, -54]] : [[15, -56], [13, -54]];
  for (const p of pies) seg(cad, p, 12, panel);
  seg(cad, hom, 19, panel);
  for (const m of manos) seg(hom, m, 9, panel);
  for (const p of pies) { seg(cad, p, 9, AZO); seg([p[0] - 1, -1.5], [p[0] + 5, -1.5], 4, NEGRO); }
  seg(cad, hom, 16, CAMISA);
  for (const m of manos) { seg(hom, m, 6, CAMISA); ctx.beginPath(); ctx.arc(m[0], m[1], 2.8, 0, 2 * Math.PI); ctx.fillStyle = PIEL; ctx.fill(); }
  ctx.beginPath(); ctx.arc(8, -76, 7.5, 0, 2 * Math.PI); ctx.fillStyle = PIEL; ctx.fill(); ctx.strokeStyle = panel; ctx.lineWidth = 1.5; ctx.stroke();
  ctx.beginPath(); ctx.arc(8, -77, 7.9, Math.PI, 2 * Math.PI); ctx.closePath(); ctx.fillStyle = '#1b5fc4'; ctx.fill();
  seg([8, -77.5], [19, -77.5], 3, '#1b5fc4');
  ctx.restore();
}
/** Punto a una distancia d a lo largo de una polilínea [[x, z]…] (y la distancia total). */
function puntoEn(pts, d) {
  for (let i = 1; i < pts.length; i++) {
    const [p0, p1] = [pts[i - 1], pts[i]], l = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
    if (d <= l || i === pts.length - 1) { const k = l ? Math.min(1, Math.max(0, d / l)) : 0; return [p0[0] + (p1[0] - p0[0]) * k, p0[1] + (p1[1] - p0[1]) * k]; }
    d -= l;
  }
  return pts[0];
}

// ruta (opcional): recorrido de un picker sobre el layout = { pts: [ubicación…], s: [segundos de cada pick], t: segundos
// transcurridos, color, nombre }. Se dibuja en una capa aparte (no se redibujan los cubos en cada cuadro de la animación).
// cam / onCam (opcionales): cámara compartida entre dos vistas. pisoRuta: piso que se muestra al cargar una ruta.
export default function Vista3D({ datos, clases, lineaPiso, lineaPasillo = null, skus = null, ruta = null, modoIni = 'sim', cam: camExt = null, onCam = null, pisoRuta = null, alto: H = 560, compacta = false }) {
  const lienzo = useRef(null), capa = useRef(null), caja = useRef(null), dibujados = useRef([]), arrastre = useRef(null), cuadro = useRef(0);
  const [modo, setModo] = useState(modoIni);
  useEffect(() => { setModo(modoIni); }, [modoIni]);
  // en los CD grandes se parte por el primer piso (dibujar decenas de miles de ubicaciones a la vez es lento)
  const [piso, setPiso] = useState(() => (datos.length > 20000 ? [...new Set(datos.map((r) => r[1]))].sort()[0] || '' : ''));
  useEffect(() => { if (pisoRuta != null) setPiso(pisoRuta); }, [pisoRuta]);
  const [ocultar, setOcultar] = useState(false);
  // vista realista (racks, cajas y piso con pasillos marcados) o de análisis (cubos de color); se recuerda en el navegador
  const [realista, setRealistaE] = useState(() => { try { return localStorage.getItem('layout3d:realista') !== '0'; } catch { return true; } });
  const setRealista = (x) => { setRealistaE(x); try { localStorage.setItem('layout3d:realista', x ? '1' : '0'); } catch { /* sin almacenamiento */ } };
  const [dosLados, setDosLados] = useState(true);
  const [verNoUtil, setVerNoUtil] = useState(true);
  // racks de 6 alturas: en CD2 cada bahía trae 6, 12, 18, 30, 36 o 42 niveles = columnas de 6 repisas a lo largo de la
  // bahía (LVL 1-6 la primera columna de abajo hacia arriba, 7-12 la segunda…)
  const [nivHz, setNivHz] = useState(() => Math.max(0, ...datos.map((r) => r[4] || 0)) > 12);
  const ALTURAS = 6;
  // piso físico de cada zona: en CD2 una zona tiene pasillos con otra OPERACION (SEGURIDAD, SEG. Sensible…) que están en el
  // mismo nivel; con zonas en bloques se dibujan en su lugar dentro del bloque de la zona
  const fisDe = useMemo(() => {
    const m = new Map();
    for (const r of datos) { const zn = String(r[2]).replace(/\d+\s*$/, '') || String(r[2]); if (!m.has(zn)) m.set(zn, new Set()); m.get(zn).add(r[1]); }
    return new Map([...m].map(([zn, ps]) => [zn, [...ps].find((x) => /NIVEL/i.test(x)) || [...ps].sort()[0]]));
  }, [datos]);
  // zonas en bloques (CD2): cada nivel con sus zonas una al lado de la otra y la línea transportadora cruzándolas
  const [porZona, setPorZona] = useState(lineaPasillo != null);
  const pisoFis = (r) => (porZona ? fisDe.get(String(r[2]).replace(/\d+\s*$/, '') || String(r[2])) || r[1] : r[1]);
  const pisos = useMemo(() => [...new Set(datos.map(pisoFis))].sort(), [datos, porZona, fisDe]);
  // con zonas en bloques (CD2) la planta se ve con las zonas de izquierda a derecha y los pasillos de arriba hacia abajo
  const AEREA_ZONAS = { yaw: 0, pitch: 1.38 };
  const [camL, setCamL] = useState(() => (lineaPasillo != null ? { ...AEREA_ZONAS, zoom: 1.05, px: 0, py: 0 } : { ...VISTAS.general, zoom: 1, px: 0, py: 0 }));
  const cam = camExt || camL;
  // con cámara compartida, los cambios van al padre (refs: el listener de la rueda se registra una sola vez)
  const camRef = useRef(cam), onCamRef = useRef(onCam);
  camRef.current = cam; onCamRef.current = onCam;
  const setCam = (x) => { const n = typeof x === 'function' ? x(camRef.current) : x; camRef.current = n; if (onCamRef.current) onCamRef.current(n); else setCamL(n); };
  const [tip, setTip] = useState(null);
  const [w, setW] = useState(900);

  // color y etiqueta de cada ubicación según el modo
  const NO_UTIL = '#aeb6c0';
  const colorDe = (r) => {
    if (r[13] === false && !(modo === 'act' && r[10])) return { col: NO_UTIL, txt: 'No utilizable', noUtil: true };
    if (modo === 'sim' || modo === 'act') {
      const c = r[modo === 'sim' ? 6 : 10];
      return c ? { col: COL[c] || '#9aa3ad', txt: c } : null;
    }
    if (modo === 'ocup') {
      if (!r[7] && !r[11]) return null;
      const t = r[9] ? Math.min(1, r[8] / r[9]) : r[8] > 0 ? 1 : 0;
      return { col: mezcla('#d6e6f8', '#1f5fa8', t), txt: `${fmt(t * 100)}%` };
    }
    const s = r[6], a = r[10];
    if (!s && !a) return null;
    const k = !a ? 'Nuevo' : !s ? 'Se vacía' : ORDEN.indexOf(s) < ORDEN.indexOf(a) ? 'Mejora' : ORDEN.indexOf(s) > ORDEN.indexOf(a) ? 'Baja' : 'Igual';
    return { col: COL_CAMBIO[k], txt: k };
  };

  // geometría. Modo normal: pisos uno al lado del otro y, en cada piso, los pasillos en profundidad. Modo por zonas (CD2):
  // cada piso (nivel) debajo del anterior; en cada piso las zonas son bloques uno al lado del otro y, en cada zona, los
  // pasillos 01 → 06 en profundidad, alineados entre zonas; la línea transportadora cruza todas las zonas por el medio del
  // pasillo de la línea (06). En cada pasillo, las bahías a lo largo (con "dos lados", impares a un lado y pares al otro) y
  // los niveles hacia arriba (o en racks de 6 alturas).
  const geo = useMemo(() => {
    const filas = datos.filter((r) => !piso || pisoFis(r) === piso);
    const pisosV = [...new Set(filas.map(pisoFis))].sort();
    const nat = (a, b) => String(a).localeCompare(String(b), 'es', { numeric: true });
    const cubos = [], etiquetas = [], suelos = [], cintas = [], segs = [];
    // para la ruta: cada ubicación en el suelo (x a lo largo del pasillo, z al medio del pasillo) y el largo de cada pasillo
    const ubicPos = new Map(), pasInfo = new Map();
    const paso = 3.3, ANCHO_CINTA = 2.4;
    const numP = (pa) => { const m = String(pa).match(/(\d+)\s*$/); return m ? Number(m[1]) : null; };
    const zonaDe = (pa) => String(pa).replace(/\d+\s*$/, '') || String(pa);
    const esPasilloLinea = (pa) => lineaPasillo != null && numP(pa) === Number(lineaPasillo);
    let alto = 1;

    // dibuja un pasillo (sus dos lados) desde x0 en la profundidad zb; devuelve su largo
    const armarPasillo = (l, x0, zb, sep, ps) => {
      const bah = (lado) => [...new Set(l.filter((r) => !dosLados || (r[3] ?? 0) % 2 === lado).map((r) => r[3] ?? 0))].sort((a, b) => a - b);
      const b0 = bah(0), b1 = bah(1);
      const niveles = [...new Set(l.map((r) => r[4] ?? 0))].sort((a, b) => a - b);
      alto = Math.max(alto, nivHz ? Math.min(ALTURAS, niveles.length) : niveles.length);
      const inicio = new Map(), lvlsDe = new Map();
      let largoP = 1;
      for (const lista of [b0, b1]) {
        let acc = 0;
        for (const b of lista) {
          const lv = [...new Set(l.filter((r) => (r[3] ?? 0) === b).map((r) => r[4] ?? 0))].sort((a, c) => a - c);
          lvlsDe.set(b, lv); inicio.set(b, acc); acc += nivHz ? Math.ceil(lv.length / ALTURAS) + 0.3 : 1;
        }
        largoP = Math.max(largoP, nivHz ? acc : lista.length);
      }
      const pos = new Map();
      for (const r of l) { const k = `${r[3]}|${r[4]}`; if (!pos.has(k)) pos.set(k, []); pos.get(k).push(r[5] ?? 0); }
      for (const v of pos.values()) v.sort((a, b) => a - b);
      const zMedio = dosLados ? zb + (0.86 + sep) / 2 : zb + 1.3;
      for (const r of l) {
        const c = colorDe(r);
        const lado = dosLados ? (r[3] ?? 0) % 2 : 0;
        const ps2 = pos.get(`${r[3]}|${r[4]}`), np = ps2.length, pi = ps2.indexOf(r[5] ?? 0);
        const z = zb + (dosLados && !lado ? sep : 0);
        let k;
        if (nivHz) {
          const idx = lvlsDe.get(r[3] ?? 0).indexOf(r[4] ?? 0);
          k = { r, c, x: x0 + inicio.get(r[3] ?? 0) + Math.floor(idx / ALTURAS) + pi / np, dx: 0.86 / np, y: idx % ALTURAS, z };
        } else {
          const xi = (dosLados ? (lado ? b1 : b0) : b0).indexOf(r[3] ?? 0);
          k = { r, c, x: x0 + xi + pi / np, dx: 0.86 / np, y: niveles.indexOf(r[4] ?? 0), z };
        }
        k.colgado = /COLGADO/i.test(String(r[1] || ''));   // zonas de prendas colgadas (CD1)
        ubicPos.set(r[0], { x: k.x + k.dx / 2, z: zMedio, zc: z + 0.43, y: k.y, pa: r[2], ps });
        if (!c && ocultar) continue;
        if (c?.noUtil && !verNoUtil) continue;
        cubos.push(k);
      }
      if (l.length) pasInfo.set(l[0][2], { x0: x0 - 0.9, x1: x0 + largoP + 0.5, z: zMedio, ps });
      return largoP;
    };

    if (porZona) {
      // pisos uno debajo del otro; zonas en bloques; pasillos alineados por número
      let z0p = 0;
      for (const ps of pisosV) {
        const delPiso = filas.filter((r) => pisoFis(r) === ps);
        const zonas = [...new Set(delPiso.map((r) => zonaDe(r[2])))].sort(nat);
        const nums = [...new Set(delPiso.map((r) => numP(r[2]) ?? 0))].sort((a, b) => a - b);
        // profundidad de cada pasillo según su número (el de la línea es más ancho)
        const zDe = new Map();
        let zAcc = z0p;
        for (const n of nums) { const ancho = lineaPasillo != null && n === Number(lineaPasillo) ? ANCHO_CINTA : 0; zDe.set(n, { zb: zAcc, sep: 1.45 + ancho }); zAcc += paso + ancho; }
        let x0 = 0;
        for (const zn of zonas) {
          const pas = [...new Set(delPiso.filter((r) => zonaDe(r[2]) === zn).map((r) => r[2]))].sort(nat);
          let ancho = 1;
          for (const pa of pas) {
            const { zb, sep } = zDe.get(numP(pa) ?? 0);
            const l = delPiso.filter((r) => r[2] === pa);
            const largoP = armarPasillo(l, x0, zb, sep, ps);
            ancho = Math.max(ancho, largoP);
            // pasillo con otra OPERACION (seguridad) dentro del nivel: se marca con un fondo
            const op = l[0]?.[1];
            if (op && op !== ps) segs.push({ x0: x0 - 0.3, x1: x0 + largoP + 0.2, z0: zb - 0.3, z1: zb + sep + 1.16, txt: op });
            etiquetas.push({ txt: pa, x: x0 - 1.4, y: 0, z: zb + (sep + 0.86) / 2 });
          }
          etiquetas.push({ txt: zn, x: x0 + ancho / 2, y: 0, z: z0p - 1.6, fuerte: true });
          x0 += ancho + 4;   // pasillo transversal entre zonas
        }
        const lin = lineaPasillo != null && zDe.get(Number(lineaPasillo));
        if (lin) cintas.push({ x0: -2, x1: x0 - 2.5, z0: lin.zb + 0.86 + 0.45, z1: lin.zb + lin.sep - 0.45 });
        suelos.push({ ps, x0: -3, x1: x0 - 2, z0: z0p - 2.4, z1: zAcc + 0.4, lado: true });
        z0p = zAcc + 6;
      }
    } else {
      let x0 = 0;
      for (const ps of pisosV) {
        const delPiso = filas.filter((r) => r[1] === ps);
        const pas = [...new Set(delPiso.map((r) => r[2]))].sort(nat);
        let largo = 1, zAcc = 0;
        for (const pa of pas) {
          const conCinta = esPasilloLinea(pa), zb = zAcc, sep = 1.45 + (conCinta ? ANCHO_CINTA : 0);
          zAcc += paso + (conCinta ? ANCHO_CINTA : 0);
          const largoP = armarPasillo(delPiso.filter((r) => r[2] === pa), x0, zb, sep, ps);
          largo = Math.max(largo, largoP);
          if (conCinta) cintas.push({ x0: x0 - 1.2, x1: x0 + largoP + 0.4, z0: zb + 0.86 + 0.45, z1: zb + sep - 0.45 });
          etiquetas.push({ txt: pa, x: x0 - 1.6, y: 0, z: zb + (sep + 0.86) / 2 });
        }
        suelos.push({ ps, x0: x0 - 2.5, x1: x0 + largo + 1, z0: -1, z1: zAcc + 0.4 });
        x0 += largo + 6;
      }
    }
    // línea de transporte: después del último piso (SH3: después de SHELVING 3B, hacia el 2.º nivel)
    let linea = null;
    const ult = suelos[suelos.length - 1];
    if (ult && lineaPiso && ult.ps === lineaPiso) {
      linea = { x: ult.x1 + 0.4, z0: Math.min(...suelos.map((s2) => s2.z0)), z1: Math.max(...suelos.map((s2) => s2.z1)) };
      ult.x1 += 2.4;
    }
    const xs = suelos.flatMap((s2) => [s2.x0, s2.x1]), zs = suelos.flatMap((s2) => [s2.z0, s2.z1]);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cz = (Math.min(...zs) + Math.max(...zs)) / 2;
    return { cubos, etiquetas, suelos, cx, cz, alto, linea, cintas, segs, ubicPos, pasInfo };
  }, [datos, piso, ocultar, modo, dosLados, lineaPiso, lineaPasillo, verNoUtil, nivHz, porZona, fisDe]);

  // proyección (la comparten el dibujo de los cubos y la capa de la ruta)
  const proj = useMemo(() => {
    const { yaw, pitch, zoom, px, py } = cam;
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    // encuadre automático: los bordes de los pisos (suelo y altura máxima) proyectados con este ángulo caben en el lienzo
    const R = (x, y, z) => { x -= geo.cx; z -= geo.cz; return [x * cy - z * sy, (x * sy + z * cy) * sp - y * cp]; };
    const bordes = geo.suelos.flatMap((s) => [0, geo.alto + 0.2].flatMap((yy) => [R(s.x0, yy, s.z0), R(s.x1, yy, s.z0), R(s.x1, yy, s.z1), R(s.x0, yy, s.z1)]));
    const bx = bordes.map((b) => b[0]), by = bordes.map((b) => b[1]);
    const [mnx, mxx, mny, mxy] = [Math.min(...bx), Math.max(...bx), Math.min(...by), Math.max(...by)];
    const esc = Math.min((w * 0.94) / Math.max(1e-6, mxx - mnx), (H * 0.9) / Math.max(1e-6, mxy - mny)) * zoom;
    const ox = w / 2 + px - ((mnx + mxx) / 2) * esc, oy = H / 2 + py - ((mny + mxy) / 2) * esc;
    const P = (x, y, z) => { const [a, b] = R(x, y, z); return [ox + a * esc, oy + b * esc]; };
    const prof = (x, y, z) => { x -= geo.cx; z -= geo.cz; return y * sp + (x * sy + z * cy) * cp; };
    return { P, prof, cy, sy, sp, esc, zoom };
  }, [geo, cam, w, H]);

  // ruta: puntos en el suelo de cada tramo entre dos picks (por el pasillo o saliendo por la cabecera más corta)
  const tramos = useMemo(() => {
    if (!ruta?.pts?.length) return null;
    const U = geo.ubicPos;
    const out = [];
    for (let i = 1; i < ruta.pts.length; i++) {
      const a = U.get(ruta.pts[i - 1]), b = U.get(ruta.pts[i]);
      if (!a || !b) { out.push(null); continue; }
      const A = [a.x, a.z], B = [b.x, b.z];
      if (a.pa === b.pa) { out.push({ pts: [A, B] }); continue; }
      if (a.ps !== b.ps) { out.push({ pts: [A, B], salto: true }); continue; }
      const ia = geo.pasInfo.get(a.pa), ib = geo.pasInfo.get(b.pa);
      const xf = Math.min(ia?.x0 ?? a.x, ib?.x0 ?? b.x), xb = Math.max(ia?.x1 ?? a.x, ib?.x1 ?? b.x);
      const xc = a.x + b.x - 2 * xf <= 2 * xb - a.x - b.x ? xf : xb;
      out.push({ pts: [A, [xc, a.z], [xc, b.z], B] });
    }
    return out;
  }, [ruta?.pts, geo]);

  useEffect(() => {
    if (!caja.current || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(([e]) => setW(Math.max(320, Math.round(e.contentRect.width))));
    ro.observe(caja.current);
    return () => ro.disconnect();
  }, []);

  // ruta: pick actual (el último ya alcanzado) según el reloj
  const fin = ruta?.s?.length ? ruta.s[ruta.s.length - 1] : 0;
  let cur = 0;
  if (ruta?.s) while (cur < ruta.s.length - 1 && ruta.s[cur + 1] <= ruta.t) cur++;
  const [pintado, setPintado] = useState(0);
  const dirRef = useRef(1);
  const mascara = useRef(null), temporal = useRef(null), siluetas = useRef(null);
  const rutaActiva = !!ruta?.pts?.length;

  // dibujo
  useEffect(() => {
    cancelAnimationFrame(cuadro.current);
    cuadro.current = requestAnimationFrame(() => {
      const cv = lienzo.current;
      if (!cv) return;
      const dpr = window.devicePixelRatio || 1;
      cv.width = w * dpr; cv.height = H * dpr;
      const ctx = cv.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const css = getComputedStyle(cv);
      const v = (n, d) => css.getPropertyValue(n).trim() || d;
      ctx.fillStyle = v('--panel', '#fff'); ctx.fillRect(0, 0, w, H);
      const { P, prof, cy, sy, sp, zoom } = proj;
      const poly = (pts) => { ctx.beginPath(); pts.forEach(([a, b], i) => (i ? ctx.lineTo(a, b) : ctx.moveTo(a, b))); ctx.closePath(); };
      // suelo de cada piso con su cuadrícula
      for (const s of geo.suelos) {
        poly([P(s.x0, 0, s.z0), P(s.x1, 0, s.z0), P(s.x1, 0, s.z1), P(s.x0, 0, s.z1)]);
        ctx.fillStyle = v('--band', '#eef1f4'); ctx.fill();
        ctx.strokeStyle = v('--line', '#dde2e8'); ctx.lineWidth = 0.6;
        for (let x = Math.ceil(s.x0); x <= s.x1; x += 2) { const a = P(x, 0, s.z0), b = P(x, 0, s.z1); ctx.beginPath(); ctx.moveTo(...a); ctx.lineTo(...b); ctx.stroke(); }
        for (let z = Math.ceil(s.z0); z <= s.z1; z += 2) { const a = P(s.x0, 0, z), b = P(s.x1, 0, z); ctx.beginPath(); ctx.moveTo(...a); ctx.lineTo(...b); ctx.stroke(); }
        if (realista) { poly([P(s.x0, 0, s.z0), P(s.x1, 0, s.z0), P(s.x1, 0, s.z1), P(s.x0, 0, s.z1)]); ctx.strokeStyle = '#e0b100'; ctx.lineWidth = Math.max(1, proj.esc * 0.06); ctx.stroke(); }
      }
      // vista realista: línea amarilla de seguridad a lo largo de cada pasillo
      if (realista) {
        ctx.save(); ctx.setLineDash([Math.max(4, proj.esc * 0.5), Math.max(3, proj.esc * 0.35)]); ctx.strokeStyle = '#e0b100'; ctx.lineWidth = Math.max(1, proj.esc * 0.05);
        for (const pi of geo.pasInfo.values()) { const a = P(pi.x0 + 0.4, 0.01, pi.z), b = P(pi.x1 - 0.2, 0.01, pi.z); ctx.beginPath(); ctx.moveTo(...a); ctx.lineTo(...b); ctx.stroke(); }
        ctx.restore();
      }
      // línea de transporte: una cinta baja a lo largo de todos los pasillos
      if (geo.linea) {
        const { x, z0, z1 } = geo.linea, x1 = x + 1, h = 0.35, azul = '#3d6fb6';
        poly([P(x, h, z0), P(x1, h, z0), P(x1, h, z1), P(x, h, z1)]); ctx.fillStyle = tono(azul, 1.25); ctx.fill();
        poly([P(x, 0, z0), P(x, h, z0), P(x, h, z1), P(x, 0, z1)]); ctx.fillStyle = tono(azul, 0.9); ctx.fill();
        poly([P(x1, 0, z0), P(x1, h, z0), P(x1, h, z1), P(x1, 0, z1)]); ctx.fillStyle = tono(azul, 0.75); ctx.fill();
        for (let z = z0 + 1; z < z1; z += 1.2) { const a = P(x, h, z), b = P(x1, h, z); ctx.beginPath(); ctx.moveTo(...a); ctx.lineTo(...b); ctx.strokeStyle = tono(azul, 0.7); ctx.lineWidth = 0.6; ctx.stroke(); }
      }
      // pasillos de seguridad dentro del nivel (otra OPERACION): fondo naranjo suave
      for (const sg of geo.segs) {
        poly([P(sg.x0, 0.01, sg.z0), P(sg.x1, 0.01, sg.z0), P(sg.x1, 0.01, sg.z1), P(sg.x0, 0.01, sg.z1)]);
        ctx.globalAlpha = 0.3; ctx.fillStyle = '#f0a03c'; ctx.fill(); ctx.globalAlpha = 0.8; ctx.strokeStyle = '#d9822b'; ctx.lineWidth = 1; ctx.stroke(); ctx.globalAlpha = 1;
      }
      // cintas transportadoras por el medio de su pasillo (CD2: pasillo 06, hacia empaque)
      for (const c of geo.cintas) {
        const y0 = 0.45, y1 = 0.7, azul = '#3d6fb6';
        poly([P(c.x0, y1, c.z0), P(c.x1, y1, c.z0), P(c.x1, y1, c.z1), P(c.x0, y1, c.z1)]); ctx.fillStyle = tono('#5a6470', 1.1); ctx.fill();
        poly([P(c.x0, y0, c.z0), P(c.x1, y0, c.z0), P(c.x1, y1, c.z0), P(c.x0, y1, c.z0)]); ctx.fillStyle = tono(azul, 0.95); ctx.fill();
        poly([P(c.x0, y0, c.z1), P(c.x1, y0, c.z1), P(c.x1, y1, c.z1), P(c.x0, y1, c.z1)]); ctx.fillStyle = tono(azul, 0.8); ctx.fill();
        ctx.strokeStyle = azul; ctx.lineWidth = 0.8;
        for (let x = c.x0 + 1; x < c.x1; x += 3) { for (const z of [c.z0, c.z1]) { const a = P(x, 0, z), b = P(x, y0, z); ctx.beginPath(); ctx.moveTo(...a); ctx.lineTo(...b); ctx.stroke(); } }
      }
      // cubos de atrás hacia adelante
      const dy = 0.82, dz = 0.86;
      const orden = geo.cubos.map((k) => ({ k, d: prof(k.x + k.dx / 2, k.y + dy / 2, k.z + dz / 2) })).sort((a, b) => a.d - b.d);
      const lista = [];
      const vacio = v('--muted', '#8a94a0');
      for (const { k, d } of orden) {
        const { x, y, z } = k, x1 = x + k.dx, y1 = y + dy, z1 = z + dz;
        const caras = [];
        if (sp > 0) caras.push([[P(x, y1, z), P(x1, y1, z), P(x1, y1, z1), P(x, y1, z1)], 1.14]);
        if (sy > 0) caras.push([[P(x1, y, z), P(x1, y1, z), P(x1, y1, z1), P(x1, y, z1)], 0.86]);
        else caras.push([[P(x, y, z), P(x, y1, z), P(x, y1, z1), P(x, y, z1)], 0.86]);
        if (cy > 0) caras.push([[P(x, y, z1), P(x1, y, z1), P(x1, y1, z1), P(x, y1, z1)], 0.72]);
        else caras.push([[P(x, y, z), P(x1, y, z), P(x1, y1, z), P(x, y1, z)], 0.72]);
        const it = { k, d, caras, base: k.c ? k.c.col : null, noUtil: !!k.c?.noUtil, bb: cajaDe(caras) };
        if (realista) pintarRealista(ctx, it, { P, sp, sy, cy, esc: proj.esc }); else pintarCubo(ctx, it, vacio);
        lista.push(it);
      }
      dibujados.current = lista;
      // máscara con la silueta de los racks (para el recorrido y el operario: lo que queda detrás de un rack se ve tenue)
      if (rutaActiva) {
        const mk = mascara.current || (mascara.current = document.createElement('canvas'));
        mk.width = w * dpr; mk.height = H * dpr;
        const mc = mk.getContext('2d');
        mc.setTransform(dpr, 0, 0, dpr, 0, 0); mc.fillStyle = '#000';
        for (const it of lista) {
          if (!it.base && !it.noUtil) continue;   // los vacíos no tapan
          mc.globalAlpha = 1;
          for (const [pts] of it.caras) { polyEn(mc, pts); mc.fill(); }
        }
      }
      // etiquetas de pasillo y de piso
      ctx.fillStyle = v('--ink', '#1d2733');
      ctx.font = `${Math.max(10, Math.min(15, 11 * zoom))}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      for (const e of geo.etiquetas) { const [a, b] = P(e.x, e.y, e.z); if (e.fuerte) { ctx.save(); ctx.font = '600 13px system-ui, sans-serif'; ctx.fillText(e.txt, a, b); ctx.restore(); } else ctx.fillText(e.txt, a, b); }
      ctx.font = '600 14px system-ui, sans-serif';
      for (const s of geo.suelos) { const [a, b] = s.lado ? P(s.x0 - 3, 0, (s.z0 + s.z1) / 2) : P((s.x0 + s.x1) / 2, 0, s.z0 - 1.2); ctx.fillText(s.ps, a, b); }
      if (geo.linea) { const [a, b] = P(geo.linea.x + 0.5, 0.6, geo.linea.z0 - 1.6); ctx.fillStyle = '#3d6fb6'; ctx.fillText('Línea de transporte → 2.º nivel', a, b); }
      ctx.fillStyle = '#3d6fb6';
      for (const c of geo.cintas) { const [a, b] = P(c.x0 - 0.6, 0.9, (c.z0 + c.z1) / 2); ctx.fillText('Línea → empaque', a, b); }
      setPintado((n) => n + 1);
    });
  }, [geo, proj, w, H, rutaActiva, realista]);

  // capa animada: el recorrido, el operario y el pick actual. Lo que queda detrás de un rack se ve tenue («rayos X»): el
  // operario va por dentro del pasillo, no flotando encima, y se le puede seguir aunque un rack lo tape.
  useEffect(() => {
    const cv = capa.current;
    if (!cv) return;
    const dpr = window.devicePixelRatio || 1;
    if (cv.width !== w * dpr || cv.height !== H * dpr) { cv.width = w * dpr; cv.height = H * dpr; }
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, H);
    if (!ruta || !tramos) return;
    const { P, prof } = proj, col = ruta.color || '#1877E6', Y = 0.02;
    const css = getComputedStyle(cv), panel = css.getPropertyValue('--panel').trim() || '#fff';
    // recorrido en el suelo: lo que falta tenue, lo hecho firme; los cambios de piso punteados
    const lin = (pts) => { ctx.beginPath(); pts.forEach(([x, z], i) => { const [a, b] = P(x, Y, z); if (i) ctx.lineTo(a, b); else ctx.moveTo(a, b); }); ctx.stroke(); };
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    tramos.forEach((tr, i) => {
      if (!tr) return;
      const hecho = i < cur;
      ctx.setLineDash(tr.salto ? [4, 5] : []);
      ctx.strokeStyle = col; ctx.globalAlpha = hecho ? 0.95 : 0.3; ctx.lineWidth = hecho ? 3 : 1.8;
      lin(tr.pts);
    });
    ctx.setLineDash([]); ctx.globalAlpha = 1;
    ruta.pts.forEach((u, i) => {
      const q2 = geo.ubicPos.get(u);
      if (!q2) return;
      const [a, b] = P(q2.x, Y, q2.z);
      ctx.beginPath(); ctx.arc(a, b, i === cur ? 5 : 3.4, 0, 2 * Math.PI);
      ctx.fillStyle = i <= cur ? col : panel; ctx.fill(); ctx.lineWidth = 1.4; ctx.strokeStyle = col; ctx.stroke();
    });
    // el recorrido va en el suelo: todo rack que se le cruza en pantalla está delante de él
    if (mascara.current) { ctx.save(); ctx.globalCompositeOperation = 'destination-out'; ctx.globalAlpha = 0.6; ctx.drawImage(mascara.current, 0, 0, w, H); ctx.restore(); }

    // operario: al llegar a un pick se queda pickeando un momento (hasta 25 s o el 40 % del intervalo) y después camina
    const sig = cur + 1 < ruta.pts.length ? cur + 1 : cur;
    const enCur = ruta.t - ruta.s[cur];
    const intervalo = sig !== cur ? ruta.s[sig] - ruta.s[cur] : 0;
    const tPick = intervalo > 0 ? Math.min(25, intervalo * 0.4) : 25;
    const tr = tramos[cur];
    const pickeando = enCur < tPick || !(sig !== cur && tr && intervalo > 0);
    let pos = null, adelante = null, andado = 0;
    if (!pickeando) {
      const L = tr.pts.slice(1).reduce((t, p, i) => t + Math.hypot(p[0] - tr.pts[i][0], p[1] - tr.pts[i][1]), 0);
      andado = L * Math.min(1, Math.max(0, (enCur - tPick) / (intervalo - tPick)));
      pos = puntoEn(tr.pts, andado);
      adelante = puntoEn(tr.pts, Math.min(L, andado + 0.4));
    }
    const q = geo.ubicPos.get(ruta.pts[cur]);
    if (!pos && q) pos = [q.x, q.z];
    const blanco = q ? P(q.x, q.y + 0.41, q.zc) : null;
    if (pos) {
      const [a, b] = P(pos[0], 0, pos[1]), [, bt] = P(pos[0], 1.7, pos[1]);
      const h = Math.max(44, Math.min(110, b - bt));
      // mira hacia donde camina, o hacia la ubicación que pickea
      const dx = adelante ? P(adelante[0], 0, adelante[1])[0] - a : blanco ? blanco[0] - a : 0;
      if (Math.abs(dx) > 0.5) dirRef.current = dx > 0 ? 1 : -1;
      const dir = dirRef.current;
      // se dibuja aparte y se le quita opacidad donde lo tapan los racks que están delante de él
      const tmp = temporal.current || (temporal.current = document.createElement('canvas'));
      if (tmp.width !== w * dpr || tmp.height !== H * dpr) { tmp.width = w * dpr; tmp.height = H * dpr; }
      const tc = tmp.getContext('2d');
      tc.setTransform(1, 0, 0, 1, 0, 0); tc.clearRect(0, 0, tmp.width, tmp.height);
      tc.setTransform(dpr, 0, 0, dpr, 0, 0); tc.globalCompositeOperation = 'source-over'; tc.globalAlpha = 1;
      pintarOperario(tc, a, b, h, dir, Math.sin(andado * 5.5), pickeando, panel);
      const s2 = h / OP_ALTO, bx = dir > 0 ? [a + OP_X0 * s2, a + OP_X1 * s2] : [a - OP_X1 * s2, a - OP_X0 * s2], by = [b - (OP_ALTO + 4) * s2, b + 6 * s2];
      const dF = prof(pos[0], 0.9, pos[1]);
      // silueta (unida) de los racks que están delante de él, restada una sola vez: detrás de un rack queda al 45 %
      const sil = siluetas.current || (siluetas.current = document.createElement('canvas'));
      if (sil.width !== w * dpr || sil.height !== H * dpr) { sil.width = w * dpr; sil.height = H * dpr; }
      const sc = sil.getContext('2d');
      sc.setTransform(1, 0, 0, 1, 0, 0); sc.clearRect(0, 0, sil.width, sil.height);
      sc.setTransform(dpr, 0, 0, dpr, 0, 0); sc.fillStyle = '#000';
      for (const it of dibujados.current) {
        if (it.d <= dF || (!it.base && !it.noUtil)) continue;   // los vacíos no tapan
        const [x0, y0, x1, y1] = it.bb;
        if (x1 < bx[0] || x0 > bx[1] || y1 < by[0] || y0 > by[1]) continue;
        for (const [pts] of it.caras) { polyEn(sc, pts); sc.fill(); }
      }
      tc.setTransform(1, 0, 0, 1, 0, 0); tc.globalCompositeOperation = 'destination-out'; tc.globalAlpha = 0.55;
      tc.drawImage(sil, 0, 0);
      tc.globalCompositeOperation = 'source-over'; tc.globalAlpha = 1;
      ctx.drawImage(tmp, 0, 0, w, H);
    }
    // ubicación del pick actual: marco sobre su cubo
    if (blanco) { ctx.beginPath(); ctx.arc(blanco[0], blanco[1], 7, 0, 2 * Math.PI); ctx.lineWidth = 2.2; ctx.strokeStyle = col; ctx.stroke(); }
  }, [ruta, tramos, proj, geo, w, H, cur, pintado]);
  const fueraDeVista = ruta?.pts ? ruta.pts.filter((u) => !geo.ubicPos.has(u)).length : 0;

  // rueda (zoom): el listener no puede ser pasivo para evitar el scroll de la página
  useEffect(() => {
    const cv = lienzo.current;
    if (!cv) return undefined;
    const rueda = (e) => { e.preventDefault(); setCam((c) => ({ ...c, zoom: Math.min(10, Math.max(0.35, c.zoom * Math.exp(-e.deltaY * 0.0012))) })); };
    cv.addEventListener('wheel', rueda, { passive: false });
    return () => cv.removeEventListener('wheel', rueda);
  }, []);

  const abajo = (e) => { e.currentTarget.setPointerCapture(e.pointerId); arrastre.current = { x: e.clientX, y: e.clientY, pan: e.button === 2 || e.shiftKey, cam }; setTip(null); };
  const mover = (e) => {
    const a = arrastre.current;
    if (a) {
      const dx = e.clientX - a.x, dy = e.clientY - a.y;
      if (a.pan) setCam({ ...a.cam, px: a.cam.px + dx, py: a.cam.py + dy });
      else setCam({ ...a.cam, yaw: a.cam.yaw - dx * 0.008, pitch: Math.min(1.5, Math.max(0.08, a.cam.pitch + dy * 0.006)) });
      return;
    }
    const r = e.currentTarget.getBoundingClientRect(), pt = [e.clientX - r.left, e.clientY - r.top];
    const l = dibujados.current;
    for (let i = l.length - 1; i >= 0; i--) {
      if (l[i].caras.some(([c]) => dentro(pt, c))) { setTip({ x: pt[0], y: pt[1], k: l[i].k }); return; }
    }
    setTip(null);
  };
  const arriba = () => { arrastre.current = null; };
  const vista = (k) => setCam({ ...(k === 'aerea' && porZona ? AEREA_ZONAS : VISTAS[k]), zoom: k === 'aerea' ? 1.05 : 1, px: 0, py: 0 });

  const leyenda = modo === 'ocup' ? [['#d6e6f8', 'Baja'], [mezcla('#d6e6f8', '#1f5fa8', 0.5), 'Media'], ['#1f5fa8', 'Llena']]
    : modo === 'cambio' ? Object.entries(COL_CAMBIO).map(([k, c]) => [c, k]) : ORDEN.map((k) => [COL[k], k]);
  const t = tip?.k.r;
  return (
    <div>
      <div className="row spread" style={{ gap: 10, marginBottom: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
          <div className="chips">
            <button className="chip" onClick={() => vista('pasillos')}>Pasillos</button>
            <button className="chip" onClick={() => vista('general')}>General</button>
            <button className="chip" onClick={() => vista('aerea')}>Aérea</button>
          </div>
          <div className="chips">
            <button className="chip" aria-pressed={!piso} onClick={() => setPiso('')}>Todos los pisos</button>
            {pisos.map((p) => <button key={p} className="chip" aria-pressed={piso === p} onClick={() => setPiso(p)}>{p}</button>)}
          </div>
        </div>
        <div className="row" style={{ gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <label className="flt-campo">Visualización
            <select value={modo} onChange={(e) => setModo(e.target.value)}>{MODOS.map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select></label>
          {!compacta && <>
          <button className="chip" aria-pressed={dosLados} title="Bahías impares a un lado del pasillo y pares al otro" onClick={() => setDosLados(!dosLados)}>Dos lados por pasillo</button>
          {lineaPasillo != null && <button className="chip" aria-pressed={porZona} title="Cada nivel con sus zonas en bloques, los pasillos alineados y la línea transportadora cruzando todas las zonas" onClick={() => setPorZona(!porZona)}>Zonas en bloques</button>}
          <button className="chip" aria-pressed={nivHz} title="Cada bahía como rack de 6 repisas: LVL 1-6 la primera columna (de abajo hacia arriba), 7-12 la segunda…" onClick={() => setNivHz(!nivHz)}>Racks de 6 alturas</button>
          {datos.some((r) => r[13] === false) && <button className="chip" aria-pressed={verNoUtil} title="Ubicaciones del maestro con un ESTADO que no se usa en la simulación" onClick={() => setVerNoUtil(!verNoUtil)}>No utilizables</button>}
          <button className="chip" aria-pressed={ocultar} onClick={() => setOcultar(!ocultar)}>{ocultar ? 'Mostrar vacíos' : 'Ocultar vacíos'}</button>
          </>}
          <button className="chip" aria-pressed={realista} title="Racks con pilares y vigas, cajas con la etiqueta del color y pasillos marcados; apagado: cubos de color (vista de análisis)" onClick={() => setRealista(!realista)}>Vista realista</button>
          {!compacta && <>
          </>}
        </div>
      </div>
      <div ref={caja} style={{ position: 'relative', border: '1px solid var(--line)', borderRadius: 8, overflow: 'hidden' }}>
        <canvas ref={lienzo} style={{ width: '100%', height: H, display: 'block', cursor: 'pointer', touchAction: 'none' }}
          onPointerDown={abajo} onPointerMove={mover} onPointerUp={arriba} onPointerLeave={() => { arriba(); setTip(null); }} onContextMenu={(e) => e.preventDefault()}
          role="img" aria-label="Vista 3D del layout" />
        <canvas ref={capa} aria-hidden="true" style={{ position: 'absolute', inset: 0, width: '100%', height: H, pointerEvents: 'none' }} />
        {ruta && <div style={{ position: 'absolute', left: 10, top: 8, background: 'color-mix(in srgb,var(--panel) 88%,transparent)', border: '1px solid var(--line)', borderRadius: 8, padding: '4px 10px', fontSize: 12.5, pointerEvents: 'none' }}>
          <b style={{ color: ruta.color }}>{ruta.nombre}</b> · pick {fmt(cur + 1)} de {fmt(ruta.pts.length)}{ruta.t >= fin ? ' · terminó' : ''}
          {fueraDeVista > 0 && <div className="muted">{fmt(fueraDeVista)} picks en otro piso (elige «Todos los pisos» para verlos)</div>}
        </div>}
        {t && <div className="viz-tip" style={{ left: tip.x, top: tip.y, transform: tip.x > w * 0.7 ? 'translate(calc(-100% - 12px), -50%)' : 'translate(12px, -50%)' }} role="status">
          <div><b className="mono">{t[0]}</b> <span>{t[1]} · pasillo {t[2]} · bahía {t[3] ?? '—'} · nivel {t[4] ?? '—'}{t[5] && t[5] !== 1 ? ` · posición ${t[5]}` : ''}</span></div>
          <div><b>{t[6] || 'vacía'}</b> <span>simulada · {fmt(t[7])} SKU · {fmt(t[8])}{t[9] ? ` / ${fmt(t[9])}` : ''} u.</span></div>
          <div><b>{t[10] || 'vacía'}</b> <span>hoy · {fmt(t[11])} SKU · {fmt(t[12])} u.</span></div>
          {/* Clase actual → solo los SKU de hoy; Clase simulada → solo los simulados; ocupación y cambio → ambos */}
          {[['simulados', t[15]], ['actuales', t[16]]].filter(([nom]) => (modo === 'act' ? nom === 'actuales' : modo === 'sim' ? nom === 'simulados' : true)).map(([nom, l]) => (l?.length ? <div key={nom} style={{ marginTop: 4, borderTop: '1px solid var(--line)', paddingTop: 4 }}>
            <div className="muted" style={{ fontSize: 11 }}>SKU {nom}{(nom === 'simulados' ? t[7] : t[11]) > l.length ? ` (${l.length} de ${fmt(nom === 'simulados' ? t[7] : t[11])})` : ''}</div>
            {/* SKU · descripción · cantidad (cada elemento es [sku, unidades]) */}
            <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr auto', columnGap: 8, alignItems: 'baseline' }}>
              <span className="muted" style={{ fontSize: 10.5 }}>SKU</span><span className="muted" style={{ fontSize: 10.5 }}>Descripción</span><span className="muted" style={{ fontSize: 10.5, textAlign: 'right' }}>Cantidad</span>
              {l.map((x) => { const [k, q] = Array.isArray(x) ? x : [x, null]; return <React.Fragment key={k}>
                <b className="mono">{k}</b>
                <span>{skus?.[k]?.[0] || ''}{skus?.[k]?.[1] ? ` · ${skus[k][1]}` : ''}</span>
                <b className="num" style={{ textAlign: 'right' }}>{q == null ? '—' : `${fmt(q)} u.`}</b>
              </React.Fragment>; })}
            </div>
          </div> : null))}
          {t[14] && <div><b>{t[14]}</b> <span>estado en el maestro{t[13] === false ? ' · no utilizable en la simulación' : ''}</span></div>}
        </div>}
        <div style={{ position: 'absolute', left: 10, bottom: 8, fontSize: 11.5, color: 'var(--muted)', pointerEvents: 'none' }}>Arrastra para girar · rueda para acercar · clic derecho o Shift + arrastrar para mover</div>
      </div>
      <div className="row" style={{ gap: 14, marginTop: 8, fontSize: 12.5, flexWrap: 'wrap' }}>
        {leyenda.map(([c, l]) => <span key={l} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><i style={{ width: 14, height: 14, borderRadius: 3, background: c, display: 'inline-block' }} />{l}</span>)}
        {!ocultar && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><i style={{ width: 14, height: 14, borderRadius: 3, border: '1px solid var(--muted)', opacity: 0.5, display: 'inline-block' }} />Vacía</span>}
        {verNoUtil && datos.some((r) => r[13] === false) && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><i style={{ width: 14, height: 14, borderRadius: 3, background: '#aeb6c0', opacity: 0.7, display: 'inline-block' }} />No utilizable (estado)</span>}
        {geo.segs.length > 0 && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><i style={{ width: 14, height: 14, borderRadius: 3, background: 'rgba(240,160,60,.35)', border: '1px solid #d9822b', display: 'inline-block' }} />Pasillos de seguridad ({[...new Set(geo.segs.map((x) => x.txt))].join(', ')})</span>}
        {(geo.linea || geo.cintas.length > 0) && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><i style={{ width: 14, height: 6, borderRadius: 2, background: '#3d6fb6', display: 'inline-block' }} />{geo.cintas.length ? `Línea transportadora a empaque (pasillo ${String(lineaPasillo).padStart(2, '0')})` : 'Línea de transporte'}</span>}
        {realista && <span className="muted">Vista realista: cada caja es una ubicación con stock y su etiqueta lleva el color de la leyenda; una repisa sin caja es una ubicación vacía (gris más marcado: no utilizable); en las zonas de colgado, las prendas llevan el color.</span>}
        <span className="muted">La clase de una ubicación es la mejor de los SKU que guarda{clases?.length ? ` (clases simuladas: ${clases.join(', ')})` : ''}. "Cambio" compara la clase simulada con la de hoy.</span>
      </div>
    </div>
  );
}
