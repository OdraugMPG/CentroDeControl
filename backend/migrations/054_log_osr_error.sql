-- Log_OSR: marca de error por SKU (tipo de error elegido por el usuario) para revisarlo y corregirlo en el origen.
ALTER TABLE gestion.log_osr_maestro ADD COLUMN IF NOT EXISTS error_tipo text;
ALTER TABLE gestion.log_osr_maestro ADD COLUMN IF NOT EXISTS error_fecha timestamptz;
