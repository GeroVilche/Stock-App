require('dotenv').config();
const { Pool } = require('pg');

const pool = process.env.DATABASE_URL
  ? new Pool({ connectionString: process.env.DATABASE_URL })
  : new Pool({
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      host: process.env.DB_HOST,
      port: process.env.DB_PORT,
      database: process.env.DB_NAME,
    });

const ZONA_HORARIA = process.env.ZONA_HORARIA || 'America/Argentina/Buenos_Aires';

// Cada conexión usa la hora de Argentina, así "hoy" es hoy acá y no en el servidor.
pool.on('connect', (cliente) => {
  cliente.query("SELECT set_config('TimeZone', $1, false)", [ZONA_HORARIA]);
});

const CALCULO_STOCK = `COALESCE(SUM(CASE WHEN m.tipo = 'venta' THEN -m.cantidad ELSE m.cantidad END), 0)`;

// Pedidos que todavía no se entregaron ni se cancelaron: sus productos quedan reservados.
const ESTADOS_ACTIVOS = ['nuevo', 'preparando', 'listo', 'en_camino'];
const RESERVADO = (producto) => `COALESCE((SELECT SUM(pi.cantidad) FROM pedido_items pi
  JOIN pedidos pe ON pe.id = pi.pedido_id
  WHERE pi.producto_id = ${producto} AND pe.estado IN ('nuevo', 'preparando', 'listo', 'en_camino')), 0)`;

// Todas las consultas reciben negocioId: cada negocio (y cada visitante de la demo) ve solo lo suyo.

async function obtenerNegocio(negocioId) {
  const resultado = await pool.query('SELECT nombre, ciudad FROM negocios WHERE id = $1', [negocioId]);
  return resultado.rows[0];
}

async function obtenerStock(negocioId) {
  const resultado = await pool.query(
    `SELECT p.id, p.nombre, p.categoria, p.precio_venta::float AS precio,
            p.precio_costo::float AS costo, p.margen::float AS margen, p.stock_minimo,
            p.imagen_url, p.descripcion, p.en_tienda, p.codigo_barras,
            ${CALCULO_STOCK}::int AS stock, ${RESERVADO('p.id')}::int AS reservado
     FROM productos p
     LEFT JOIN movimientos m ON m.producto_id = p.id
     WHERE p.negocio_id = $1
     GROUP BY p.id
     ORDER BY p.nombre`,
    [negocioId]
  );
  return resultado.rows;
}

async function obtenerResumen(negocioId) {
  const resultado = await pool.query(
    `WITH stock AS (
       SELECT p.id, p.precio_venta, p.stock_minimo, ${CALCULO_STOCK} AS stock
       FROM productos p
       LEFT JOIN movimientos m ON m.producto_id = p.id
       WHERE p.negocio_id = $1
       GROUP BY p.id
     ),
     hoy AS (
       SELECT COALESCE(SUM(m.cantidad), 0) AS unidades,
              COALESCE(SUM(m.cantidad * COALESCE(m.precio_unitario, p.precio_venta)), 0) AS pesos,
              COUNT(DISTINCT COALESCE('v' || m.venta_id, 'm' || m.id)) AS tickets
       FROM movimientos m
       JOIN productos p ON p.id = m.producto_id
       WHERE p.negocio_id = $1 AND m.tipo = 'venta' AND m.fecha::date = CURRENT_DATE
     )
     SELECT COALESCE(SUM(stock * precio_venta), 0)::float AS valor_stock,
            COALESCE(SUM(stock), 0)::int AS unidades,
            COUNT(*)::int AS productos,
            (COUNT(*) FILTER (WHERE stock < stock_minimo))::int AS para_reponer,
            (SELECT unidades FROM hoy)::int AS vendido_hoy,
            (SELECT pesos FROM hoy)::float AS ingresos_hoy,
            (SELECT tickets FROM hoy)::int AS ventas_hoy
     FROM stock`,
    [negocioId]
  );
  return resultado.rows[0];
}

async function obtenerVentasPorDia(negocioId, dias) {
  const resultado = await pool.query(
    `SELECT to_char(d.dia, 'YYYY-MM-DD') AS dia, COALESCE(SUM(m.cantidad), 0)::int AS unidades
     FROM generate_series(CURRENT_DATE - ($2::int - 1), CURRENT_DATE, interval '1 day') AS d(dia)
     LEFT JOIN movimientos m
       ON m.tipo = 'venta'
      AND m.fecha::date = d.dia::date
      AND m.producto_id IN (SELECT id FROM productos WHERE negocio_id = $1)
     GROUP BY d.dia
     ORDER BY d.dia`,
    [negocioId, dias]
  );
  return resultado.rows;
}

async function obtenerMovimientos(negocioId, limite) {
  const resultado = await pool.query(
    `SELECT m.id, to_char(m.fecha, 'YYYY-MM-DD"T"HH24:MI:SS') AS fecha,
            p.nombre, p.categoria, m.tipo, m.cantidad, m.nota
     FROM movimientos m
     JOIN productos p ON p.id = m.producto_id
     WHERE p.negocio_id = $1
     ORDER BY m.fecha DESC, m.id DESC
     LIMIT $2`,
    [negocioId, limite]
  );
  return resultado.rows;
}

async function buscarProducto(negocioId, productoId) {
  const resultado = await pool.query(
    'SELECT nombre FROM productos WHERE id = $1 AND negocio_id = $2',
    [productoId, negocioId]
  );
  return resultado.rows[0];
}

async function stockDe(productoId) {
  const resultado = await pool.query(
    `SELECT COALESCE(SUM(CASE WHEN tipo = 'venta' THEN -cantidad ELSE cantidad END), 0)::int AS stock
     FROM movimientos WHERE producto_id = $1`,
    [productoId]
  );
  return resultado.rows[0].stock;
}

// ---------- Ventas ----------

const MEDIOS_PAGO = ['efectivo', 'transferencia', 'debito', 'credito', 'mercadopago'];

// Error "esperable" de una venta (sin stock, producto que no existe, pagos que no cierran).
// Lleva el código HTTP para que el servidor sepa qué responder.
class ErrorVenta extends Error {
  constructor(estado, mensaje) {
    super(mensaje);
    this.estado = estado;
  }
}

const redondear = (n) => Math.round(n * 100) / 100;

// Cuántas unidades de cada producto están reservadas para pedidos en curso.
async function reservasDe(cliente, ids) {
  const resultado = await cliente.query(
    `SELECT pi.producto_id, SUM(pi.cantidad)::int AS reservado
     FROM pedido_items pi JOIN pedidos pe ON pe.id = pi.pedido_id
     WHERE pi.producto_id = ANY($1::int[]) AND pe.estado = ANY($2::text[])
     GROUP BY pi.producto_id`,
    [ids, ESTADOS_ACTIVOS]
  );
  return new Map(resultado.rows.map((r) => [r.producto_id, r.reservado]));
}

// Registra una venta con varios productos y pagos. Todo pasa adentro de una transacción:
// o se guarda todo junto, o no se guarda nada.
async function registrarVentaCompleta(negocioId, items, pagos) {
  const cliente = await pool.connect();
  try {
    await cliente.query('BEGIN');
    const ids = items.map((item) => item.productoId);

    // FOR UPDATE "bloquea" estos productos hasta terminar: si dos personas venden
    // el último Malbec al mismo tiempo, la segunda espera y ve el stock actualizado.
    const productos = await cliente.query(
      `SELECT id, nombre, precio_venta::float AS precio
       FROM productos WHERE negocio_id = $1 AND id = ANY($2::int[]) FOR UPDATE`,
      [negocioId, ids]
    );
    if (productos.rowCount !== ids.length) throw new ErrorVenta(404, 'Alguno de los productos ya no existe.');
    const porId = new Map(productos.rows.map((p) => [p.id, p]));

    const stocks = await cliente.query(
      `SELECT producto_id, COALESCE(SUM(CASE WHEN tipo = 'venta' THEN -cantidad ELSE cantidad END), 0)::int AS stock
       FROM movimientos WHERE producto_id = ANY($1::int[]) GROUP BY producto_id`,
      [ids]
    );
    const stockPorId = new Map(stocks.rows.map((s) => [s.producto_id, s.stock]));
    const reservas = await reservasDe(cliente, ids);

    let total = 0;
    for (const item of items) {
      const producto = porId.get(item.productoId);
      const reservado = reservas.get(item.productoId) || 0;
      const disponible = (stockPorId.get(item.productoId) || 0) - reservado;
      if (item.cantidad > disponible) {
        const aclaracion = reservado ? ` (y ${reservado} reservados para pedidos)` : '';
        throw new ErrorVenta(409, `No hay stock suficiente de ${producto.nombre}: hay ${Math.max(disponible, 0)} disponibles${aclaracion}.`);
      }
      item.precio = producto.precio;
      item.nombre = producto.nombre;
      total += item.cantidad * producto.precio;
    }
    total = redondear(total);

    const totalPagos = redondear(pagos.reduce((suma, pago) => suma + pago.monto, 0));
    if (Math.abs(totalPagos - total) > 0.009) {
      throw new ErrorVenta(400, `Los pagos suman $${totalPagos} y la venta es de $${total}.`);
    }

    const venta = await cliente.query(
      'INSERT INTO ventas (negocio_id, total) VALUES ($1, $2) RETURNING id',
      [negocioId, total]
    );
    const ventaId = venta.rows[0].id;

    for (const item of items) {
      await cliente.query(
        `INSERT INTO movimientos (producto_id, tipo, cantidad, nota, venta_id, precio_unitario)
         VALUES ($1, 'venta', $2, $3, $4, $5)`,
        [item.productoId, item.cantidad, `Venta #${ventaId}`, ventaId, item.precio]
      );
    }
    for (const pago of pagos) {
      await cliente.query(
        'INSERT INTO venta_pagos (venta_id, medio, monto) VALUES ($1, $2, $3)',
        [ventaId, pago.medio, pago.monto]
      );
    }

    await cliente.query('COMMIT');
    return { id: ventaId, total, items };
  } catch (error) {
    await cliente.query('ROLLBACK');
    throw error;
  } finally {
    cliente.release();
  }
}

// Últimas ventas con sus productos y pagos (json_agg arma la lista adentro de cada venta).
async function obtenerVentas(negocioId, limite) {
  const resultado = await pool.query(
    `SELECT v.id, to_char(v.fecha, 'YYYY-MM-DD"T"HH24:MI:SS') AS fecha, v.total::float AS total, v.pedido_id,
            COALESCE(
              (SELECT json_agg(json_build_object('nombre', p.nombre, 'cantidad', m.cantidad,
                                                 'precio', m.precio_unitario::float) ORDER BY m.id)
               FROM movimientos m JOIN productos p ON p.id = m.producto_id
               WHERE m.venta_id = v.id),
              (SELECT json_agg(json_build_object('nombre', p.nombre, 'cantidad', pi.cantidad,
                                                 'precio', pi.precio::float) ORDER BY pi.id)
               FROM pedido_items pi JOIN productos p ON p.id = pi.producto_id
               WHERE pi.pedido_id = v.pedido_id)) AS items,
            (SELECT json_agg(json_build_object('medio', vp.medio, 'monto', vp.monto::float) ORDER BY vp.id)
             FROM venta_pagos vp WHERE vp.venta_id = v.id) AS pagos
     FROM ventas v
     WHERE v.negocio_id = $1
     ORDER BY v.fecha DESC, v.id DESC
     LIMIT $2`,
    [negocioId, limite]
  );
  return resultado.rows;
}

async function registrarEntrada(productoId, cantidad) {
  await pool.query(
    `INSERT INTO movimientos (producto_id, tipo, cantidad, nota) VALUES ($1, 'entrada', $2, 'Entrada desde la página')`,
    [productoId, cantidad]
  );
}

