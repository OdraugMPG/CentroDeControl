-- Operaciones · Almacenamiento · Avance por hora: permiso del menú nuevo. Lo reciben los roles que ven Almacenado o Por almacenar.
UPDATE roles SET permisos = array_append(permisos, 'op.avanceAlm')
  WHERE ('op.recepcion' = ANY(permisos) OR 'op.almacenamiento' = ANY(permisos)) AND NOT ('op.avanceAlm' = ANY(permisos));
