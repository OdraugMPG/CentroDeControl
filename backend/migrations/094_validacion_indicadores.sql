-- Fase 3 del modelo de reporte por turno.
--  · reporte_corte.primer_reporte_en: cuándo se reportó el corte por primera vez (las correcciones no lo cambian), para medir
--    la puntualidad de cada empresa.
--  · tareas: revisión del supervisor Paris (validada u observada) y el usuario que marcó el resultado (para atribuirlo a su empresa).
--  · handovers.cifras: foto de las cifras del turno al entregarlo (asistencia, avance reportado contra Active, cortes y actividades).
ALTER TABLE reporte_corte ADD COLUMN IF NOT EXISTS primer_reporte_en timestamptz NOT NULL DEFAULT now();
UPDATE reporte_corte SET primer_reporte_en = reportado_en WHERE primer_reporte_en > reportado_en;

ALTER TABLE tareas
  ADD COLUMN IF NOT EXISTS resultado_usuario int REFERENCES usuarios(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS revision         text CHECK (revision IN ('validada', 'observada')),
  ADD COLUMN IF NOT EXISTS revisado_por     text,
  ADD COLUMN IF NOT EXISTS revisado_usuario int REFERENCES usuarios(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS revisado_en      timestamptz,
  ADD COLUMN IF NOT EXISTS observacion_rev  text;

ALTER TABLE handovers ADD COLUMN IF NOT EXISTS cifras jsonb;