async function crearProducto(negocioId, nombre, categoria, precioVenta, stockMinimo, precioCosto = null, margen = null,
  { imagenUrl = null, descripcion = null, enTienda = true, codigoBarras = null } = {}) {
  const resultado = await pool.query(
    `INSERT INTO productos (negocio_id, nombre, categoria, precio_venta, stock_minimo, precio_costo, margen,
                            imagen_url, descripcion, en_tienda, codigo_barras)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
    [negocioId, nombre, categoria, precioVenta, stockMinimo, precioCosto, margen, imagenUrl, descripcion, enTienda, codigoBarras]
  );
  return resultado.rows[0].id;
}

async function actualizarProducto(negocioId, productoId,
  { nombre, categoria, precioVenta, stockMinimo, precioCosto, margen, imagenUrl = null, descripcion = null, enTienda = true,
    codigoBarras = null }) {
  const resultado = await pool.query(
    `UPDATE productos SET nombre = $3, categoria = $4, precio_venta = $5, stock_minimo = $6,
            precio_costo = $7, margen = $8, imagen_url = $9, descripcion = $10, en_tienda = $11, codigo_barras = $12
     WHERE id = $1 AND negocio_id = $2`,
    [productoId, negocioId, nombre, categoria, precioVenta, stockMinimo, precioCosto, margen, imagenUrl, descripcion, enTienda,
      codigoBarras]
  );
  return resultado.rowCount === 1;
}

// ¿Otro producto del negocio ya usa este código? (excluirId: el que se está editando)
async function productoConCodigo(negocioId, codigo, excluirId = 0) {
  const resultado = await pool.query(
    'SELECT nombre FROM productos WHERE negocio_id = $1 AND codigo_barras = $2 AND id <> $3',
    [negocioId, codigo, excluirId]
  );
  return resultado.rows[0]?.nombre || null;
}

// ---------- Caja ----------

const CATEGORIAS_INICIALES = [
  'Mercadería', 'Alquiler', 'Servicios (luz, agua, internet)', 'Sueldos',
  'Contador', 'Impuestos', 'Insumos (bolsas, limpieza)', 'Otros',
];

// La primera vez que un negocio entra a la caja, se le cargan categorías de ejemplo.
async function obtenerCategoriasGasto(negocioId) {
  const consulta = 'SELECT id, nombre FROM categorias_gasto WHERE negocio_id = $1 ORDER BY nombre';
  let resultado = await pool.query(consulta, [negocioId]);
  if (resultado.rowCount === 0) {
    await pool.query(
      `INSERT INTO categorias_gasto (negocio_id, nombre)
       SELECT $1, unnest($2::text[]) ON CONFLICT DO NOTHING`,
      [negocioId, CATEGORIAS_INICIALES]
    );
    resultado = await pool.query(consulta, [negocioId]);
  }
  return resultado.rows;
}

// Si la categoría ya existe con ese nombre, devuelve la que estaba.
async function crearCategoriaGasto(negocioId, nombre) {
  const resultado = await pool.query(
    `INSERT INTO categorias_gasto (negocio_id, nombre) VALUES ($1, $2)
     ON CONFLICT (negocio_id, nombre) DO UPDATE SET nombre = EXCLUDED.nombre
     RETURNING id, nombre`,
    [negocioId, nombre]
  );
  return resultado.rows[0];
}

// Si el gasto es de hoy, se guarda con la hora actual; si es de otro día, al mediodía de ese día.
async function registrarGasto(negocioId, { categoriaId, descripcion, medio, monto, fecha }) {
  const categoria = await pool.query(
    'SELECT 1 FROM categorias_gasto WHERE id = $1 AND negocio_id = $2',
    [categoriaId, negocioId]
  );
  if (categoria.rowCount === 0) throw new ErrorVenta(404, 'Esa categoría no existe.');
  const resultado = await pool.query(
    `INSERT INTO gastos (negocio_id, categoria_id, descripcion, medio, monto, fecha)
     VALUES ($1, $2, $3, $4, $5,
             CASE WHEN $6::date IS NULL OR $6::date = CURRENT_DATE THEN NOW() ELSE $6::date + time '12:00' END)
     RETURNING id`,
    [negocioId, categoriaId, descripcion, medio, monto, fecha]
  );
  return resultado.rows[0].id;
}

async function obtenerGastos(negocioId, mes) {
  const resultado = await pool.query(
    `SELECT g.id, to_char(g.fecha, 'YYYY-MM-DD"T"HH24:MI:SS') AS fecha, COALESCE(c.nombre, 'Sin categoría') AS categoria,
            g.descripcion, g.medio, g.monto::float AS monto
     FROM gastos g
     LEFT JOIN categorias_gasto c ON c.id = g.categoria_id
     WHERE g.negocio_id = $1
       AND g.fecha >= to_date($2, 'YYYY-MM')
       AND g.fecha < to_date($2, 'YYYY-MM') + interval '1 month'
     ORDER BY g.fecha DESC, g.id DESC`,
    [negocioId, mes]
  );
  return resultado.rows;
}

async function borrarGasto(negocioId, gastoId) {
  const resultado = await pool.query(
    'DELETE FROM gastos WHERE id = $1 AND negocio_id = $2 RETURNING id',
    [gastoId, negocioId]
  );
  return resultado.rowCount === 1;
}

// Todo lo que necesita la caja de hoy: ventas y gastos por medio de pago, el cierre (si ya se hizo)
// y con cuánto efectivo se cerró la última vez (para sugerirlo como apertura).
async function obtenerCajaHoy(negocioId) {
  const resultado = await pool.query(
    `SELECT to_char(CURRENT_DATE, 'YYYY-MM-DD') AS fecha,
            COALESCE((SELECT efectivo_contado FROM cierres_caja
                      WHERE negocio_id = $1 AND fecha < CURRENT_DATE
                      ORDER BY fecha DESC LIMIT 1), 0)::float AS efectivo_inicial_sugerido,
            COALESCE((SELECT json_object_agg(medio, monto) FROM (
                        SELECT vp.medio, SUM(vp.monto)::float AS monto
                        FROM venta_pagos vp JOIN ventas v ON v.id = vp.venta_id
                        WHERE v.negocio_id = $1 AND v.fecha::date = CURRENT_DATE
                        GROUP BY vp.medio) x), '{}') AS ventas_por_medio,
            COALESCE((SELECT json_object_agg(medio, monto) FROM (
                        SELECT medio, SUM(monto)::float AS monto
                        FROM gastos WHERE negocio_id = $1 AND fecha::date = CURRENT_DATE
                        GROUP BY medio) x), '{}') AS gastos_por_medio,
            (SELECT row_to_json(c) FROM (
               SELECT efectivo_inicial::float, efectivo_esperado::float, efectivo_contado::float,
                      diferencia::float, nota, to_char(creado, 'HH24:MI') AS hora
               FROM cierres_caja WHERE negocio_id = $1 AND fecha = CURRENT_DATE) c) AS cierre`,
    [negocioId]
  );
  const caja = resultado.rows[0];
  const inicial = caja.cierre ? caja.cierre.efectivo_inicial : caja.efectivo_inicial_sugerido;
  caja.efectivo_inicial = inicial;
  caja.ingresos_efectivo = caja.ventas_por_medio.efectivo || 0;
  caja.egresos_efectivo = caja.gastos_por_medio.efectivo || 0;
  caja.efectivo_esperado = redondear(inicial + caja.ingresos_efectivo - caja.egresos_efectivo);
  return caja;
}

// El esperado se vuelve a calcular acá con los datos de la base: no se confía en lo que manda la página.
// Si ya se había cerrado hoy, el cierre nuevo reemplaza al anterior.
async function cerrarCaja(negocioId, efectivoInicial, efectivoContado, nota) {
  const caja = await obtenerCajaHoy(negocioId);
  const esperado = redondear(efectivoInicial + caja.ingresos_efectivo - caja.egresos_efectivo);
  const diferencia = redondear(efectivoContado - esperado);
  await pool.query(
    `INSERT INTO cierres_caja (negocio_id, fecha, efectivo_inicial, efectivo_esperado, efectivo_contado, diferencia, nota)
     VALUES ($1, CURRENT_DATE, $2, $3, $4, $5, $6)
     ON CONFLICT (negocio_id, fecha) DO UPDATE SET
       efectivo_inicial = EXCLUDED.efectivo_inicial, efectivo_esperado = EXCLUDED.efectivo_esperado,
       efectivo_contado = EXCLUDED.efectivo_contado, diferencia = EXCLUDED.diferencia,
       nota = EXCLUDED.nota, creado = NOW()`,
    [negocioId, efectivoInicial, esperado, efectivoContado, diferencia, nota]
  );
  return { esperado, diferencia };
}

// Balance de un mes (del 1 al último día): lo que entró, lo que salió y lo que quedó.
async function obtenerBalance(negocioId, mes) {
  const resultado = await pool.query(
    `WITH rango AS (
       SELECT to_date($2, 'YYYY-MM')::timestamp AS desde,
              (to_date($2, 'YYYY-MM') + interval '1 month')::timestamp AS hasta
     ),
     ventas_mes AS (
       SELECT v.* FROM ventas v, rango r
       WHERE v.negocio_id = $1 AND v.fecha >= r.desde AND v.fecha < r.hasta
     ),
     gastos_mes AS (
       SELECT g.*, COALESCE(c.nombre, 'Sin categoría') AS categoria
       FROM gastos g
       LEFT JOIN categorias_gasto c ON c.id = g.categoria_id
       CROSS JOIN rango r
       WHERE g.negocio_id = $1 AND g.fecha >= r.desde AND g.fecha < r.hasta
     ),
     items_mes AS (
       SELECT m.cantidad, m.precio_unitario, p.precio_costo
       FROM movimientos m JOIN productos p ON p.id = m.producto_id
       WHERE m.venta_id IN (SELECT id FROM ventas_mes)
     )
     SELECT
       (SELECT COALESCE(SUM(total), 0)::float FROM ventas_mes) AS ingresos,
       (SELECT COUNT(*)::int FROM ventas_mes) AS cantidad_ventas,
       (SELECT COALESCE(json_object_agg(medio, monto), '{}') FROM (
          SELECT vp.medio, SUM(vp.monto)::float AS monto
          FROM venta_pagos vp JOIN ventas_mes v ON v.id = vp.venta_id GROUP BY vp.medio) x) AS ingresos_por_medio,
       (SELECT COALESCE(SUM(monto), 0)::float FROM gastos_mes) AS gastos,
       (SELECT COALESCE(json_agg(x ORDER BY x.monto DESC), '[]') FROM (
          SELECT categoria, SUM(monto)::float AS monto FROM gastos_mes GROUP BY categoria) x) AS gastos_por_categoria,
       (SELECT COALESCE(SUM(cantidad * precio_unitario), 0)::float FROM items_mes WHERE precio_costo IS NOT NULL) AS ventas_con_costo,
       (SELECT COALESCE(SUM(cantidad * precio_costo), 0)::float FROM items_mes WHERE precio_costo IS NOT NULL) AS costo_vendido,
       (SELECT COUNT(*)::int FROM items_mes WHERE precio_costo IS NULL) AS items_sin_costo,
       (SELECT COALESCE(json_agg(x ORDER BY x.dia), '[]') FROM (
          SELECT to_char(d, 'YYYY-MM-DD') AS dia,
                 COALESCE((SELECT SUM(total) FROM ventas_mes v WHERE v.fecha::date = d::date), 0)::float AS ingresos,
                 COALESCE((SELECT SUM(monto) FROM gastos_mes g WHERE g.fecha::date = d::date), 0)::float AS gastos
          FROM rango r, generate_series(r.desde, r.hasta - interval '1 day', interval '1 day') AS d) x) AS por_dia`,
    [negocioId, mes]
  );
  return resultado.rows[0];
}

// ---------- Proveedores y compras ----------

const FRECUENCIAS = ['semanal', 'quincenal', 'mensual', 'sin_fijo'];

// Suma una semana, dos semanas o un mes a una fecha 'YYYY-MM-DD'.
function siguienteFecha(fecha, frecuencia) {
  const [anio, mes, dia] = fecha.split('-').map(Number);
  const d = new Date(Date.UTC(anio, mes - 1, dia));
  if (frecuencia === 'semanal') d.setUTCDate(d.getUTCDate() + 7);
  if (frecuencia === 'quincenal') d.setUTCDate(d.getUTCDate() + 14);
  if (frecuencia === 'mensual') d.setUTCMonth(d.getUTCMonth() + 1);
  return d.toISOString().slice(0, 10);
}

// Una compra está pagada si tiene su gasto de pago, o si el saldo a favor la cubrió entera.
const COMPRA_PAGADA = `(EXISTS (SELECT 1 FROM gastos g WHERE g.compra_id = c.id) OR c.descuento >= c.total)`;

// Saldo a favor con un proveedor: lo que se le reclamó "para descontar" menos lo que ya se descontó en pagos.
const SALDO_A_FAVOR = (proveedor) => `GREATEST(0,
  COALESCE((SELECT SUM(r.cantidad * r.costo) FROM reclamos r
            WHERE r.proveedor_id = ${proveedor} AND r.resolucion = 'descuento'), 0)
  - COALESCE((SELECT SUM(cd.descuento) FROM compras cd WHERE cd.proveedor_id = ${proveedor}), 0))`;

// Proveedores con cuánto se les debe (compras que todavía no tienen su pago registrado) y el saldo a favor.
async function obtenerProveedores(negocioId) {
  const resultado = await pool.query(
    `SELECT pr.id, pr.nombre, pr.telefono, pr.frecuencia,
            to_char(pr.proximo_pedido, 'YYYY-MM-DD') AS proximo_pedido,
            pr.monto_estimado::float AS monto_estimado, pr.dias_para_pagar,
            COALESCE((SELECT SUM(c.total - c.descuento) FROM compras c
                      WHERE c.proveedor_id = pr.id AND NOT ${COMPRA_PAGADA}), 0)::float AS deuda,
            ${SALDO_A_FAVOR('pr.id')}::float AS a_favor,
            (SELECT to_char(MAX(c.fecha), 'YYYY-MM-DD') FROM compras c WHERE c.proveedor_id = pr.id) AS ultima_compra
     FROM proveedores pr
     WHERE pr.negocio_id = $1
     ORDER BY pr.nombre`,
    [negocioId]
  );
  return resultado.rows;
}

// Crea un proveedor nuevo o, si viene un id, actualiza ese.
async function guardarProveedor(negocioId, id, datos) {
  const valores = [negocioId, datos.nombre, datos.telefono, datos.frecuencia,
    datos.proximoPedido, datos.montoEstimado, datos.diasParaPagar];
  try {
    const resultado = id
      ? await pool.query(
        `UPDATE proveedores SET nombre = $2, telefono = $3, frecuencia = $4, proximo_pedido = $5,
                monto_estimado = $6, dias_para_pagar = $7
         WHERE id = $8 AND negocio_id = $1 RETURNING id`,
        [...valores, id]
      )
      : await pool.query(
        `INSERT INTO proveedores (negocio_id, nombre, telefono, frecuencia, proximo_pedido, monto_estimado, dias_para_pagar)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        valores
      );
    if (resultado.rowCount === 0) throw new ErrorVenta(404, 'Ese proveedor no existe.');
    return resultado.rows[0].id;
  } catch (error) {
    if (error.code === '23505') throw new ErrorVenta(409, `Ya hay un proveedor llamado "${datos.nombre}".`);
    throw error;
  }
}

