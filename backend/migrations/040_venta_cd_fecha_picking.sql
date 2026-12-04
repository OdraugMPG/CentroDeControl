-- Picking por CD: además de la fecha de salida al cliente (FECHA_SALIDA), la fecha en que se pickeó (FECHA_PICKING), para
-- ver la participación por el día que trabajó el CD. pick_cargado = la línea vino de un archivo que traía FECHA_PICKING (las
-- cargas anteriores no la tienen y siguen usando la fecha de salida hasta que se vuelvan a cargar).
ALTER TABLE gestion.venta_cd ADD COLUMN IF NOT EXISTS fecha_pick date;
ALTER TABLE gestion.venta_cd ADD COLUMN IF NOT EXISTS pick_cargado boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS venta_cd_fecha_pick_idx ON gestion.venta_cd (fecha_pick, tipo);
