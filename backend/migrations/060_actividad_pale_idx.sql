-- Tracking de Por almacenar: los LPI de cada pallet interno (PINT) se buscan por la columna pale de Active.
CREATE INDEX IF NOT EXISTS actividad_alm_pale_idx ON actividad_alm (pale, fecha_act) WHERE pale IS NOT NULL;
