-- Venta por día de un SKU (ABC / XYZ, búsqueda por SKU): picking por CD por SKU y fecha
CREATE INDEX IF NOT EXISTS venta_cd_sku_idx ON gestion.venta_cd (sku, fecha);
CREATE INDEX IF NOT EXISTS venta_cd_ped_sku_idx ON gestion.venta_cd_ped (sku, fecha);
