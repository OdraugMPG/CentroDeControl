-- Log_OSR: base propia (maestro) de Logística OSR por SKU. No existe un maestro de materiales: el stock que se sube cada día es la
-- única fuente, así que cada carga actualiza este maestro y deja el historial de cambios del valor Logística OSR del archivo.
-- La Y sugerida se calcula con la política por tipo de producto y los parámetros (FULL mínimo, exigir cubicado); un ajuste manual
-- (Y/N) del usuario manda sobre la regla y sobre el archivo.
CREATE TABLE IF NOT EXISTS gestion.log_osr_politica (
  tipo        text PRIMARY KEY,
  politica    text NOT NULL DEFAULT 'EVALUAR' CHECK (politica IN ('SIEMPRE', 'EVALUAR', 'NUNCA')),
  nota        text,
  actualizado timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS gestion.log_osr_param (
  clave text PRIMARY KEY,
  valor text NOT NULL
);

CREATE TABLE IF NOT EXISTS gestion.log_osr_maestro (
  sku           text PRIMARY KEY,
  descripcion   text,
  tipo          text,
  depto         text,
  subdepto      text,
  familia       text,
  cubicado      text,
  full_max      numeric,
  log_archivo   text,          -- valor de LOGISTICA_OSR en el último stock cargado
  log_anterior  text,          -- valor en la carga anterior (si cambió)
  cambio_fecha  date,
  manual        text CHECK (manual IN ('Y', 'N')),
  manual_nota   text,
  manual_fecha  timestamptz,
  primera_fecha date,
  ultima_fecha  date,          -- fecha de la última carga donde apareció el SKU
  carga_id      integer
);
CREATE INDEX IF NOT EXISTS log_osr_maestro_tipo_idx ON gestion.log_osr_maestro (tipo);

CREATE TABLE IF NOT EXISTS gestion.log_osr_historial (
  id       bigserial PRIMARY KEY,
  sku      text NOT NULL,
  fecha    date NOT NULL,
  carga_id integer,
  antes    text,
  despues  text,
  origen   text
);
CREATE INDEX IF NOT EXISTS log_osr_hist_sku_idx ON gestion.log_osr_historial (sku, fecha);
CREATE INDEX IF NOT EXISTS log_osr_hist_fecha_idx ON gestion.log_osr_historial (fecha);

INSERT INTO gestion.log_osr_param (clave, valor) VALUES ('full_min', '10'), ('exigir_cubicado', 'true') ON CONFLICT DO NOTHING;
