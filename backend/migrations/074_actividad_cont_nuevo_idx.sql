-- Historia de un ASN o iLPN (Por almacenar · Control): buscar el iLPN de origen de un iLPN hijo (Split o Combinar).
CREATE INDEX IF NOT EXISTS actividad_alm_cont_nuevo_idx ON actividad_alm (cont_nuevo) WHERE cont_nuevo IS NOT NULL;
