-- Log_OSR: URL de la foto del SKU (columna IMAGE_URL del stock).
ALTER TABLE gestion.log_osr_maestro ADD COLUMN IF NOT EXISTS image_url text;
