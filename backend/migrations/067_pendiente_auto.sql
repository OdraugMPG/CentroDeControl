-- Por almacenar · actualización desde SQL Server (vista Antiguedad, la misma de la tabla dinámica de la que sale el archivo
-- REC_). Una sola fila: si está encendida, el servidor lee la vista cada «cada_min» minutos y reemplaza la foto de lo
-- pendiente por almacenar, igual que al subir el REC_. La conexión va en backend/.env (CCT_SQL_*), nunca en la base.
CREATE TABLE IF NOT EXISTS pendiente_auto (
  id              int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  activo          boolean NOT NULL DEFAULT true,
  cada_min        int NOT NULL DEFAULT 60 CHECK (cada_min BETWEEN 5 AND 1440),
  cambiado_por    text,
  cambiado_en     timestamptz,
  ultima_revision timestamptz,
  ultimo          jsonb          -- resultado de la última lectura (iLPN, unidades, segundos o error)
);
INSERT INTO pendiente_auto (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
