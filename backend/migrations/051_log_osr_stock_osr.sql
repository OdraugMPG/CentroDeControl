-- Log_OSR: unidades del SKU en OSR (columna STOCK_EN_OSR del stock), para ver si un SKU ya está en OSR.
ALTER TABLE gestion.log_osr_maestro ADD COLUMN IF NOT EXISTS stock_osr numeric;
