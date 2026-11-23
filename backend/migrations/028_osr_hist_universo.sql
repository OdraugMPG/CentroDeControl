-- Evolución OSR: universo de la participación = SKU con stock en el OSR o con Logística OSR = Y (en cualquier CD).
-- skus_univ / u_univ: SKU de ese universo y su stock en todos los CD, por Base y depto (NULL = aún no calculado).
ALTER TABLE gestion.osr_hist_dep ADD COLUMN IF NOT EXISTS skus_univ integer;
ALTER TABLE gestion.osr_hist_dep ADD COLUMN IF NOT EXISTS u_univ numeric;
