-- Operación · Traspasos, histórico del período: picking de traspasos a tiendas (vista REPORTE_PKT_TRASPASOS_PICKING de la base
-- Reports). Una fila por cada pick: QTY (lo pedido de la línea) se repite en cada pick de la misma línea, por eso lo pedido se
-- cuenta una vez por línea (OD + SKU) y lo pickeado es la suma de QTY_PICKING. Cada lectura reemplaza todo (la vista es corta).
CREATE TABLE IF NOT EXISTS traspaso_pick (
  od             text,
  solicitud      text,
  sku            text,
  descripcion    text,
  qty            int,           -- pedido de la línea (repetido en cada pick)
  qty_picking    int,           -- pickeado en este pick
  dpto           text,
  tienda         text,          -- DEST: número de la tienda (instalación)
  city           text,
  fecha_salida   date,
  dia_venta      date,
  fecha_picking  timestamp,
  cd_picking     text,
  ubicacion      text,
  estado         text,          -- DESC_ESTADO: SHIPPED, PACKED, SIN OLA, PICKING PENDIENTE…
  tipo_ola       text,
  nro_carga      text
);
CREATE INDEX IF NOT EXISTS traspaso_pick_salida_idx ON traspaso_pick (fecha_salida);
ALTER TABLE traspaso_auto ADD COLUMN IF NOT EXISTS pick_cargado_en timestamptz;