// "Esta vez no pido": corre el próximo pedido a la fecha siguiente.
async function saltarPedido(negocioId, proveedorId) {
  const resultado = await pool.query(
    `SELECT frecuencia, to_char(proximo_pedido, 'YYYY-MM-DD') AS proximo
     FROM proveedores WHERE id = $1 AND negocio_id = $2`,
    [proveedorId, negocioId]
  );
  const proveedor = resultado.rows[0];
  if (!proveedor) throw new ErrorVenta(404, 'Ese proveedor no existe.');
  if (!proveedor.proximo || proveedor.frecuencia === 'sin_fijo') {
    throw new ErrorVenta(400, 'Este proveedor no tiene un día fijo de pedido.');
  }
  const siguiente = siguienteFecha(proveedor.proximo, proveedor.frecuencia);
  await pool.query('UPDATE proveedores SET proximo_pedido = $1 WHERE id = $2', [siguiente, proveedorId]);
  return siguiente;
}

// Devuelve el id de la categoría "Mercadería" (si el negocio todavía no tiene categorías, le carga las de ejemplo).
async function categoriaMercaderia(cliente, negocioId) {
  return categoriaPorNombre(cliente, negocioId, 'Mercadería');
}

// Busca (o crea) una categoría de gasto por nombre. Si el negocio no tiene ninguna, primero le carga las de ejemplo.
async function categoriaPorNombre(cliente, negocioId, nombre) {
  await cliente.query(
    `INSERT INTO categorias_gasto (negocio_id, nombre)
     SELECT $1, unnest($2::text[])
     WHERE NOT EXISTS (SELECT 1 FROM categorias_gasto WHERE negocio_id = $1)
     ON CONFLICT DO NOTHING`,
    [negocioId, CATEGORIAS_INICIALES]
  );
  const resultado = await cliente.query(
    `INSERT INTO categorias_gasto (negocio_id, nombre) VALUES ($1, $2)
     ON CONFLICT (negocio_id, nombre) DO UPDATE SET nombre = EXCLUDED.nombre RETURNING id`,
    [negocioId, nombre]
  );
  return resultado.rows[0].id;
}

// Paga una compra: primero usa el saldo a favor con ese proveedor (si hay) y el resto se registra como gasto.
// Devuelve cuánto se pagó de verdad y cuánto se cubrió con saldo a favor.
async function registrarPagoCompra(cliente, negocioId, compraId, medio) {
  const datos = await cliente.query(
    `SELECT c.id, c.total::float AS total, c.descuento::float AS descuento, pr.nombre AS proveedor,
            ${SALDO_A_FAVOR('c.proveedor_id')}::float AS a_favor
     FROM compras c JOIN proveedores pr ON pr.id = c.proveedor_id
     WHERE c.id = $1`,
    [compraId]
  );
  const compra = datos.rows[0];
  const usado = redondear(Math.min(compra.a_favor, compra.total - compra.descuento));
  if (usado > 0) {
    await cliente.query('UPDATE compras SET descuento = descuento + $1 WHERE id = $2', [usado, compraId]);
  }
  const pagado = redondear(compra.total - compra.descuento - usado);
  if (pagado > 0) {
    const categoriaId = await categoriaMercaderia(cliente, negocioId);
    const descripcion = `Pago compra #${compra.id} · ${compra.proveedor}${usado > 0 ? ' (con saldo a favor)' : ''}`;
    await cliente.query(
      `INSERT INTO gastos (negocio_id, categoria_id, descripcion, medio, monto, compra_id)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [negocioId, categoriaId, descripcion.slice(0, 120), medio, pagado, compra.id]
    );
  }
  return { pagado, usado, proveedor: compra.proveedor, total: compra.total };
}

// Redondea un precio de venta siempre para arriba: de $1.000 para arriba, a los $100; abajo, a los $10.
// (Se resta un centavo antes para que un precio que ya es redondo, como 6.800, no suba a 6.900.)
function redondearPrecio(precio) {
  const paso = precio >= 1000 ? 100 : 10;
  return Math.ceil((precio - 0.01) / paso) * paso;
}

// Llega mercadería de un proveedor: suma al stock, actualiza el precio de costo,
// queda la compra para pagar (o se paga en el momento) y se corre la fecha del próximo pedido.
async function registrarCompra(negocioId, { proveedorId, items, pagarAhora, medio, nota }) {
  const cliente = await pool.connect();
  try {
    await cliente.query('BEGIN');
    const resultadoProveedor = await cliente.query(
      `SELECT id, nombre, frecuencia, dias_para_pagar,
              to_char(proximo_pedido, 'YYYY-MM-DD') AS proximo,
              to_char(CURRENT_DATE + 3, 'YYYY-MM-DD') AS limite
       FROM proveedores WHERE id = $1 AND negocio_id = $2 FOR UPDATE`,
      [proveedorId, negocioId]
    );
    const proveedor = resultadoProveedor.rows[0];
    if (!proveedor) throw new ErrorVenta(404, 'Ese proveedor no existe.');

    const ids = items.map((item) => item.productoId);
    const productos = await cliente.query(
      'SELECT id FROM productos WHERE negocio_id = $1 AND id = ANY($2::int[])',
      [negocioId, ids]
    );
    if (productos.rowCount !== new Set(ids).size) throw new ErrorVenta(404, 'Alguno de los productos ya no existe.');

    const total = redondear(items.reduce((suma, item) => suma + item.cantidad * item.costo, 0));
    if (!(total > 0)) throw new ErrorVenta(400, 'El total de la compra tiene que ser mayor a $0.');

    const compra = await cliente.query(
      `INSERT INTO compras (negocio_id, proveedor_id, total, vence, nota)
       VALUES ($1, $2, $3, CURRENT_DATE + $4::int, $5)
       RETURNING id, to_char(vence, 'YYYY-MM-DD') AS vence`,
      [negocioId, proveedorId, total, proveedor.dias_para_pagar, nota]
    );
    const { id: compraId, vence } = compra.rows[0];
    const preciosNuevos = [];

    for (const item of items) {
      await cliente.query(
        `INSERT INTO movimientos (producto_id, tipo, cantidad, nota, compra_id, precio_unitario)
         VALUES ($1, 'entrada', $2, $3, $4, $5)`,
        [item.productoId, item.cantidad, `Compra #${compraId} · ${proveedor.nombre}`, compraId, item.costo]
      );
      // El último precio al que se compró pasa a ser el precio de costo (sirve para el margen del balance).
      // Si el producto tiene margen guardado, el precio de venta se recalcula con el costo nuevo.
      const producto = await cliente.query(
        `SELECT nombre, precio_venta::float AS precio, margen::float AS margen FROM productos WHERE id = $1`,
        [item.productoId]
      );
      const { nombre, precio, margen } = producto.rows[0];
      const precioNuevo = margen === null ? precio : redondearPrecio(item.costo * (1 + margen / 100));
      await cliente.query(
        'UPDATE productos SET precio_costo = $1, precio_venta = $2 WHERE id = $3',
        [item.costo, precioNuevo, item.productoId]
      );
      if (precioNuevo !== precio) preciosNuevos.push({ nombre, antes: precio, ahora: precioNuevo });
    }

    const pago = pagarAhora ? await registrarPagoCompra(cliente, negocioId, compraId, medio) : null;

    // Si esta compra es la del pedido programado (o llegó hasta 3 días antes), se corre al siguiente.
    let proximoPedido = proveedor.proximo;
    if (proximoPedido && proveedor.frecuencia !== 'sin_fijo' && proximoPedido <= proveedor.limite) {
      while (proximoPedido <= proveedor.limite) proximoPedido = siguienteFecha(proximoPedido, proveedor.frecuencia);
      await cliente.query('UPDATE proveedores SET proximo_pedido = $1 WHERE id = $2', [proximoPedido, proveedorId]);
    }

    await cliente.query('COMMIT');
    return { id: compraId, total, vence, pagada: Boolean(pagarAhora), pago, proximoPedido, preciosNuevos };
  } catch (error) {
    await cliente.query('ROLLBACK');
    throw error;
  } finally {
    cliente.release();
  }
}

