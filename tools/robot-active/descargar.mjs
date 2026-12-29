// Robot: descarga el «Seguimiento de la actividad del almacén» de Active en tramos de 1 hora (00:00-01:59:59, 02:00-03:59:59…)
// para un rango de fechas, y guarda cada archivo en C:\CENCOSUD\SEG_ALM_ACTIVE.
//
// Uso:  node descargar.mjs 2026-11-14 2026-11-28      (o robot-active.bat 2026-11-14 2026-11-28)
//
// Cómo funciona:
//  1. Abre Microsoft Edge con un perfil propio (la sesión queda guardada: el inicio de sesión se hace una sola vez).
//  2. Tú inicias sesión y abres la pantalla «Seguimiento de la actividad del almacén». Si quieres, deja puestos otros
//     filtros (por ejemplo los tipos de transacción): el robot solo cambia «Actividad Fecha y hora».
//  3. Por cada tramo: pone la fecha y hora en «Avanzado», aplica, lee cuántos registros hay y pulsa «Exportar».
//     Si Active responde con error (por ejemplo BAD_REQUEST por volumen), parte el tramo en dos y lo reintenta (hasta 1 min).
//  4. Si el archivo del tramo ya existe, lo salta: se puede cortar y volver a lanzar sin repetir descargas.
//  Deja un registro en log_descargas.csv (fecha, desde, hasta, registros, archivo, estado).
// Solo lee y exporta: no modifica nada en Active. Usa tu sesión, a ritmo de persona.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline/promises';
import { chromium } from 'playwright-core';

