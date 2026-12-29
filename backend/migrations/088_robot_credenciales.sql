-- Robots: credenciales de Active y KiSoft de cada trabajador autorizado, cifradas (AES-256-GCM) y de uso exclusivo de su dueño.
-- La clave nunca se devuelve al navegador: solo se reemplaza o se borra. Las pasadas automáticas usan la credencial del responsable
-- (quien enciende el automático). Cada ejecución queda registrada (quién, con qué credencial, cuándo y el resultado).
CREATE TABLE IF NOT EXISTS robot_credenciales (
  usuario_id int  NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  robot      text NOT NULL,
  login      text NOT NULL,          -- usuario del sistema externo (Active / KiSoft), visible para su dueño
  cifrado    text NOT NULL,          -- iv:tag:texto cifrado (base64)
  guardado   timestamptz NOT NULL DEFAULT now(),
  usado      timestamptz,
  PRIMARY KEY (usuario_id, robot)
);

ALTER TABLE robot_auto ADD COLUMN IF NOT EXISTS responsable_id int REFERENCES usuarios(id) ON DELETE SET NULL;
ALTER TABLE robot_auto ADD COLUMN IF NOT EXISTS responsable text;

CREATE TABLE IF NOT EXISTS robot_uso (
  id          bigserial PRIMARY KEY,
  robot       text NOT NULL,
  usuario_id  int,
  usuario     text,                  -- quién la lanzó (o «automático»)
  credencial  text,                  -- de quién era la credencial usada
  modo        text,
  inicio      timestamptz NOT NULL DEFAULT now(),
  fin         timestamptz,
  codigo      int,
  resumen     text
);
CREATE INDEX IF NOT EXISTS robot_uso_robot_idx ON robot_uso (robot, inicio DESC);
