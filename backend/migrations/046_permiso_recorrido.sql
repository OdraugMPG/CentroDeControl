-- Sloting · Recorrido de picking (cómo se mueve cada picker en CD1, CD2 y SHELVING 3 con la actividad de Active):
-- permiso nuevo para los roles que ya ven el Layout.
UPDATE roles SET permisos = array_append(permisos, 'gd.recorrido')
 WHERE 'gd.layout' = ANY(permisos) AND NOT ('gd.recorrido' = ANY(permisos));
