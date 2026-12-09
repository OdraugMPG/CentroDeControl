-- Fill rate (Dashboard gerencial): al cargar Picking por CD se guarda, por día de salida y tipo de picking, lo que antes se
-- descartaba: las líneas CANCELLED. Solo cuentan las líneas cerradas (pickeadas o canceladas); las que aún no se pickean
-- quedan fuera. u_pedida = QTY de esas líneas (si el archivo trae la columna QTY); pedidos_incompletos = pedidos (SOLICITUD)
-- con al menos una línea cancelada. Se reemplazan los días que trae cada archivo, igual que venta_cd.
CREATE TABLE IF NOT EXISTS gestion.venta_cd_fill (
  fecha               date,
  tipo                text NOT NULL DEFAULT 'TODOS',  -- hoy siempre TODOS (por día de salida)
  lineas              int NOT NULL DEFAULT 0,       -- líneas cerradas (pickeadas + canceladas)
  lineas_anul         int NOT NULL DEFAULT 0,       -- líneas canceladas
  u_pedida            numeric NOT NULL DEFAULT 0,   -- QTY de las líneas cerradas (0 si el archivo no trae QTY)
  u_pick              numeric NOT NULL DEFAULT 0,   -- QTY_PICKING
  u_anul              numeric NOT NULL DEFAULT 0,   -- QTY de las líneas canceladas
  pedidos             int NOT NULL DEFAULT 0,
  pedidos_incompletos int NOT NULL DEFAULT 0,
  con_qty             boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS venta_cd_fill_fecha_idx ON gestion.venta_cd_fill (fecha);
