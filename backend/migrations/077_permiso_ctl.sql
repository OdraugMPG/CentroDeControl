-- Operación · CTL: permiso del menú nuevo. Lo reciben los roles que ven Flujo de pedidos o el dashboard gerencial.
UPDATE roles SET permisos = array_append(permisos, 'op.ctl')
  WHERE ('op.pedidos' = ANY(permisos) OR 'ge.dashboard' = ANY(permisos)) AND NOT ('op.ctl' = ANY(permisos));
