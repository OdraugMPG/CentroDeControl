-- Flujo de pedidos: cartón (columna CARTON de la extracción CCT_LITE_A) de cada tarea, para el detalle de tareas.
ALTER TABLE pedido_tareas ADD COLUMN IF NOT EXISTS carton text;
