-- Maestro de ubicaciones de todos los CD (archivo con UBICACION, SETEO, POSN, PASILLO, ZONA, LVL, LOCATION_ID, BAHIA,
-- ESTADO, QTY, CD, VALIDADA, USUARIO, FECHA_VALIDACION y OPERACION). Es el espacio del Layout (Sloting): cada carga
-- reemplaza la anterior. QTY no se guarda (las unidades salen de la Base de stock); OPERACION es el piso (ej. "2 Nivel").
CREATE TABLE IF NOT EXISTS gestion.ubic_maestro (
  cd          text NOT NULL,
  ubicacion   text NOT NULL,
  seteo       text,
  posn        text,
  pasillo     text,
  zona        text,
  lvl         text,
  location_id text,
  bahia       text,
  estado      text,
  operacion   text,
  PRIMARY KEY (cd, ubicacion)
);
