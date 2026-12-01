-- Módulo 2: caja (gastos, categorías propias de cada negocio y cierre del día).
-- Se corre UNA vez en cada base (pgAdmin en tu compu y SQL Editor de Neon).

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
