-- Auditoría · Seguimiento de la actividad del almacén (Active). Se carga el CSV tal como lo exporta Active (sin abrirlo ni
-- guardarlo en Excel): se guarda la huella SHA-256 de cada archivo (el mismo archivo no se carga dos veces) y cada
-- movimiento con una huella de la fila completa, para descartar los repetidos entre tramos que se tocan.
CREATE TABLE IF NOT EXISTS actividad_archivo (
  id          serial PRIMARY KEY,
  archivo     text NOT NULL,
  sha256      text NOT NULL UNIQUE,
  bytes       int  NOT NULL DEFAULT 0,
  cargado_por text,
  cargado_en  timestamptz NOT NULL DEFAULT now(),
  filas       int NOT NULL DEFAULT 0,
  nuevas      int NOT NULL DEFAULT 0,
  repetidas   int NOT NULL DEFAULT 0,
  desde       timestamp,
  hasta       timestamp,
  columnas    text[]
);

CREATE TABLE IF NOT EXISTS actividad_alm (
  huella      text PRIMARY KEY,                       -- md5 de la fila completa
  archivo_id  int REFERENCES actividad_archivo(id) ON DELETE SET NULL,
  usuario     text,
  contenedor  text,
  pale        text,
  trx_rel     text,
  seguimiento text,
  sku         text,
  ubic_ant    text,
  ubic_obj    text,
  tipo_trx    text,
  trx         text,
  criterio    text,
  cantidad    numeric,
  cant_comp   numeric,
  fecha_act   timestamp,                              -- hora de Chile, como la muestra Active
  fecha_crea  timestamp,
  orden       text,
  envio       text,
  excepcion   text,
  tarea       text,
  cont_nuevo  text,
  extra       jsonb                                   -- otras columnas que se agreguen al diseño de exportación
);
CREATE INDEX IF NOT EXISTS actividad_alm_cont_idx  ON actividad_alm (contenedor, fecha_act);
CREATE INDEX IF NOT EXISTS actividad_alm_orden_idx ON actividad_alm (orden);
CREATE INDEX IF NOT EXISTS actividad_alm_fecha_idx ON actividad_alm (fecha_act);