async function pagarCompra(negocioId, compraId, medio) {
  const cliente = await pool.connect();
  try {
    await cliente.query('BEGIN');
    const resultado = await cliente.query(
      `SELECT c.id, ${COMPRA_PAGADA} AS pagada, c.proveedor_id
       FROM compras c WHERE c.id = $1 AND c.negocio_id = $2`,
      [compraId, negocioId]
    );
    const compra = resultado.rows[0];
    if (!compra) throw new ErrorVenta(404, 'Esa compra no existe.');
    // Se bloquea el proveedor para que dos pagos al mismo tiempo no usen el mismo saldo a favor.
    await cliente.query('SELECT id FROM proveedores WHERE id = $1 FOR UPDATE', [compra.proveedor_id]);
    if (compra.pagada) throw new ErrorVenta(409, 'Esa compra ya está pagada.');
    const pago = await registrarPagoCompra(cliente, negocioId, compraId, medio);
    await cliente.query('COMMIT');
    return pago;
  } catch (error) {
    await cliente.query('ROLLBACK');
    throw error;
  } finally {
    cliente.release();
  }
}

// Lo último que costó cada producto con cada proveedor (para comparar cuando vuelve a llegar).
async function obtenerUltimosCostos(negocioId) {
  const resultado = await pool.query(
    `SELECT DISTINCT ON (c.proveedor_id, m.producto_id)
            c.proveedor_id, m.producto_id, m.precio_unitario::float AS costo,
            to_char(c.fecha, 'YYYY-MM-DD') AS fecha
     FROM movimientos m JOIN compras c ON c.id = m.compra_id
     WHERE c.negocio_id = $1 AND m.tipo = 'entrada'
     ORDER BY c.proveedor_id, m.producto_id, c.fecha DESC, m.id DESC`,
    [negocioId]
  );
  return resultado.rows;
}

// Compras que todavía no se pagaron, de la que vence antes a la que vence después.
async function obtenerComprasPendientes(negocioId) {
  const resultado = await pool.query(
    `SELECT c.id, c.proveedor_id, pr.nombre AS proveedor, to_char(c.fecha, 'YYYY-MM-DD') AS fecha,
            c.total::float AS total, c.descuento::float AS descuento,
            ${SALDO_A_FAVOR('c.proveedor_id')}::float AS a_favor,
            to_char(c.vence, 'YYYY-MM-DD') AS vence,
            (c.vence - CURRENT_DATE) AS dias_para_vencer,
            (SELECT json_agg(json_build_object('nombre', p.nombre, 'cantidad', m.cantidad,
                                               'costo', m.precio_unitario::float) ORDER BY m.id)
             FROM movimientos m JOIN productos p ON p.id = m.producto_id
             WHERE m.compra_id = c.id AND m.tipo = 'entrada') AS items
     FROM compras c JOIN proveedores pr ON pr.id = c.proveedor_id
     WHERE c.negocio_id = $1 AND NOT ${COMPRA_PAGADA}
     ORDER BY c.vence, c.id`,
    [negocioId]
  );
  return resultado.rows;
}

// ¿Alcanza la plata? Lo que hay que pagar en los próximos 7 días (compras ya recibidas
// y pedidos programados, con su monto estimado) contra lo que se vende en promedio por semana.
async function obtenerCompromisos(negocioId) {
  const resultado = await pool.query(
    `WITH por_proveedor AS (
       SELECT pr.id, ${SALDO_A_FAVOR('pr.id')} AS a_favor,
              COALESCE((SELECT SUM(c.total - c.descuento) FROM compras c
                        WHERE c.proveedor_id = pr.id AND NOT ${COMPRA_PAGADA}), 0) AS deuda,
              COALESCE((SELECT SUM(c.total - c.descuento) FROM compras c
                        WHERE c.proveedor_id = pr.id AND NOT ${COMPRA_PAGADA}
                          AND c.vence <= CURRENT_DATE + 7), 0) AS deuda_7_dias
       FROM proveedores pr WHERE pr.negocio_id = $1
     )
     SELECT
       COALESCE((SELECT SUM(GREATEST(0, deuda_7_dias - a_favor)) FROM por_proveedor), 0)::float AS compras_7_dias,
       COALESCE((SELECT SUM(monto_estimado) FROM proveedores
                 WHERE negocio_id = $1 AND proximo_pedido IS NOT NULL
                   AND proximo_pedido + dias_para_pagar <= CURRENT_DATE + 7), 0)::float AS estimados_7_dias,
       COALESCE((SELECT SUM(GREATEST(0, deuda - a_favor)) FROM por_proveedor), 0)::float AS deuda_total,
       COALESCE((SELECT SUM(total) FROM ventas
                 WHERE negocio_id = $1 AND fecha >= CURRENT_DATE - 27), 0)::float / 4 AS promedio_semanal`,
    [negocioId]
  );
  const datos = resultado.rows[0];
  datos.a_pagar_7_dias = redondear(datos.compras_7_dias + datos.estimados_7_dias);
  datos.promedio_semanal = Math.round(datos.promedio_semanal);
  datos.alcanza = datos.a_pagar_7_dias <= datos.promedio_semanal;
  return datos;
}

// ---------- Reclamos a proveedores ----------

const MOTIVOS_RECLAMO = ['roto', 'vencido', 'falto', 'equivocado', 'otro'];
const NOMBRES_MOTIVO = { roto: 'llegó roto', vencido: 'vencido', falto: 'faltó', equivocado: 'equivocado', otro: 'otro motivo' };

// Compras de los últimos 60 días con lo que llegó de cada producto y cuánto ya se reclamó.
async function obtenerComprasRecientes(negocioId) {
  const resultado = await pool.query(
    `SELECT c.id, c.proveedor_id, to_char(c.fecha, 'YYYY-MM-DD') AS fecha, c.total::float AS total,
            ${COMPRA_PAGADA} AS pagada,
            (SELECT json_agg(x ORDER BY x.nombre) FROM (
               SELECT m.producto_id, p.nombre, SUM(m.cantidad)::int AS cantidad,
                      (SUM(m.cantidad * m.precio_unitario) / SUM(m.cantidad))::float AS costo,
                      COALESCE((SELECT SUM(r.cantidad) FROM reclamos r
                                WHERE r.compra_id = c.id AND r.producto_id = m.producto_id), 0)::int AS reclamado
               FROM movimientos m JOIN productos p ON p.id = m.producto_id
               WHERE m.compra_id = c.id AND m.tipo = 'entrada'
               GROUP BY m.producto_id, p.nombre) x) AS items
     FROM compras c
     WHERE c.negocio_id = $1 AND c.fecha >= CURRENT_DATE - 60
     ORDER BY c.fecha DESC, c.id DESC`,
    [negocioId]
  );
  return resultado.rows;
}

async function obtenerReclamos(negocioId) {
  const resultado = await pool.query(
    `SELECT r.id, r.compra_id, pr.nombre AS proveedor, p.nombre AS producto, r.cantidad, r.motivo, r.resolucion,
            (r.cantidad * r.costo)::float AS monto, to_char(r.fecha, 'YYYY-MM-DD') AS fecha,
            to_char(r.repuesto_el, 'YYYY-MM-DD') AS repuesto_el, r.nota
     FROM reclamos r
     JOIN proveedores pr ON pr.id = r.proveedor_id
     JOIN productos p ON p.id = r.producto_id
     WHERE r.negocio_id = $1
     ORDER BY (r.resolucion = 'reposicion' AND r.repuesto_el IS NULL) DESC, r.fecha DESC, r.id DESC
     LIMIT 30`,
    [negocioId]
  );
  return resultado.rows;
}

// Mercadería que llegó mal: sale del stock ahora y queda el reclamo (para descontar o para que la repongan).
async function registrarReclamo(negocioId, { compraId, productoId, cantidad, motivo, resolucion, nota }) {
  const cliente = await pool.connect();
  try {
    await cliente.query('BEGIN');
    const resultadoCompra = await cliente.query(
      `SELECT c.id, c.proveedor_id, pr.nombre AS proveedor
       FROM compras c JOIN proveedores pr ON pr.id = c.proveedor_id
       WHERE c.id = $1 AND c.negocio_id = $2 FOR UPDATE OF c`,
      [compraId, negocioId]
    );
    const compra = resultadoCompra.rows[0];
    if (!compra) throw new ErrorVenta(404, 'Esa compra no existe.');

    const producto = await cliente.query(
      'SELECT nombre FROM productos WHERE id = $1 AND negocio_id = $2 FOR UPDATE',
      [productoId, negocioId]
    );
    if (producto.rowCount === 0) throw new ErrorVenta(404, 'Ese producto no existe.');
    const nombreProducto = producto.rows[0].nombre;

    const llegada = await cliente.query(
      `SELECT COALESCE(SUM(cantidad), 0)::int AS cantidad,
              COALESCE(SUM(cantidad * precio_unitario) / NULLIF(SUM(cantidad), 0), 0)::float AS costo,
              (SELECT COALESCE(SUM(cantidad), 0) FROM reclamos WHERE compra_id = $1 AND producto_id = $2)::int AS reclamado
       FROM movimientos WHERE compra_id = $1 AND producto_id = $2 AND tipo = 'entrada'`,
      [compraId, productoId]
    );
    const { cantidad: llego, costo, reclamado } = llegada.rows[0];
    if (llego === 0) throw new ErrorVenta(400, `En la compra #${compraId} no vino ${nombreProducto}.`);
    if (cantidad > llego - reclamado) {
      throw new ErrorVenta(409, `De ${nombreProducto} llegaron ${llego} en esa compra y ya reclamaste ${reclamado}: podés reclamar hasta ${llego - reclamado}.`);
    }

    const stock = await cliente.query(
      `SELECT COALESCE(SUM(CASE WHEN tipo = 'venta' THEN -cantidad ELSE cantidad END), 0)::int AS stock
       FROM movimientos WHERE producto_id = $1`,
      [productoId]
    );
    if (cantidad > stock.rows[0].stock) {
      throw new ErrorVenta(409, `Solo hay ${stock.rows[0].stock} de ${nombreProducto} en stock: no se pueden sacar ${cantidad}.`);
    }

    const reclamo = await cliente.query(
      `INSERT INTO reclamos (negocio_id, proveedor_id, compra_id, producto_id, cantidad, costo, motivo, resolucion, nota)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
      [negocioId, compra.proveedor_id, compraId, productoId, cantidad, redondear(costo), motivo, resolucion, nota]
    );
    const reclamoId = reclamo.rows[0].id;
    await cliente.query(
      `INSERT INTO movimientos (producto_id, tipo, cantidad, nota, reclamo_id)
       VALUES ($1, 'ajuste', $2, $3, $4)`,
      [productoId, -cantidad, `Reclamo #${reclamoId} a ${compra.proveedor}: ${NOMBRES_MOTIVO[motivo]}`, reclamoId]
    );

    await cliente.query('COMMIT');
    return { id: reclamoId, monto: redondear(cantidad * costo), producto: nombreProducto, proveedor: compra.proveedor };
  } catch (error) {
    await cliente.query('ROLLBACK');
    throw error;
  } finally {
    cliente.release();
  }
}

// El proveedor trajo lo que se reclamó: vuelve al stock, sin costo.
async function recibirReposicion(negocioId, reclamoId) {
  const cliente = await pool.connect();
  try {
    await cliente.query('BEGIN');
    const resultado = await cliente.query(
      `SELECT r.id, r.producto_id, r.cantidad, r.resolucion, r.repuesto_el, pr.nombre AS proveedor, p.nombre AS producto
       FROM reclamos r
       JOIN proveedores pr ON pr.id = r.proveedor_id
       JOIN productos p ON p.id = r.producto_id
       WHERE r.id = $1 AND r.negocio_id = $2 FOR UPDATE OF r`,
      [reclamoId, negocioId]
    );
    const reclamo = resultado.rows[0];
    if (!reclamo) throw new ErrorVenta(404, 'Ese reclamo no existe.');
    if (reclamo.resolucion !== 'reposicion') throw new ErrorVenta(400, 'Ese reclamo se resolvió con un descuento, no con una reposición.');
    if (reclamo.repuesto_el) throw new ErrorVenta(409, 'Esa reposición ya se registró.');
    await cliente.query(
      `INSERT INTO movimientos (producto_id, tipo, cantidad, nota, reclamo_id)
       VALUES ($1, 'entrada', $2, $3, $4)`,
      [reclamo.producto_id, reclamo.cantidad, `Reposición del reclamo #${reclamo.id} · ${reclamo.proveedor}`, reclamo.id]
    );
    await cliente.query('UPDATE reclamos SET repuesto_el = NOW() WHERE id = $1', [reclamo.id]);
    await cliente.query('COMMIT');
    return reclamo;
  } catch (error) {
    await cliente.query('ROLLBACK');
    throw error;
  } finally {
    cliente.release();
  }
}

