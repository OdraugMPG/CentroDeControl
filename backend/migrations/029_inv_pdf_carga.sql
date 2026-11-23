-- Cargas del PDF semanal de Control de Existencia en el calendario de planificación.
-- Antes de aplicar cada carga se guarda una copia del calendario (programa, ajustes de la web y turnos por pasillo)
-- para poder deshacerla y dejar el calendario exactamente como estaba.
CREATE TABLE IF NOT EXISTS inv_pdf_carga (
  id           serial PRIMARY KEY,
  archivo      text,
  semana       text,
  dias         text[],
  resumen      jsonb,
  error        text,
  usuario      text,
  creado_en    timestamptz NOT NULL DEFAULT now(),
  deshecha_en  timestamptz,
  deshecha_por text,
  programa     jsonb,
  ajuste       jsonb,
  turnos       jsonb
);
