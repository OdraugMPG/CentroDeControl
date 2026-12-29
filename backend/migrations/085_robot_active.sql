-- Administración · Robots: el robot de Active (tools/robot-active) se lanza desde el Centro de control. Permiso ad.robots para los
-- roles Admin y Jefe de Operaciones (pedido del usuario, 28-12-2026). Automático: una pasada por hora de lunes a viernes de 7:00 a 16:00.
UPDATE roles SET permisos = array_append(permisos, 'ad.robots')
  WHERE nombre IN ('Admin', 'Jefe de Operaciones') AND NOT ('ad.robots' = ANY(permisos));

CREATE TABLE IF NOT EXISTS robot_auto (
  robot        text PRIMARY KEY,
  activo       boolean NOT NULL DEFAULT true,
  hora_ini     int NOT NULL DEFAULT 7 CHECK (hora_ini BETWEEN 0 AND 23),
  hora_fin     int NOT NULL DEFAULT 16 CHECK (hora_fin BETWEEN 0 AND 23),
  dias         int[] NOT NULL DEFAULT '{1,2,3,4,5}',      -- 0 = domingo … 6 = sábado
  cambiado_por text,
  cambiado_en  timestamptz,
  ultima_hora  timestamptz,                               -- hora (en punto) de la última pasada automática
  ultimo       jsonb                                      -- resultado de la última ejecución
);
-- la primera pasada automática es en la hora siguiente a la instalación (no apenas se reinicia el servidor)
INSERT INTO robot_auto (robot, ultima_hora) VALUES ('active', date_trunc('hour', now())) ON CONFLICT (robot) DO NOTHING;
