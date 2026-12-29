-- Base de stock desde SQL Server (LOGISTICA_V2.mart.vw_StockActual): actualización automática, encendida cada 30 min a pedido del usuario.
CREATE TABLE IF NOT EXISTS stock_auto (
  id              int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  activo          boolean NOT NULL DEFAULT true,
  cada_min        int NOT NULL DEFAULT 30 CHECK (cada_min BETWEEN 30 AND 1440),
  cambiado_por    text,
  cambiado_en     timestamptz,
  ultima_revision timestamptz,
  ultimo          jsonb          -- resultado de la última lectura (filas, SKU, unidades, segundos o error)
);
INSERT INTO stock_auto (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
