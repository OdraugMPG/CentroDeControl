-- Auditoría · resumen por cartón de la actividad de Active (base de comparación para las causas de los reclamos).
-- Una fila por cartón empacado (Pack From Tote / Empa_Tote_Mono) o armado en el pick a etiqueta, con quién y dónde se
-- preparó, cuántos cartones tuvo su orden, paletizado, carga y cancelación. Se reconstruye completo desde actividad_alm.
CREATE TABLE IF NOT EXISTS actividad_carton (
  contenedor     text PRIMARY KEY,
  orden          text,
  flujo          text,             -- MULTI (putwall) · MONO · ETIQUETA · OTRO
  osr            boolean,
  f_pack         timestamp,        -- primer empaque (o pick a etiqueta)
  turno          text,
  f_load         timestamp,
  unidades       numeric,
  u_load         numeric,
  skus           int,
  empacadores    text[],
  estaciones     text[],
  min_pack       numeric,          -- minutos entre el primer y el último empaque del cartón
  pales          int,
  loads          int,
  cancelado      boolean,
  cartones_orden int,
  celdas_orden   int,
  muros          text[],
  ops_putwall    text[],
  ops_salida     text[],
  pickers        text[]
);
CREATE INDEX IF NOT EXISTS actividad_carton_orden_idx ON actividad_carton (orden);
CREATE INDEX IF NOT EXISTS actividad_carton_fpack_idx ON actividad_carton (f_pack);

CREATE TABLE IF NOT EXISTS actividad_carton_info (
  id          int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  construido  timestamptz,
  cartones    int,
  segundos    numeric,
  desde       timestamp,
  hasta       timestamp
);
INSERT INTO actividad_carton_info (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
