-- Inventario · actualización del resultado de la toma desde SQL Server (vista VW_REPORTE_INVENTARIO_HISTORICO de la base
-- Proyectos, la misma del archivo Historico_APP_INVE). Una sola fila: si está encendida, el servidor lee la vista cada
-- «cada_min» minutos y guarda los últimos días de toma que trae. La conexión va en backend/.env (CCT_SQL_*).
CREATE TABLE IF NOT EXISTS inventario_auto (
  id              int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  activo          boolean NOT NULL DEFAULT true,
  cada_min        int NOT NULL DEFAULT 60 CHECK (cada_min BETWEEN 5 AND 1440),
  cambiado_por    text,
  cambiado_en     timestamptz,
  ultima_revision timestamptz,
  ultimo          jsonb          -- resultado de la última lectura (filas, días, segundos o error)
);
INSERT INTO inventario_auto (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
