-- Tablas del sistema de stock y datos de ejemplo de una vinoteca.
-- Se corre una sola vez sobre una base vacía (en pgAdmin o en el SQL Editor de Neon).

CREATE TABLE negocios (
  id SERIAL PRIMARY KEY,
  nombre VARCHAR(100) NOT NULL,
  ciudad VARCHAR(60),
  es_demo BOOLEAN NOT NULL DEFAULT false,   -- true = vinoteca temporal de la demo pública
  creado TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE productos (
  id SERIAL PRIMARY KEY,
  negocio_id INT NOT NULL REFERENCES negocios(id),
  nombre VARCHAR(120) NOT NULL,
  categoria VARCHAR(60),
  precio_costo NUMERIC(12,2),
  precio_venta NUMERIC(12,2) NOT NULL,
  stock_minimo INT NOT NULL DEFAULT 0
);

-- El stock no se guarda: se calcula sumando las entradas y restando las ventas.
CREATE TABLE movimientos (
  id SERIAL PRIMARY KEY,
  producto_id INT NOT NULL REFERENCES productos(id),
  tipo VARCHAR(10) NOT NULL CHECK (tipo IN ('entrada', 'venta', 'ajuste')),
  cantidad INT NOT NULL CHECK (cantidad <> 0),
  fecha TIMESTAMP NOT NULL DEFAULT NOW(),
  nota TEXT
);

-- Ventas con varios productos y medios de pago (módulo 1)
CREATE TABLE ventas (
  id SERIAL PRIMARY KEY,
  negocio_id INT NOT NULL REFERENCES negocios(id),
  fecha TIMESTAMP NOT NULL DEFAULT NOW(),
  total NUMERIC(12,2) NOT NULL CHECK (total >= 0)
);

CREATE TABLE venta_pagos (
  id SERIAL PRIMARY KEY,
  venta_id INT NOT NULL REFERENCES ventas(id) ON DELETE CASCADE,
  medio VARCHAR(20) NOT NULL CHECK (medio IN ('efectivo', 'transferencia', 'debito', 'credito', 'mercadopago')),
  monto NUMERIC(12,2) NOT NULL CHECK (monto > 0)
);

ALTER TABLE movimientos ADD COLUMN venta_id INT REFERENCES ventas(id);
ALTER TABLE movimientos ADD COLUMN precio_unitario NUMERIC(12,2);

-- Caja (módulo 2)
-- Categorías de gastos: cada negocio tiene las suyas.
CREATE TABLE categorias_gasto (
  id SERIAL PRIMARY KEY,
  negocio_id INT NOT NULL REFERENCES negocios(id),
  nombre VARCHAR(60) NOT NULL,
  UNIQUE (negocio_id, nombre)
);

-- Cada plata que sale del negocio.
CREATE TABLE gastos (
  id SERIAL PRIMARY KEY,
  negocio_id INT NOT NULL REFERENCES negocios(id),
  categoria_id INT REFERENCES categorias_gasto(id),
  fecha TIMESTAMP NOT NULL DEFAULT NOW(),
  descripcion VARCHAR(120),
  medio VARCHAR(20) NOT NULL CHECK (medio IN ('efectivo', 'transferencia', 'debito', 'credito', 'mercadopago')),
  monto NUMERIC(12,2) NOT NULL CHECK (monto > 0)
);

-- El cierre de caja de cada día: cuánto debería haber y cuánto se contó.
CREATE TABLE cierres_caja (
  id SERIAL PRIMARY KEY,
  negocio_id INT NOT NULL REFERENCES negocios(id),
  fecha DATE NOT NULL,
  efectivo_inicial NUMERIC(12,2) NOT NULL,
  efectivo_esperado NUMERIC(12,2) NOT NULL,
  efectivo_contado NUMERIC(12,2) NOT NULL,
  diferencia NUMERIC(12,2) NOT NULL,
  nota TEXT,
  creado TIMESTAMP NOT NULL DEFAULT NOW(),
  UNIQUE (negocio_id, fecha)
);

-- Proveedores y compras (módulo 3)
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

-- Margen y reclamos a proveedores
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

-- Pedidos de clientes y envíos (módulo 4)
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

-- Tienda online (módulo 5)
-- La configuración de la tienda de cada negocio: su dirección web, su marca y cómo entrega.
CREATE TABLE tiendas (
  negocio_id INT PRIMARY KEY REFERENCES negocios(id),
  slug VARCHAR(40) NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),  -- la parte final del link
  activa BOOLEAN NOT NULL DEFAULT false,
  nombre VARCHAR(80) NOT NULL,
  titulo VARCHAR(100),
  bajada VARCHAR(250),
  logo_url VARCHAR(500),
  portada_url VARCHAR(500),
  color_principal VARCHAR(7) NOT NULL DEFAULT '#7a1f2e' CHECK (color_principal ~ '^#[0-9a-fA-F]{6}$'),
  color_fondo VARCHAR(7) NOT NULL DEFAULT '#f6f0e8' CHECK (color_fondo ~ '^#[0-9a-fA-F]{6}$'),
  color_texto VARCHAR(7) NOT NULL DEFAULT '#26191c' CHECK (color_texto ~ '^#[0-9a-fA-F]{6}$'),
  estilo VARCHAR(10) NOT NULL DEFAULT 'clasica' CHECK (estilo IN ('clasica', 'moderna', 'amable')),
  whatsapp VARCHAR(40),
  instagram VARCHAR(60),
  direccion VARCHAR(150),
  horarios VARCHAR(150),
  retiro BOOLEAN NOT NULL DEFAULT true,
  envio BOOLEAN NOT NULL DEFAULT true,
  correo BOOLEAN NOT NULL DEFAULT false,
  costo_envio NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (costo_envio >= 0),
  zona_envio VARCHAR(100),
  texto_pago VARCHAR(250)
);

