-- Margen de ganancia por producto y reclamos a proveedores (roto, vencido, faltante...).
-- Se corre UNA vez en cada base (pgAdmin en tu compu y SQL Editor de Neon).

-- Si un producto tiene margen, cuando cambia el costo el precio de venta se recalcula solo.
ALTER TABLE productos ADD COLUMN margen NUMERIC(7,2) CHECK (margen >= 0);

-- Saldo a favor (de reclamos) que se usó para pagar cada compra.
ALTER TABLE compras ADD COLUMN descuento NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (descuento >= 0);

-- Mercadería que llegó mal: sale del stock y el proveedor la descuenta o la repone.
CREATE TABLE reclamos (
  id SERIAL PRIMARY KEY,
  negocio_id INT NOT NULL REFERENCES negocios(id),
  proveedor_id INT NOT NULL REFERENCES proveedores(id),
  compra_id INT NOT NULL REFERENCES compras(id),
  producto_id INT NOT NULL REFERENCES productos(id),
  cantidad INT NOT NULL CHECK (cantidad > 0),
  costo NUMERIC(12,2) NOT NULL CHECK (costo >= 0),
  motivo VARCHAR(12) NOT NULL CHECK (motivo IN ('roto', 'vencido', 'falto', 'equivocado', 'otro')),
  resolucion VARCHAR(12) NOT NULL CHECK (resolucion IN ('descuento', 'reposicion')),
  repuesto_el TIMESTAMP,   -- cuándo llegó la reposición (solo si la resolución es reposición)
  fecha TIMESTAMP NOT NULL DEFAULT NOW(),
  nota TEXT
);

-- Los movimientos de stock de cada reclamo (la salida y, si corresponde, la reposición).
ALTER TABLE movimientos ADD COLUMN reclamo_id INT REFERENCES reclamos(id);
