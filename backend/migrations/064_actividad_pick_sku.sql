-- Picks de pedido por SKU y fecha: para vincular las extracciones (0INA) y las mermas con los pedidos que pickearon ese SKU
-- antes o después (Tracking de por almacenar y Alertas con merma)
CREATE INDEX IF NOT EXISTS actividad_alm_pick_sku_idx ON actividad_alm (sku, fecha_act) WHERE tipo_trx = 'Pick' AND orden IS NOT NULL;
