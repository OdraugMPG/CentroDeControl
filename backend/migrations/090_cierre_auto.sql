-- Gestión diaria · Conciliación: cierre automático de cada turno. Al terminar T1, T2 y T3 (horarios de Gestión diaria) se lee la Base de
-- stock desde SQL, se guarda como «Stock al cierre del turno N» y se concilia con la asignación del día, sin subir archivos.
CREATE TABLE IF NOT EXISTS cierre_auto (
  id           int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  activo       boolean NOT NULL DEFAULT true,
  cambiado_por text,
  cambiado_en  timestamptz,
  ultimo       jsonb,                 -- resultado del último cierre automático
  intentos     jsonb NOT NULL DEFAULT '{}'   -- por «fecha|turno»: intentos y último error (para no repetir sin fin)
);
INSERT INTO cierre_auto (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