const DESTINO = process.env.SEG_ALM_DESTINO || 'C:\\CENCOSUD\\SEG_ALM_ACTIVE';
const PERFIL = path.join(process.env.LOCALAPPDATA || DESTINO, 'robot-active-perfil');
const TRAMO_MIN = Number(process.env.SEG_ALM_TRAMO_MIN || 60);    // minutos por tramo (Active rechaza exportaciones de más de ~10.000 registros)
const MIN_PARTIR = 1;                                             // no partir tramos de menos de 1 minuto (la pantalla solo admite HH:MM)
const ESPERA_DESCARGA = 180000;
const PANTALLA = /seguimiento de la actividad del almac/i;

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dmy = (f) => f.split('-').reverse().join('/');
const hms = (m) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}:00`;
const hmsFin = (m) => { const x = m - 1; return `${pad(Math.floor(x / 60))}:${pad(x % 60)}:59`; };
/** Deja todo en robot.log (se conserva aunque se cierre la ventana negra) */
const anotar = (texto) => { try { fs.appendFileSync(path.join(DESTINO, 'robot.log'), `${new Date().toLocaleString('es-CL')} ${texto}\n`); } catch { /* sin registro */ } };
const log = (...a) => { console.log(new Date().toLocaleTimeString('es-CL'), ...a); anotar(a.join(' ')); };
const espera = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- acceso guardado ----------
// El usuario y la clave de Active se guardan en el PC de quien usa el robot, fuera del proyecto:
// %LOCALAPPDATA%\robot-active-credenciales.json. La clave va cifrada con Windows (DPAPI): solo la puede leer este mismo
// usuario de Windows en este mismo equipo, así que copiar el archivo a otro PC no sirve. Se cambia con «robot-clave.bat».
const ARCH_CRED = path.join(process.env.LOCALAPPDATA || DESTINO, 'robot-active-credenciales.json');
// lanzado por el Programador de tareas o por el Centro de control: no hay quien escriba nada
const SIN_PREGUNTAR = process.argv.includes('auto') || process.env.ROBOT_AUTO === '1';

// Usuario y clave de Active en backend/.env (ACTIVE_USUARIO y ACTIVE_CLAVE): mandan sobre el acceso guardado con robot-clave.bat.
// Si el robot lo lanza el Centro de control ya vienen en el entorno; si se abre con el .bat, se leen del archivo.
function credencialesEnv() {
  const v = { ACTIVE_USUARIO: process.env.ACTIVE_USUARIO, ACTIVE_CLAVE: process.env.ACTIVE_CLAVE };
  if (!v.ACTIVE_USUARIO || !v.ACTIVE_CLAVE) {
    try {
      const archivo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'backend', '.env');
      for (const linea of fs.readFileSync(archivo, 'utf8').split(/\r?\n/)) {
        const m = linea.match(/^\s*(ACTIVE_USUARIO|ACTIVE_CLAVE)\s*=\s*(.*?)\s*$/);
        if (m && !v[m[1]]) v[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
      }
    } catch { /* sin backend/.env */ }
  }
  return v.ACTIVE_USUARIO && v.ACTIVE_CLAVE ? { usuario: v.ACTIVE_USUARIO.trim(), clave: v.ACTIVE_CLAVE } : null;
}

/** Ejecuta PowerShell con la entrada por stdin (así la clave no queda en la línea de comandos) */
function powershell(script, entrada) {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    { input: `${entrada}\n`, encoding: 'utf8', windowsHide: true });
  return r.status === 0 ? r.stdout.trim() : null;
}
// el texto viaja en base64 (UTF-8) para no perder tildes ni símbolos de la clave
const cifrar = (texto) => powershell(
  '$t = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadLine())); ConvertTo-SecureString $t -AsPlainText -Force | ConvertFrom-SecureString',
  Buffer.from(texto, 'utf8').toString('base64'));
const descifrar = (cifrado) => {
  const b64 = powershell(
    '$s = ConvertTo-SecureString ([Console]::In.ReadLine()); $p = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)); [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($p))',
    cifrado);
  return b64 ? Buffer.from(b64, 'base64').toString('utf8') : null;
};

let credCache;
function leerCredenciales() {
  if (credCache !== undefined) return credCache;
  credCache = credencialesEnv();
  if (credCache) return credCache;
  try {
    const c = JSON.parse(fs.readFileSync(ARCH_CRED, 'utf8'));
    const clave = descifrar(c.clave);
    if (c.usuario && clave) credCache = { usuario: c.usuario, clave };
    else log('⚠ no pude leer la clave guardada (¿otro usuario de Windows o equipo?). Guárdala de nuevo con robot-clave.bat');
  } catch { /* no hay acceso guardado */ }
  return credCache;
}

/** Pide un texto sin mostrarlo en pantalla */
function pedirOculto(texto) {
  return new Promise((resolver) => {
    process.stdout.write(texto);
    const s = process.stdin;
    s.setRawMode(true); s.resume(); s.setEncoding('utf8');
    let v = '';
    const f = (trozo) => {
      for (const ch of trozo) {
        if (ch === '\r' || ch === '\n') { s.setRawMode(false); s.pause(); s.off('data', f); process.stdout.write('\n'); return resolver(v); }
        if (ch === '\u0003') process.exit(1);
        if (ch === '\b' || ch === '\x7f') v = v.slice(0, -1); else v += ch;
      }
    };
    s.on('data', f);
  });
}

/** «robot-clave.bat»: guarda (o reemplaza) el usuario y la clave de Active */
async function guardarCredenciales() {
  let actual = null;
  try { actual = JSON.parse(fs.readFileSync(ARCH_CRED, 'utf8')).usuario; } catch { /* sin acceso guardado */ }
  console.log(actual ? `\nHay un acceso guardado del usuario «${actual}». Se reemplaza con lo que escribas ahora.\n` : '\nNo hay acceso guardado. Escribe el usuario y la clave de Active.\n');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const usuario = (await rl.question('Usuario de Active: ')).trim();
  rl.close();
  const clave = await pedirOculto('Clave de Active (no se ve al escribirla): ');
  if (!usuario || !clave) { console.log('Faltó el usuario o la clave: no se guardó nada.'); return; }
  const cifrada = cifrar(clave);
  if (!cifrada) { console.log('No pude cifrar la clave con Windows: no se guardó nada.'); return; }
  fs.writeFileSync(ARCH_CRED, JSON.stringify({ usuario, clave: cifrada, guardado: new Date().toISOString() }));
  console.log(`\n✔ Guardado el acceso de «${usuario}». Cuando cambies la clave en Active, ejecuta robot-clave.bat otra vez.`);
}

function dias(desde, hasta) {
  const out = [];
  for (let d = new Date(`${desde}T12:00:00`); ymd(d) <= hasta; d.setDate(d.getDate() + 1)) out.push(ymd(d));
  return out;
}
const nombre = (f, a, b) => `SEG_ALM_${f}_${pad(Math.floor(a / 60))}${pad(a % 60)}-${pad(Math.floor((b - 1) / 60))}${pad((b - 1) % 60)}`;
// columnas que deben venir en cada archivo (además de las del diseño base): [texto en Active normalizado, nombre, patrón]
const COLUMNAS = [
  ['id de la orden', 'ID de la órden', /id de la [oó]rden/i],
  ['id de contenedor nuevo', 'ID de contenedor nuevo', /id de contenedor nuevo/i],
  ['tipo de transaccion de excepcion', 'Tipo de transacción de excepción', /tipo de transacci[oó]n de excepci[oó]n/i],
];
/** Columnas que le faltan a un archivo ya bajado (lee solo su primera línea) */
const faltanEn = (archivo) => {
  try {
    const fd = fs.openSync(path.join(DESTINO, archivo), 'r'); const b = Buffer.alloc(4096); const n = fs.readSync(fd, b, 0, 4096, 0); fs.closeSync(fd);
    const cab = b.subarray(0, n).toString('utf8').split(/\r?\n/)[0].normalize('NFC');
    return COLUMNAS.filter(([, , re]) => !re.test(cab)).map(([, nom]) => nom);
  } catch { return COLUMNAS.map(([, nom]) => nom); }
};
// un archivo bajado antes sin todas las columnas no cuenta como descargado: se vuelve a bajar (y se reemplaza)
const yaExiste = (base) => fs.readdirSync(DESTINO).some((x) => x.startsWith(base + '.') && !faltanEn(x).length);
function registrar(f, a, b, reg, archivo, estado) {
  const p = path.join(DESTINO, 'log_descargas.csv');
  if (!fs.existsSync(p)) fs.writeFileSync(p, 'fecha;desde;hasta;registros;archivo;estado;hora\n');
  fs.appendFileSync(p, `${f};${hms(a)};${hmsFin(b)};${reg ?? ''};${archivo || ''};${estado};${new Date().toLocaleString('es-CL')}\n`);
}

// ---------- pasos en la pantalla ----------
/** Total de registros del pie: «Mostrando 1 - 25 de 7807 Registros» */
async function totalRegistros(page) {
  const t = await page.getByText(/Mostrando .* Registros/i).first().textContent({ timeout: 15000 }).catch(() => '');
  const m = t.match(/de\s+([\d.]+)\s+Registros/i);
  if (m) return Number(m[1].replace(/\./g, ''));
  if (/Mostrando\s+0/i.test(t)) return 0;
  return null;
}

async function cerrarAvisos(page) {
  for (const b of await page.getByRole('button', { name: /despedir/i }).all()) await b.click().catch(() => {});
}

/** Marca en la página el título del filtro y su botón «Avanzado» (data-robot); si el filtro está cerrado no hay botón */
const marcarFiltro = (page) => page.evaluate(() => {
  const norm = (s) => (s || '').replace(/\s+/g, ' ').trim().toLowerCase();
  document.querySelectorAll('[data-robot]').forEach((e) => e.removeAttribute('data-robot'));
  const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
  const todos = [...document.querySelectorAll('body *')];
  const secciones = todos.filter((e) => e.children.length === 0 && /fecha|hora|usuario|tarea|contenedor|transacci/i.test(e.textContent || '') && (e.textContent || '').length < 45)
    .map((e) => norm(e.textContent)).filter((v, i, a) => a.indexOf(v) === i).slice(0, 40);
  // El texto «Actividad Fecha y hora» aparece en varios lugares (el filtro del panel, el orden de la lista y la lista de
  // columnas de la ventana EXPORTAR, que queda oculta en la página después de exportar). Se revisan todos (los más
  // internos) y se elige el que tiene cerca su botón «Avanzado», prefiriendo el visible.
  const tits = todos.filter((e) => norm(e.textContent) === 'actividad fecha y hora');
  const internos = tits.filter((t) => !tits.some((o) => o !== t && t.contains(o)));
  let mejor = null;
  for (const t of internos) {
    let s = t;
    for (let i = 0; i < 5 && s.parentElement; i++) {   // hasta 5 niveles: no tomar el «Avanzado» de otro filtro
      s = s.parentElement;
      const av = [...s.querySelectorAll('*')].filter((e) => norm(e.textContent) === 'avanzado');
      if (!av.length) continue;
      const avVis = av.filter(vis).pop();
      const c = { t, av: avVis || av.pop(), visible: !!avVis, tVis: vis(t) };
      if (!mejor || (c.visible && !mejor.visible) || (c.visible === mejor.visible && c.tVis && !mejor.tVis)) mejor = c;
      break;
    }
  }
  if (!mejor) {
    const t = internos.find(vis);
    if (!t) return { titulo: false, avanzado: false, secciones };
    t.setAttribute('data-robot', 'titulo');
    return { titulo: true, avanzado: false, secciones };
  }
  mejor.t.setAttribute('data-robot', 'titulo');
  mejor.av.setAttribute('data-robot', 'avanzado');
  return { titulo: true, avanzado: true, secciones };
});

// ---------- ventana «Selección avanzada de fecha y hora» ----------
// Se busca con los localizadores de Playwright (atraviesan componentes con shadow DOM) en la página y en sus marcos (iframe).
const TIT_VENTANA = /selecci[oó]n avanzada de fecha y hora/i;
const CAMPOS = 'input:visible:not([type="range"]):not([type="hidden"]):not([type="checkbox"]):not([type="radio"])';
const SEL_DIALOGO = ['ion-modal', '[role="dialog"]', 'mat-dialog-container', '.cdk-overlay-pane', '.modal-content', '.modal-dialog', '.modal', 'dialog', '[class*="modal"]', '[class*="dialog"]', '[class*="popup"]'];

/** Devuelve { d: contenedor de la ventana, aplicar, cancelar } o null si no está abierta */
async function ventanaFecha(page) {
  for (const fr of page.frames()) {
    const tit = fr.getByText(TIT_VENTANA).last();
    if (!(await tit.isVisible().catch(() => false))) continue;
    let d = null;
    // 1) un contenedor típico de ventana que tenga el título y al menos 4 campos
    for (const sel of SEL_DIALOGO) {
      const c = fr.locator(sel).filter({ hasText: TIT_VENTANA }).filter({ has: fr.locator(CAMPOS) }).last();
      if (await c.count().catch(() => 0) && await c.locator(CAMPOS).count() >= 4) { d = c; break; }
    }
    // 2) si no, subir desde el título hasta el primer ancestro con 4 campos y el botón Aplicar
    if (!d) for (let n = 1; n <= 12; n++) {
      const c = tit.locator(`xpath=ancestor::*[${n}]`);
      if (await c.locator(CAMPOS).count().catch(() => 0) >= 4 && await c.getByText(/^\s*aplicar\s*$/i).count().catch(() => 0)) { d = c; break; }
    }
    if (!d) return { titulo: true };
    return { d, aplicar: d.getByText(/^\s*aplicar\s*$/i).last(), cancelar: d.getByText(/^\s*cancelar\s*$/i).last() };
  }
  return null;
}

/** Diagnóstico cuando la ventana no se reconoce: guarda cómo está armada (marcos, componentes, campos y botones) */
async function diagnostico(page, nombre) {
  const dir = path.join(DESTINO, '_errores');
  fs.mkdirSync(dir, { recursive: true });
  const partes = [`Marcos (frames): ${page.frames().length}`];
  for (const [k, fr] of page.frames().entries()) {
    const info = await fr.evaluate(() => {
      const norm = (x) => (x || '').replace(/\s+/g, ' ').trim();
      const todos = [...document.querySelectorAll('*')];
      const sombra = todos.filter((e) => e.shadowRoot).map((e) => e.tagName.toLowerCase());
      const conTit = todos.filter((e) => /avanzada de fecha/i.test(e.textContent || '')).slice(-6)
        .map((e) => `${e.tagName.toLowerCase()}.${(e.className && e.className.baseVal === undefined ? e.className : '').toString().slice(0, 60)} → "${norm(e.textContent).slice(0, 120)}"`);
      const campos = [...document.querySelectorAll('input')].filter((e) => e.offsetParent).map((e) => `${e.type}=${e.value}`).slice(0, 30);
      const botones = todos.filter((e) => /^(aplicar|cancelar|avanzado)$/i.test(norm(e.textContent))).map((e) => `${e.tagName.toLowerCase()}:${norm(e.textContent)}`).slice(0, 20);
      const t = todos.filter((e) => /avanzada de fecha/i.test(e.textContent || '')).pop();
      let c = t; for (let i = 0; i < 8 && c && c.parentElement; i++) c = c.parentElement;
      return { url: location.href, sombra: [...new Set(sombra)].slice(0, 30), conTit, campos, botones, html: c ? c.outerHTML.slice(0, 20000) : '' };
    }).catch((e) => ({ error: e.message }));
    partes.push(`\n=== marco ${k} ${info.url || ''}\nshadow DOM en: ${(info.sombra || []).join(', ') || 'ninguno'}\nelementos con el título:\n  ${(info.conTit || []).join('\n  ')}\ncampos visibles: ${(info.campos || []).join(' | ')}\nbotones: ${(info.botones || []).join(' | ')}\n${info.error ? 'error: ' + info.error : ''}\n--- html (recortado) ---\n${info.html || ''}`);
  }
  const f = path.join(dir, `diagnostico_${nombre}.txt`);
  fs.writeFileSync(f, partes.join('\n'));
  log(`   diagnóstico guardado: ${f}`);
}

/** Cierra la ventana de fecha y hora si quedó abierta (tras un error) */
async function cerrarVentana(page) {
  const v = await ventanaFecha(page).catch(() => null);
  if (v?.cancelar) await v.cancelar.click({ timeout: 5000 }).catch(() => {});
  else await page.keyboard.press('Escape').catch(() => {});
}

/** Abre «Avanzado» del filtro «Actividad Fecha y hora» y pone el tramo */
async function ponerTramo(page, fecha, a, b) {
  let m = await marcarFiltro(page);
  for (let k = 0; k < 2 && m.titulo && !(m.avanzado && await page.locator('[data-robot="avanzado"]').isVisible().catch(() => false)); k++) {
    // filtro cerrado (sin botón o con el botón oculto): se despliega
    await page.locator('[data-robot="titulo"]').scrollIntoViewIfNeeded().catch(() => {});
    await page.locator('[data-robot="titulo"]').click();
    await espera(1000);
    m = await marcarFiltro(page);
  }
  if (!m.avanzado) throw new Error(`no encontré el filtro «Actividad Fecha y hora» con su botón «Avanzado». Filtros visibles: ${m.secciones.join(' | ')}`);
  await cerrarDialogos(page);
  await page.locator('[data-robot="avanzado"]').scrollIntoViewIfNeeded().catch(() => {});
  await page.locator('[data-robot="avanzado"]').click({ timeout: 10000 });
  // la ventana «Selección avanzada de fecha y hora» y sus botones se marcan por texto (no siempre son <button>)
  let v = null;
  for (let i = 0; i < 20 && !v?.d; i++) { await espera(500); v = await ventanaFecha(page); }
  if (!v?.d) {
    await diagnostico(page, `${fecha}_${pad(Math.floor(a / 60))}${pad(a % 60)}`);
    throw new Error(v?.titulo ? 'vi el título de la ventana de fecha y hora, pero no sus campos ni el botón «Aplicar»' : 'no apareció la ventana «Selección avanzada de fecha y hora»');
  }
  const modal = v.d;
  const inputs = modal.locator(CAMPOS);
  if (await inputs.count() < 4) throw new Error(`la ventana de fecha y hora tiene ${await inputs.count()} campos (se esperaban 4: De, A, hora de inicio y de finalización)`);
  // orden en el modal: De (fecha), A (fecha), Hora de inicio, Hora de finalización.
  // La hora puede ir con segundos (00:00:00, pantalla oLPNs) o sin ellos (00:00, Seguimiento de la actividad): se usa el
  // formato que ya trae el campo. Sin segundos los tramos se tocan (00:00-02:00, 02:00-04:00…) para no perder el último
  // minuto; un movimiento justo en el borde puede quedar en dos archivos y se descarta el duplicado al importarlo.
  const conSeg = /^\d{1,2}:\d{2}:\d{2}$/.test((await inputs.nth(2).inputValue().catch(() => '')).trim());
  const hm = (m) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
  const valores = conSeg ? [dmy(fecha), dmy(fecha), hms(a), hmsFin(b)] : [dmy(fecha), dmy(fecha), hm(a), b >= 1440 ? '23:59' : hm(b)];
  for (let i = 0; i < 4; i++) {
    const inp = inputs.nth(i);
    await inp.click({ clickCount: 3 });
    await inp.press('Control+A');
    await inp.fill(valores[i]);
    // si el campo no aceptó el valor pegado, se escribe tecla a tecla
    if ((await inp.inputValue().catch(() => '')).trim() !== valores[i]) {
      await inp.press('Control+A'); await inp.press('Backspace');
      await inp.pressSequentially(valores[i], { delay: 40 });
    }
    await inp.press('Tab');
  }
  const puestos = [];
  for (let i = 0; i < 4; i++) puestos.push((await inputs.nth(i).inputValue().catch(() => '?')).trim());
  log(`   ventana de fecha: De ${puestos[0]} · A ${puestos[1]} · ${puestos[2]} a ${puestos[3]}`);
  if (puestos.join('|') !== valores.join('|')) throw new Error(`Active no tomó los valores (se escribió ${valores.join(' / ')}, quedó ${puestos.join(' / ')})`);
  await v.aplicar.click();
  await modal.waitFor({ state: 'hidden', timeout: 15000 }).catch(() => {});
  await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {});
  await espera(1500);
}

/** Cierra cualquier ventana que haya quedado abierta (EXPORTAR o la de fecha y hora) */
/**
 * Cierra la ventana EXPORTAR con su X (su «Cancelar» puede estar desactivado). La X se busca dentro de la ventana:
 * el elemento que se puede pulsar en la esquina superior derecha.
 */
async function cerrarExport(page) {
  const abierta = () => page.getByText(/^\s*exportar trabajo\s*$/i).last().isVisible().catch(() => false);
  if (!(await abierta())) return true;
  const marcada = await page.evaluate(() => {
    const norm = (s) => (s || '').replace(/\s+/g, ' ').trim().toLowerCase();
    const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
    document.querySelectorAll('[data-robot="cerrar-export"]').forEach((e) => e.removeAttribute('data-robot'));
    const boton = [...document.querySelectorAll('body *')].filter((e) => vis(e) && norm(e.textContent) === 'exportar trabajo').pop();
    if (!boton) return false;
    // la ventana: el primer ancestro que también tiene «Disponible» y «Seleccionado»
    let d = boton;
    while (d.parentElement && !(/disponible/i.test(d.textContent) && /seleccionado/i.test(d.textContent))) d = d.parentElement;
    const r = d.getBoundingClientRect();
    const cands = [...d.querySelectorAll('button, a, [role="button"], [aria-label], svg, i, span, mat-icon, ion-icon, img')].filter(vis).filter((e) => {
      const b = e.getBoundingClientRect();
      return b.top - r.top < 90 && r.right - b.right < 90 && b.width < 80 && b.height < 80 && !/exportar/i.test(e.textContent || '');
    });
    // se prefiere un botón o algo con aria-label de cerrar; si no, el que esté más a la derecha
    const x = cands.find((e) => /close|cerrar/i.test(`${e.getAttribute('aria-label') || ''} ${e.className && e.className.baseVal === undefined ? e.className : ''} ${e.textContent || ''}`))
      || cands.sort((a, b) => b.getBoundingClientRect().right - a.getBoundingClientRect().right)[0];
    if (!x) return false;
    (x.closest('button, a, [role="button"]') || x).setAttribute('data-robot', 'cerrar-export');
    return true;
  }).catch(() => false);
  if (marcada) await page.locator('[data-robot="cerrar-export"]').click({ timeout: 5000 }).catch(() => {});
  await espera(800);
  if (await abierta()) { await page.keyboard.press('Escape').catch(() => {}); await espera(800); }
  return !(await abierta());
}

async function cerrarDialogos(page) {
  await cerrarAvisos(page);
  await cerrarExport(page);
  for (let k = 0; k < 3; k++) {
    const c = page.getByText(/^\s*cancelar\s*$/i).last();
    if (!(await c.isVisible().catch(() => false))) break;
    await c.click({ timeout: 5000 }).catch(() => {});
    await espera(700);
  }
  await page.keyboard.press('Escape').catch(() => {});
}

/** Ventana EXPORTAR: marca las columnas «Disponible» y «Seleccionado» y dónde está la columna pedida (texto normalizado) */
const marcarExport = (page, texto) => page.evaluate((texto) => {
  const norm = (s) => (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
  const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
  ['orden-disp', 'orden-sel', 'lista-sel', 'lista-disp'].forEach((k) => document.querySelectorAll(`[data-robot="${k}"]`).forEach((e) => e.removeAttribute('data-robot')));
  const todos = [...document.querySelectorAll('body *')].filter(vis);
  const hDisp = todos.filter((e) => norm(e.textContent) === 'disponible').pop();
  const hSel = todos.filter((e) => norm(e.textContent) === 'seleccionado').pop();
  if (!hDisp || !hSel) return { ok: false };
  // La columna de cada elemento se decide por su posición en pantalla (los encabezados pueden estar en una franja aparte
  // de las listas): lo que queda a la izquierda del encabezado «Seleccionado» es «Disponible».
  const rSel = hSel.getBoundingClientRect(), rDisp = hDisp.getBoundingClientRect();
  const corte = rSel.left - 5;
  const cands = todos.filter((e) => norm(e.textContent) === texto);
  const internos = cands.filter((t) => !cands.some((o) => o !== t && t.contains(o)));
  const cx = (e) => { const r = e.getBoundingClientRect(); return r.left + r.width / 2; };
  const enDisp = internos.find((e) => cx(e) < corte && cx(e) >= rDisp.left - 20);
  const enSel = internos.find((e) => cx(e) >= corte);
  // destino para arrastrar: lo que hay en la lista «Seleccionado», un poco debajo de su encabezado
  const destino = document.elementFromPoint(rSel.left + Math.min(120, rSel.width / 2), rSel.bottom + 60);
  if (destino) destino.setAttribute('data-robot', 'lista-sel');
  if (enDisp) { enDisp.scrollIntoView({ block: 'center' }); enDisp.setAttribute('data-robot', 'orden-disp'); }
  if (enSel) enSel.setAttribute('data-robot', 'orden-sel');
  return { ok: true, enDisp: !!enDisp, enSel: !!enSel, candidatos: internos.length };
}, texto);

/** Deja una columna en Seleccionado. Devuelve 'ya' (ya estaba), 'movida' o null (no se pudo: se exporta igual y se avisa). */
async function asegurarColumna(page, texto, nom) {
  // la lista de columnas se carga un instante después de abrirse la ventana: se espera hasta 10 s a que aparezca el campo
  let m = await marcarExport(page, texto);
  for (let i = 0; i < 20 && !(m.ok && (m.enDisp || m.enSel)); i++) { await espera(500); m = await marcarExport(page, texto); }
  if (!m.ok) { log('   ⚠ no reconocí las columnas Disponible / Seleccionado de la ventana EXPORTAR'); return null; }
  if (m.enSel) return 'ya';
  if (!m.enDisp) { log(`   ⚠ no encontré «${nom}» en Disponible (lo vi ${m.candidatos} vez/veces en la ventana)`); return null; }
  const item = () => page.locator('[data-robot="orden-disp"]');
  const intentos = [
    ['clic', () => item().click()],
    ['doble clic', () => item().dblclick()],
    ['arrastrar', () => item().dragTo(page.locator('[data-robot="lista-sel"]'))],
    ['arrastrar con el mouse', async () => {
      const a = await item().boundingBox(), b = await page.locator('[data-robot="lista-sel"]').boundingBox();
      if (!a || !b) return;
      await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2); await page.mouse.down();
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 15 }); await page.mouse.up();
    }],
  ];
  for (const [como, fn] of intentos) {
    await fn().catch(() => {});
    await espera(900);
    m = await marcarExport(page, texto);
    if (m.enSel) { log(`   «${nom}» pasado a Seleccionado (${como})`); return 'movida'; }
    if (!m.enDisp && !m.enSel) break;
  }
  log(`   ⚠ no pude mover «${nom}» a Seleccionado: se exporta sin esa columna`);
  return null;
}

/**
 * Deja todas las COLUMNAS en Seleccionado y, si se movió alguna, pulsa «Guardar diseño» una vez.
 * Devuelve 'guardado' (se movió alguna), 'ya' (estaban todas) o null (faltó alguna).
 */
async function asegurarColumnas(page) {
  let movidas = 0, faltan = 0;
  for (const [texto, nom] of COLUMNAS) {
    const r = await asegurarColumna(page, texto, nom);
    if (r === 'movida') movidas++; else if (r === null) faltan++;
  }
  if (!movidas) { if (!faltan) log('   columnas de la orden, contenedor nuevo y excepción ya están en Seleccionado'); return faltan ? null : 'ya'; }
  const guardar = page.getByText(/^\s*guardar dise[ñn]o\s*$/i).last();
  if (await guardar.isVisible().catch(() => false)) {
    await guardar.click();
    await espera(1500);
    // si pide confirmar, se acepta
    const ok = page.getByText(/^\s*(aceptar|ok|s[ií]|guardar)\s*$/i).last();
    if (await ok.isVisible().catch(() => false)) { await ok.click().catch(() => {}); await espera(1000); }
    await cerrarAvisos(page);
    log('   «Guardar diseño» pulsado');
  }
  return 'guardado';
}

/** Pulsa Exportar → «Exportar trabajo» y guarda el archivo. Devuelve {ok, archivo} o {ok:false, error, volumen} */
async function exportar(page, base) {
  await cerrarAvisos(page);
  const descarga = page.waitForEvent('download', { timeout: ESPERA_DESCARGA }).then((d) => ({ d })).catch(() => null);
  // aviso de error de Active (ej. «HttpStatus.BAD_REQUEST»): ese sí puede ser por volumen
  const aviso = page.getByText(/HttpStatus\.\w+|BAD_REQUEST/).first();
  const error = aviso.waitFor({ state: 'visible', timeout: ESPERA_DESCARGA })
    .then(async () => ({ e: await aviso.textContent().catch(() => 'error') })).catch(() => null);
  await page.getByRole('button', { name: /^exportar$/i }).first().click();
  // ventana EXPORTAR (columnas Disponible / Seleccionado): antes de exportar, las COLUMNAS deben estar en Seleccionado
  const trabajo = () => page.getByText(/^\s*exportar trabajo\s*$/i).last();
  if (await trabajo().waitFor({ state: 'visible', timeout: 20000 }).then(() => true).catch(() => false)) {
    const orden = await asegurarColumnas(page);
    if (orden === 'guardado' && !(await trabajo().isVisible().catch(() => false))) {
      // si «Guardar diseño» cerró la ventana, se vuelve a abrir
      await page.getByRole('button', { name: /^exportar$/i }).first().click();
      await trabajo().waitFor({ state: 'visible', timeout: 20000 }).catch(() => {});
    }
    await trabajo().click();
    log('   «Exportar trabajo» pulsado, esperando el archivo…');
  }
  const r = await Promise.race([descarga, error]);
  if (r?.d) {
    const ext = path.extname(r.d.suggestedFilename()) || '.xlsx';
    const archivo = base + ext;
    await r.d.saveAs(path.join(DESTINO, archivo));
    // se confirma que el archivo trae las columnas pedidas
    const faltan = faltanEn(archivo);
    log(faltan.length ? `   ⚠ el archivo NO trae: ${faltan.join(', ')}` : '   ✔ el archivo trae orden, contenedor nuevo y excepción');
    if (!(await cerrarExport(page))) {
      // con la ventana EXPORTAR abierta el botón Exportar de la pantalla no responde y fallan los tramos siguientes:
      // se recarga Active aquí mismo para dejar la pantalla limpia (el archivo de este tramo ya está guardado)
      log('   ⚠ no pude cerrar la ventana EXPORTAR: recargo Active para dejarla limpia');
      await page.goto(URL_PANTALLA, { timeout: 60000 }).catch((e) => anotar(`   al recargar: ${e.message}`));
      await esperarListo(page);
    }
    return { ok: true, archivo };
  }
  // sin archivo: se guarda lo que muestra Active (mensajes y captura) para saber dónde deja el trabajo de exportación
  const msgs = (await page.locator('[role="alert"], [class*="toast"], [class*="snack"], [class*="notif"], [class*="message"]').allInnerTexts().catch(() => []))
    .map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 5);
  const dir = path.join(DESTINO, '_errores'); fs.mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, `exportar_${base}.png`) }).catch(() => {});
  await cerrarDialogos(page);
  if (r?.e) return { ok: false, error: r.e.trim(), volumen: true };
  return { ok: false, error: `Active no entregó un archivo en ${ESPERA_DESCARGA / 60000} min${msgs.length ? ` (mensajes: ${msgs.join(' / ')})` : ''}` };
}

// tramos sin movimientos vistos en esta ejecución (lo normal del sábado 23:00 al domingo 21:00, sin operación). No se
// saltan por horario, porque a veces hay operación; y al relanzar el robot se consultan de nuevo.
const vacios = new Set();

async function tramo(page, fecha, a, b) {
  const base = nombre(fecha, a, b);
  if (vacios.has(base)) return;   // ya salió sin registros en esta ejecución: el repaso no lo vuelve a consultar
  if (yaExiste(base)) { log(`${fecha} ${hms(a)}-${hmsFin(b)}: ya descargado, se salta`); return; }
  // archivos ya bajados de ese día como intervalos [desde, hasta) en minutos (SEG_ALM_2026-10-01_0400-0459 → 240-300)
  const hechos = fs.readdirSync(DESTINO).filter((x) => x.startsWith(`SEG_ALM_${fecha}_`) && !faltanEn(x).length)
    .map((x) => x.match(new RegExp(`^SEG_ALM_${fecha}_(\\d{2})(\\d{2})-(\\d{2})(\\d{2})\\.`)))
    .filter(Boolean).map((m) => [+m[1] * 60 + +m[2], +m[3] * 60 + +m[4] + 1]);
  // un archivo más largo ya lo cubre (por ejemplo uno de 2 horas bajado antes): se salta
  const cubre = hechos.find(([s, e]) => s <= a && e >= b);
  if (cubre) { log(`${fecha} ${hms(a)}-${hmsFin(b)}: ya cubierto por el archivo ${hms(cubre[0])}-${hmsFin(cubre[1])}, se salta`); return; }
  // si en una vuelta anterior este tramo se partió (hay un archivo más corto que empieza a la misma hora), se va directo a
  // sus mitades sin volver a pedirle a Active el tramo completo
  if (b - a > MIN_PARTIR && hechos.some(([s, e]) => s === a && e < b)) {
    const m = a + Math.ceil((b - a) / 2 / MIN_PARTIR) * MIN_PARTIR;
    await tramo(page, fecha, a, m);
    await tramo(page, fecha, m, b);
    return;
  }
  await ponerTramo(page, fecha, a, b);
  let reg = await totalRegistros(page);
  // hora sin movimientos: Active no muestra el pie «Mostrando…» ni resultados (y «Exportar trabajo» queda desactivado).
  // Se espera y se vuelve a mirar antes de darla por vacía, por si la lista aún estaba cargando.
  if (reg === null) {
    await espera(5000);
    reg = await totalRegistros(page);
    // solo cuenta como vacía si la pantalla de Seguimiento sigue ahí (botón «Exportar»): si se cerró la sesión, no
    if (reg === null && !(await page.getByText(/ID de usuario\s*:/i).first().isVisible().catch(() => false))
      && await page.getByRole('button', { name: /^exportar$/i }).first().isVisible().catch(() => false)) reg = 0;
  }
  if (await sesionCerrada(page)) throw new Error('Active cerró la sesión');
  if (reg === 0) { vacios.add(base); log(`${fecha} ${hms(a)}-${hmsFin(b)}: 0 registros`); registrar(fecha, a, b, 0, '', 'sin registros'); return; }
  log(`${fecha} ${hms(a)}-${hmsFin(b)}: ${reg ?? '?'} registros, exportando…`);
  const r = await exportar(page, base);
  if (r.ok) { descargados.push({ archivo: r.archivo, reg }); log(`   guardado ${r.archivo}`); registrar(fecha, a, b, reg, r.archivo, 'ok'); return; }
  if (!r.volumen) {
    log(`   ${r.error}`);
    registrar(fecha, a, b, reg, '', `sin archivo: ${r.error.replace(/;/g, ',')}`);
    throw Object.assign(new Error(r.error), { detener: true });
  }
  if (b - a > MIN_PARTIR) {
    const m = a + Math.ceil((b - a) / 2 / MIN_PARTIR) * MIN_PARTIR;
    log(`   Active respondió «${r.error}»: parto el tramo en ${hms(a)}-${hmsFin(m)} y ${hms(m)}-${hmsFin(b)}`);
    await tramo(page, fecha, a, m);
    await tramo(page, fecha, m, b);
    return;
  }
  log(`   NO se pudo descargar (${r.error})`);
  registrar(fecha, a, b, reg, '', `error: ${r.error}`);
}

// ---------- abrir Active ----------
// El inicio de sesión lo hace el usuario en la ventana de Edge. Active no conserva la sesión si Edge se cierra, así que
// para trabajar en segundo plano se usa esa misma ventana y se mueve fuera de la pantalla: no estorba y no hay que
// minimizarla. Con SEG_ALM_VISIBLE=1 la ventana se queda a la vista.
// Active (Manhattan): se abre la pantalla «Seguimiento de la actividad del almacén»; sin sesión, Active pide iniciarla
const URL_PANTALLA = process.env.ACTIVE_URL || 'https://parip.sce.manh.com/udc/dm/screen/dmui-search/dmui_activitytracking';

const buscarPantalla = async (ctx) => { for (const x of ctx.pages()) if (PANTALLA.test(await x.textContent('body').catch(() => ''))) return x; return null; };

// Si el acceso guardado falla una vez (clave cambiada, pantalla distinta), no se vuelve a intentar solo en esta ejecución:
// repetir una clave mala bloquearía la cuenta de Active.
let loginFallido = false;

/**
 * Inicia sesión en Active con el acceso guardado. true si llegó a la pantalla.
 * Recorrido de PARI: en la página de Manhattan se pulsa «PARI Users» (no se usa su formulario propio de Username/Password) y se abre
 * el inicio de sesión de Cencosud (en la misma pestaña o en una ventana aparte), con correo o cencosud\usuario y la clave.
 */
async function entrarActive(page, cred) {
  const ve = (l) => l.isVisible().catch(() => false);
  const hay = () => ve(page.getByText(PANTALLA).first());
  const botonPari = () => page.getByRole('button', { name: /PARI Users/i }).or(page.getByRole('link', { name: /PARI Users/i })).or(page.getByText(/^\s*PARI Users\s*$/i)).first();
  // formulario de Cencosud: campo de usuario (correo o cencosud\usuario) y clave en la misma página
  const formCencosud = (p) => ({
    usuario: p.locator('#userNameInput:visible, input[name="UserName"]:visible, input[type="email"]:visible, input[placeholder*="example" i]:visible').first(),
    clave: p.locator('#passwordInput:visible, input[name="Password"]:visible, input[type="password"]:visible').first(),
    boton: p.locator('#submitButton:visible').or(p.getByRole('button', { name: /^\s*(iniciar sesi[oó]n|sign in)\s*$/i })).first(),
  });
  await page.goto(URL_PANTALLA, { timeout: 60000 }).catch(() => {});
  let f = formCencosud(page);
  for (let i = 0; i < 45 && !(await hay() || await ve(botonPari()) || await ve(f.usuario)); i++) await espera(1000);
  if (await hay()) return true;
  let login = page;
  if (await ve(botonPari())) {
    log('Inicio de sesión: «PARI Users»…');
    const ventana = page.context().waitForEvent('page', { timeout: 10000 }).catch(() => null);
    await botonPari().click().catch(() => {});
    const nueva = await ventana;
    if (nueva) { login = nueva; await nueva.waitForLoadState('domcontentloaded').catch(() => {}); }
    f = formCencosud(login);
    for (let i = 0; i < 40 && !(await ve(f.clave)) && !(await hay()); i++) await espera(1000);
    if (await hay()) return true;
  }
  if (!(await ve(f.usuario)) || !(await ve(f.clave))) { log('⚠ No encontré el formulario de inicio de sesión de Cencosud.'); return false; }
  log('Inicio de sesión: usuario y clave de Cencosud…');
  await f.usuario.fill(cred.usuario);
  await f.clave.fill(cred.clave);
  if (await ve(f.boton)) await f.boton.click().catch(() => {}); else await f.clave.press('Enter').catch(() => {});
  // si el inicio de sesión fue en una ventana aparte, Active sigue en la pestaña original
  if (login !== page) for (let i = 0; i < 30 && !login.isClosed(); i++) await espera(1000);
  // tras el envío: la pantalla puede aparecer sola o quedar en la página de inicio de Active
  for (let i = 0; i < 40; i++) { if (await hay()) return true; await espera(1000); }
  await page.goto(URL_PANTALLA, { timeout: 60000 }).catch(() => {});
  await page.getByText(PANTALLA).first().waitFor({ timeout: 45000 }).catch(() => {});
  return hay();
}

/** Foto de la pantalla de inicio de sesión cuando el acceso guardado no funcionó (la clave se ve oculta) */
async function capturaLogin(page) {
  const dir = path.join(DESTINO, '_errores');
  fs.mkdirSync(dir, { recursive: true });
  const foto = path.join(dir, 'inicio_de_sesion.png');
  await page.screenshot({ path: foto, timeout: 15000 }).then(() => log(`   captura: ${foto}`)).catch(() => {});
}

/** Vuelve a iniciar sesión con el acceso guardado cuando Active la cerró a mitad del trabajo */
async function reingresar(page) {
  const cred = leerCredenciales();
  if (!cred || loginFallido) return false;
  log('Active cerró la sesión: inicio sesión de nuevo con el acceso guardado…');
  const ok = await entrarActive(page, cred);
  if (ok) { await esperarListo(page); log('✔ Sesión recuperada'); return true; }
  loginFallido = true;
  log('⚠ No pude iniciar sesión con el acceso guardado (¿cambió la clave? ejecuta robot-clave.bat).');
  await capturaLogin(page);
  return false;
}

/** Abre Edge, inicia sesión (con el acceso guardado o, si no hay, esperando a que el usuario la inicie) y devuelve la pantalla de Seguimiento */
async function abrirActive() {
  // que Windows no «duerma» la ventana por estar tapada o fuera de la pantalla (se suma a las opciones de Playwright)
  const ctx = await chromium.launchPersistentContext(PERFIL, {
    channel: 'msedge', headless: false, acceptDownloads: true, viewport: null,
    args: ['--start-maximized', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling'],
  });
  const page = ctx.pages()[0] || await ctx.newPage();
  const cred = leerCredenciales();
  let entro = false;
  if (cred) {
    log(`Iniciando sesión en Active con el acceso guardado de «${cred.usuario}»…`);
    entro = await entrarActive(page, cred);
    if (entro) log('✔ Sesión iniciada');
    else { loginFallido = true; log('⚠ El acceso guardado no entró a Active (¿cambió la clave? ejecuta robot-clave.bat).'); await capturaLogin(page); }
  } else await page.goto(URL_PANTALLA).catch(() => {});
  if (!entro) {
    if (SIN_PREGUNTAR || !process.stdin.isTTY) {
      log('No pude iniciar sesión sola y no hay quien la inicie: el robot se detiene. Revisa el acceso con robot-clave.bat.');
      await ctx.close(); process.exit(1);
    }
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    await rl.question('\nEn la ventana de Edge: si Active lo pide, inicia sesión.\nCuando veas Active (la pantalla de Seguimiento o la de inicio), vuelve aquí y presiona Enter… ');
    rl.close();
  }
  let p = await buscarPantalla(ctx);
  if (!p) {
    // después del inicio de sesión Active puede quedar en su página de inicio: se abre la pantalla de nuevo
    log('Abriendo «Seguimiento de la actividad del almacén»…');
    await page.goto(URL_PANTALLA).catch(() => {});
    await page.getByText(PANTALLA).first().waitFor({ timeout: 60000 }).catch(() => {});
    await espera(3000);
    p = await buscarPantalla(ctx);
  }
  if (!p) { console.log('No encontré la pantalla «Seguimiento de la actividad del almacén» abierta. Ábrela y vuelve a lanzar el robot.'); await ctx.close(); process.exit(1); }
  return { ctx, p };
}

/** Saca la ventana de la pantalla sin minimizarla ni cerrarla (se conserva la sesión y el tamaño) */
async function apartarVentana(page) {
  if (process.env.SEG_ALM_VISIBLE === '1') return;
  try {
    const cdp = await page.context().newCDPSession(page);
    const { windowId, bounds } = await cdp.send('Browser.getWindowForTarget');
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: { left: -32000, top: -32000, width: Math.max(bounds.width || 0, 1920), height: Math.max(bounds.height || 0, 1080) } });
    log('✔ Trabajando en segundo plano: la ventana de Edge quedó fuera de la pantalla. No la cierres desde la barra de tareas.');
  } catch { log('⚠ no pude apartar la ventana de Edge: déjala abierta sin minimizarla'); }
}

/** Pantalla de Manhattan sin sesión: «Do you want to log out?» o el campo de contraseña */
async function sesionCerrada(page) {
  return (await page.getByText(/do you want to log out/i).first().isVisible().catch(() => false))
    || page.locator('input[type="password"]').first().isVisible().catch(() => false);
}

/**
 * Evita que Windows apague la pantalla o suspenda el PC por inactividad mientras el robot trabaja. No cambia la
 * configuración de energía: un proceso auxiliar hace la petición y, al terminar el robot (aunque se cierre la ventana),
 * se cierra y la petición desaparece. No impide suspender a mano, con el botón de encendido o al cerrar la tapa.
 */
function mantenerDespierto() {
  if (process.platform !== 'win32') return;
  const orden = [
    "$f = Add-Type -PassThru -Name Energia -Namespace Robot -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint e);'",
    // 0x80000003 = ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED
    '$r = $f::SetThreadExecutionState([uint32]"0x80000003")',
    "if ($r -eq 0) { exit 1 }",
    `Wait-Process -Id ${process.pid}`,
  ].join('; ');
  const h = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(orden, 'utf16le').toString('base64')],
    { stdio: 'ignore', windowsHide: true });
  const aviso = () => log('⚠ no pude evitar la suspensión automática: revisa que el PC no se suspenda mientras descarga');
  h.on('error', aviso);
  h.on('exit', (codigo) => { if (codigo) aviso(); });
  h.unref();
  process.on('exit', () => h.kill());
  log('El PC no se suspenderá por inactividad mientras el robot trabaja. No lo bloquees, no cierres la tapa ni uses el botón de encendido.');
}

/** Corta una operación que no responde: con la página trabada, algunas órdenes no vuelven nunca */
const limite = (promesa, ms, siNo) => Promise.race([promesa.catch(() => siNo), new Promise((r) => setTimeout(r, ms, siNo).unref())]);

/** Tras cargar la pantalla, Active consulta todos los registros sin filtro («Espere por favor…»): se espera a que termine
 *  y a que el panel de filtros esté pintado antes de aplicar el tramo (si no, «no encontré el filtro Actividad Fecha y hora») */
async function esperarListo(page) {
  await page.getByRole('button', { name: /^exportar$/i }).first().waitFor({ timeout: 60000 }).catch(() => {});
  await page.getByText(/espere por favor/i).first().waitFor({ state: 'hidden', timeout: 90000 }).catch(() => {});
  await page.getByText(/^\s*filtros\s*$/i).first().waitFor({ timeout: 30000 }).catch(() => {});
  await espera(1500);
}

/** Vuelve a cargar la pantalla de Active; si la pestaña no responde, abre otra en la misma ventana (misma sesión) */
async function recuperar(ctx, page) {
  const responde = await limite(page.evaluate(() => true), 10000, false);
  log(`   recuperando Active (la pestaña ${responde ? 'responde' : 'NO responde'})…`);
  const lista = (x) => x.getByRole('button', { name: /^exportar$/i }).first().waitFor({ timeout: 60000 }).then(() => true).catch(() => false);
  if (responde) {
    await page.goto(URL_PANTALLA, { timeout: 60000 }).catch((e) => anotar(`   al recargar: ${e.message}`));
    if (await lista(page)) { await esperarListo(page); log('   Active recargado'); return page; }
    if (await limite(sesionCerrada(page), 10000, false)) return page;
  }
  const nueva = await limite(ctx.newPage(), 30000, null);
  if (!nueva) { log('   ⚠ no pude abrir otra pestaña'); return page; }
  await limite(page.close(), 10000);
  await nueva.goto(URL_PANTALLA, { timeout: 60000 }).catch((e) => anotar(`   al abrir la pestaña: ${e.message}`));
  const listaNueva = await lista(nueva);
  if (listaNueva) await esperarListo(nueva);
  log(listaNueva ? '   Active abierto en una pestaña nueva' : '   ⚠ la pestaña nueva no muestra la pantalla de Seguimiento');
  await apartarVentana(nueva);
  return nueva;
}

/** Si un tramo no termina ni da error en el plazo (página trabada), se trata como error para poder recuperarse */
function conPlazo(promesa, minutos) {
  let reloj;
  const vence = new Promise((_, rechazar) => { reloj = setTimeout(() => rechazar(new Error(`el tramo no respondió en ${minutos} min`)), minutos * 60000); });
  return Promise.race([promesa, vence]).finally(() => clearTimeout(reloj));
}

// ---------- resumen final ----------
const descargados = [];   // archivos bajados en esta ejecución: { archivo, reg }

const duracion = (ms) => {
  const t = Math.round(ms / 1000), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60);
  return `${h ? `${h} h ` : ''}${h || m ? `${m} min ` : ''}${t % 60} s`;
};

/** Rango, archivos, tiempo y lo que falta (se revisa en la carpeta qué horas quedaron sin archivo y sin confirmar vacías) */
function resumen(desde, hasta, inicio, estado) {
  const lista = dias(desde, hasta);
  const nombres = [...fs.readdirSync(DESTINO), ...[...vacios].map((x) => `${x}.vacio`)];
  let enCarpeta = 0;
  const faltan = [];
  for (const f of lista) {
    const tramos = nombres.map((x) => x.match(new RegExp(`^SEG_ALM_${f}_(\\d{2})(\\d{2})-(\\d{2})(\\d{2})\\.(csv|xlsx|vacio)$`))).filter(Boolean);
    enCarpeta += tramos.filter((m) => m[5] !== 'vacio').length;
    const huecos = [];
    let hasta_min = 0;
    for (const [a, b] of tramos.map((m) => [+m[1] * 60 + +m[2], +m[3] * 60 + +m[4] + 1]).sort((x, y) => x[0] - y[0])) {
      if (a > hasta_min) huecos.push([hasta_min, a]);
      hasta_min = Math.max(hasta_min, b);
    }
    if (hasta_min < 1440) huecos.push([hasta_min, 1440]);
    if (huecos.length) faltan.push(`${dmy(f)}: ${huecos.map(([a, b]) => `${hms(a).slice(0, 5)}-${hmsFin(b).slice(0, 5)}`).join(', ')}`);
  }
  const registros = descargados.reduce((t, x) => t + (x.reg || 0), 0);
  const linea = '='.repeat(60);
  log(linea);
  log(`RESUMEN (${estado})`);
  log(`  Rango de fechas:      ${dmy(desde)} al ${dmy(hasta)} (${lista.length} día${lista.length > 1 ? 's' : ''})`);
  log(`  Archivos descargados: ${descargados.length} en esta ejecución (${registros.toLocaleString('es-CL')} registros)`);
  log(`  Archivos del rango:   ${enCarpeta} en la carpeta (incluye los de ejecuciones anteriores)`);
  log(`  Tramos sin registros: ${vacios.size}`);
  log(`  Tiempo de ejecución:  ${duracion(Date.now() - inicio)}`);
  if (!faltan.length) log('  ✔ Rango completo: no quedan horas pendientes');
  else {
    log(`  ⚠ Horas pendientes en ${faltan.length} día${faltan.length > 1 ? 's' : ''}:`);
    for (const x of faltan) log(`      ${x}`);
  }
  log(linea);
}

/**
 * Descarga un rango de fechas. Con `tope` ({ fecha, minuto }) no pide los tramos de ese día que aún no terminaron;
 * con `sesion` ({ ctx, p }) usa el Edge ya abierto y lo deja abierto. Devuelve la pestaña de trabajo.
 */
async function ejecutar(desde, hasta, { tope = null, sesion = null } = {}) {
  fs.mkdirSync(DESTINO, { recursive: true });
  anotar(`===== inicio ${desde} a ${hasta} =====`);
  const { ctx, p: primera } = sesion || await abrirActive();
  let p = primera;
  if (!sesion) {
    await p.bringToFront();
    await apartarVentana(p);
    mantenerDespierto();
  }
  const inicio = Date.now();   // el tiempo se cuenta desde que empieza a descargar (sin el inicio de sesión)
  const antes = descargados.length;
  log(`Descargando del ${desde} al ${hasta} en tramos de ${TRAMO_MIN} min → ${DESTINO}`);
  const dirErr = path.join(DESTINO, '_errores');
  let seguidos = 0;
  // cada tramo se intenta hasta 3 veces (antes de la tercera se recarga Active); al terminar el rango se hace un repaso
  const intentar = async (f, a) => {
    const b = Math.min(1440, a + TRAMO_MIN);
    for (let k = 1; k <= 3; k++) {
      try { await conPlazo(tramo(p, f, a, b), 10); return; }
      catch (e) {
        anotar(`   detalle del error (${f} ${hms(a)}, intento ${k}): ${e.message}`);
        if (k === 3 || await limite(sesionCerrada(p), 10000, false)) throw e;
        log(`   reintento ${f} ${hms(a)} (${e.message.split('\n')[0]})`);
        if (k === 1) { await limite(cerrarDialogos(p), 30000); await espera(2000); }
        else p = await recuperar(ctx, p);
      }
    }
  };
  const vueltas = [['descarga', dias(desde, hasta)], ['repaso de los tramos que faltan', dias(desde, hasta)]];
  for (const [nomVuelta, lista] of vueltas) {
    if (nomVuelta !== 'descarga') log(`— ${nomVuelta} —`);
    seguidos = 0;
  for (const f of lista) {
    for (let a = 0; a < 1440; a += TRAMO_MIN) {
      if (tope && f === tope.fecha && a + TRAMO_MIN > tope.minuto) break;   // ese tramo aún no termina
      try { await intentar(f, a); seguidos = 0; }
      catch (e) {
        const msg = e.message.split('\n')[0];
        log(`   falló ${f} ${hms(a)}: ${msg}`);
        registrar(f, a, Math.min(1440, a + TRAMO_MIN), '', '', `falló: ${msg.replace(/;/g, ',')}`);
        fs.mkdirSync(dirErr, { recursive: true });
        const foto = path.join(dirErr, `error_${f}_${pad(Math.floor(a / 60))}${pad(a % 60)}.png`);
        await p.screenshot({ path: foto, timeout: 15000 }).then(() => log(`   captura: ${foto}`)).catch((x) => log(`   no se pudo tomar la captura: ${x.message.split('\n')[0]}`));
        let cerrada = await limite(sesionCerrada(p), 10000, false);
        if (cerrada && await reingresar(p)) cerrada = false;   // con el acceso guardado se sigue; el tramo se retoma en el repaso
        if (cerrada) {
          resumen(desde, hasta, inicio, 'detenido: Active cerró la sesión');
          log('Se detiene: Active cerró la sesión. Vuelve a abrir el robot con las mismas fechas e inicia sesión; lo ya descargado se salta.');
          await ctx.close();
          process.exit(1);
        }
        p = await recuperar(ctx, p);
        if (++seguidos >= 3) {
          resumen(desde, hasta, inicio, 'detenido por 3 tramos seguidos con error');
          log('Se detiene: 3 tramos seguidos con error. Envía la captura de _errores y lo que muestra esta ventana para ajustar el robot.');
          await ctx.close();
          process.exit(1);
        }
      }
    }
  }
  }
  if (tope) log(`Pasada lista: ${descargados.length - antes} archivo(s) nuevo(s) en ${duracion(Date.now() - inicio)}.`);
  else {
    resumen(desde, hasta, inicio, 'terminado');
    log('Terminado. Revisa log_descargas.csv para ver los tramos con error (se pueden relanzar: los descargados se saltan).');
  }
  if (!sesion) await ctx.close();
  return p;
}

// ---------- jornada: una pasada por hora, de lunes a viernes ----------
const HORA_INI = 7, HORA_FIN = 16;   // pasadas a las 7:05, 8:05 … 16:05 (cada una baja hasta la hora en punto)
const esLaboral = (d) => d.getDay() >= 1 && d.getDay() <= 5;
const minDelDia = (d) => d.getHours() * 60 + d.getMinutes();
const finDeJornada = (d) => !esLaboral(d) || minDelDia(d) >= HORA_FIN * 60 + 30;

/** Deja Edge abierto con la sesión iniciada y, cada hora entre las 7:00 y las 16:00 de lunes a viernes, baja lo que falta del día */
async function jornada() {
  fs.mkdirSync(DESTINO, { recursive: true });
  if (finDeJornada(new Date())) { console.log(`Fuera del horario del robot (lunes a viernes, hasta las ${HORA_FIN}:30). No hago nada.`); return; }
  anotar('===== inicio de jornada =====');
  const sesion = await abrirActive();
  const ctx = sesion.ctx;
  let p = sesion.p;
  await p.bringToFront();
  await apartarVentana(p);
  mantenerDespierto();
  log(`Jornada: una pasada por hora entre las ${HORA_INI}:05 y las ${HORA_FIN}:05, de lunes a viernes. Se cierra sola a las ${HORA_FIN}:30.`);
  let ultima = -1, primera = true;
  while (!finDeJornada(new Date())) {
    const ahora = new Date();
    let h = -1;
    for (let x = HORA_INI; x <= HORA_FIN; x++) if (minDelDia(ahora) >= x * 60 + 5) h = x;
    if (h <= ultima) { await espera(30000); continue; }
    let desde = ymd(ahora);
    if (primera) { const d = new Date(ahora); do d.setDate(d.getDate() - 1); while (!esLaboral(d)); desde = ymd(d); }   // la primera pasada completa el día laboral anterior
    log(`— Pasada de las ${pad(h)}:05: baja hasta las ${pad(h)}:00 —`);
    try {
      if (!primera) {
        if (await limite(sesionCerrada(p), 10000, false)) await reingresar(p);
        p = await recuperar(ctx, p);
      }
      p = await ejecutar(desde, ymd(ahora), { tope: { fecha: ymd(ahora), minuto: h * 60 }, sesion: { ctx, p } });
    } catch (e) { log(`⚠ La pasada de las ${pad(h)}:05 terminó con error: ${e.message.split('\n')[0]}. Se reintenta en la próxima hora.`); }
    ultima = h; primera = false;
  }
  log('Jornada terminada. Cierro Edge.');
  await ctx.close();
}

async function main() {
  const [a1, a2] = process.argv.slice(2).filter((x) => x !== 'auto');
  if (a1 === 'clave') return guardarCredenciales();
  if (a1 === 'jornada') return jornada();
  // una pasada (la lanza el Centro de control): baja hoy hasta la hora en punto. Con «anterior» (primera pasada automática del día)
  // completa además el día laboral anterior.
  if (a1 === 'pasada') {
    const ahora = new Date();
    let desde = ymd(ahora);
    if (a2 === 'anterior') { const d = new Date(ahora); do d.setDate(d.getDate() - 1); while (!esLaboral(d)); desde = ymd(d); }
    fs.mkdirSync(DESTINO, { recursive: true });
    log(`— Pasada de las ${pad(ahora.getHours())}:${pad(ahora.getMinutes())}: baja ${desde === ymd(ahora) ? 'hoy' : `desde el ${desde} hasta hoy`} hasta las ${pad(ahora.getHours())}:00 —`);
    await ejecutar(desde, ymd(ahora), { tope: { fecha: ymd(ahora), minuto: ahora.getHours() * 60 } });
    return;
  }
  if (a1 === 'probar') {   // solo prueba el inicio de sesión: abre Active, entra y cierra (no descarga nada)
    const cred = leerCredenciales();
    if (!cred) { log('No hay usuario y clave (ni en backend/.env ni guardados con robot-clave.bat).'); process.exit(1); }
    const ctx = await chromium.launchPersistentContext(PERFIL, { channel: 'msedge', headless: false, viewport: null, args: ['--start-maximized'] });
    const page = ctx.pages()[0] || await ctx.newPage();
    log(`Probando el inicio de sesión de «${cred.usuario}»…`);
    const ok = await entrarActive(page, cred);
    if (ok) log('✔ Entró a Active y abrió «Seguimiento de la actividad del almacén».');
    else { log('⚠ No pudo entrar a Active.'); await capturaLogin(page); }
    await ctx.close();
    process.exit(ok ? 0 : 1);
  }
  const desde = a1, hasta = a2 || a1;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(desde || '') || !/^\d{4}-\d{2}-\d{2}$/.test(hasta) || hasta < desde) {
    console.log('Uso: node descargar.mjs AAAA-MM-DD [AAAA-MM-DD]   ej.: node descargar.mjs 2026-11-14 2026-11-28\n     node descargar.mjs jornada   (una pasada por hora, lunes a viernes de 7:00 a 16:00)\n     node descargar.mjs clave     (guardar o cambiar el usuario y la clave de Active)');
    process.exit(1);
  }
  await ejecutar(desde, hasta);
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
