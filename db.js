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

async function crearProducto(negocioId, nombre, categoria, precioVenta, stockMinimo) {
  const resultado = await pool.query(
    `INSERT INTO productos (negocio_id, nombre, categoria, precio_venta, stock_minimo)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [negocioId, nombre, categoria, precioVenta, stockMinimo]
  );
  return resultado.rows[0].id;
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
  crearNegocioDemo, borrarNegocioDemo, borrarDemosViejas,
};
