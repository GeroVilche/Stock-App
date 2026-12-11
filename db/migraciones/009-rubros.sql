-- Rubro de cada negocio: decide qué secciones ve (un kiosco no usa la tienda ni los pedidos).
-- 'general' = todas las secciones (los negocios que ya existen quedan así).
-- Se corre UNA vez en cada base (pgAdmin en tu compu y SQL Editor de Neon).

ALTER TABLE negocios ADD COLUMN rubro VARCHAR(20) NOT NULL DEFAULT 'general'
  CHECK (rubro IN ('general', 'vinoteca', 'kiosco', 'almacen', 'distribuidora', 'petshop'));
