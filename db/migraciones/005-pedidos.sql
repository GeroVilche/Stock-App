-- Módulo 4: pedidos de clientes y envíos.
-- Se corre UNA vez en cada base (pgAdmin en tu compu y SQL Editor de Neon).

-- Los clientes de cada negocio, para no cargar sus datos en cada pedido.
CREATE TABLE clientes (
  id SERIAL PRIMARY KEY,
  negocio_id INT NOT NULL REFERENCES negocios(id),
  nombre VARCHAR(100) NOT NULL,
  telefono VARCHAR(40),
  direccion VARCHAR(150),
  localidad VARCHAR(80),
  creado TIMESTAMP NOT NULL DEFAULT NOW()
);

-- Cada pedido: quién, cómo se entrega, para cuándo y en qué estado está.
CREATE TABLE pedidos (
  id SERIAL PRIMARY KEY,
  negocio_id INT NOT NULL REFERENCES negocios(id),
  cliente_id INT NOT NULL REFERENCES clientes(id),
  creado TIMESTAMP NOT NULL DEFAULT NOW(),
  estado VARCHAR(12) NOT NULL DEFAULT 'nuevo'
    CHECK (estado IN ('nuevo', 'preparando', 'listo', 'en_camino', 'entregado', 'cancelado')),
  entrega VARCHAR(10) NOT NULL CHECK (entrega IN ('retiro', 'envio', 'correo')),
  fecha_entrega DATE,
  horario VARCHAR(40),
  direccion VARCHAR(150),
  localidad VARCHAR(80),
  costo_envio NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (costo_envio >= 0),
  correo VARCHAR(40),            -- empresa de correo (Andreani, Correo Argentino...)
  seguimiento VARCHAR(60),       -- código de seguimiento
  dias_estimados VARCHAR(30),    -- cuánto tarda en llegar, ej: "3 a 5 días hábiles"
  total NUMERIC(12,2) NOT NULL CHECK (total >= 0),   -- productos + envío
  nota TEXT,
  entregado_el TIMESTAMP,
  cancelado_el TIMESTAMP
);

-- Los productos de cada pedido, con el precio del momento.
CREATE TABLE pedido_items (
  id SERIAL PRIMARY KEY,
  pedido_id INT NOT NULL REFERENCES pedidos(id) ON DELETE CASCADE,
  producto_id INT NOT NULL REFERENCES productos(id),
  cantidad INT NOT NULL CHECK (cantidad > 0),
  precio NUMERIC(12,2) NOT NULL CHECK (precio >= 0)
);

-- Cuando un pedido se cobra, se registra como una venta (así entra en Caja y Balance).
ALTER TABLE ventas ADD COLUMN pedido_id INT UNIQUE REFERENCES pedidos(id);

-- Cuando se entrega, los productos salen del stock con un movimiento vinculado al pedido.
ALTER TABLE movimientos ADD COLUMN pedido_id INT REFERENCES pedidos(id);
