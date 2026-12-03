-- Aviso del tope del monotributo.
-- Se corre UNA vez en cada base (pgAdmin en tu compu y SQL Editor de Neon).

-- El tope anual de facturación de la categoría del negocio (lo carga el dueño, se lo da su contador).
ALTER TABLE negocios ADD COLUMN tope_monotributo NUMERIC(14,2) CHECK (tope_monotributo > 0);
