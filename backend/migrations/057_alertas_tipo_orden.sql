-- Auditoría · Alertas tempranas: tipo de orden (Mono / Multi / Pick a etiqueta) para abrir y filtrar todo el dashboard.
ALTER TABLE actividad_orden ADD COLUMN IF NOT EXISTS flujo text;
UPDATE actividad_orden o SET flujo = t.flujo FROM (
  SELECT orden, CASE WHEN bool_or(trx ~ 'Multi') THEN 'Multi' WHEN bool_or(trx ~ 'Mono') THEN 'Mono'
                     WHEN bool_or(trx LIKE 'Pick_Etiqueta%') THEN 'Pick a etiqueta' ELSE 'Otro' END AS flujo
    FROM actividad_alm WHERE orden IS NOT NULL GROUP BY 1) t
 WHERE t.orden = o.orden AND o.flujo IS NULL;
