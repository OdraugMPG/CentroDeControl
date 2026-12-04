// Filtros y vistas que se recuerdan al cambiar de menú o de vista: como useState, pero el valor queda guardado en la
// sesión del navegador (sessionStorage) con una clave por pantalla. Se mantiene al volver a la vista o al recargar la
// página y se limpia al cerrar la pestaña. Si la pantalla agrega un filtro nuevo, toma su valor inicial (se combinan
// los objetos). Sin almacenamiento disponible funciona como un useState normal.
import { useCallback, useState } from 'react';

const PREF = 'cc:filtros:';
const esObj = (v) => v && typeof v === 'object' && !Array.isArray(v);

export function useRecordado(clave, inicial) {
  const [v, setV] = useState(() => {
    const ini = typeof inicial === 'function' ? inicial() : inicial;
    try {
      const g = sessionStorage.getItem(PREF + clave);
      if (g !== null) { const x = JSON.parse(g); return esObj(ini) && esObj(x) ? { ...ini, ...x } : x; }
    } catch { /* sin almacenamiento o valor dañado: el inicial */ }
    return ini;
  });
  const set = useCallback((n) => setV((prev) => {
    const val = typeof n === 'function' ? n(prev) : n;
    try { sessionStorage.setItem(PREF + clave, JSON.stringify(val)); } catch { /* sin almacenamiento: solo en memoria */ }
    return val;
  }), [clave]);
  return [v, set];
}
