-- Almacenamiento · Avance por hora: meta de unidades almacenadas por hora para cada CD y turno (como las metas por etapa de Control
-- por hora). Un CD sin meta se compara con su promedio de esa hora en los 7 días anteriores.
CREATE TABLE IF NOT EXISTS alm_metas (
  cd            text NOT NULL,
  turno_id      text NOT NULL REFERENCES turnos(id) ON UPDATE CASCADE ON DELETE CASCADE,
  unidades_hora int  NOT NULL CHECK (unidades_hora >= 0),
  actualizado   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (cd, turno_id)
);
