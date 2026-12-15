-- Alertas tempranas: cartón empacado en dos estaciones distintas con más de 20 minutos abierto (la caja se traslada abierta
-- entre estaciones y Active no registra el traslado)
ALTER TABLE actividad_orden ADD COLUMN IF NOT EXISTS d_estaciones boolean NOT NULL DEFAULT false;
