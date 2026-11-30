-- Módulo 1: ventas con varios productos y medios de pago.
-- Se corre UNA vez en cada base (pgAdmin en tu compu y SQL Editor de Neon).

-- La "cabecera" de cada venta.
CREATE TABLE ventas (
  id SERIAL PRIMARY KEY,
  negocio_id INT NOT NULL REFERENCES negocios(id),
  fecha TIMESTAMP NOT NULL DEFAULT NOW(),
  total NUMERIC(12,2) NOT NULL CHECK (total >= 0)
);

-- Cómo se pagó cada venta (puede ser más de un medio).
CREATE TABLE venta_pagos (
  id SERIAL PRIMARY KEY,
  venta_id INT NOT NULL REFERENCES ventas(id) ON DELETE CASCADE,
  medio VARCHAR(20) NOT NULL CHECK (medio IN ('efectivo', 'transferencia', 'debito', 'credito', 'mercadopago')),
  monto NUMERIC(12,2) NOT NULL CHECK (monto > 0)
);

-- Los productos de cada venta siguen siendo movimientos de stock, ahora vinculados a la venta
-- y con el precio que se cobró en ese momento.
ALTER TABLE movimientos ADD COLUMN venta_id INT REFERENCES ventas(id);
ALTER TABLE movimientos ADD COLUMN precio_unitario NUMERIC(12,2);