// ---------- Pedidos de clientes y envíos ----------

const FORMAS_ENTREGA = ['retiro', 'envio', 'correo'];

// El orden de los estados según cómo se entrega (el que retira no pasa por "en camino").
function pasosDe(entrega) {
  return entrega === 'retiro'
    ? ['nuevo', 'preparando', 'listo', 'entregado']
    : ['nuevo', 'preparando', 'listo', 'en_camino', 'entregado'];
}

async function obtenerClientes(negocioId) {
  const resultado = await pool.query(
    `SELECT c.id, c.nombre, c.telefono, c.direccion, c.localidad,
            (SELECT COUNT(*) FROM pedidos pe WHERE pe.cliente_id = c.id)::int AS pedidos
     FROM clientes c WHERE c.negocio_id = $1 ORDER BY c.nombre`,
    [negocioId]
  );
  return resultado.rows;
}

// Todos los pedidos en curso y los últimos 200 entregados o cancelados (para el historial).
async function obtenerPedidos(negocioId) {
  const resultado = await pool.query(
    `SELECT pe.id, pe.estado, pe.entrega, to_char(pe.creado, 'YYYY-MM-DD"T"HH24:MI:SS') AS creado,
            to_char(pe.fecha_entrega, 'YYYY-MM-DD') AS fecha_entrega, pe.horario,
            pe.direccion, pe.localidad, pe.costo_envio::float AS costo_envio,
            pe.correo, pe.seguimiento, pe.dias_estimados, pe.total::float AS total, pe.nota, pe.origen,
            to_char(pe.entregado_el, 'YYYY-MM-DD') AS entregado_el,
            to_char(pe.cancelado_el, 'YYYY-MM-DD') AS cancelado_el,
            c.id AS cliente_id, c.nombre AS cliente, c.telefono,
            (SELECT json_agg(json_build_object('producto_id', pi.producto_id, 'nombre', p.nombre,
                                               'cantidad', pi.cantidad, 'precio', pi.precio::float) ORDER BY pi.id)
             FROM pedido_items pi JOIN productos p ON p.id = pi.producto_id
             WHERE pi.pedido_id = pe.id) AS items,
            (SELECT json_build_object('fecha', to_char(v.fecha, 'YYYY-MM-DD'),
                                      'medio', (SELECT vp.medio FROM venta_pagos vp WHERE vp.venta_id = v.id LIMIT 1))
             FROM ventas v WHERE v.pedido_id = pe.id) AS pago
     FROM pedidos pe JOIN clientes c ON c.id = pe.cliente_id
     WHERE pe.negocio_id = $1
       AND (pe.estado = ANY($2::text[])
            OR pe.id IN (SELECT id FROM pedidos
                         WHERE negocio_id = $1 AND estado IN ('entregado', 'cancelado')
                         ORDER BY COALESCE(entregado_el, cancelado_el) DESC LIMIT 200))
     ORDER BY pe.fecha_entrega NULLS LAST, pe.id`,
    [negocioId, ESTADOS_ACTIVOS]
  );
  return resultado.rows;
}

// Cobrar un pedido = registrar una venta vinculada al pedido (así entra en Caja y Balance el día que se cobra).
async function registrarCobroPedido(cliente, negocioId, pedidoId, total, medio) {
  const venta = await cliente.query(
    'INSERT INTO ventas (negocio_id, total, pedido_id) VALUES ($1, $2, $3) RETURNING id',
    [negocioId, total, pedidoId]
  );
  await cliente.query(
    'INSERT INTO venta_pagos (venta_id, medio, monto) VALUES ($1, $2, $3)',
    [venta.rows[0].id, medio, total]
  );
  return venta.rows[0].id;
}

async function crearPedido(negocioId, datos) {
  const cliente = await pool.connect();
  try {
    await cliente.query('BEGIN');

    // El cliente: si ya existe se actualizan sus datos de contacto; si no, se crea.
    let clienteId = datos.clienteId;
    if (clienteId) {
      const existente = await cliente.query(
        `UPDATE clientes SET telefono = COALESCE($3, telefono), direccion = COALESCE($4, direccion),
                localidad = COALESCE($5, localidad)
         WHERE id = $1 AND negocio_id = $2 RETURNING id`,
        [clienteId, negocioId, datos.cliente.telefono, datos.direccion, datos.localidad]
      );
      if (existente.rowCount === 0) throw new ErrorVenta(404, 'Ese cliente no existe.');
    } else {
      // Si ya hay un cliente con ese teléfono (por ejemplo, alguien que vuelve a comprar en la tienda), se usa ese.
      const digitos = String(datos.cliente.telefono || '').replace(/\D/g, '');
      const mismoTelefono = digitos.length >= 6
        ? await cliente.query(
          `SELECT id FROM clientes WHERE negocio_id = $1 AND regexp_replace(telefono, '\\D', '', 'g') = $2
           ORDER BY id LIMIT 1`,
          [negocioId, digitos]
        )
        : { rows: [] };
      if (mismoTelefono.rows[0]) {
        clienteId = mismoTelefono.rows[0].id;
        await cliente.query(
          `UPDATE clientes SET direccion = COALESCE($2, direccion), localidad = COALESCE($3, localidad) WHERE id = $1`,
          [clienteId, datos.direccion, datos.localidad]
        );
      } else {
        const nuevo = await cliente.query(
          `INSERT INTO clientes (negocio_id, nombre, telefono, direccion, localidad)
           VALUES ($1, $2, $3, $4, $5) RETURNING id`,
          [negocioId, datos.cliente.nombre, datos.cliente.telefono, datos.direccion, datos.localidad]
        );
        clienteId = nuevo.rows[0].id;
      }
    }

    // Productos bloqueados mientras se arma el pedido, para que nadie venda lo mismo al mismo tiempo.
    const ids = datos.items.map((item) => item.productoId);
    const productos = await cliente.query(
      `SELECT id, nombre, precio_venta::float AS precio
       FROM productos WHERE negocio_id = $1 AND id = ANY($2::int[]) FOR UPDATE`,
      [negocioId, ids]
    );
    if (productos.rowCount !== ids.length) throw new ErrorVenta(404, 'Alguno de los productos ya no existe.');
    const porId = new Map(productos.rows.map((p) => [p.id, p]));
    const stocks = await cliente.query(
      `SELECT producto_id, COALESCE(SUM(CASE WHEN tipo = 'venta' THEN -cantidad ELSE cantidad END), 0)::int AS stock
       FROM movimientos WHERE producto_id = ANY($1::int[]) GROUP BY producto_id`,
      [ids]
    );
    const stockPorId = new Map(stocks.rows.map((r) => [r.producto_id, r.stock]));
    const reservas = await reservasDe(cliente, ids);

    let total = datos.costoEnvio;
    for (const item of datos.items) {
      const producto = porId.get(item.productoId);
      const disponible = (stockPorId.get(item.productoId) || 0) - (reservas.get(item.productoId) || 0);
      if (item.cantidad > disponible) {
        throw new ErrorVenta(409, `No hay stock suficiente de ${producto.nombre}: hay ${Math.max(disponible, 0)} disponibles.`);
      }
      item.precio = producto.precio;
      total += item.cantidad * producto.precio;
    }
    total = redondear(total);

    const pedido = await cliente.query(
      `INSERT INTO pedidos (negocio_id, cliente_id, entrega, fecha_entrega, horario, direccion, localidad,
                            costo_envio, correo, dias_estimados, total, nota, origen)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
      [negocioId, clienteId, datos.entrega, datos.fechaEntrega, datos.horario, datos.direccion, datos.localidad,
        datos.costoEnvio, datos.correo, datos.diasEstimados, total, datos.nota, datos.origen || 'local']
    );
    const pedidoId = pedido.rows[0].id;
    for (const item of datos.items) {
      await cliente.query(
        'INSERT INTO pedido_items (pedido_id, producto_id, cantidad, precio) VALUES ($1, $2, $3, $4)',
        [pedidoId, item.productoId, item.cantidad, item.precio]
      );
    }
    if (datos.pagado) await registrarCobroPedido(cliente, negocioId, pedidoId, total, datos.medio);

    await cliente.query('COMMIT');
    return { id: pedidoId, total };
  } catch (error) {
    await cliente.query('ROLLBACK');
    throw error;
  } finally {
    cliente.release();
  }
}

// Trae un pedido bloqueado (para cambiarlo sin que otro lo cambie al mismo tiempo) y si ya está cobrado.
async function pedidoParaCambiar(cliente, negocioId, pedidoId) {
  const resultado = await cliente.query(
    `SELECT pe.id, pe.estado, pe.entrega, pe.total::float AS total, pe.seguimiento, c.nombre AS cliente,
            EXISTS (SELECT 1 FROM ventas v WHERE v.pedido_id = pe.id) AS pagado,
            (SELECT v.id FROM ventas v WHERE v.pedido_id = pe.id) AS venta_id
     FROM pedidos pe JOIN clientes c ON c.id = pe.cliente_id
     WHERE pe.id = $1 AND pe.negocio_id = $2 FOR UPDATE OF pe`,
    [pedidoId, negocioId]
  );
  const pedido = resultado.rows[0];
  if (!pedido) throw new ErrorVenta(404, 'Ese pedido no existe.');
  if (!ESTADOS_ACTIVOS.includes(pedido.estado)) {
    throw new ErrorVenta(409, `El pedido #${pedido.id} ya está ${pedido.estado === 'entregado' ? 'entregado' : 'cancelado'}.`);
  }
  return pedido;
}

// Avanza un paso (nuevo → preparando → listo → en camino). La entrega se hace con entregarPedido.
async function avanzarPedido(negocioId, pedidoId) {
  const cliente = await pool.connect();
  try {
    await cliente.query('BEGIN');
    const pedido = await pedidoParaCambiar(cliente, negocioId, pedidoId);
    const pasos = pasosDe(pedido.entrega);
    const siguiente = pasos[pasos.indexOf(pedido.estado) + 1];
    if (siguiente === 'entregado') throw new ErrorVenta(400, 'Para terminarlo, usá "Entregar".');
    if (siguiente === 'en_camino' && pedido.entrega === 'correo' && !pedido.pagado) {
      throw new ErrorVenta(400, 'Los envíos por correo se cobran antes de despacharlos: registrá el cobro primero.');
    }
    if (siguiente === 'en_camino' && pedido.entrega === 'correo' && !pedido.seguimiento) {
      throw new ErrorVenta(400, 'Antes de despacharlo, cargá el código de seguimiento del correo.');
    }
    await cliente.query('UPDATE pedidos SET estado = $1 WHERE id = $2', [siguiente, pedidoId]);
    await cliente.query('COMMIT');
    return siguiente;
  } catch (error) {
    await cliente.query('ROLLBACK');
    throw error;
  } finally {
    cliente.release();
  }
}

async function cobrarPedido(negocioId, pedidoId, medio) {
  const cliente = await pool.connect();
  try {
    await cliente.query('BEGIN');
    const pedido = await pedidoParaCambiar(cliente, negocioId, pedidoId);
    if (pedido.pagado) throw new ErrorVenta(409, `El pedido #${pedidoId} ya está cobrado.`);
    await registrarCobroPedido(cliente, negocioId, pedidoId, pedido.total, medio);
    await cliente.query('COMMIT');
    return pedido;
  } catch (error) {
    await cliente.query('ROLLBACK');
    throw error;
  } finally {
    cliente.release();
  }
}

// Entregado: si no estaba cobrado se cobra ahora, y los productos salen del stock (como una venta).
async function entregarPedido(negocioId, pedidoId, medio) {
  const cliente = await pool.connect();
  try {
    await cliente.query('BEGIN');
    const pedido = await pedidoParaCambiar(cliente, negocioId, pedidoId);
    let ventaId = pedido.venta_id;
    if (!pedido.pagado) {
      if (!medio) throw new ErrorVenta(400, 'El pedido no está cobrado: elegí con qué paga el cliente.');
      ventaId = await registrarCobroPedido(cliente, negocioId, pedidoId, pedido.total, medio);
    }

    const items = await cliente.query(
      `SELECT pi.producto_id, pi.cantidad, pi.precio, p.nombre,
              (SELECT COALESCE(SUM(CASE WHEN m.tipo = 'venta' THEN -m.cantidad ELSE m.cantidad END), 0)
               FROM movimientos m WHERE m.producto_id = pi.producto_id)::int AS stock
       FROM pedido_items pi JOIN productos p ON p.id = pi.producto_id
       WHERE pi.pedido_id = $1`,
      [pedidoId]
    );
    for (const item of items.rows) {
      if (item.cantidad > item.stock) {
        throw new ErrorVenta(409, `No alcanza el stock de ${item.nombre}: hay ${item.stock} y el pedido lleva ${item.cantidad}.`);
      }
      await cliente.query(
        `INSERT INTO movimientos (producto_id, tipo, cantidad, nota, venta_id, pedido_id, precio_unitario)
         VALUES ($1, 'venta', $2, $3, $4, $5, $6)`,
        [item.producto_id, item.cantidad, `Pedido #${pedidoId} · ${pedido.cliente}`, ventaId, pedidoId, item.precio]
      );
    }
    await cliente.query(
      "UPDATE pedidos SET estado = 'entregado', entregado_el = NOW() WHERE id = $1",
      [pedidoId]
    );
    await cliente.query('COMMIT');
    return { ...pedido, cobradoAhora: !pedido.pagado };
  } catch (error) {
    await cliente.query('ROLLBACK');
    throw error;
  } finally {
    cliente.release();
  }
}

// Cancelar libera la reserva. Si ya estaba cobrado, la devolución al cliente se registra como gasto.
async function cancelarPedido(negocioId, pedidoId, medioDevolucion) {
  const cliente = await pool.connect();
  try {
    await cliente.query('BEGIN');
    const pedido = await pedidoParaCambiar(cliente, negocioId, pedidoId);
    if (pedido.pagado) {
      if (!medioDevolucion) throw new ErrorVenta(400, 'El pedido estaba cobrado: elegí cómo le devolviste la plata.');
      const categoriaId = await categoriaPorNombre(cliente, negocioId, 'Devoluciones a clientes');
      await cliente.query(
        `INSERT INTO gastos (negocio_id, categoria_id, descripcion, medio, monto)
         VALUES ($1, $2, $3, $4, $5)`,
        [negocioId, categoriaId, `Devolución pedido #${pedidoId} · ${pedido.cliente}`.slice(0, 120), medioDevolucion, pedido.total]
      );
    }
    await cliente.query(
      "UPDATE pedidos SET estado = 'cancelado', cancelado_el = NOW() WHERE id = $1",
      [pedidoId]
    );
    await cliente.query('COMMIT');
    return pedido;
  } catch (error) {
    await cliente.query('ROLLBACK');
    throw error;
  } finally {
    cliente.release();
  }
}

// Datos del correo (empresa, código de seguimiento y cuánto tarda).
async function guardarEnvioPedido(negocioId, pedidoId, { correo, seguimiento, diasEstimados }) {
  const resultado = await pool.query(
    `UPDATE pedidos SET correo = $3, seguimiento = $4, dias_estimados = $5
     WHERE id = $1 AND negocio_id = $2 AND estado = ANY($6::text[])`,
    [pedidoId, negocioId, correo, seguimiento, diasEstimados, ESTADOS_ACTIVOS]
  );
  if (resultado.rowCount === 0) throw new ErrorVenta(404, 'Ese pedido no existe o ya se cerró.');
}

// ---------- Tienda online ----------

const CAMPOS_TIENDA = ['slug', 'activa', 'nombre', 'titulo', 'bajada', 'logo_url', 'portada_url', 'color_principal',
  'color_fondo', 'color_texto', 'estilo', 'whatsapp', 'instagram', 'direccion', 'horarios', 'retiro', 'envio',
  'correo', 'costo_envio', 'zona_envio', 'texto_pago'];

// "Vinoteca de Prueba" → "vinoteca-de-prueba"
function slugDe(texto) {
  return String(texto).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 34) || 'tienda';
}

