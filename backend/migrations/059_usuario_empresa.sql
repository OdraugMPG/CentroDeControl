-- Datos · Usuarios de la operación y la empresa de cada uno (DB_User_EMP.xlsx). El archivo trae solo los usuarios con
-- actividad en los últimos 30 días, así que cada carga agrega y actualiza: no borra a los que no vienen.
CREATE TABLE IF NOT EXISTS usuario_empresa (
  usuario        text PRIMARY KEY,                    -- en minúsculas
  nombre         text,
  empresa        text,
  actualizado_en timestamptz NOT NULL DEFAULT now(),  -- última carga en que vino el usuario
  actualizado_por text,
  archivo        text
);
