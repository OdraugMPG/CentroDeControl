-- Log_OSR: productos frágiles (sombras, paletas, blush y polvos prensados): se quiebran con el movimiento del OSR y nunca son aptos.
-- Se identifican por palabras en la descripción (inicio de palabra) dentro de los tipos de producto indicados; las palabras de
-- exclusión descartan líquidos, lápices, cremas, brochas, etc. Las listas se editan en el módulo.
INSERT INTO gestion.log_osr_param (clave, valor) VALUES
  ('fragil_tipos', 'MAQUILLAJE'),
  ('fragil_incluir', 'SOMBRA, PALETA, PALETTE, EYESHADOW, EYE SHADOW, SHADOW, BLUSH, RUBOR, BRONZER, BRONCEADOR, ILUMINADOR, HIGHLIGHT, POLVO, COMPACT, PRENSAD, CONTOUR, CONTORNO'),
  ('fragil_excluir', 'LIQ, LQD, SERUM, STICK, LAPIZ, PNCL, PENCIL, CREMA, CREAM, BALM, GEL, TINT, SPRAY, BRUSHADOW, MASCARA, BROW, BROCHA, BRUSH, PRIM, MULTISTICK, BUTTERMELT, BARRA, BOND, SUNKISSER, GLTN, GLOSS, LABIAL, LIP, ROSEWOOD, LIBRE, LOOSE, STK, BACKSTAGE, FAT CHEEKS, SOFT FILTER, BLUSHMAKER, GLIDR, GLOTION, SHADOW PLAY, BLOOM, BANGLE, MAGIC TOUCH, POWER FABRIC, OIL BLUSH, DIOR CONTOUR, CLR BLSH, TOTAL SEDUCTION')
ON CONFLICT DO NOTHING;
