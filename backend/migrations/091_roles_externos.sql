-- Fase 1 del modelo de reporte por turno: las empresas externas informan el avance de su turno y los supervisores
-- Paris lo monitorean y validan.
--  · nuevo tipo de persona: Jefe de Operaciones de empresa externa (ve y reporta todos los turnos que opera su empresa);
--  · quién registró cada entrega, recepción, asistencia y cierre de tarea (el usuario de la sesión, no un nombre escrito);
--  · permisos co.reportar (externos: informar avance, asistencia y entrega de turno) y co.monitorear (Paris: ver todo y validar).
ALTER TABLE personas DROP CONSTRAINT IF EXISTS personas_rol_check;
ALTER TABLE personas ADD CONSTRAINT personas_rol_check
  CHECK (rol IN ('Jefe de Operaciones', 'Jefe de Turno', 'Supervisor', 'Jefe de Operaciones Empresa', 'Jefe de Turno Empresa', 'Supervisor Empresa'));

ALTER TABLE handovers
  ADD COLUMN IF NOT EXISTS entregado_por int REFERENCES usuarios(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS recibido_por  int REFERENCES usuarios(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS empresa_id    int REFERENCES empresas(id) ON DELETE SET NULL;
ALTER TABLE asistencia ADD COLUMN IF NOT EXISTS usuario_id int REFERENCES usuarios(id) ON DELETE SET NULL;
ALTER TABLE tareas ADD COLUMN IF NOT EXISTS cerrado_por_usuario int REFERENCES usuarios(id) ON DELETE SET NULL;

-- Los roles actuales siguen operando igual; el Jefe de Operaciones también reporta y el Supervisor Paris pasa a monitorear
UPDATE roles SET permisos = array_append(permisos, 'co.monitorear')
  WHERE nombre IN ('Jefe de Operaciones', 'Supervisor') AND NOT ('co.monitorear' = ANY(permisos));
UPDATE roles SET permisos = array_append(permisos, 'co.reportar')
  WHERE nombre = 'Jefe de Operaciones' AND NOT ('co.reportar' = ANY(permisos));
