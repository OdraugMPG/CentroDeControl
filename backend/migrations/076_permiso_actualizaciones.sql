-- Administración · Actualizaciones automáticas: permiso nuevo para encender, apagar y cambiar el intervalo de lectura de cada base.
-- Lo reciben Jefe de Operaciones y Gerente (Admin lo recibe al sembrar, porque siempre tiene todo el catálogo).
UPDATE roles SET permisos = array_append(permisos, 'ad.actualizaciones')
  WHERE nombre IN ('Admin', 'Jefe de Operaciones', 'Gerente') AND NOT ('ad.actualizaciones' = ANY(permisos));
