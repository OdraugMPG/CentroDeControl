// Filtros y vistas que se recuerdan al cambiar de menú o de vista: como useState, pero el valor queda guardado en la
// sesión del navegador (sessionStorage) con una clave por pantalla. Se mantiene al volver a la vista o al recargar la
// página y se limpia al cerrar la pestaña o con «Limpiar filtros» (barra superior), que borra los filtros de la vista
// abierta. Si la pantalla agrega un filtro nuevo, toma su valor inicial (se combinan los objetos). Guarda también
// selecciones múltiples (Set), sueltas o dentro de un objeto. Sin almacenamiento disponible funciona como un useState normal.
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

const PREF = 'cc:filtros:';
const esObj = (v) => v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype;
const aTexto = (v) => JSON.stringify(v, (k, x) => (x instanceof Set ? { $set: [...x] } : x));
const deTexto = (s) => JSON.parse(s, (k, x) => (x && typeof x === 'object' && Array.isArray(x.$set) && Object.keys(x).length === 1 ? new Set(x.$set) : x));

// claves de las pantallas abiertas (para «Limpiar filtros») y aviso a quien muestra el botón
const montadas = new Map();
const oyentes = new Set();
let version = 0;
const avisar = () => { version++; oyentes.forEach((f) => f()); };
const hay = (k) => { try { return sessionStorage.getItem(PREF + k) !== null; } catch { return false; } };

export function useRecordado(clave, inicial) {
  const [v, setV] = useState(() => {
    const ini = typeof inicial === 'function' ? inicial() : inicial;
    try {
      const g = sessionStorage.getItem(PREF + clave);
      if (g !== null) { const x = deTexto(g); return esObj(ini) && esObj(x) ? { ...ini, ...x } : x; }
    } catch { /* sin almacenamiento o valor dañado: el inicial */ }
    return ini;
  });
  useEffect(() => {
    montadas.set(clave, (montadas.get(clave) || 0) + 1); avisar();
    return () => { const n = (montadas.get(clave) || 1) - 1; if (n) montadas.set(clave, n); else montadas.delete(clave); avisar(); };
  }, [clave]);
  const set = useCallback((n) => setV((prev) => {
    const val = typeof n === 'function' ? n(prev) : n;
    try { sessionStorage.setItem(PREF + clave, aTexto(val)); } catch { /* sin almacenamiento: solo en memoria */ }
    queueMicrotask(avisar);
    return val;
  }), [clave]);
  return [v, set];
}

/** Lee y guarda un valor recordado sin estado de React (p. ej. el turno elegido, que vive en la URL). */
export function leerRecordado(clave) { try { const g = sessionStorage.getItem(PREF + clave); return g === null ? null : deTexto(g); } catch { return null; } }
export function guardarRecordado(clave, val) { try { sessionStorage.setItem(PREF + clave, aTexto(val)); } catch { /* sin almacenamiento */ } avisar(); }
export function registrarClave(clave) {
  montadas.set(clave, (montadas.get(clave) || 0) + 1); avisar();
  return () => { const n = (montadas.get(clave) || 1) - 1; if (n) montadas.set(clave, n); else montadas.delete(clave); avisar(); };
}

/** ¿La vista abierta tiene filtros guardados? (para mostrar «Limpiar filtros») */
export function useHayFiltros() {
  return useSyncExternalStore((f) => { oyentes.add(f); return () => oyentes.delete(f); }, () => version && [...montadas.keys()].some(hay), () => false);
}

/** Borra los filtros guardados de la vista abierta. Quien llama vuelve a montar la vista para que tome los valores iniciales. */
export function limpiarFiltros() {
  for (const k of montadas.keys()) { try { sessionStorage.removeItem(PREF + k); } catch { /* sin almacenamiento */ } }
  avisar();
}
