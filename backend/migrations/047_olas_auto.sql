-- Simulador de olas · carga automática desde SQL Server (vista VIEW_WAVE_SIMULATION de la base del WMS). Una sola fila:
-- si está encendida, el servidor lee la vista cada «cada_min» minutos y reemplaza la carga, igual que al subir el Excel.
-- La conexión (servidor, base, usuario y clave) va en backend/.env (OLAS_SQL_*), nunca en la base ni en el código.
CREATE TABLE IF NOT EXISTS olas_auto (
  id              int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  activo          boolean NOT NULL DEFAULT false,
  cada_min        int NOT NULL DEFAULT 60 CHECK (cada_min BETWEEN 5 AND 1440),
  cambiado_por    text,
  cambiado_en     timestamptz,
  ultima_revision timestamptz,
  ultimo          jsonb          -- resultado de la última lectura (filas, pedidos, segundos o error)
);
INSERT INTO olas_auto (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
