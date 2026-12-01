-- Módulo 3: proveedores y compras programadas.
-- Se corre UNA vez en cada base (pgAdmin en tu compu y SQL Editor de Neon).

-- Cada proveedor con su día de pedido y su forma de pago.
CREATE TABLE proveedores (
  id SERIAL PRIMARY KEY,
  negocio_id INT NOT NULL REFERENCES negocios(id),
  nombre VARCHAR(100) NOT NULL,
  telefono VARCHAR(40),
  frecuencia VARCHAR(12) NOT NULL DEFAULT 'sin_fijo'
    CHECK (frecuencia IN ('semanal', 'quincenal', 'mensual', 'sin_fijo')),
  proximo_pedido DATE,
  monto_estimado NUMERIC(12,2) CHECK (monto_estimado >= 0),
  dias_para_pagar INT NOT NULL DEFAULT 0 CHECK (dias_para_pagar BETWEEN 0 AND 120),  -- 0 = se paga al recibir
  UNIQUE (negocio_id, nombre)
);

-- Cada vez que llega mercadería de un proveedor.
CREATE TABLE compras (
  id SERIAL PRIMARY KEY,
  negocio_id INT NOT NULL REFERENCES negocios(id),
  proveedor_id INT NOT NULL REFERENCES proveedores(id),
  fecha TIMESTAMP NOT NULL DEFAULT NOW(),
  total NUMERIC(12,2) NOT NULL CHECK (total > 0),
  vence DATE NOT NULL,   -- hasta cuándo hay tiempo de pagarla
  nota TEXT
);

-- Los productos que llegaron en cada compra (suman al stock como entradas).
ALTER TABLE movimientos ADD COLUMN compra_id INT REFERENCES compras(id);

-- Cuando se paga una compra, se registra como gasto. Si el gasto existe, la compra está pagada.
ALTER TABLE gastos ADD COLUMN compra_id INT UNIQUE REFERENCES compras(id);
