-- Actualizaciones automáticas: todas las bases cada 30 min (pedido del usuario, 28-12-2026). Se pueden cambiar en Administración.
UPDATE pedidos_auto SET cada_min = 30;
UPDATE pendiente_auto SET cada_min = 30;
UPDATE almacenado_auto SET cada_min = 30;
UPDATE venta_auto SET cada_min = 30;
UPDATE olas_auto SET cada_min = 30;
UPDATE traspaso_auto SET cada_min = 30;
UPDATE inventario_auto SET cada_min = 30;
UPDATE stock_auto SET cada_min = 30;
UPDATE merma_config SET cada_min = 30;
