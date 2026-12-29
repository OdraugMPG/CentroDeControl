-- Avance por hora: el pendiente por almacenar cuenta solo algunas zonas (DZI y ALM), así que cada lectura de Por almacenar guarda en su
-- resumen las unidades e iLPN por zona. Se completa la lectura vigente (la única cuyo detalle sigue en alm_pendiente).
UPDATE cargas c SET resumen = COALESCE(c.resumen, '{}'::jsonb) || jsonb_build_object('porZona', z.pz)
FROM (SELECT carga_id, jsonb_object_agg(zona, jsonb_build_object('u', u, 'ilpns', ilpns)) AS pz
      FROM (SELECT carga_id, COALESCE(zona, '') AS zona, SUM(qty)::int AS u, COUNT(DISTINCT ilpn)::int AS ilpns FROM alm_pendiente GROUP BY 1, 2) x
      GROUP BY carga_id) z
WHERE c.id = z.carga_id AND c.tipo = 'pendiente' AND NOT (COALESCE(c.resumen, '{}'::jsonb) ? 'porZona');
