-- Dashboard slow moving: resumen de cada Base de stock (inicio de jornada) agrupado por CD, depto, temporada, mes de último
-- almacenamiento, tramo y si tiene venta, para ver la evolución con los mismos filtros del simulador. Se calcula una vez por
-- Base y por definición de tramos (parámetro), la primera vez que se pide.
CREATE TABLE IF NOT EXISTS gestion.slow_hist (
  carga_id    integer NOT NULL REFERENCES gestion.cargas(id) ON DELETE CASCADE,
  tramos      text NOT NULL,
  cd          text NOT NULL,
  depto       text NOT NULL,
  temporada   text NOT NULL,
  mes         text NOT NULL,
  tramo       smallint NOT NULL,
  con_venta   boolean NOT NULL,
  skus        integer NOT NULL DEFAULT 0,
  unidades    numeric NOT NULL DEFAULT 0,
  valor       numeric NOT NULL DEFAULT 0,
  ubicaciones integer NOT NULL DEFAULT 0,
  libera      integer NOT NULL DEFAULT 0,
  PRIMARY KEY (carga_id, tramos, cd, depto, temporada, mes, tramo, con_venta)
);
