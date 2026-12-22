-- Control de cierre de Por almacenar: el ASN de cada iLPN recibido se busca por LPN en lo almacenado (ALM_USER).
CREATE INDEX IF NOT EXISTS recepcion_almacenado_lpn_idx ON recepcion_almacenado (lpn);
CREATE INDEX IF NOT EXISTS alm_pendiente_ilpn_idx ON alm_pendiente (ilpn);
