-- Administración · Robots: robot de KiSoft (tools/robot-kisoft/kisoft.ps1). Descarga Load units, Top articles (día de hoy, «Top» vacío)
-- y OSR Capacity (Aisle capacity) a C:\CENCOSUD\Warehouse_Capacity. Automático: una pasada por hora de lunes a viernes de 7:00 a 16:00.
-- La primera pasada automática es en la hora siguiente a la instalación.
INSERT INTO robot_auto (robot, ultima_hora) VALUES ('kisoft', date_trunc('hour', now())) ON CONFLICT (robot) DO NOTHING;
