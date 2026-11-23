-- Sloting · Layout (simulación de almacenamiento en SHELVING 3): permiso nuevo para los roles que ya ven Optimización ABC.
UPDATE roles SET permisos = array_append(permisos, 'gd.layout')
 WHERE 'gd.optimizacion' = ANY(permisos) AND NOT ('gd.layout' = ANY(permisos));