// La configuración de la tienda del negocio. La primera vez se crea con valores de ejemplo (y apagada).
async function obtenerTienda(negocioId) {
  const existente = await pool.query(
    `SELECT ${CAMPOS_TIENDA.join(', ')} FROM tiendas WHERE negocio_id = $1`,
    [negocioId]
  );
  if (existente.rows[0]) return { ...existente.rows[0], costo_envio: Number(existente.rows[0].costo_envio) };
  const negocio = await pool.query('SELECT nombre FROM negocios WHERE id = $1', [negocioId]);
  const nombre = negocio.rows[0].nombre;
  const base = slugDe(nombre);
  const ocupado = await pool.query('SELECT 1 FROM tiendas WHERE slug = $1', [base]);
  await pool.query(
    `INSERT INTO tiendas (negocio_id, slug, nombre, titulo, bajada)
     VALUES ($1, $2, $3, $4, $5) ON CONFLICT (negocio_id) DO NOTHING`,
    [negocioId, ocupado.rowCount ? `${base}-${negocioId}` : base, nombre, nombre,
      'Hacé tu pedido online y retiralo en el local o recibilo en tu casa.']
  );
  return obtenerTienda(negocioId);
}

async function guardarTienda(negocioId, datos) {
  await obtenerTienda(negocioId); // se asegura de que exista la fila
  const campos = CAMPOS_TIENDA.filter((campo) => campo in datos);
  const asignaciones = campos.map((campo, i) => `${campo} = $${i + 2}`).join(', ');
  try {
    await pool.query(`UPDATE tiendas SET ${asignaciones} WHERE negocio_id = $1`, [negocioId, ...campos.map((c) => datos[c])]);
  } catch (error) {
    if (error.code === '23505') throw new ErrorVenta(409, 'Esa dirección de tienda ya la usa otro negocio. Probá con otra.');
    throw error;
  }
  return obtenerTienda(negocioId);
}

// Lo que ve cualquier visitante: la marca y los productos con stock disponible (sin costos ni datos internos).
async function obtenerTiendaPublica(slug) {
  const tienda = await pool.query(
    `SELECT negocio_id, ${CAMPOS_TIENDA.join(', ')} FROM tiendas WHERE slug = $1 AND activa`,
    [slug]
  );
  if (!tienda.rows[0]) return null;
  const { negocio_id: negocioId, ...config } = tienda.rows[0];
  const productos = await pool.query(
    `SELECT p.id, p.nombre, p.categoria, p.descripcion, p.imagen_url, p.precio_venta::float AS precio,
            GREATEST(${CALCULO_STOCK} - ${RESERVADO('p.id')}, 0)::int AS disponible
     FROM productos p
     LEFT JOIN movimientos m ON m.producto_id = p.id
     WHERE p.negocio_id = $1 AND p.en_tienda
     GROUP BY p.id
     ORDER BY p.categoria NULLS LAST, p.nombre`,
    [negocioId]
  );
  return { negocioId, config: { ...config, costo_envio: Number(config.costo_envio) }, productos: productos.rows };
}

// ---------- Exportar para el contador ----------

// Todo lo de un mes, ordenado por fecha: ventas (con sus productos), gastos y compras.
async function obtenerDatosExportacion(negocioId, mes) {
  const [ventas, gastos, compras] = await Promise.all([
    pool.query(
      `SELECT v.id, v.pedido_id, to_char(v.fecha, 'DD/MM/YYYY') AS fecha, to_char(v.fecha, 'HH24:MI') AS hora,
              v.total::float AS total,
              COALESCE(
                (SELECT json_agg(json_build_object('nombre', p.nombre, 'categoria', p.categoria,
                                                   'cantidad', m.cantidad, 'precio', m.precio_unitario::float) ORDER BY m.id)
                 FROM movimientos m JOIN productos p ON p.id = m.producto_id WHERE m.venta_id = v.id),
                (SELECT json_agg(json_build_object('nombre', p.nombre, 'categoria', p.categoria,
                                                   'cantidad', pi.cantidad, 'precio', pi.precio::float) ORDER BY pi.id)
                 FROM pedido_items pi JOIN productos p ON p.id = pi.producto_id WHERE pi.pedido_id = v.pedido_id),
                '[]') AS items,
              (SELECT json_agg(json_build_object('medio', vp.medio, 'monto', vp.monto::float) ORDER BY vp.id)
               FROM venta_pagos vp WHERE vp.venta_id = v.id) AS pagos
       FROM ventas v
       WHERE v.negocio_id = $1 AND v.fecha >= to_date($2, 'YYYY-MM') AND v.fecha < to_date($2, 'YYYY-MM') + interval '1 month'
       ORDER BY v.fecha, v.id`,
      [negocioId, mes]
    ),
    pool.query(
      `SELECT to_char(g.fecha, 'DD/MM/YYYY') AS fecha, COALESCE(c.nombre, 'Sin categoría') AS categoria,
              g.descripcion, g.medio, g.monto::float AS monto
       FROM gastos g LEFT JOIN categorias_gasto c ON c.id = g.categoria_id
       WHERE g.negocio_id = $1 AND g.fecha >= to_date($2, 'YYYY-MM') AND g.fecha < to_date($2, 'YYYY-MM') + interval '1 month'
       ORDER BY g.fecha, g.id`,
      [negocioId, mes]
    ),
    pool.query(
      `SELECT c.id, to_char(c.fecha, 'DD/MM/YYYY') AS fecha, pr.nombre AS proveedor, c.total::float AS total,
              to_char(c.vence, 'DD/MM/YYYY') AS vence, ${COMPRA_PAGADA} AS pagada
       FROM compras c JOIN proveedores pr ON pr.id = c.proveedor_id
       WHERE c.negocio_id = $1 AND c.fecha >= to_date($2, 'YYYY-MM') AND c.fecha < to_date($2, 'YYYY-MM') + interval '1 month'
       ORDER BY c.fecha, c.id`,
      [negocioId, mes]
    ),
  ]);
  return { ventas: ventas.rows, gastos: gastos.rows, compras: compras.rows };
}

// ---------- Tope del monotributo ----------

// Lo vendido en los últimos 12 meses (lo registrado en el sistema) contra el tope que cargó el dueño.
async function obtenerMonotributo(negocioId) {
  const resultado = await pool.query(
    `SELECT n.tope_monotributo::float AS tope,
            COALESCE((SELECT SUM(total) FROM ventas
                      WHERE negocio_id = $1 AND fecha >= CURRENT_DATE - interval '12 months'), 0)::float AS vendido,
            to_char(CURRENT_DATE - interval '12 months', 'DD/MM/YYYY') AS desde
     FROM negocios n WHERE n.id = $1`,
    [negocioId]
  );
  return resultado.rows[0];
}

async function guardarTopeMonotributo(negocioId, tope) {
  await pool.query('UPDATE negocios SET tope_monotributo = $2 WHERE id = $1', [negocioId, tope]);
}

// ---------- Demo pública ----------

