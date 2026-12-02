-- Módulo 5: tienda online conectada al stock.
-- Se corre UNA vez en cada base (pgAdmin en tu compu y SQL Editor de Neon).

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
