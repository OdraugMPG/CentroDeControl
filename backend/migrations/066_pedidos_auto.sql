-- Flujo de pedidos · actualización desde SQL Server (vista CCT_LITE_A, la misma que alimenta la hoja BASE3 de
-- «CCTrabajo 100.xlsx»). Una sola fila: si está encendida, el servidor lee la vista cada «cada_min» minutos y la carga
-- como una extracción nueva, igual que al subir el Excel. La conexión va en backend/.env (CCT_SQL_*), nunca en la base.
CREATE TABLE IF NOT EXISTS pedidos_auto (
  id              int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  activo          boolean NOT NULL DEFAULT true,
  cada_min        int NOT NULL DEFAULT 60 CHECK (cada_min BETWEEN 5 AND 1440),
  cambiado_por    text,
  cambiado_en     timestamptz,
  ultima_revision timestamptz,
  ultimo          jsonb          -- resultado de la última lectura (filas, unidades, corte, segundos o error)
);
INSERT INTO pedidos_auto (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