// Productos de la vinoteca de ejemplo: [nombre, categoría, costo, precio, mínimo, stock inicial]
const PRODUCTOS_DEMO = [
  ['Malbec Reserva 750ml', 'Tintos', 4500, 7900, 6, 30],
  ['Cabernet Sauvignon 750ml', 'Tintos', 4200, 7400, 6, 11],
  ['Bonarda Joven 750ml', 'Tintos', 2600, 4800, 8, 26],
  ['Pinot Noir Patagonia 750ml', 'Tintos', 7800, 13900, 4, 10],
  ['Torrontés Salta 750ml', 'Blancos', 3100, 5600, 6, 10],
  ['Chardonnay Barrica 750ml', 'Blancos', 5400, 9600, 4, 12],
  ['Rosado de Malbec 750ml', 'Rosados', 3300, 6200, 4, 11],
  ['Espumante Brut Nature', 'Espumantes', 5200, 9200, 5, 9],
];

// Generador de números "al azar" que siempre da la misma secuencia: así la demo se ve igual cada vez.
function azarConSemilla(semilla) {
  return () => {
    semilla = (semilla + 0x6d2b79f5) | 0;
    let t = Math.imul(semilla ^ (semilla >>> 15), 1 | semilla);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Crea una vinoteca nueva solo para este visitante, con dos semanas de ventas inventadas.
async function crearNegocioDemo() {
  const cliente = await pool.connect();
  try {
    await cliente.query('BEGIN');
    const negocio = await cliente.query(
      `INSERT INTO negocios (nombre, ciudad, es_demo) VALUES ('Vinoteca de prueba', 'Tandil', true) RETURNING id`
    );
    const negocioId = negocio.rows[0].id;
    const azar = azarConSemilla(2026);
    const elegir = (lista) => lista[Math.floor(azar() * lista.length)];

    // Productos y stock inicial (cargado hace 15 días).
    const productos = [];
    for (const [nombre, categoria, costo, precio, minimo, inicial] of PRODUCTOS_DEMO) {
      const producto = await cliente.query(
        `INSERT INTO productos (negocio_id, nombre, categoria, precio_costo, precio_venta, stock_minimo)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [negocioId, nombre, categoria, costo, precio, minimo]
      );
      productos.push({ id: producto.rows[0].id, precio, stock: inicial });
      await cliente.query(
        `INSERT INTO movimientos (producto_id, tipo, cantidad, fecha, nota)
         VALUES ($1, 'entrada', $2, NOW() - interval '15 days', 'Stock inicial')`,
        [producto.rows[0].id, inicial]
      );
    }

    // Ventas de los últimos 14 días (el día 0 es hoy), con 1 a 3 productos cada una.
    const MEDIOS_DEMO = ['efectivo', 'efectivo', 'transferencia', 'transferencia', 'debito', 'credito', 'mercadopago'];
    for (let dias = 13; dias >= 0; dias -= 1) {
      const ventasDelDia = 1 + Math.floor(azar() * 3);
      for (let v = 0; v < ventasDelDia; v += 1) {
        const items = [];
        const cantidadItems = 1 + Math.floor(azar() * 3);
        for (let i = 0; i < cantidadItems; i += 1) {
          const producto = elegir(productos);
          const cantidad = 1 + Math.floor(azar() * 2);
          if (producto.stock - cantidad < 1 || items.some((it) => it.producto === producto)) continue;
          producto.stock -= cantidad;
          items.push({ producto, cantidad });
        }
        if (!items.length) continue;

        const total = items.reduce((suma, it) => suma + it.cantidad * it.producto.precio, 0);
        const horas = dias === 0 ? 1 + v : 2 + Math.floor(azar() * 8);
        const venta = await cliente.query(
          `INSERT INTO ventas (negocio_id, total, fecha)
           VALUES ($1, $2, NOW() - make_interval(days => $3, hours => $4)) RETURNING id`,
          [negocioId, total, dias, horas]
        );
        const ventaId = venta.rows[0].id;

        for (const { producto, cantidad } of items) {
          await cliente.query(
            `INSERT INTO movimientos (producto_id, tipo, cantidad, fecha, nota, venta_id, precio_unitario)
             VALUES ($1, 'venta', $2, (SELECT fecha FROM ventas WHERE id = $4), $3, $4, $5)`,
            [producto.id, cantidad, `Venta #${ventaId}`, ventaId, producto.precio]
          );
        }

        // De vez en cuando, una venta pagada mitad en efectivo y mitad por transferencia.
        const pagos = azar() < 0.15 && total > 10000
          ? [['efectivo', Math.round(total / 2)], ['transferencia', total - Math.round(total / 2)]]
          : [[elegir(MEDIOS_DEMO), total]];
        for (const [medio, monto] of pagos) {
          await cliente.query('INSERT INTO venta_pagos (venta_id, medio, monto) VALUES ($1, $2, $3)', [ventaId, medio, monto]);
        }
      }
    }

    await cliente.query(
      `INSERT INTO movimientos (producto_id, tipo, cantidad, fecha, nota)
       VALUES ($1, 'ajuste', -1, NOW() - interval '2 days 6 hours', 'Botella rota')`,
      [productos[4].id]
    );

    // Caja: categorías, gastos del mes y el cierre de ayer.
    const categorias = await cliente.query(
      `INSERT INTO categorias_gasto (negocio_id, nombre) SELECT $1, unnest($2::text[]) RETURNING id, nombre`,
      [negocioId, CATEGORIAS_INICIALES]
    );
    const categoria = (nombre) => categorias.rows.find((c) => c.nombre === nombre).id;
    const GASTOS_DEMO = [
      // [categoría, descripción, medio, monto, cuándo]
      ['Alquiler', 'Alquiler del local', 'transferencia', 350000, "date_trunc('month', NOW()) + interval '10 hours'"],
      ['Contador', 'Honorarios del mes', 'transferencia', 45000, "date_trunc('month', NOW()) + interval '2 days 11 hours'"],
      ['Servicios (luz, agua, internet)', 'Luz', 'debito', 38000, "NOW() - interval '6 days 3 hours'"],
      ['Insumos (bolsas, limpieza)', 'Bolsas y papel de regalo', 'efectivo', 12000, "NOW() - interval '3 days 2 hours'"],
      ['Insumos (bolsas, limpieza)', 'Artículos de limpieza', 'efectivo', 6500, "NOW() - interval '1 day 4 hours'"],
    ];
    for (const [nombreCategoria, descripcion, medio, monto, cuando] of GASTOS_DEMO) {
      // LEAST evita que un gasto quede en el futuro (por ejemplo, si hoy es día 1 del mes).
      await cliente.query(
        `INSERT INTO gastos (negocio_id, categoria_id, descripcion, medio, monto, fecha)
         VALUES ($1, $2, $3, $4, $5, LEAST(${cuando}, NOW() - interval '30 minutes'))`,
        [negocioId, categoria(nombreCategoria), descripcion, medio, monto]
      );
    }
    // Proveedores: uno que se paga al recibir (y ya entregó), otro a 15 días (con una compra sin pagar) y otro mensual.
    const proveedores = await cliente.query(
      `INSERT INTO proveedores (negocio_id, nombre, telefono, frecuencia, proximo_pedido, monto_estimado, dias_para_pagar)
       VALUES ($1, 'Distribuidora Andes', '249 412-3456', 'semanal',
               CURRENT_DATE + ((9 - EXTRACT(DOW FROM CURRENT_DATE)::int) % 7), 55000, 0),
              ($1, 'Bodega Patagonia', '299 455-7788', 'quincenal', CURRENT_DATE + 2, 90000, 15),
              ($1, 'Espumantes del Sur', '261 430-1122', 'mensual', CURRENT_DATE + 12, 60000, 30)
       RETURNING id`,
      [negocioId]
    );
    const [andes, patagonia] = proveedores.rows.map((p) => p.id);
    const comprasDemo = [];
    const COMPRAS_DEMO = [
      // [proveedor, hace cuánto, días para pagar, pagada, [[producto, cantidad, costo]]]
      [andes, "4 days 5 hours", 0, true, [[0, 12, 4500]]],
      [patagonia, "12 days 3 hours", 15, false, [[3, 4, 7800], [5, 6, 5400]]],
    ];
    for (const [proveedorId, hace, diasParaPagar, pagada, items] of COMPRAS_DEMO) {
      const total = items.reduce((suma, [, cantidad, costo]) => suma + cantidad * costo, 0);
      const compra = await cliente.query(
        `INSERT INTO compras (negocio_id, proveedor_id, fecha, total, vence)
         VALUES ($1, $2, NOW() - $3::interval, $4, (NOW() - $3::interval)::date + $5::int)
         RETURNING id, fecha`,
        [negocioId, proveedorId, hace, total, diasParaPagar]
      );
      const { id: compraId, fecha } = compra.rows[0];
      comprasDemo.push(compraId);
      const nombreProveedor = proveedorId === andes ? 'Distribuidora Andes' : 'Bodega Patagonia';
      for (const [indice, cantidad, costo] of items) {
        await cliente.query(
          `INSERT INTO movimientos (producto_id, tipo, cantidad, fecha, nota, compra_id, precio_unitario)
           VALUES ($1, 'entrada', $2, $3, $4, $5, $6)`,
          [productos[indice].id, cantidad, fecha, `Compra #${compraId} · ${nombreProveedor}`, compraId, costo]
        );
      }
      if (pagada) {
        await cliente.query(
          `INSERT INTO gastos (negocio_id, categoria_id, descripcion, medio, monto, fecha, compra_id)
           VALUES ($1, $2, $3, 'transferencia', $4, $5, $6)`,
          [negocioId, categoria('Mercadería'), `Pago compra #${compraId} · ${nombreProveedor}`, total, fecha, compraId]
        );
      }
    }

    // Reclamos: un Malbec roto que la distribuidora va a reponer y un Chardonnay roto que la bodega descuenta.
    const RECLAMOS_DEMO = [
      // [compra, proveedor, producto, costo, resolución, hace cuánto]
      [comprasDemo[0], andes, 0, 4500, 'reposicion', '4 days 2 hours'],
      [comprasDemo[1], patagonia, 5, 5400, 'descuento', '11 days 5 hours'],
    ];
    for (const [compraId, proveedorId, indice, costo, resolucion, hace] of RECLAMOS_DEMO) {
      const reclamo = await cliente.query(
        `INSERT INTO reclamos (negocio_id, proveedor_id, compra_id, producto_id, cantidad, costo, motivo, resolucion, fecha)
         VALUES ($1, $2, $3, $4, 1, $5, 'roto', $6, NOW() - $7::interval) RETURNING id, fecha`,
        [negocioId, proveedorId, compraId, productos[indice].id, costo, resolucion, hace]
      );
      const nombreProveedor = proveedorId === andes ? 'Distribuidora Andes' : 'Bodega Patagonia';
      await cliente.query(
        `INSERT INTO movimientos (producto_id, tipo, cantidad, fecha, nota, reclamo_id)
         VALUES ($1, 'ajuste', -1, $2, $3, $4)`,
        [productos[indice].id, reclamo.rows[0].fecha, `Reclamo #${reclamo.rows[0].id} a ${nombreProveedor}: llegó roto`, reclamo.rows[0].id]
      );
    }
    // Clientes y pedidos: algunos en curso (en distintos estados), dos entregados y uno cancelado.
    const CLIENTES_DEMO = [
      ['Juan Pérez', '249 455-1020', 'Av. Santamarina 820', 'Tandil'],
      ['Ana Gómez', '2281 43-5566', 'Belgrano 455', 'Azul'],
      ['Lucía Ruiz', '249 461-7788', null, 'Tandil'],
      ['Marcos Díaz', '249 430-2211', null, 'Tandil'],
      ['Sofía Lima', '223 512-3344', 'Güemes 2900', 'Mar del Plata'],
      ['Carla Benítez', '249 448-9900', 'Pinto 1150', 'Tandil'],
    ];
    const clientesDemo = [];
    for (const [nombre, telefono, direccion, localidad] of CLIENTES_DEMO) {
      const nuevo = await cliente.query(
        `INSERT INTO clientes (negocio_id, nombre, telefono, direccion, localidad, creado)
         VALUES ($1, $2, $3, $4, $5, NOW() - interval '20 days') RETURNING id`,
        [negocioId, nombre, telefono, direccion, localidad]
      );
      clientesDemo.push({ id: nuevo.rows[0].id, nombre, direccion, localidad });
    }
    const PEDIDOS_DEMO = [
      // cliente, estado, entrega, creado hace, entrega en (días), horario, [[producto, cantidad]], envío,
      // [medio, cobrado hace] o null, [correo, seguimiento, demora] o null, cerrado hace
      [4, 'en_camino', 'correo', '3 days', null, null, [[3, 2]], 6500, ['mercadopago', '3 days'], ['Andreani', 'AR-48213-0', '3 a 5 días hábiles'], null],
      [3, 'listo', 'retiro', '1 day 3 hours', 1, 'después de las 18', [[1, 3]], 0, null, null, null],
      [2, 'preparando', 'retiro', '5 hours', 0, '18 h', [[7, 1]], 0, ['mercadopago', '5 hours'], null, null],
      [0, 'nuevo', 'envio', '2 hours', 0, 'a la tarde', [[0, 2], [6, 1]], 0, null, null, null],
      [1, 'nuevo', 'correo', '1 hour', null, null, [[2, 6]], 7800, ['transferencia', '1 hour'], ['Correo Argentino', null, '4 a 6 días hábiles'], null],
      [5, 'entregado', 'envio', '6 days', -5, null, [[0, 2]], 0, ['efectivo', '5 days 2 hours'], null, '5 days 2 hours'],
      [0, 'entregado', 'retiro', '9 days', -8, null, [[5, 1], [0, 1]], 0, ['transferencia', '9 days'], null, '8 days 4 hours'],
      [2, 'cancelado', 'retiro', '4 days', -3, null, [[6, 2]], 0, null, null, '3 days'],
    ];
    for (const [c, estadoPedido, entrega, creado, enDias, horario, items, envio, cobro, correo, cerrado] of PEDIDOS_DEMO) {
      const datosCliente = clientesDemo[c];
      const total = items.reduce((suma, [indice, cantidad]) => suma + cantidad * productos[indice].precio, envio);
      const pedido = await cliente.query(
        `INSERT INTO pedidos (negocio_id, cliente_id, estado, entrega, creado, fecha_entrega, horario, direccion, localidad,
                              costo_envio, correo, seguimiento, dias_estimados, total, entregado_el, cancelado_el)
         VALUES ($1, $2, $3, $4, NOW() - $5::interval,
                 CASE WHEN $6::int IS NULL THEN NULL ELSE CURRENT_DATE + $6::int END, $7, $8, $9, $10, $11, $12, $13, $14,
                 NOW() - $15::interval, NOW() - $16::interval)
         RETURNING id`,
        [negocioId, datosCliente.id, estadoPedido, entrega, creado, enDias, horario,
          entrega === 'retiro' ? null : datosCliente.direccion, entrega === 'retiro' ? null : datosCliente.localidad,
          envio, correo?.[0] ?? null, correo?.[1] ?? null, correo?.[2] ?? null, total,
          estadoPedido === 'entregado' ? cerrado : null, estadoPedido === 'cancelado' ? cerrado : null]
      );
      const pedidoId = pedido.rows[0].id;
      for (const [indice, cantidad] of items) {
        await cliente.query(
          'INSERT INTO pedido_items (pedido_id, producto_id, cantidad, precio) VALUES ($1, $2, $3, $4)',
          [pedidoId, productos[indice].id, cantidad, productos[indice].precio]
        );
      }
      if (cobro) {
        const venta = await cliente.query(
          `INSERT INTO ventas (negocio_id, total, pedido_id, fecha) VALUES ($1, $2, $3, NOW() - $4::interval) RETURNING id`,
          [negocioId, total, pedidoId, cobro[1]]
        );
        await cliente.query('INSERT INTO venta_pagos (venta_id, medio, monto) VALUES ($1, $2, $3)', [venta.rows[0].id, cobro[0], total]);
        if (estadoPedido === 'entregado') {
          for (const [indice, cantidad] of items) {
            await cliente.query(
              `INSERT INTO movimientos (producto_id, tipo, cantidad, fecha, nota, venta_id, pedido_id, precio_unitario)
               VALUES ($1, 'venta', $2, NOW() - $3::interval, $4, $5, $6, $7)`,
              [productos[indice].id, cantidad, cerrado, `Pedido #${pedidoId} · ${datosCliente.nombre}`,
                venta.rows[0].id, pedidoId, productos[indice].precio]
            );
          }
        }
      }
    }

    // La tienda online de la demo, ya prendida, y un pedido que llegó por ahí.
    await cliente.query(
      `INSERT INTO tiendas (negocio_id, slug, activa, nombre, titulo, bajada, whatsapp, instagram, direccion, horarios,
                            retiro, envio, correo, costo_envio, zona_envio, texto_pago)
       VALUES ($1, $2, true, 'Vinoteca de prueba', 'Vinos elegidos uno por uno, en Tandil.',
               'Pedí online y retiralo en el local, o te lo llevamos a tu casa. Envíos sin cargo dentro de la ciudad.',
               '249 400-1122', 'vinotecadeprueba', 'Pinto 450, Tandil', 'Lunes a sábados de 10 a 20',
               true, true, true, 0, 'Tandil', 'Cuando confirmes el pedido te escribimos por WhatsApp con los datos para transferir.')`,
      [negocioId, `demo-${negocioId}`]
    );
    const DESCRIPCIONES_DEMO = [
      'Mendoza. Frutos rojos maduros, 12 meses en roble.',
      'Valle de Uco. Pimiento rojo, taninos firmes.',
      'Joven y frutado, para el día a día.',
      'Patagonia. Liviano, elegante, frutos rojos frescos.',
      'Cafayate. Floral y fresco, ideal para empanadas.',
      'Con paso por barrica: manteca y vainilla suaves.',
      'Rosado seco y frutado, para el verano.',
      'Método tradicional, burbuja fina y seca.',
    ];
    for (const [i, descripcion] of DESCRIPCIONES_DEMO.entries()) {
      await cliente.query('UPDATE productos SET descripcion = $1 WHERE id = $2', [descripcion, productos[i].id]);
    }
    await cliente.query(
      `UPDATE pedidos SET origen = 'tienda' WHERE id = (
         SELECT pe.id FROM pedidos pe JOIN clientes c ON c.id = pe.cliente_id
         WHERE pe.negocio_id = $1 AND pe.estado = 'nuevo' AND pe.entrega = 'envio' ORDER BY pe.id LIMIT 1)`,
      [negocioId]
    );

    // Los tintos de la demo mantienen su margen: si cambia el costo, el precio se actualiza solo.
    await cliente.query(
      `UPDATE productos SET margen = ROUND((precio_venta / precio_costo - 1) * 100)
       WHERE negocio_id = $1 AND categoria = 'Tintos'`,
      [negocioId]
    );

    await cliente.query(
      `INSERT INTO cierres_caja (negocio_id, fecha, efectivo_inicial, efectivo_esperado, efectivo_contado, diferencia, nota)
       SELECT $1, CURRENT_DATE - 1, 20000, esperado, esperado, 0, 'Cierre de ejemplo'
       FROM (SELECT 20000
               + COALESCE((SELECT SUM(vp.monto) FROM venta_pagos vp JOIN ventas v ON v.id = vp.venta_id
                           WHERE v.negocio_id = $1 AND vp.medio = 'efectivo' AND v.fecha::date = CURRENT_DATE - 1), 0)
               - COALESCE((SELECT SUM(monto) FROM gastos
                           WHERE negocio_id = $1 AND medio = 'efectivo' AND fecha::date = CURRENT_DATE - 1), 0) AS esperado) x`,
      [negocioId]
    );

    await cliente.query('COMMIT');
    return negocioId;
  } catch (error) {
    await cliente.query('ROLLBACK');
    throw error;
  } finally {
    cliente.release();
  }
}

