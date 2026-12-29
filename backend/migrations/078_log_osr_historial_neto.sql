-- Log_OSR: varias cargas de stock del mismo día (AM, AM1, AM2…) dejaban un cambio por carga, así un SKU aparecía dos veces en el
-- historial (Y → N y luego N → Y) aunque al cierre del día quedara igual. Se deja un solo cambio neto por SKU y día: el valor con que
-- empezó el día y el de la última carga; si volvió al valor inicial, no hubo cambio y la fila se borra. Después se recalcula en el
-- maestro el valor anterior y la fecha del cambio de esos SKU a partir del historial que queda.
CREATE TEMP TABLE tmp_log_osr_dup ON COMMIT DROP AS
  SELECT sku, fecha, min(id) AS primero, max(id) AS ultimo FROM gestion.log_osr_historial GROUP BY sku, fecha HAVING count(*) > 1;

UPDATE gestion.log_osr_historial h SET despues = u.despues, carga_id = u.carga_id, origen = u.origen
  FROM tmp_log_osr_dup d JOIN gestion.log_osr_historial u ON u.id = d.ultimo
  WHERE h.id = d.primero;

DELETE FROM gestion.log_osr_historial h USING tmp_log_osr_dup d
  WHERE h.sku = d.sku AND h.fecha = d.fecha AND h.id <> d.primero;

DELETE FROM gestion.log_osr_historial h USING tmp_log_osr_dup d
  WHERE h.id = d.primero AND COALESCE(h.antes, '') = COALESCE(h.despues, '');

UPDATE gestion.log_osr_maestro m SET log_anterior = x.antes, cambio_fecha = x.fecha
  FROM (SELECT DISTINCT ON (h.sku) h.sku, h.antes, h.fecha FROM gestion.log_osr_historial h
          JOIN (SELECT DISTINCT sku FROM tmp_log_osr_dup) d ON d.sku = h.sku
        ORDER BY h.sku, h.fecha DESC, h.id DESC) x
  WHERE m.sku = x.sku;

UPDATE gestion.log_osr_maestro m SET log_anterior = NULL, cambio_fecha = NULL
  FROM (SELECT DISTINCT sku, fecha FROM tmp_log_osr_dup) d
  WHERE m.sku = d.sku AND m.cambio_fecha = d.fecha
    AND NOT EXISTS (SELECT 1 FROM gestion.log_osr_historial h WHERE h.sku = m.sku);
