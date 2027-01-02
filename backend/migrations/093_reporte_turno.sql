-- Fase 2 del modelo de reporte por turno: las empresas externas informan su turno y los supervisores Paris lo monitorean.
--  · reporte_corte: avance por corte (ventanas de N horas del turno, 2 h por defecto) y proceso, con dotación y bloqueos;
--    el supervisor Paris lo valida u observa.
--  · asistencia_empresa: personas comprometidas y presentes de cada empresa en el turno.
--  · tareas: resultado (ejecutada / no ejecutada) y motivo de lo que no se pudo hacer.
CREATE TABLE IF NOT EXISTS reporte_corte (
  id              serial PRIMARY KEY,
  fecha           date NOT NULL,                                   -- fecha operativa del turno
  turno_id        text NOT NULL REFERENCES turnos(id) ON UPDATE CASCADE,
  empresa_id      int  NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  corte_ini       timestamptz NOT NULL,
  corte_fin       timestamptz NOT NULL,
  proceso         text NOT NULL,                                   -- Picking, Consolidación, Empaque, Despacho, Almacenamiento, Inventario, Otro
  unidades        int,
  dotacion        int,
  bloqueos        text,                                            -- causa del catálogo (si hubo)
  comentario      text,
  reportado_por   text NOT NULL,
  usuario_id      int REFERENCES usuarios(id) ON DELETE SET NULL,
  reportado_en    timestamptz NOT NULL DEFAULT now(),
  estado          text NOT NULL DEFAULT 'reportado' CHECK (estado IN ('reportado', 'validado', 'observado')),
  revisado_por    text,
  revisado_usuario int REFERENCES usuarios(id) ON DELETE SET NULL,
  revisado_en     timestamptz,
  observacion     text,
  UNIQUE (fecha, turno_id, empresa_id, corte_ini, proceso)
);
CREATE INDEX IF NOT EXISTS reporte_corte_turno_idx ON reporte_corte (fecha, turno_id);

CREATE TABLE IF NOT EXISTS asistencia_empresa (
  fecha          date NOT NULL,
  turno_id       text NOT NULL REFERENCES turnos(id) ON UPDATE CASCADE,
  empresa_id     int  NOT NULL REFERENCES empresas(id) ON DELETE CASCADE,
  comprometida   int  NOT NULL DEFAULT 0,
  presentes      int  NOT NULL DEFAULT 0,
  comentario     text,
  confirmado_por text NOT NULL,
  usuario_id     int REFERENCES usuarios(id) ON DELETE SET NULL,
  confirmado_en  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (fecha, turno_id, empresa_id)
);

ALTER TABLE tareas
  ADD COLUMN IF NOT EXISTS resultado text CHECK (resultado IN ('ejecutada', 'no_ejecutada')),
  ADD COLUMN IF NOT EXISTS motivo    text;

-- cada cuántas horas se reporta el avance (parámetro editable en Datos → Metas y calendario)
INSERT INTO parametros (clave, valor) VALUES ('horasCorte', '2') ON CONFLICT (clave) DO NOTHING;
