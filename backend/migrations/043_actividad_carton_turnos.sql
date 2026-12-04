-- Auditoría · resumen por cartón: turno de cada etapa (fecha operativa + turno, p. ej. «2026-11-22 Noche») y estación donde
-- se inició y donde se terminó el empaque, para ver si el proceso pasa de un turno a otro y qué cartones salen de cada estación.
ALTER TABLE actividad_carton ADD COLUMN IF NOT EXISTS f_pick timestamp;
ALTER TABLE actividad_carton ADD COLUMN IF NOT EXISTS f_putwall timestamp;
ALTER TABLE actividad_carton ADD COLUMN IF NOT EXISTS f_pack_fin timestamp;
ALTER TABLE actividad_carton ADD COLUMN IF NOT EXISTS est_inicio text;
ALTER TABLE actividad_carton ADD COLUMN IF NOT EXISTS est_fin text;
ALTER TABLE actividad_carton ADD COLUMN IF NOT EXISTS t_pick text;
ALTER TABLE actividad_carton ADD COLUMN IF NOT EXISTS t_putwall text;
ALTER TABLE actividad_carton ADD COLUMN IF NOT EXISTS t_pack text;
ALTER TABLE actividad_carton ADD COLUMN IF NOT EXISTS t_pack_fin text;
ALTER TABLE actividad_carton ADD COLUMN IF NOT EXISTS t_load text;
CREATE INDEX IF NOT EXISTS actividad_carton_estfin_idx ON actividad_carton (est_fin);
-- el resumen se rearma con las columnas nuevas
UPDATE actividad_carton_info SET construido = NULL WHERE id = 1;
