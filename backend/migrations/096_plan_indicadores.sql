-- Plan de trabajo, paso 2: indicadores por eje con meta. Cada indicador sale de los datos de la aplicación (fuente automática:
-- entregas de turno, cortes de avance, asistencia por empresa, actividades del turno) o se carga a mano (fuente 'manual',
-- p. ej. cumplimiento en auditoría de piso). Se muestran acumulados desde el inicio del plan y por semana.
CREATE TABLE IF NOT EXISTS plan_indicador (
  id       serial PRIMARY KEY,
  plan_id  int NOT NULL REFERENCES plan(id) ON DELETE CASCADE,
  eje_id   int REFERENCES plan_eje(id) ON DELETE CASCADE,
  orden    int NOT NULL DEFAULT 0,
  nombre   text NOT NULL,
  fuente   text NOT NULL DEFAULT 'manual',
  unidad   text NOT NULL DEFAULT '%',
  sentido  text NOT NULL DEFAULT 'mayor' CHECK (sentido IN ('mayor', 'menor')),   -- mayor: más es mejor
  meta     numeric
);
CREATE INDEX IF NOT EXISTS plan_indicador_plan_idx ON plan_indicador (plan_id);

CREATE TABLE IF NOT EXISTS plan_indicador_valor (
  id            serial PRIMARY KEY,
  indicador_id  int NOT NULL REFERENCES plan_indicador(id) ON DELETE CASCADE,
  fecha         date NOT NULL,
  valor         numeric NOT NULL,
  comentario    text,
  registrado_por text,
  usuario_id    int REFERENCES usuarios(id) ON DELETE SET NULL,
  en            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS plan_indicador_valor_idx ON plan_indicador_valor (indicador_id, fecha);
