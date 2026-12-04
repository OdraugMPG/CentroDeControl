-- Totes vacíos del OSR (archivo de KiSoft: Load unit num, Stock location, Size, Owner, Container flow, Preferred zone,
-- Zone, Owner, Load carriers, IS_TRAY_EMPTY). Una foto por día: volver a cargar la misma fecha la reemplaza y las de otros
-- días se guardan para ver en Evolución OSR cuántos totes vacíos hay cada día, cuánto duran vacíos y qué capacidad ocupan.
CREATE TABLE IF NOT EXISTS gestion.osr_vacios (
  fecha      date NOT NULL,
  load_unit  text NOT NULL,
  ubicacion  text,
  tamano     text,
  owner      text,
  flujo      text,
  zona_pref  text,
  zona       text,
  carriers   text,
  vacio      boolean
);
CREATE INDEX IF NOT EXISTS osr_vacios_fecha_idx ON gestion.osr_vacios (fecha, load_unit);
CREATE INDEX IF NOT EXISTS osr_vacios_lu_idx ON gestion.osr_vacios (load_unit, fecha);

CREATE TABLE IF NOT EXISTS gestion.osr_vacios_carga (
  fecha    date PRIMARY KEY,
  archivo  text,
  cargado  timestamptz NOT NULL DEFAULT now(),
  filas    integer NOT NULL DEFAULT 0
);