// Borra una vinoteca de demo con todo lo que tiene. Solo borra negocios marcados como demo.
async function borrarNegocioDemo(negocioId) {
  const cliente = await pool.connect();
  try {
    await cliente.query('BEGIN');
    const esDemo = await cliente.query('SELECT 1 FROM negocios WHERE id = $1 AND es_demo', [negocioId]);
    if (esDemo.rowCount === 1) {
      await cliente.query(
        'DELETE FROM movimientos WHERE producto_id IN (SELECT id FROM productos WHERE negocio_id = $1)',
        [negocioId]
      );
      await cliente.query('DELETE FROM ventas WHERE negocio_id = $1', [negocioId]); // los pagos se borran solos (CASCADE)
      await cliente.query('DELETE FROM pedidos WHERE negocio_id = $1', [negocioId]); // los productos del pedido, también
      await cliente.query('DELETE FROM clientes WHERE negocio_id = $1', [negocioId]);
      await cliente.query('DELETE FROM tiendas WHERE negocio_id = $1', [negocioId]);
      await cliente.query('DELETE FROM gastos WHERE negocio_id = $1', [negocioId]);
      await cliente.query('DELETE FROM reclamos WHERE negocio_id = $1', [negocioId]);
      await cliente.query('DELETE FROM compras WHERE negocio_id = $1', [negocioId]);
      await cliente.query('DELETE FROM proveedores WHERE negocio_id = $1', [negocioId]);
      await cliente.query('DELETE FROM categorias_gasto WHERE negocio_id = $1', [negocioId]);
      await cliente.query('DELETE FROM cierres_caja WHERE negocio_id = $1', [negocioId]);
      await cliente.query('DELETE FROM productos WHERE negocio_id = $1', [negocioId]);
      await cliente.query('DELETE FROM negocios WHERE id = $1', [negocioId]);
    }
    await cliente.query('COMMIT');
  } catch (error) {
    await cliente.query('ROLLBACK');
    throw error;
  } finally {
    cliente.release();
  }
}

// Limpieza: borra las demos que tienen más de unas horas (por si alguien cerró la pestaña sin salir).
async function borrarDemosViejas(horas) {
  const viejas = await pool.query(
    `SELECT id FROM negocios WHERE es_demo AND creado < NOW() - make_interval(hours => $1)`,
    [horas]
  );
  for (const { id } of viejas.rows) await borrarNegocioDemo(id);
  return viejas.rows.length;
}

module.exports = {
  pool, obtenerNegocio, obtenerStock, obtenerResumen, obtenerVentasPorDia, obtenerMovimientos,
  buscarProducto, stockDe, registrarEntrada, crearProducto, actualizarProducto, productoConCodigo,
  MEDIOS_PAGO, ErrorVenta, registrarVentaCompleta, obtenerVentas,
  obtenerCategoriasGasto, crearCategoriaGasto, registrarGasto, obtenerGastos, borrarGasto,
  obtenerCajaHoy, cerrarCaja, obtenerBalance,
  FRECUENCIAS, obtenerProveedores, guardarProveedor, saltarPedido,
  registrarCompra, pagarCompra, obtenerComprasPendientes, obtenerCompromisos, obtenerUltimosCostos,
  MOTIVOS_RECLAMO, obtenerComprasRecientes, obtenerReclamos, registrarReclamo, recibirReposicion,
  FORMAS_ENTREGA, obtenerClientes, obtenerPedidos, crearPedido, avanzarPedido, cobrarPedido,
  entregarPedido, cancelarPedido, guardarEnvioPedido,
  obtenerTienda, guardarTienda, obtenerTiendaPublica, slugDe,
  obtenerDatosExportacion, obtenerMonotributo, guardarTopeMonotributo,
  crearNegocioDemo, borrarNegocioDemo, borrarDemosViejas,
};
