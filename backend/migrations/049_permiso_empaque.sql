-- Operación · Simulador de empaque (estaciones de empaque con la actividad de Active): permiso nuevo para los roles que ya ven
-- el Simulador de olas.
UPDATE roles SET permisos = array_append(permisos, 'op.empaque')
 WHERE 'op.olas' = ANY(permisos) AND NOT ('op.empaque' = ANY(permisos));
