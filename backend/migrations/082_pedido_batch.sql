-- Flujo de pedidos: número de Batch (columna BATCH de la extracción CCT_LITE_A) de cada tarea, para el detalle de tareas.
ALTER TABLE pedido_tareas ADD COLUMN IF NOT EXISTS batch text;