-- Cada producto puede tener foto, una descripción corta y elegir si se muestra en la tienda.
ALTER TABLE productos ADD COLUMN imagen_url VARCHAR(500);
ALTER TABLE productos ADD COLUMN descripcion VARCHAR(300);
ALTER TABLE productos ADD COLUMN en_tienda BOOLEAN NOT NULL DEFAULT true;

-- De dónde vino cada pedido: cargado en el local o comprado en la tienda.
ALTER TABLE pedidos ADD COLUMN origen VARCHAR(10) NOT NULL DEFAULT 'local' CHECK (origen IN ('local', 'tienda'));

-- Aviso del tope del monotributo
ALTER TABLE negocios ADD COLUMN tope_monotributo NUMERIC(14,2) CHECK (tope_monotributo > 0);

-- Código de barras (opcional, único dentro de cada negocio)
ALTER TABLE productos ADD COLUMN codigo_barras VARCHAR(14) CHECK (codigo_barras ~ '^[0-9]{4,14}$');
CREATE UNIQUE INDEX productos_codigo_unico ON productos (negocio_id, codigo_barras);

-- Rubro: decide qué secciones ve cada negocio ('general' = todas)
ALTER TABLE negocios ADD COLUMN rubro VARCHAR(20) NOT NULL DEFAULT 'general'
  CHECK (rubro IN ('general', 'vinoteca', 'kiosco', 'almacen', 'distribuidora', 'petshop'));

-- Datos de ejemplo
INSERT INTO negocios (nombre, ciudad) VALUES ('Vinoteca de prueba', 'Tandil');

INSERT INTO productos (negocio_id, nombre, categoria, precio_costo, precio_venta, stock_minimo) VALUES
  (1, 'Malbec Reserva 750ml', 'Tintos', 4500, 7900, 6),
  (1, 'Cabernet Sauvignon 750ml', 'Tintos', 4200, 7400, 6),
  (1, 'Torrontés 750ml', 'Blancos', 3100, 5600, 4),
  (1, 'Espumante Brut', 'Espumantes', 5200, 9200, 3);

INSERT INTO movimientos (producto_id, tipo, cantidad, nota) VALUES
  (1, 'entrada', 20, 'Stock inicial'),
  (2, 'entrada', 10, 'Stock inicial'),
  (3, 'entrada', 12, 'Stock inicial'),
  (4, 'entrada', 4, 'Stock inicial'),
  (1, 'venta', 3, 'Venta de prueba'),
  (4, 'venta', 2, 'Venta de prueba');
