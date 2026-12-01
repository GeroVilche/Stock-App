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

// Todas las consultas reciben negocioId: cada negocio (y cada visitante de la demo) ve solo lo suyo.

async function obtenerNegocio(negocioId) {
  const resultado = await pool.query('SELECT nombre, ciudad FROM negocios WHERE id = $1', [negocioId]);
  return resultado.rows[0];
}

async function obtenerStock(negocioId) {
  const resultado = await pool.query(
    `SELECT p.id, p.nombre, p.categoria, p.precio_venta::float AS precio, p.stock_minimo,
            ${CALCULO_STOCK}::int AS stock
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

    let total = 0;
    for (const item of items) {
      const producto = porId.get(item.productoId);
      const disponible = stockPorId.get(item.productoId) || 0;
      if (item.cantidad > disponible) {
        throw new ErrorVenta(409, `No hay stock suficiente de ${producto.nombre}: hay ${disponible}.`);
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
    `SELECT v.id, to_char(v.fecha, 'YYYY-MM-DD"T"HH24:MI:SS') AS fecha, v.total::float AS total,
            (SELECT json_agg(json_build_object('nombre', p.nombre, 'cantidad', m.cantidad,
                                               'precio', m.precio_unitario::float) ORDER BY m.id)
             FROM movimientos m JOIN productos p ON p.id = m.producto_id
             WHERE m.venta_id = v.id) AS items,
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

async function crearProducto(negocioId, nombre, categoria, precioVenta, stockMinimo, precioCosto = null) {
  const resultado = await pool.query(
    `INSERT INTO productos (negocio_id, nombre, categoria, precio_venta, stock_minimo, precio_costo)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [negocioId, nombre, categoria, precioVenta, stockMinimo, precioCosto]
  );
  return resultado.rows[0].id;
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
      `INSERT INTO movimientos (producto_id, tipo, cantidad, fecha, nota) VALUES
       ($1, 'entrada', 12, NOW() - interval '4 days 5 hours', 'Llegó el pedido del proveedor'),
       ($2, 'ajuste', -1, NOW() - interval '2 days 6 hours', 'Botella rota')`,
      [productos[0].id, productos[4].id]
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
      ['Mercadería', 'Pedido a la distribuidora (12 Malbec)', 'transferencia', 54000, "NOW() - interval '4 days 5 hours'"],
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
      await cliente.query('DELETE FROM gastos WHERE negocio_id = $1', [negocioId]);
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
  buscarProducto, stockDe, registrarEntrada, crearProducto,
  MEDIOS_PAGO, ErrorVenta, registrarVentaCompleta, obtenerVentas,
  obtenerCategoriasGasto, crearCategoriaGasto, registrarGasto, obtenerGastos, borrarGasto,
  obtenerCajaHoy, cerrarCaja, obtenerBalance,
  crearNegocioDemo, borrarNegocioDemo, borrarDemosViejas,
};
