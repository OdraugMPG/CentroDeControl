-- Agendamiento de recepción (Operación): cada archivo cargado es una versión de la agenda (llega dos veces al día), para ver
-- la agenda, su cumplimiento contra lo almacenado y cómo varía la proyección entre versiones.
-- Columnas del archivo: Fecha Cita, Lote, Nombre Proveedor, Rut Proveedor, OC, Departamento, Dpto, Cod Local Destino, SKU,
-- Unidades, Monto, Tipo de Flujo, Tipo de Lote, Origen, LOCAL y LOTE CORREGIDO.
ALTER TABLE cargas DROP CONSTRAINT IF EXISTS cargas_tipo_check;
ALTER TABLE cargas ADD CONSTRAINT cargas_tipo_check CHECK (tipo IN ('pedidos','recepcion','almacenamiento','olas','almacenado','pendiente','agenda'));

CREATE TABLE IF NOT EXISTS agenda_linea (
  carga_id       int  NOT NULL REFERENCES cargas(id) ON DELETE CASCADE,
  fecha_cita     date,
  lote           text,
  lote_corregido text,
  proveedor      text,
  rut            text,
  oc             text,
  departamento   text,
  dpto           text,
  cod_local      text,
  local          text,
  sku            text,
  unidades       numeric NOT NULL DEFAULT 0,
  monto          numeric NOT NULL DEFAULT 0,
  tipo_flujo     text,
  tipo_lote      text,
  origen         text
);
CREATE INDEX IF NOT EXISTS agenda_linea_carga_idx ON agenda_linea (carga_id, fecha_cita);

-- permiso de la vista: lo reciben los roles que ya ven lo almacenado (recepción)
UPDATE roles SET permisos = array_append(permisos, 'op.agendamiento')
 WHERE 'op.recepcion' = ANY(permisos) AND NOT ('op.agendamiento' = ANY(permisos));
