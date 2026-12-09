// Pantalla completa de un bloque de la página (la animación del recorrido de picking): usa la API Fullscreen del navegador.
// Devuelve si el bloque está en pantalla completa, la función para entrar o salir y el alto de la ventana (para que la vista
// 3D ocupe el espacio disponible). Se sale también con Esc.
import { useEffect, useState } from 'react';

export function usePantallaCompleta(ref) {
  const [activa, setActiva] = useState(false);
  const [alto, setAlto] = useState(() => (typeof window === 'undefined' ? 900 : window.innerHeight));
  useEffect(() => {
    const cambio = () => { setActiva(!!ref.current && document.fullscreenElement === ref.current); setAlto(window.innerHeight); };
    document.addEventListener('fullscreenchange', cambio);
    window.addEventListener('resize', cambio);
    return () => { document.removeEventListener('fullscreenchange', cambio); window.removeEventListener('resize', cambio); };
  }, [ref]);
  const alternar = () => {
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    else ref.current?.requestFullscreen?.().catch(() => {});
  };
  const disponible = typeof document !== 'undefined' && !!document.fullscreenEnabled;
  return [activa, alternar, alto, disponible];
}

// estilo del bloque en pantalla completa: fondo del panel, margen y desplazamiento si no cabe
export const ESTILO_COMPLETA = { background: 'var(--panel)', padding: 16, overflow: 'auto', boxSizing: 'border-box' };
