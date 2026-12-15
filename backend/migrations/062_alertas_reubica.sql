-- Alertas tempranas: SKU que se vuelve a ubicar en el putwall después de salir con la orden completa (la unidad no viajó en
-- el tote de salida) y quién hizo la primera ubicación
ALTER TABLE actividad_orden ADD COLUMN IF NOT EXISTS d_reubica boolean NOT NULL DEFAULT false;
ALTER TABLE actividad_orden ADD COLUMN IF NOT EXISTS ops_reubica text[];
