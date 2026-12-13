-- Auditoría · Alertas tempranas: una fila por orden de Active con las desviaciones del proceso (unidades que se pierden entre
-- una etapa y la siguiente), para verlas antes de que llegue el reclamo del cliente. Se reconstruye completo desde
-- actividad_alm y actividad_carton.
CREATE TABLE IF NOT EXISTS actividad_orden (
  orden        text PRIMARY KEY,
  f_pick       timestamp NOT NULL,
  turno        text,
  d_putwall    boolean NOT NULL DEFAULT false,   -- se pickeó más de lo que llegó al putwall
  d_salida     boolean NOT NULL DEFAULT false,   -- se ubicó en el putwall y no salió
  d_empaque    boolean NOT NULL DEFAULT false,   -- salió del putwall y no se empacó
  d_carga      boolean NOT NULL DEFAULT false,   -- se cargó con menos unidades que las empacadas
  d_cero       boolean NOT NULL DEFAULT false,   -- pick en cero y nunca se pickeó
  d_sinload    boolean NOT NULL DEFAULT false,   -- cartón empacado sin carga
  varios       boolean NOT NULL DEFAULT false,   -- orden en 2 o más cartones
  faltan       numeric NOT NULL DEFAULT 0,       -- unidades que faltan en la peor etapa de cada SKU
  skus         text,                             -- SKU con diferencia
  cartones     text[],
  muros        text[],
  ops_putwall  text[],
  ops_salida   text[],
  empacadores  text[],
  estaciones   text[],
  pickers      text[]
);
CREATE INDEX IF NOT EXISTS actividad_orden_fpick_idx ON actividad_orden (f_pick);

CREATE TABLE IF NOT EXISTS actividad_orden_info (
  id          int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  construido  timestamptz,
  ordenes     int,
  desde       timestamp,
  hasta       timestamp                          -- último movimiento de Active considerado
);
INSERT INTO actividad_orden_info (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
