// Selector de varios deptos (Abastecimiento OSR, Stock general): lista con casillas y búsqueda, que se cierra al hacer clic
// fuera, con Esc o con «Cerrar». opciones: [{ depto, osr }]; sel: deptos elegidos; osr: nombre del CD OSR para marcar sus deptos.
import React, { useEffect, useRef, useState } from 'react';

export default function SelDeptos({ opciones, sel, onToggle, onLimpiar, osr, alinear = 'left', etiqueta = 'Deptos', buscarTexto = 'Buscar depto', vacio = 'Ningún depto coincide.' }) {
  const [abierto, setAbierto] = useState(false);
  const [busca, setBusca] = useState('');
  const caja = useRef(null);
  useEffect(() => {
    if (!abierto) return undefined;
    const fuera = (e) => { if (caja.current && !caja.current.contains(e.target)) setAbierto(false); };
    const esc = (e) => { if (e.key === 'Escape') setAbierto(false); };
    document.addEventListener('mousedown', fuera); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', fuera); document.removeEventListener('keydown', esc); };
  }, [abierto]);
  const b = busca.trim().toUpperCase();
  const lista = b ? opciones.filter((x) => x.depto.toUpperCase().includes(b)) : opciones;
  return (
    <div ref={caja} style={{ position: 'relative' }}>
      <button type="button" className="chip" aria-pressed={sel.length > 0} aria-expanded={abierto} title={sel.length ? sel.join('\n') : undefined}
        onClick={() => setAbierto(!abierto)}>{etiqueta}: {sel.length === 1 ? sel[0] : sel.length ? `${sel.length} elegidos` : 'todos'} ▾</button>
      {abierto && (
        <div style={{ position: 'absolute', [alinear]: 0, zIndex: 20, marginTop: 4, background: 'var(--panel)', border: '1px solid var(--line)', borderRadius: 8, padding: 8, maxHeight: 360, overflow: 'auto', minWidth: 300, boxShadow: '0 6px 18px rgba(0,0,0,.12)' }}>
          <div className="row" style={{ gap: 6, marginBottom: 6, alignItems: 'center' }}>
            <input type="search" placeholder={buscarTexto} value={busca} autoFocus onChange={(e) => setBusca(e.target.value)} style={{ flex: 1, minWidth: 120 }} aria-label={buscarTexto} />
            {sel.length > 0 && <button type="button" className="chip" onClick={onLimpiar}>Quitar todos</button>}
            <button type="button" className="chip" onClick={() => setAbierto(false)}>Cerrar</button>
          </div>
          {lista.map((x) => (
            <label key={x.depto} className="inline" style={{ display: 'flex', gap: 6, fontSize: 13, padding: '2px 0' }}>
              <input type="checkbox" checked={sel.includes(x.depto)} onChange={() => onToggle(x.depto)} /> {x.depto}{x.osr && osr && <span className="note" style={{ margin: 0 }}>· {osr}</span>}</label>))}
          {!lista.length && <p className="note" style={{ margin: 0 }}>{vacio}</p>}
        </div>
      )}
    </div>
  );
}
