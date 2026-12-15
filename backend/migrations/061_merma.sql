-- Base de merma (BASE_MERMA.xlsx, hoja BASE): un registro por LPN/SKU extraído por faltante, extravío, daño, antigüedad,
-- «Ext para cumplir», etc. El archivo es acumulado: cada carga reemplaza la base completa. Se cruza con los iLPN pendientes
-- por almacenar (Tracking) por LPN.
CREATE TABLE IF NOT EXISTS merma_carga (
  id          serial PRIMARY KEY,
  archivo     text,
  origen      text NOT NULL DEFAULT 'manual',     -- manual (subido en Datos) o ruta (leído automáticamente del archivo)
  modificado  timestamptz,                        -- fecha de modificación del archivo leído desde la ruta
  cargado_por text,
  cargado_en  timestamptz NOT NULL DEFAULT now(),
  filas       int NOT NULL DEFAULT 0,
  desde       timestamp,
  hasta       timestamp,
  segundos    numeric
);

CREATE TABLE IF NOT EXISTS merma (
  id_registro text PRIMARY KEY,
  fecha       timestamp,
  lpn         text,
  carton      text,
  sku         text,
  descripcion text,
  motivo      text,
  zona        text,
  area        text,
  cantidad    numeric,
  ubicacion   text,
  estado      text,
  impreso     boolean,
  empresa     text,
  generador   text,
  supervisor  text,
  ingresador  text,
  num_acta    text,
  tote        text
);
CREATE INDEX IF NOT EXISTS merma_lpn_idx ON merma (lpn);
CREATE INDEX IF NOT EXISTS merma_sku_idx ON merma (sku);
CREATE INDEX IF NOT EXISTS merma_fecha_idx ON merma (fecha);

-- lectura automática desde una ruta del equipo donde corre el servidor (una sola fila)
CREATE TABLE IF NOT EXISTS merma_config (
  id           int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  ruta         text,
  activo       boolean NOT NULL DEFAULT false,
  cada_min     int NOT NULL DEFAULT 30,
  ultimo       jsonb,                           -- resultado de la última revisión (ok, error, filas…)
  cambiado_por text,
  cambiado_en  timestamptz
);
INSERT INTO merma_config (id) VALUES (1) ON CONFLICT DO NOTHING;
