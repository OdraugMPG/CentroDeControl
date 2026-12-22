-- Operación · Traspasos: foto del flujo de traspasos a tiendas (tabla TRASPASOS_100 de la base 100 del servidor de reportes,
-- la misma del Excel que hoy se mantiene a mano). Cada lectura reemplaza la foto anterior; una fila por línea de traspaso.
CREATE TABLE IF NOT EXISTS traspaso_linea (
  area          text,          -- etapa del flujo: 00_Sin_Ola, 01_Picking_Pendiente … 11_En_DAT, 12_Cargado en Camion
  cd            text,          -- CD de salida del picking (vacío = aún sin ola)
  operacion     text,
  zona          text,
  pasillo       text,
  ub_picking    text,
  depto         text,
  item          text,
  descripcion   text,
  qty           int,
  instalacion   text,          -- tienda solicitante (número de instalación)
  direccion     text,
  orden         text,
  ord_eom       text,
  carton        text,
  tarea         text,
  ola           text,
  detalle_ola   text,
  tipo_ola      text,
  flujo         text,
  status        text,
  usuario       text,
  f_mod         timestamp,
  f_compromiso  date,
  fecha_venta   date,
  responsable   text,
  nro_carga     text,
  pallet_id     text,
  ubic_actual   text
);
CREATE INDEX IF NOT EXISTS traspaso_linea_cd_idx ON traspaso_linea (cd);

-- actualización automática desde SQL Server (una sola fila), igual que las demás cargas
CREATE TABLE IF NOT EXISTS traspaso_auto (
  id              int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  activo          boolean NOT NULL DEFAULT true,
  cada_min        int NOT NULL DEFAULT 60 CHECK (cada_min BETWEEN 5 AND 1440),
  cambiado_por    text,
  cambiado_en     timestamptz,
  ultima_revision timestamptz,
  ultimo          jsonb,         -- resultado de la última lectura (líneas, unidades, segundos o error)
  cargado_en      timestamptz    -- hora de la foto vigente
);
INSERT INTO traspaso_auto (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- permiso del nuevo submenú para los roles que ya ven la operación o el dashboard gerencial
UPDATE roles SET permisos = array_append(permisos, 'op.traspasos')
  WHERE ('op.pedidos' = ANY(permisos) OR 'ge.dashboard' = ANY(permisos)) AND NOT ('op.traspasos' = ANY(permisos));
