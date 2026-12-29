-- Por almacenar: historial de cada lectura (foto de pendientes) resumido por zona × origen × responsable × CD desde, para ver cómo
-- varía lo pendiente hora a hora (Operaciones · Almacenamiento · Avance por hora · Por almacenar). Las lecturas anteriores solo tienen
-- el total (cargas.resumen) y, desde el 23-12, el total por zona (resumen.porZona).
CREATE TABLE IF NOT EXISTS pendiente_hist (
  carga_id    int NOT NULL REFERENCES cargas(id) ON DELETE CASCADE,
  corte       timestamptz NOT NULL,
  zona        text NOT NULL,
  origen      text NOT NULL,
  responsable text NOT NULL,
  cd_desde    text NOT NULL,
  u           int NOT NULL,
  ilpns       int NOT NULL,
  u24         int NOT NULL          -- unidades con 24 h o más desde su creación al momento de la lectura
);
CREATE INDEX IF NOT EXISTS pendiente_hist_corte_idx ON pendiente_hist (corte);
CREATE INDEX IF NOT EXISTS pendiente_hist_carga_idx ON pendiente_hist (carga_id);

-- la foto vigente (la única cuyo detalle sigue en alm_pendiente)
INSERT INTO pendiente_hist (carga_id, corte, zona, origen, responsable, cd_desde, u, ilpns, u24)
SELECT p.carga_id, c.corte, COALESCE(NULLIF(p.zona, ''), '(vacío)'), COALESCE(NULLIF(p.origen, ''), '(vacío)'), COALESCE(NULLIF(p.responsable, ''), '(vacío)'),
  COALESCE(NULLIF(p.cd_desde, ''), '(vacío)'), SUM(p.qty)::int, COUNT(DISTINCT p.ilpn)::int,
  COALESCE(SUM(p.qty) FILTER (WHERE c.corte - COALESCE(p.fecha_creac, p.fecha_mod) >= interval '24 hours'), 0)::int
FROM alm_pendiente p JOIN cargas c ON c.id = p.carga_id
WHERE NOT EXISTS (SELECT 1 FROM pendiente_hist h WHERE h.carga_id = p.carga_id)
GROUP BY 1, 2, 3, 4, 5, 6;
