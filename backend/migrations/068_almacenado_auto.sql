-- Almacenado · actualización desde SQL Server (tabla ALMACENADOS de la base Reports, la misma del archivo ALM_). Una sola
-- fila: si está encendida, el servidor lee la tabla cada «cada_min» minutos y guarda los días que trae (cada día desde su
-- primera hora, porque la tabla es una ventana móvil). La conexión va en backend/.env (CCT_SQL_*), nunca en la base.
CREATE TABLE IF NOT EXISTS almacenado_auto (
  id              int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  activo          boolean NOT NULL DEFAULT true,
  cada_min        int NOT NULL DEFAULT 60 CHECK (cada_min BETWEEN 5 AND 1440),
  cambiado_por    text,
  cambiado_en     timestamptz,
  ultima_revision timestamptz,
  ultimo          jsonb          -- resultado de la última lectura (LPN, unidades, días, segundos o error)
);
INSERT INTO almacenado_auto (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
