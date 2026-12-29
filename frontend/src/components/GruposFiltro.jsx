// Grupos guardados para un filtro de selección múltiple (p. ej. Responsable en Por almacenar) y selección que queda fija al
// recargar. Se guardan en este navegador (localStorage): cada equipo mantiene sus propios grupos.
import { useEffect, useState } from 'react';

const leer = (k, def) => { try { const v = localStorage.getItem(k); return v === null ? def : JSON.parse(v); } catch { return def; } };
const guardar = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* sin almacenamiento */ } };

/** Selección de un filtro (Set) que se recuerda al recargar la página. */
export function useSeleccionFija(clave) {
  const [sel, setSel] = useState(() => new Set(leer(`filtro:${clave}`, [])));
  useEffect(() => { guardar(`filtro:${clave}`, [...sel]); }, [clave, sel]);
  return [sel, setSel];
}

/** Lista de grupos guardados: aplicar uno, guardar la selección actual como grupo o borrar el elegido. */
export function GruposFiltro({ clave, sel, onChange, nombre = 'responsables' }) {
  const k = `grupos:${clave}`;
  const [grupos, setGrupos] = useState(() => leer(k, []));
  const [creando, setCreando] = useState(false);
  const [txt, setTxt] = useState('');
  const igual = (g) => g.valores.length === sel.size && g.valores.every((v) => sel.has(v));
  const actual = grupos.find(igual);
  const fijar = (l) => { setGrupos(l); guardar(k, l); };
  const crear = () => {
    const n = txt.trim();
    if (!n || !sel.size) return;
    fijar([...grupos.filter((g) => g.nombre !== n), { nombre: n, valores: [...sel] }].sort((a, b) => a.nombre.localeCompare(b.nombre)));
    setTxt(''); setCreando(false);
  };
  return (
    <span className="grupos-filtro">
      <select value={actual?.nombre || ''} aria-label={`Grupo de ${nombre}`} title={`Grupos de ${nombre} guardados en este equipo`}
        onChange={(e) => { const g = grupos.find((x) => x.nombre === e.target.value); onChange(new Set(g ? g.valores : [])); }}>
        <option value="">{grupos.length ? `Grupo de ${nombre}…` : `Sin grupos de ${nombre}`}</option>
        {grupos.map((g) => <option key={g.nombre} value={g.nombre}>{g.nombre} ({g.valores.length})</option>)}
      </select>
      {actual && <button type="button" className="ghost sm" title={`Borrar el grupo «${actual.nombre}»`}
        aria-label={`Borrar el grupo ${actual.nombre}`} onClick={() => { if (window.confirm(`¿Borrar el grupo «${actual.nombre}»?`)) fijar(grupos.filter((g) => g !== actual)); }}>✕</button>}
      {!actual && sel.size > 0 && !creando && <button type="button" className="ghost sm" title="Guardar los responsables marcados como un grupo" onClick={() => setCreando(true)}>+ Grupo</button>}
      {creando && <>
        <input type="text" autoFocus value={txt} placeholder="Nombre del grupo" aria-label="Nombre del grupo" style={{ width: 160 }}
          onChange={(e) => setTxt(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') crear(); if (e.key === 'Escape') setCreando(false); }} />
        <button type="button" className="btn sm" disabled={!txt.trim()} onClick={crear}>Guardar</button>
        <button type="button" className="ghost sm" onClick={() => setCreando(false)}>Cancelar</button>
      </>}
    </span>
  );
}
