-- Calendario de planificación: la fecha de operación también se puede cambiar a mano (desde la vista Operación) sin
-- tocar la fecha de Control de Existencia. Esa fecha queda fija: la regla automática (lunes con o sin toma de CE) no la mueve.
-- Se deja sin NOT NULL para que las copias del calendario anteriores (deshacer carga de PDF) se puedan restaurar.
ALTER TABLE inv_programa ADD COLUMN IF NOT EXISTS op_manual boolean DEFAULT false;
ALTER TABLE inv_ajuste ADD COLUMN IF NOT EXISTS op_manual boolean DEFAULT false;
ALTER TABLE inv_ajuste DROP CONSTRAINT IF EXISTS inv_ajuste_accion_check;
ALTER TABLE inv_ajuste ADD CONSTRAINT inv_ajuste_accion_check CHECK (accion IN ('REPROG', 'QUITAR', 'OP'));
