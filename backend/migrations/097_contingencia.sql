-- Continuidad → Contingencia (paso 3 del Plan de trabajo, eje Continuidad operativa):
--  · matriz de polivalencia: roles críticos con su titular y respaldos (capacitados o en formación);
--  · fichas de contingencia por escenario (caída de sistema, ausentismo, peak, falla de equipo) con sus pasos;
--  · simulacros: prueba de una ficha con su tiempo de recuperación, resultado y hallazgos.
CREATE TABLE IF NOT EXISTS rol_critico (
  id           serial PRIMARY KEY,
  nombre       text NOT NULL,
  proceso      text,
  cd           text,
  turno_id     text REFERENCES turnos(id) ON UPDATE CASCADE,   -- NULL = todos los turnos
  criticidad   text NOT NULL DEFAULT 'alta' CHECK (criticidad IN ('alta', 'media')),
  descripcion  text,
  minimo_respaldos int NOT NULL DEFAULT 1 CHECK (minimo_respaldos BETWEEN 0 AND 5),
  activo       boolean NOT NULL DEFAULT true,
  orden        int NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS rol_persona (
  id             serial PRIMARY KEY,
  rol_id         int NOT NULL REFERENCES rol_critico(id) ON DELETE CASCADE,
  persona_id     int REFERENCES personas(id) ON DELETE CASCADE,
  nombre_txt     text,                                   -- quien no está en el Equipo
  tipo           text NOT NULL CHECK (tipo IN ('titular', 'respaldo')),
  nivel          text NOT NULL DEFAULT 'capacitado' CHECK (nivel IN ('capacitado', 'en_formacion')),
  capacitado_en  date,
  CHECK (persona_id IS NOT NULL OR nombre_txt IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS rol_persona_rol_idx ON rol_persona (rol_id);

CREATE TABLE IF NOT EXISTS contingencia_ficha (
  id               serial PRIMARY KEY,
  escenario        text NOT NULL,
  categoria        text NOT NULL DEFAULT 'sistema' CHECK (categoria IN ('sistema', 'personas', 'volumen', 'equipo', 'otro')),
  disparador       text,          -- cómo se detecta / cuándo se activa
  impacto          text,
  pasos            text,          -- un paso por línea
  responsable      text,
  contacto         text,
  objetivo_min     int,           -- tiempo objetivo de recuperación
  activa           boolean NOT NULL DEFAULT true,
  actualizado_por  text,
  actualizado_en   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS simulacro (
  id               serial PRIMARY KEY,
  ficha_id         int REFERENCES contingencia_ficha(id) ON DELETE SET NULL,
  escenario        text NOT NULL,
  fecha            date NOT NULL,
  turno_id         text REFERENCES turnos(id) ON UPDATE CASCADE,
  participantes    text,
  recuperacion_min int,
  objetivo_min     int,
  resultado        text NOT NULL DEFAULT 'con_observaciones' CHECK (resultado IN ('exitoso', 'con_observaciones', 'fallido')),
  hallazgos        text,
  acciones         text,
  registrado_por   text,
  usuario_id       int REFERENCES usuarios(id) ON DELETE SET NULL,
  en               timestamptz NOT NULL DEFAULT now()
);

-- Escenarios del plan de continuidad, como borrador: los pasos los completa el equipo
INSERT INTO contingencia_ficha (escenario, categoria, disparador, actualizado_por)
SELECT x.escenario, x.categoria, x.disparador, 'Carga inicial' FROM (VALUES
  ('Caída de Active (WMS)', 'sistema', 'Active no responde o no permite confirmar tareas'),
  ('Caída de KiSoft / OSR', 'sistema', 'KiSoft NAVIGATOR o el OSR detenidos'),
  ('Caída de reportes SQL o del Centro de Control', 'sistema', 'Sin datos actualizados en el Centro de Control o sin acceso al servidor de reportes'),
  ('Ausentismo sobre la dotación comprometida', 'personas', 'Asistencia de una empresa bajo lo comprometido al inicio del turno'),
  ('Peak de volumen', 'volumen', 'Volumen del día sobre la capacidad planificada'),
  ('Falla de equipo (sorter, RF, impresoras)', 'equipo', 'Equipo crítico detenido o con falla recurrente')
) AS x(escenario, categoria, disparador)
WHERE NOT EXISTS (SELECT 1 FROM contingencia_ficha);
