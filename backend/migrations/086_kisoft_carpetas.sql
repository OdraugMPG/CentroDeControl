-- KiSoft: lectura automática de las carpetas C:\CENCOSUD\Warehouse_Capacity (Top_Articles, OSR_Capacity, Load units), como la
-- trazabilidad de Active. Cada revisión carga el archivo más nuevo de cada carpeta si cambió desde la última carga.
CREATE TABLE IF NOT EXISTS kisoft_auto (
  id              int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  activo          boolean NOT NULL DEFAULT true,
  cada_min        int NOT NULL DEFAULT 15 CHECK (cada_min BETWEEN 5 AND 1440),
  cambiado_por    text,
  cambiado_en     timestamptz,
  ultima_revision timestamptz,
  ultimo          jsonb,                         -- resultado de la última revisión
  cargados        jsonb NOT NULL DEFAULT '{}'    -- por carpeta: último archivo cargado (nombre, fecha de modificación, resumen)
);
INSERT INTO kisoft_auto (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
