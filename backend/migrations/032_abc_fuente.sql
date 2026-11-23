-- ABC / XYZ: de dónde sale la demanda de la clasificación guardada: 'picking' (picking por CD de los últimos 60 días)
-- o 'base' (columna VENTAS de la Base de stock). NULL = guardada antes de existir la opción (se usa el picking).
ALTER TABLE gestion.abc_xyz ADD COLUMN IF NOT EXISTS fuente text;
