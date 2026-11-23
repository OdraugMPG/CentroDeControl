-- ABC / XYZ con demanda del picking por CD: tipo de picking de la clasificación guardada ('TAREA', 'ETIQUETA'; NULL = todos).
ALTER TABLE gestion.abc_xyz ADD COLUMN IF NOT EXISTS tipo_picking text;
