-- Auditoría · Actas de cobro a las agencias externas. El archivo trae una columna VERDADERO/FALSO por empresa; aquí queda
-- una sola columna «empresa». Cada carga reemplaza la base completa (el archivo es acumulado).
CREATE TABLE IF NOT EXISTS acta_cobro_carga (
  id          serial PRIMARY KEY,
  archivo     text,
  cargado_por text,
  cargado_en  timestamptz NOT NULL DEFAULT now(),
  filas       int NOT NULL DEFAULT 0,
  desde       date,
  hasta       date
);

CREATE TABLE IF NOT EXISTS acta_cobro (
  id           serial PRIMARY KEY,
  id_registro  text,
  fecha        date,
  estado       text,
  zona         text,
  lpn          text,
  carton       text,
  sku          text,
  descripcion  text,
  cantidad     numeric,
  area         text,
  num_acta     text,
  motivo       text,
  ubicacion    text,
  empresa      text NOT NULL,
  emitido      numeric NOT NULL DEFAULT 0,       -- costo × cantidad
  recuperado   numeric NOT NULL DEFAULT 0,       -- emitido - pendiente
  pendiente    numeric NOT NULL DEFAULT 0,       -- columna ValorPendiente
  supervisor   text,
  generador    text
);
CREATE INDEX IF NOT EXISTS acta_cobro_fecha_idx ON acta_cobro (fecha);
CREATE INDEX IF NOT EXISTS acta_cobro_sku_idx ON acta_cobro (sku);
CREATE INDEX IF NOT EXISTS acta_cobro_lpn_idx ON acta_cobro (lpn);
