-- El archivo original de totes vacíos trae "Stock location type" (tipo de ubicación), no la ubicación: se renombra la columna.
ALTER TABLE gestion.osr_vacios RENAME COLUMN ubicacion TO tipo_ubic;
