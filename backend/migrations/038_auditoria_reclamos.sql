-- Auditoría · Reclamos de clientes (despacho incompleto / equivocado). Cada archivo cargado actualiza los reclamos por su
-- Código (un reclamo abierto que luego llega cerrado se actualiza, no se duplica). La columna SKU puede traer varios SKU
-- separados por coma: se guardan uno por fila en reclamo_sku (con las veces que se repite) para cruzarlos con la Base de
-- stock y el picking por CD. Los cartones (Cartón ID / oLPN / Bulto) también pueden venir separados por coma.
CREATE TABLE IF NOT EXISTS reclamo_carga (
  id           serial PRIMARY KEY,
  archivo      text,
  hoja         text,
  cargado_por  text,
  cargado_en   timestamptz NOT NULL DEFAULT now(),
  filas        int NOT NULL DEFAULT 0,
  nuevos       int NOT NULL DEFAULT 0,
  actualizados int NOT NULL DEFAULT 0,
  resumen      jsonb
);

CREATE TABLE IF NOT EXISTS reclamo (
  codigo           text PRIMARY KEY,
  carga_id         int REFERENCES reclamo_carga(id) ON DELETE SET NULL,
  primera_carga    int REFERENCES reclamo_carga(id) ON DELETE SET NULL,
  estado           text,
  fecha_reclamo    date,
  fecha_cierre     date,
  fecha_compromiso date,
  id_externo       text,
  oc               text,
  guia             text,
  cartones         text[] NOT NULL DEFAULT '{}',
  skus_texto       text,
  creado_por       text,
  tipo             text,
  subtipo          text,
  responsable      text,
  mensaje          text,
  descripcion      text,
  actualizado      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS reclamo_fecha_idx ON reclamo (fecha_reclamo);
CREATE INDEX IF NOT EXISTS reclamo_oc_idx ON reclamo (oc);

-- clase: SKU (numérico), Marketplace (MK…) u Otro (RETORNO u otro texto que no es un SKU)
CREATE TABLE IF NOT EXISTS reclamo_sku (
  codigo text NOT NULL REFERENCES reclamo(codigo) ON DELETE CASCADE,
  sku    text NOT NULL,
  clase  text NOT NULL DEFAULT 'SKU',
  veces  int  NOT NULL DEFAULT 1,
  PRIMARY KEY (codigo, sku)
);
CREATE INDEX IF NOT EXISTS reclamo_sku_sku_idx ON reclamo_sku (sku);

-- permisos del módulo: los reciben los roles que administran la configuración de Gestión diaria (Jefe de Operaciones)
UPDATE roles SET permisos = array_append(permisos, 'au.reclamos')
 WHERE 'gd.config' = ANY(permisos) AND NOT ('au.reclamos' = ANY(permisos));
UPDATE roles SET permisos = array_append(permisos, 'au.reclamos.cargar')
 WHERE 'gd.config' = ANY(permisos) AND NOT ('au.reclamos.cargar' = ANY(permisos));
