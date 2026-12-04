-- Auditoría · carga automática del Seguimiento de la actividad del almacén (Active) desde la carpeta del robot.
-- Una sola fila: si está encendida, el servidor revisa la carpeta cada 2 minutos y carga los CSV nuevos ya terminados.
CREATE TABLE IF NOT EXISTS actividad_auto (
  id              int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  activo          boolean NOT NULL DEFAULT false,
  cambiado_por    text,
  cambiado_en     timestamptz,
  ultima_revision timestamptz,
  ultimo          jsonb,                 -- resultado de la última revisión con archivos nuevos
  cargados_hoy    int NOT NULL DEFAULT 0,
  dia             date
);
INSERT INTO actividad_auto (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
