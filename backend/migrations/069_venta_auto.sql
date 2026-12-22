-- Picking por CD · actualización desde SQL Server (tabla REPORTE_PKT_PICKING de la base Reports, la misma del archivo de
-- Picking por CD). Una sola fila: si está encendida, el servidor lee la tabla cada «cada_min» minutos y guarda los días de
-- salida que trae (los días ya pasados que vienen incompletos no se reemplazan). La conexión va en backend/.env (CCT_SQL_*).
CREATE TABLE IF NOT EXISTS venta_auto (
  id              int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  activo          boolean NOT NULL DEFAULT true,
  cada_min        int NOT NULL DEFAULT 60 CHECK (cada_min BETWEEN 5 AND 1440),
  cambiado_por    text,
  cambiado_en     timestamptz,
  ultima_revision timestamptz,
  ultimo          jsonb          -- resultado de la última lectura (líneas, días, omitidos, segundos o error)
);
INSERT INTO venta_auto (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
