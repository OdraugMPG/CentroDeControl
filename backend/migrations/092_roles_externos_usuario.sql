-- Roles creados en Administración antes de la fase 1: «Supervisor Paris» monitorea y valida; «Jefe de Turno Ext» reporta su turno.
UPDATE roles SET permisos = array_append(permisos, 'co.monitorear')
  WHERE nombre = 'Supervisor Paris' AND NOT ('co.monitorear' = ANY(permisos));
UPDATE roles SET permisos = array_append(permisos, 'co.reportar')
  WHERE nombre = 'Jefe de Turno Ext' AND NOT ('co.reportar' = ANY(permisos));
