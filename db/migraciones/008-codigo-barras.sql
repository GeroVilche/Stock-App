-- Código de barras en los productos (para vender escaneando).
-- Se corre UNA vez en cada base (pgAdmin en tu compu y SQL Editor de Neon).

-- Opcional: solo números, de 4 a 14 dígitos (EAN-13 tiene 13, EAN-8 tiene 8, UPC tiene 12).
ALTER TABLE productos ADD COLUMN codigo_barras VARCHAR(14) CHECK (codigo_barras ~ '^[0-9]{4,14}$');

-- Dentro de un mismo negocio, dos productos no pueden tener el mismo código.
-- Los que no tienen código (NULL) no chocan entre sí: Postgres no considera iguales dos NULL.
CREATE UNIQUE INDEX productos_codigo_unico ON productos (negocio_id, codigo_barras);
