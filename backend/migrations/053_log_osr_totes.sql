-- Log_OSR: totes que el SKU ocupa en OSR (ubicaciones OSR distintas con stock del SKU en el último stock).
ALTER TABLE gestion.log_osr_maestro ADD COLUMN IF NOT EXISTS totes_osr integer;
