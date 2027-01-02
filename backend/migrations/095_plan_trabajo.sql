-- Continuidad → Plan de trabajo: planes de mejora por ejes (p. ej. Unificación de criterio, Cierre de turno, Continuidad
-- operativa), actividades con inicio, fin, responsable y avance (carta Gantt), historial de avances y el seguimiento semanal
-- (reuniones con sus acuerdos y compromisos).
CREATE TABLE IF NOT EXISTS plan (
  id          serial PRIMARY KEY,
  nombre      text NOT NULL,
  objetivo    text,
  inicio      date NOT NULL,                       -- lunes de la semana 1
  semanas     int  NOT NULL DEFAULT 12 CHECK (semanas BETWEEN 1 AND 104),
  estado      text NOT NULL DEFAULT 'borrador' CHECK (estado IN ('borrador', 'vigente', 'cerrado')),
  creado_por  text,
  creado_en   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS plan_eje (
  id           serial PRIMARY KEY,
  plan_id      int NOT NULL REFERENCES plan(id) ON DELETE CASCADE,
  orden        int NOT NULL DEFAULT 0,
  nombre       text NOT NULL,
  color        text NOT NULL DEFAULT '--blue',     -- token de color de la interfaz
  objetivo     text,
  entregable   text,
  indicador    text,
  meta         text,
  responsable  text
);
CREATE INDEX IF NOT EXISTS plan_eje_plan_idx ON plan_eje (plan_id);

CREATE TABLE IF NOT EXISTS plan_actividad (
  id               serial PRIMARY KEY,
  plan_id          int NOT NULL REFERENCES plan(id) ON DELETE CASCADE,
  eje_id           int REFERENCES plan_eje(id) ON DELETE CASCADE,
  orden            int NOT NULL DEFAULT 0,
  nombre           text NOT NULL,
  inicio           date NOT NULL,
  fin              date NOT NULL,
  hito             boolean NOT NULL DEFAULT false,  -- hito: un solo día, se dibuja como rombo
  responsable_id   int REFERENCES personas(id) ON DELETE SET NULL,
  responsable_txt  text,                            -- responsable que no está en el Equipo (TI, RR.HH., un área)
  entregable       text,
  depende_de       int REFERENCES plan_actividad(id) ON DELETE SET NULL,
  avance           int NOT NULL DEFAULT 0 CHECK (avance BETWEEN 0 AND 100),
  comentario       text,
  actualizado_por  text,
  actualizado_en   timestamptz,
  CHECK (fin >= inicio)
);
CREATE INDEX IF NOT EXISTS plan_actividad_plan_idx ON plan_actividad (plan_id);

CREATE TABLE IF NOT EXISTS plan_avance (
  id            serial PRIMARY KEY,
  actividad_id  int NOT NULL REFERENCES plan_actividad(id) ON DELETE CASCADE,
  avance        int NOT NULL,
  comentario    text,
  por           text,
  usuario_id    int REFERENCES usuarios(id) ON DELETE SET NULL,
  en            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS plan_avance_act_idx ON plan_avance (actividad_id);

CREATE TABLE IF NOT EXISTS plan_reunion (
  id              serial PRIMARY KEY,
  plan_id         int NOT NULL REFERENCES plan(id) ON DELETE CASCADE,
  fecha           date NOT NULL,
  asistentes      text,
  acuerdos        text,
  registrado_por  text,
  usuario_id      int REFERENCES usuarios(id) ON DELETE SET NULL,
  en              timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS plan_compromiso (
  id           serial PRIMARY KEY,
  plan_id      int NOT NULL REFERENCES plan(id) ON DELETE CASCADE,
  reunion_id   int REFERENCES plan_reunion(id) ON DELETE CASCADE,
  texto        text NOT NULL,
  responsable  text,
  plazo        date,
  estado       text NOT NULL DEFAULT 'abierto' CHECK (estado IN ('abierto', 'cerrado')),
  cerrado_por  text,
  cerrado_en   timestamptz
);

-- Permisos: ver el plan y actualizar el avance de lo propio (co.plan) y crear o editar planes (co.plan.editar)
UPDATE roles SET permisos = array_append(permisos, 'co.plan')
  WHERE ('co.panel' = ANY(permisos) OR 'co.turno' = ANY(permisos) OR 'co.indicadores' = ANY(permisos)) AND NOT ('co.plan' = ANY(permisos));
UPDATE roles SET permisos = array_append(permisos, 'co.plan.editar')
  WHERE nombre = 'Jefe de Operaciones' AND NOT ('co.plan.editar' = ANY(permisos));
