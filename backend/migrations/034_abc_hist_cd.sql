-- Optimización ABC: evolución de cómo se reparten las clases en cada CD. Por cada Base de stock (inicio de jornada) y
-- configuración de la clasificación (criterio, XYZ, fuente de la demanda, tipo de picking y umbrales), las ubicaciones y
-- unidades de cada CD por clase ABC (clase de la ubicación = la mejor de los SKU que guarda) y las ubicaciones solo CZ.
CREATE TABLE IF NOT EXISTS gestion.abc_hist_cd (
  carga_id integer NOT NULL REFERENCES gestion.cargas(id) ON DELETE CASCADE,
  config   text NOT NULL,
  cd       text NOT NULL,
  skus     integer NOT NULL DEFAULT 0,
  uni      numeric NOT NULL DEFAULT 0,
  uni_a    numeric NOT NULL DEFAULT 0,
  uni_b    numeric NOT NULL DEFAULT 0,
  uni_c    numeric NOT NULL DEFAULT 0,
  ubic     integer NOT NULL DEFAULT 0,
  ubic_a   integer NOT NULL DEFAULT 0,
  ubic_b   integer NOT NULL DEFAULT 0,
  ubic_c   integer NOT NULL DEFAULT 0,
  ubic_cz  integer NOT NULL DEFAULT 0,
  PRIMARY KEY (carga_id, config, cd)
);
