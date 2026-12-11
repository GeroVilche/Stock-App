const express = require('express');
const path = require('path');
const crypto = require('crypto');
const rateLimit = require('express-rate-limit');
const ExcelJS = require('exceljs');
const {
  obtenerNegocio, obtenerStock, obtenerResumen, obtenerVentasPorDia, obtenerMovimientos,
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
} = require('./db');
const { DEMOS, MODULOS_POR_RUBRO } = require('./db/demos');

const app = express();
const PUERTO = process.env.PORT || 3000;
const DURACION_SESION_MS = 7 * 24 * 60 * 60 * 1000;
const DURACION_DEMO_MS = 2 * 60 * 60 * 1000;
const NEGOCIO_PRINCIPAL = Number(process.env.NEGOCIO_ID || 1);

if (!process.env.ADMIN_USER || !process.env.ADMIN_PASSWORD || !process.env.SESSION_SECRET) {
  console.error('Faltan ADMIN_USER, ADMIN_PASSWORD o SESSION_SECRET en las variables de entorno');
  process.exit(1);
}

app.set('trust proxy', 1);
app.use(express.json());

// ---------- Sesiones ----------

function firmar(texto) {
  return crypto.createHmac('sha256', process.env.SESSION_SECRET).update(texto).digest('base64url');
}

function iguales(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

// La "pulsera de entrada": quién es, qué negocio ve, si es demo y hasta cuándo vale.
function crearToken(sesion, duracionMs) {
  const datos = Buffer.from(JSON.stringify({ ...sesion, vence: Date.now() + duracionMs })).toString('base64url');
  return `${datos}.${firmar(datos)}`;
}

function guardarSesion(req, res, sesion, duracionMs) {
  res.cookie('sesion', crearToken(sesion, duracionMs), {
    httpOnly: true,
    secure: req.secure,
    sameSite: 'lax',
    maxAge: duracionMs,
  });
}

// Devuelve los datos de la sesión si el token es válido, o null si no.
function leerSesion(token) {
  if (!token) return null;
  const [datos, firma] = token.split('.');
  if (!datos || !firma || !iguales(firma, firmar(datos))) return null;
  try {
    const sesion = JSON.parse(Buffer.from(datos, 'base64url').toString());
    return Date.now() < sesion.vence ? sesion : null;
  } catch {
    return null;
  }
}

function leerCookie(req, nombre) {
  for (const parte of (req.headers.cookie || '').split(';')) {
    const [clave, ...resto] = parte.trim().split('=');
    if (clave === nombre) return decodeURIComponent(resto.join('='));
  }
  return null;
}

const limiteLogin = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  message: { error: 'Demasiados intentos. Probá de nuevo en 15 minutos.' },
});

// Cada demo crea datos en la base: limitamos cuántas puede abrir una misma persona.
const limiteDemo = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 15,
  message: { error: 'Abriste muchas demos seguidas. Probá de nuevo en un rato.' },
});

// ---------- Rutas públicas (no piden login) ----------

app.get('/login', (req, res) => {
  // Con sesión abierta se va directo al sistema... salvo que el link pida la demo de un rubro
  // (/login?rubro=kiosco): ahí se muestra igual, aunque la persona venga de otra demo.
  if (!req.query.rubro && leerSesion(leerCookie(req, 'sesion'))) return res.redirect('/');
  res.sendFile(path.join(__dirname, 'public', 'login.html'));
});

// El inicio usa también los íconos y dibujos de cada rubro.
app.get('/rubros.js', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'rubros.js'));
});

app.get('/style.css', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'style.css'));
});

app.post('/login', limiteLogin, (req, res) => {
  const { usuario, clave } = req.body;
  if (!iguales(usuario, process.env.ADMIN_USER) || !iguales(clave, process.env.ADMIN_PASSWORD)) {
    return res.status(401).json({ error: 'Usuario o contraseña incorrectos' });
  }
  guardarSesion(req, res, { usuario, negocioId: NEGOCIO_PRINCIPAL, demo: false }, DURACION_SESION_MS);
  res.json({ ok: true });
});

// Demo pública: cada visitante elige un rubro y recibe su propio negocio de prueba, que se borra al salir.
app.post('/demo', limiteDemo, async (req, res) => {
  const rubro = req.body?.rubro || 'vinoteca';
  if (!Object.hasOwn(DEMOS, rubro)) return res.status(400).json({ error: 'Ese rubro no tiene demo.' });
  try {
    // Si ya tenía otra demo abierta (por ejemplo, la del pet shop), esa se borra: no queda colgada.
    const anterior = leerSesion(leerCookie(req, 'sesion'));
    if (anterior?.demo) await borrarNegocioDemo(anterior.negocioId).catch((error) => console.error(error));
    const negocioId = await crearNegocioDemo(rubro);
    guardarSesion(req, res, { usuario: 'Visitante', negocioId, demo: true }, DURACION_DEMO_MS);
    res.json({ ok: true });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'No se pudo abrir la demo. Probá de nuevo en unos segundos.' });
  }
});

app.post('/logout', async (req, res) => {
  const sesion = leerSesion(leerCookie(req, 'sesion'));
  if (sesion?.demo) {
    await borrarNegocioDemo(sesion.negocioId).catch((error) => console.error(error));
  }
  res.clearCookie('sesion');
  res.json({ ok: true });
});

// ---------- Tienda online (pública: la ve cualquiera, sin login) ----------

// Una misma persona no puede mandar pedidos sin parar.
const limiteTienda = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 20,
  message: { error: 'Hiciste muchos pedidos seguidos. Probá de nuevo en un rato o escribinos por WhatsApp.' },
});

app.use('/tienda-archivos', express.static(path.join(__dirname, 'tienda')));

app.get('/tienda/:slug', (req, res) => {
  res.sendFile(path.join(__dirname, 'tienda', 'index.html'));
});

app.get('/api/tienda/:slug', async (req, res) => {
  try {
    const tienda = await obtenerTiendaPublica(req.params.slug);
    if (!tienda) return res.status(404).json({ error: 'Esta tienda no existe o todavía no está abierta.' });
    res.json({ config: tienda.config, productos: tienda.productos });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'No se pudo cargar la tienda. Probá de nuevo en unos segundos.' });
  }
});

app.post('/api/tienda/:slug/pedidos', limiteTienda, async (req, res) => {
  try {
    const tienda = await obtenerTiendaPublica(req.params.slug);
    if (!tienda) return res.status(404).json({ error: 'Esta tienda no existe o todavía no está abierta.' });
    const { config, productos } = tienda;
    const cuerpo = req.body || {};

    // Desde la tienda no se elige cliente existente ni se marca como pagado: el negocio cobra después.
    const { pedido, error } = leerPedido({ ...cuerpo, clienteId: null, pagado: false }, { desdeTienda: true });
    if (error) return res.status(400).json({ error });
    if (!config[pedido.entrega]) return res.status(400).json({ error: 'Esa forma de entrega no está disponible en esta tienda.' });
    if (String(pedido.cliente.telefono || '').replace(/\D/g, '').length < 8) {
      return res.status(400).json({ error: 'Dejanos un teléfono con WhatsApp para coordinar el pedido.' });
    }
    const enLaTienda = new Set(productos.map((p) => p.id));
    if (pedido.items.some((item) => !enLaTienda.has(item.productoId))) {
      return res.status(400).json({ error: 'Alguno de los productos ya no está en la tienda. Recargá la página.' });
    }
    // El costo de envío lo pone la tienda (no el visitante). El del correo se coordina aparte.
    pedido.costoEnvio = pedido.entrega === 'envio' ? config.costo_envio : 0;
    pedido.fechaEntrega = null;
    pedido.origen = 'tienda';

    const creado = await crearPedido(tienda.negocioId, pedido);
    res.status(201).json({ id: creado.id, total: creado.total });
  } catch (error) {
    if (error instanceof ErrorVenta) return res.status(error.estado).json({ error: error.message });
    console.error(error);
    res.status(500).json({ error: 'No se pudo enviar el pedido. Probá de nuevo o escribinos por WhatsApp.' });
  }
});

// ---------- De acá para abajo, todo pide login ----------

function requerirLogin(req, res, next) {
  const sesion = leerSesion(leerCookie(req, 'sesion'));
  if (sesion) {
    req.usuario = sesion.usuario;
    req.demo = Boolean(sesion.demo);
    req.negocioId = sesion.negocioId ?? NEGOCIO_PRINCIPAL;
    return next();
  }
  if (req.method === 'GET' && (req.path === '/' || req.path.endsWith('.html'))) {
    return res.redirect('/login');
  }
  res.status(401).json({ error: 'Tenés que iniciar sesión' });
}

app.use(requerirLogin);
app.use(express.static('public'));
// Librería que lee códigos de barras con la cámara. Se instala con npm y se sirve
// tal cual desde node_modules: así no dependemos de un sitio externo.
app.use('/vendor/zxing', express.static(path.join(__dirname, 'node_modules', '@zxing', 'library', 'umd')));

function datosValidos(productoId, cantidad) {
  return Number.isInteger(productoId) && Number.isInteger(cantidad) && cantidad > 0;
}

// Convierte un parámetro de la URL en un número entero dentro de un rango.
function entreLimites(valor, minimo, maximo, porDefecto) {
  const numero = Number.parseInt(valor, 10);
  if (Number.isNaN(numero)) return porDefecto;
  return Math.min(Math.max(numero, minimo), maximo);
}

// Envuelve una ruta para que cualquier error responda 500 con un mensaje claro.
function ruta(mensajeError, manejador) {
  return async (req, res) => {
    try {
      await manejador(req, res);
    } catch (error) {
      console.error(error);
      res.status(500).json({ error: mensajeError });
    }
  };
}

app.get('/negocio', ruta('No se pudo obtener el negocio', async (req, res) => {
  const negocio = await obtenerNegocio(req.negocioId);
  res.json({
    nombre: negocio?.nombre || 'Mi negocio',
    ciudad: negocio?.ciudad || '',
    usuario: req.usuario,
    demo: req.demo,
    rubro: negocio?.rubro || 'general',
    // Secciones opcionales que ve este negocio (las demás, como Ventas o Caja, las ven todos).
    modulos: MODULOS_POR_RUBRO[negocio?.rubro] || MODULOS_POR_RUBRO.general,
  });
}));

app.get('/stock', ruta('No se pudo obtener el stock', async (req, res) => {
  res.json(await obtenerStock(req.negocioId));
}));

app.get('/resumen', ruta('No se pudo obtener el resumen', async (req, res) => {
  res.json(await obtenerResumen(req.negocioId));
}));

app.get('/ventas-por-dia', ruta('No se pudieron obtener las ventas por día', async (req, res) => {
  res.json(await obtenerVentasPorDia(req.negocioId, entreLimites(req.query.dias, 1, 60, 14)));
}));

app.get('/movimientos', ruta('No se pudieron obtener los movimientos', async (req, res) => {
  res.json(await obtenerMovimientos(req.negocioId, entreLimites(req.query.limite, 1, 200, 15)));
}));

// Revisa y ordena lo que manda la página antes de tocar la base.
// Devuelve { items, pagos } o un texto con el error.
function leerVenta(cuerpo) {
  const itemsRecibidos = Array.isArray(cuerpo.items) ? cuerpo.items : [];
  const pagosRecibidos = Array.isArray(cuerpo.pagos) ? cuerpo.pagos : [];
  if (itemsRecibidos.length < 1 || itemsRecibidos.length > 50) return { error: 'Agregá al menos un producto a la venta.' };
  if (pagosRecibidos.length < 1 || pagosRecibidos.length > 5) return { error: 'Indicá cómo paga el cliente.' };

  // Si el mismo producto viene dos veces, se suman las cantidades.
  const porProducto = new Map();
  for (const item of itemsRecibidos) {
    const productoId = Number(item.productoId);
    const cantidad = Number(item.cantidad);
    if (!datosValidos(productoId, cantidad) || cantidad > 10000) {
      return { error: 'Cada producto necesita una cantidad entera mayor a 0.' };
    }
    porProducto.set(productoId, (porProducto.get(productoId) || 0) + cantidad);
  }
  const items = [...porProducto].map(([productoId, cantidad]) => ({ productoId, cantidad }));

  const pagos = [];
  for (const pago of pagosRecibidos) {
    const monto = Math.round(Number(pago.monto) * 100) / 100;
    if (!MEDIOS_PAGO.includes(pago.medio)) return { error: 'Hay un medio de pago que no existe.' };
    if (!(monto > 0)) return { error: 'Cada pago tiene que ser mayor a $0.' };
    pagos.push({ medio: pago.medio, monto });
  }
  return { items, pagos };
}

const pesos = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 2 });

app.get('/ventas', ruta('No se pudieron obtener las ventas', async (req, res) => {
  res.json(await obtenerVentas(req.negocioId, entreLimites(req.query.limite, 1, 200, 50)));
}));

app.post('/ventas', async (req, res) => {
  const { items, pagos, error } = leerVenta(req.body || {});
  if (error) return res.status(400).json({ error });
  try {
    const venta = await registrarVentaCompleta(req.negocioId, items, pagos);
    res.status(201).json({ mensaje: `Venta #${venta.id} registrada por ${pesos.format(venta.total)}`, venta });
  } catch (errorVenta) {
    if (errorVenta instanceof ErrorVenta) return res.status(errorVenta.estado).json({ error: errorVenta.message });
    console.error(errorVenta);
    res.status(500).json({ error: 'No se pudo registrar la venta' });
  }
});

app.post('/entradas', ruta('No se pudo registrar la entrada', async (req, res) => {
  const productoId = Number(req.body.productoId);
  const cantidad = Number(req.body.cantidad);
  if (!datosValidos(productoId, cantidad)) {
    return res.status(400).json({ error: 'Elegí un producto y una cantidad mayor a 0' });
  }
  const producto = await buscarProducto(req.negocioId, productoId);
  if (!producto) {
    return res.status(404).json({ error: `No existe un producto con id ${productoId}` });
  }
  await registrarEntrada(productoId, cantidad);
  const ahora = await stockDe(productoId);
  res.status(201).json({ mensaje: `Mercadería cargada: ${cantidad} x ${producto.nombre}`, quedan: ahora });
}));

// Links de fotos: solo https, sin espacios ni comillas.
const URL_VALIDA = /^https:\/\/[^\s"'<>]{4,490}$/;

// Código de barras: solo números, de 4 a 14 dígitos (EAN-13, EAN-8, UPC...).
const CODIGO_VALIDO = /^[0-9]{4,14}$/;

// Un número opcional: vacío o ausente es null.
const opcional = (valor) => (valor === undefined || valor === null || valor === '' ? null : Number(valor));

function leerProducto(cuerpo) {
  const nombre = String(cuerpo.nombre || '').trim();
  const categoria = String(cuerpo.categoria || '').trim() || null;
  const precioVenta = Number(cuerpo.precioVenta);
  const stockMinimo = Number(cuerpo.stockMinimo);
  const precioCosto = opcional(cuerpo.precioCosto);
  const margen = opcional(cuerpo.margen);
  const imagenUrl = String(cuerpo.imagenUrl || '').trim() || null;
  const descripcion = String(cuerpo.descripcion || '').trim().slice(0, 300) || null;
  const enTienda = cuerpo.enTienda !== false;
  const codigoBarras = String(cuerpo.codigoBarras || '').replace(/\s/g, '') || null;
  if (codigoBarras && !CODIGO_VALIDO.test(codigoBarras)) return { error: 'El código de barras tiene que tener solo números (de 4 a 14)' };
  if (imagenUrl && !URL_VALIDA.test(imagenUrl)) return { error: 'El link de la foto tiene que empezar con https://' };
  if (nombre.length < 2 || nombre.length > 120) return { error: 'El nombre tiene que tener entre 2 y 120 caracteres' };
  if (categoria && categoria.length > 60) return { error: 'La categoría puede tener hasta 60 caracteres' };
  if (!(precioVenta > 0)) return { error: 'El precio tiene que ser mayor a 0' };
  if (!Number.isInteger(stockMinimo) || stockMinimo < 0) return { error: 'El mínimo tiene que ser un número entero de 0 o más' };
  if (precioCosto !== null && !(precioCosto >= 0)) return { error: 'El precio de costo tiene que ser un número de 0 o más' };
  if (margen !== null && !(margen >= 0 && margen <= 10000)) return { error: 'El margen tiene que ser un porcentaje de 0 o más' };
  if (margen !== null && !(precioCosto > 0)) return { error: 'Para mantener un margen, cargá el precio de costo' };
  return { producto: { nombre, categoria, precioVenta, stockMinimo, precioCosto, margen, imagenUrl, descripcion, enTienda, codigoBarras } };
}

// Antes de guardar: si el código ya es de otro producto, avisamos cuál.
async function codigoRepetido(negocioId, producto, excluirId) {
  if (!producto.codigoBarras) return null;
  const otro = await productoConCodigo(negocioId, producto.codigoBarras, excluirId);
  return otro ? `Ese código de barras ya lo tiene "${otro}"` : null;
}

app.post('/productos', ruta('No se pudo crear el producto', async (req, res) => {
  const { producto: p, error } = leerProducto(req.body || {});
  if (error) return res.status(400).json({ error });
  const repetido = await codigoRepetido(req.negocioId, p, 0);
  if (repetido) return res.status(409).json({ error: repetido });
  const id = await crearProducto(req.negocioId, p.nombre, p.categoria, p.precioVenta, p.stockMinimo, p.precioCosto, p.margen, p);
  res.status(201).json({ mensaje: `Producto creado: ${p.nombre}`, id });
}));

app.put('/productos/:id', ruta('No se pudo guardar el producto', async (req, res) => {
  const { producto, error } = leerProducto(req.body || {});
  if (error) return res.status(400).json({ error });
  const productoId = Number.parseInt(req.params.id, 10) || 0;
  const repetido = await codigoRepetido(req.negocioId, producto, productoId);
  if (repetido) return res.status(409).json({ error: repetido });
  const actualizado = await actualizarProducto(req.negocioId, productoId, producto);
  if (!actualizado) return res.status(404).json({ error: 'Ese producto no existe' });
  res.json({ mensaje: `Cambios guardados: ${producto.nombre}` });
}));

// ---------- Caja ----------

const ZONA = process.env.ZONA_HORARIA || 'America/Argentina/Buenos_Aires';
const MES_VALIDO = /^\d{4}-(0[1-9]|1[0-2])$/;
const FECHA_VALIDA = /^\d{4}-\d{2}-\d{2}$/;

// El mes actual en Argentina, con formato "2026-11".
function mesActual() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: ZONA, year: 'numeric', month: '2-digit' }).format(new Date());
}

function mesAnterior(mes) {
  const [anio, numero] = mes.split('-').map(Number);
  const fecha = new Date(Date.UTC(anio, numero - 2, 1));
  return `${fecha.getUTCFullYear()}-${String(fecha.getUTCMonth() + 1).padStart(2, '0')}`;
}

const leerMes = (valor) => (MES_VALIDO.test(valor || '') ? valor : mesActual());

app.get('/caja/hoy', ruta('No se pudo obtener la caja de hoy', async (req, res) => {
  res.json(await obtenerCajaHoy(req.negocioId));
}));

app.post('/caja/cierre', ruta('No se pudo cerrar la caja', async (req, res) => {
  const efectivoInicial = Number(req.body.efectivoInicial);
  const efectivoContado = Number(req.body.efectivoContado);
  const nota = String(req.body.nota || '').trim().slice(0, 300) || null;
  if (!(efectivoInicial >= 0) || !(efectivoContado >= 0)) {
    return res.status(400).json({ error: 'Los montos de efectivo tienen que ser números de 0 o más.' });
  }
  const { esperado, diferencia } = await cerrarCaja(req.negocioId, efectivoInicial, efectivoContado, nota);
  let mensaje = 'Caja cerrada: el efectivo coincide.';
  if (diferencia > 0) mensaje = `Caja cerrada: sobran ${pesos.format(diferencia)}.`;
  if (diferencia < 0) mensaje = `Caja cerrada: faltan ${pesos.format(-diferencia)}.`;
  res.status(201).json({ mensaje, esperado, diferencia });
}));

app.get('/categorias-gasto', ruta('No se pudieron obtener las categorías', async (req, res) => {
  res.json(await obtenerCategoriasGasto(req.negocioId));
}));

app.post('/categorias-gasto', ruta('No se pudo crear la categoría', async (req, res) => {
  const nombre = String(req.body.nombre || '').trim();
  if (nombre.length < 2 || nombre.length > 60) {
    return res.status(400).json({ error: 'El nombre de la categoría tiene que tener entre 2 y 60 caracteres.' });
  }
  res.status(201).json(await crearCategoriaGasto(req.negocioId, nombre));
}));

app.get('/gastos', ruta('No se pudieron obtener los gastos', async (req, res) => {
  res.json(await obtenerGastos(req.negocioId, leerMes(req.query.mes)));
}));

app.post('/gastos', async (req, res) => {
  const categoriaId = Number(req.body.categoriaId);
  const descripcion = String(req.body.descripcion || '').trim().slice(0, 120) || null;
  const medio = req.body.medio;
  const monto = Math.round(Number(req.body.monto) * 100) / 100;
  const fecha = FECHA_VALIDA.test(req.body.fecha || '') ? req.body.fecha : null;
  if (!Number.isInteger(categoriaId)) return res.status(400).json({ error: 'Elegí una categoría.' });
  if (!MEDIOS_PAGO.includes(medio)) return res.status(400).json({ error: 'Elegí con qué se pagó.' });
  if (!(monto > 0)) return res.status(400).json({ error: 'El monto tiene que ser mayor a $0.' });
  try {
    await registrarGasto(req.negocioId, { categoriaId, descripcion, medio, monto, fecha });
    res.status(201).json({ mensaje: `Gasto registrado: ${pesos.format(monto)}` });
  } catch (error) {
    if (error instanceof ErrorVenta) return res.status(error.estado).json({ error: error.message });
    console.error(error);
    res.status(500).json({ error: 'No se pudo registrar el gasto' });
  }
});

app.delete('/gastos/:id', ruta('No se pudo borrar el gasto', async (req, res) => {
  const borrado = await borrarGasto(req.negocioId, Number(req.params.id));
  if (!borrado) return res.status(404).json({ error: 'Ese gasto no existe.' });
  res.json({ mensaje: 'Gasto borrado.' });
}));

app.get('/balance', ruta('No se pudo obtener el balance', async (req, res) => {
  const mes = leerMes(req.query.mes);
  const [balance, anterior] = await Promise.all([
    obtenerBalance(req.negocioId, mes),
    obtenerBalance(req.negocioId, mesAnterior(mes)),
  ]);
  res.json({
    mes,
    ...balance,
    anterior: { mes: mesAnterior(mes), ingresos: anterior.ingresos, gastos: anterior.gastos },
  });
}));

// ---------- Proveedores y compras ----------

// Como ruta(), pero los errores esperables (ErrorVenta) responden con su código y su mensaje.
function rutaConValidacion(mensajeError, manejador) {
  return async (req, res) => {
    try {
      await manejador(req, res);
    } catch (error) {
      if (error instanceof ErrorVenta) return res.status(error.estado).json({ error: error.message });
      console.error(error);
      res.status(500).json({ error: mensajeError });
    }
  };
}

function leerProveedor(cuerpo) {
  const nombre = String(cuerpo.nombre || '').trim();
  const telefono = String(cuerpo.telefono || '').trim().slice(0, 40) || null;
  const frecuencia = cuerpo.frecuencia;
  const proximoPedido = FECHA_VALIDA.test(cuerpo.proximoPedido || '') ? cuerpo.proximoPedido : null;
  const montoEstimado = cuerpo.montoEstimado === '' || cuerpo.montoEstimado == null
    ? null : Math.round(Number(cuerpo.montoEstimado) * 100) / 100;
  const diasParaPagar = Number(cuerpo.diasParaPagar ?? 0);

  if (nombre.length < 2 || nombre.length > 100) return { error: 'El nombre tiene que tener entre 2 y 100 caracteres.' };
  if (!FRECUENCIAS.includes(frecuencia)) return { error: 'Elegí cada cuánto se le hace el pedido.' };
  if (frecuencia !== 'sin_fijo' && !proximoPedido) return { error: 'Indicá la fecha del próximo pedido.' };
  if (montoEstimado !== null && !(montoEstimado >= 0)) return { error: 'El monto estimado tiene que ser un número de 0 o más.' };
  if (!Number.isInteger(diasParaPagar) || diasParaPagar < 0 || diasParaPagar > 120) {
    return { error: 'Los días para pagar tienen que ser un número entero entre 0 y 120.' };
  }
  return {
    datos: {
      nombre, telefono, frecuencia, montoEstimado, diasParaPagar,
      proximoPedido: frecuencia === 'sin_fijo' ? null : proximoPedido,
    },
  };
}

function leerCompra(cuerpo) {
  const proveedorId = Number(cuerpo.proveedorId);
  const itemsRecibidos = Array.isArray(cuerpo.items) ? cuerpo.items : [];
  const pagarAhora = cuerpo.pagarAhora === true;
  const medio = cuerpo.medio;
  const nota = String(cuerpo.nota || '').trim().slice(0, 300) || null;

  if (!Number.isInteger(proveedorId)) return { error: 'Elegí el proveedor.' };
  if (itemsRecibidos.length < 1 || itemsRecibidos.length > 100) return { error: 'Agregá al menos un producto a la compra.' };
  if (pagarAhora && !MEDIOS_PAGO.includes(medio)) return { error: 'Elegí con qué se pagó.' };

  // Si el mismo producto viene dos veces, se suman las cantidades (con el último costo).
  const porProducto = new Map();
  for (const item of itemsRecibidos) {
    const productoId = Number(item.productoId);
    const cantidad = Number(item.cantidad);
    const costo = Math.round(Number(item.costo) * 100) / 100;
    if (!datosValidos(productoId, cantidad) || cantidad > 100000) {
      return { error: 'Cada producto necesita una cantidad entera mayor a 0.' };
    }
    if (!(costo > 0) || costo > 100000000) return { error: 'Cada producto necesita un costo mayor a $0.' };
    const anterior = porProducto.get(productoId);
    porProducto.set(productoId, { productoId, cantidad: cantidad + (anterior ? anterior.cantidad : 0), costo });
  }
  return { compra: { proveedorId, items: [...porProducto.values()], pagarAhora, medio, nota } };
}

// "Pagaste $X a Y", aclarando si se usó saldo a favor (o si lo cubrió todo).
function textoPago(pago) {
  if (pago.pagado === 0) return `Pagada entera con saldo a favor (${pesos.format(pago.usado)})`;
  const conSaldo = pago.usado ? ` (más ${pesos.format(pago.usado)} de saldo a favor)` : '';
  return `Pagaste ${pesos.format(pago.pagado)} a ${pago.proveedor}${conSaldo}`;
}

app.get('/proveedores', ruta('No se pudieron obtener los proveedores', async (req, res) => {
  res.json(await obtenerProveedores(req.negocioId));
}));

app.post('/proveedores', rutaConValidacion('No se pudo crear el proveedor', async (req, res) => {
  const { datos, error } = leerProveedor(req.body || {});
  if (error) return res.status(400).json({ error });
  await guardarProveedor(req.negocioId, null, datos);
  res.status(201).json({ mensaje: `Proveedor creado: ${datos.nombre}` });
}));

app.put('/proveedores/:id', rutaConValidacion('No se pudo guardar el proveedor', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(404).json({ error: 'Ese proveedor no existe.' });
  const { datos, error } = leerProveedor(req.body || {});
  if (error) return res.status(400).json({ error });
  await guardarProveedor(req.negocioId, id, datos);
  res.json({ mensaje: `Cambios guardados: ${datos.nombre}` });
}));

app.post('/proveedores/:id/saltar', rutaConValidacion('No se pudo saltar el pedido', async (req, res) => {
  const siguiente = await saltarPedido(req.negocioId, Number.parseInt(req.params.id, 10) || 0);
  res.json({ mensaje: 'Pedido salteado', proximoPedido: siguiente });
}));

app.get('/compras/pendientes', ruta('No se pudieron obtener las compras a pagar', async (req, res) => {
  res.json(await obtenerComprasPendientes(req.negocioId));
}));

app.get('/costos', ruta('No se pudieron obtener los costos', async (req, res) => {
  res.json(await obtenerUltimosCostos(req.negocioId));
}));

app.get('/compromisos', ruta('No se pudo calcular lo que hay que pagar', async (req, res) => {
  res.json(await obtenerCompromisos(req.negocioId));
}));

app.post('/compras', rutaConValidacion('No se pudo registrar la compra', async (req, res) => {
  const { compra, error } = leerCompra(req.body || {});
  if (error) return res.status(400).json({ error });
  const resultado = await registrarCompra(req.negocioId, compra);
  let mensaje = `Compra #${resultado.id} registrada: ${pesos.format(resultado.total)} a pagar`;
  if (resultado.pago) mensaje = `Compra #${resultado.id} registrada. ${textoPago(resultado.pago)}`;
  if (resultado.preciosNuevos.length) {
    mensaje += `. Precios actualizados: ${resultado.preciosNuevos.map((p) => `${p.nombre} ${pesos.format(p.ahora)}`).join(', ')}`;
  }
  res.status(201).json({ mensaje, compra: resultado });
}));

app.post('/compras/:id/pagar', rutaConValidacion('No se pudo registrar el pago', async (req, res) => {
  if (!MEDIOS_PAGO.includes(req.body?.medio)) return res.status(400).json({ error: 'Elegí con qué se pagó.' });
  const pago = await pagarCompra(req.negocioId, Number.parseInt(req.params.id, 10) || 0, req.body.medio);
  res.json({ mensaje: textoPago(pago) });
}));

// ---------- Exportar a Excel (para el contador) ----------

const NOMBRES_MEDIO = { efectivo: 'Efectivo', transferencia: 'Transferencia', debito: 'Débito', credito: 'Crédito', mercadopago: 'Mercado Pago' };
const FORMATO_PESOS = '"$"#,##0.00';

// Una hoja con encabezado en negrita, fila fija arriba, filtros y anchos de columna.
function agregarHoja(libro, nombre, columnas, filas) {
  const hoja = libro.addWorksheet(nombre, { views: [{ state: 'frozen', ySplit: 1 }] });
  hoja.columns = columnas.map(([titulo, clave, ancho, esPlata]) => ({
    header: titulo, key: clave, width: ancho, style: esPlata ? { numFmt: FORMATO_PESOS } : {},
  }));
  hoja.getRow(1).font = { bold: true };
  hoja.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFECD6DA' } };
  for (const fila of filas) hoja.addRow(fila);
  if (filas.length) hoja.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columnas.length } };
  return hoja;
}

app.get('/exportar', ruta('No se pudo armar el Excel', async (req, res) => {
  const mes = leerMes(req.query.mes);
  const [{ ventas, gastos, compras }, negocio] = await Promise.all([
    obtenerDatosExportacion(req.negocioId, mes),
    obtenerNegocio(req.negocioId),
  ]);
  const medios = (v) => (v.pagos || []).map((p) => NOMBRES_MEDIO[p.medio] || p.medio).join(' + ');
  const libro = new ExcelJS.Workbook();
  libro.creator = 'Sistema de stock';

  // Resumen del mes
  const porMedio = {};
  for (const v of ventas) for (const p of v.pagos || []) porMedio[p.medio] = (porMedio[p.medio] || 0) + p.monto;
  const totalVentas = ventas.reduce((suma, v) => suma + v.total, 0);
  const totalGastos = gastos.reduce((suma, g) => suma + g.monto, 0);
  const totalCompras = compras.reduce((suma, c) => suma + c.total, 0);
  const resumen = libro.addWorksheet('Resumen');
  resumen.columns = [{ width: 34 }, { width: 18, style: { numFmt: FORMATO_PESOS } }];
  resumen.addRow([`${negocio.nombre} · ${mes.slice(5)}/${mes.slice(0, 4)}`]).font = { bold: true, size: 13 };
  resumen.addRow(['Lo registrado en el sistema. Para facturación y declaraciones, consultá con tu contador.']).font = { italic: true, color: { argb: 'FF7B676B' } };
  resumen.addRow([]);
  resumen.addRow(['Ventas', totalVentas]).font = { bold: true };
  resumen.addRow(['Cantidad de ventas', ventas.length]).getCell(2).numFmt = '0';
  for (const [medio, monto] of Object.entries(porMedio)) resumen.addRow([`   ${NOMBRES_MEDIO[medio] || medio}`, monto]);
  resumen.addRow([]);
  resumen.addRow(['Gastos', totalGastos]).font = { bold: true };
  resumen.addRow(['Compras a proveedores', totalCompras]).font = { bold: true };

  agregarHoja(libro, 'Ventas', [
    ['Fecha', 'fecha', 12], ['Hora', 'hora', 8], ['N°', 'numero', 14], ['Productos', 'productos', 50],
    ['Medio de pago', 'medio', 22], ['Total', 'total', 14, true],
  ], ventas.map((v) => ({
    fecha: v.fecha, hora: v.hora, numero: v.pedido_id ? `Pedido #${v.pedido_id}` : `Venta #${v.id}`,
    productos: (v.items || []).map((i) => `${i.cantidad} ${i.nombre}`).join(', '), medio: medios(v), total: v.total,
  })));

  agregarHoja(libro, 'Productos vendidos', [
    ['Fecha', 'fecha', 12], ['Hora', 'hora', 8], ['N°', 'numero', 14], ['Producto', 'producto', 34],
    ['Categoría', 'categoria', 16], ['Cantidad', 'cantidad', 10], ['Precio unitario', 'precio', 16, true], ['Subtotal', 'subtotal', 14, true],
  ], ventas.flatMap((v) => (v.items || []).map((i) => ({
    fecha: v.fecha, hora: v.hora, numero: v.pedido_id ? `Pedido #${v.pedido_id}` : `Venta #${v.id}`,
    producto: i.nombre, categoria: i.categoria || '', cantidad: i.cantidad, precio: i.precio, subtotal: i.cantidad * i.precio,
  }))));

  agregarHoja(libro, 'Gastos', [
    ['Fecha', 'fecha', 12], ['Categoría', 'categoria', 28], ['Descripción', 'descripcion', 40],
    ['Medio de pago', 'medio', 16], ['Monto', 'monto', 14, true],
  ], gastos.map((g) => ({ ...g, descripcion: g.descripcion || '', medio: NOMBRES_MEDIO[g.medio] || g.medio })));

  agregarHoja(libro, 'Compras', [
    ['Fecha', 'fecha', 12], ['N°', 'numero', 12], ['Proveedor', 'proveedor', 30], ['Total', 'total', 14, true],
    ['Vence', 'vence', 12], ['Estado', 'estado', 12],
  ], compras.map((c) => ({ ...c, numero: `Compra #${c.id}`, estado: c.pagada ? 'Pagada' : 'A pagar' })));

  const archivo = `${slugDe(negocio.nombre)}-${mes}.xlsx`;
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${archivo}"`);
  await libro.xlsx.write(res);
  res.end();
}));

// ---------- Tope del monotributo ----------

app.get('/monotributo', ruta('No se pudo calcular el monotributo', async (req, res) => {
  res.json(await obtenerMonotributo(req.negocioId));
}));

app.put('/monotributo', ruta('No se pudo guardar el tope', async (req, res) => {
  const valor = req.body?.tope;
  const tope = valor === null || valor === '' || valor === undefined ? null : Math.round(Number(valor) * 100) / 100;
  if (tope !== null && !(tope > 0 && tope < 1e12)) {
    return res.status(400).json({ error: 'El tope tiene que ser un número mayor a 0 (o dejalo vacío para sacarlo).' });
  }
  await guardarTopeMonotributo(req.negocioId, tope);
  res.json({ mensaje: tope ? `Tope guardado: ${pesos.format(tope)} por año` : 'Tope borrado', ...(await obtenerMonotributo(req.negocioId)) });
}));

// ---------- Configuración de la tienda ----------

const COLOR_VALIDO = /^#[0-9a-fA-F]{6}$/;

function leerTienda(cuerpo) {
  const texto = (campo, largo) => String(cuerpo[campo] ?? '').trim().slice(0, largo) || null;
  const slug = slugDe(cuerpo.slug || '');
  const nombre = String(cuerpo.nombre || '').trim();
  const datos = {
    slug,
    activa: cuerpo.activa === true,
    nombre,
    titulo: texto('titulo', 100),
    bajada: texto('bajada', 250),
    logo_url: texto('logo_url', 500),
    portada_url: texto('portada_url', 500),
    color_principal: cuerpo.color_principal,
    color_fondo: cuerpo.color_fondo,
    color_texto: cuerpo.color_texto,
    estilo: cuerpo.estilo,
    whatsapp: texto('whatsapp', 40),
    instagram: texto('instagram', 60)?.replace(/^@/, '') || null,
    direccion: texto('direccion', 150),
    horarios: texto('horarios', 150),
    retiro: cuerpo.retiro === true,
    envio: cuerpo.envio === true,
    correo: cuerpo.correo === true,
    costo_envio: Math.round(Number(cuerpo.costo_envio || 0) * 100) / 100,
    zona_envio: texto('zona_envio', 100),
    texto_pago: texto('texto_pago', 250),
  };
  if (slug.length < 3) return { error: 'La dirección de la tienda tiene que tener al menos 3 letras o números.' };
  if (nombre.length < 2 || nombre.length > 80) return { error: 'El nombre de la tienda tiene que tener entre 2 y 80 caracteres.' };
  for (const campo of ['color_principal', 'color_fondo', 'color_texto']) {
    if (!COLOR_VALIDO.test(datos[campo] || '')) return { error: 'Elegí los colores con los selectores de color.' };
  }
  if (!['clasica', 'moderna', 'amable'].includes(datos.estilo)) return { error: 'Elegí un estilo de letra.' };
  for (const campo of ['logo_url', 'portada_url']) {
    if (datos[campo] && !URL_VALIDA.test(datos[campo])) return { error: 'Los links de logo y portada tienen que empezar con https://' };
  }
  if (!datos.retiro && !datos.envio && !datos.correo) return { error: 'Elegí al menos una forma de entrega.' };
  if (!(datos.costo_envio >= 0)) return { error: 'El costo de envío tiene que ser un número de 0 o más.' };
  return { datos };
}

app.get('/mi-tienda', ruta('No se pudo obtener la tienda', async (req, res) => {
  res.json(await obtenerTienda(req.negocioId));
}));

app.put('/mi-tienda', rutaConValidacion('No se pudo guardar la tienda', async (req, res) => {
  const { datos, error } = leerTienda(req.body || {});
  if (error) return res.status(400).json({ error });
  // En la demo, el link de la tienda queda fijo (es temporal y lo arma el sistema).
  if (req.demo) delete datos.slug;
  const tienda = await guardarTienda(req.negocioId, datos);
  res.json({ mensaje: tienda.activa ? 'Tienda guardada y abierta' : 'Tienda guardada (está cerrada al público)', tienda });
}));

// ---------- Reclamos a proveedores ----------

app.get('/compras/recientes', ruta('No se pudieron obtener las compras', async (req, res) => {
  res.json(await obtenerComprasRecientes(req.negocioId));
}));

app.get('/reclamos', ruta('No se pudieron obtener los reclamos', async (req, res) => {
  res.json(await obtenerReclamos(req.negocioId));
}));

app.post('/reclamos', rutaConValidacion('No se pudo registrar el reclamo', async (req, res) => {
  const cuerpo = req.body || {};
  const compraId = Number(cuerpo.compraId);
  const productoId = Number(cuerpo.productoId);
  const cantidad = Number(cuerpo.cantidad);
  const { motivo, resolucion } = cuerpo;
  const nota = String(cuerpo.nota || '').trim().slice(0, 300) || null;
  if (!Number.isInteger(compraId)) return res.status(400).json({ error: 'Elegí la compra.' });
  if (!datosValidos(productoId, cantidad)) return res.status(400).json({ error: 'Elegí el producto y una cantidad entera mayor a 0.' });
  if (!MOTIVOS_RECLAMO.includes(motivo)) return res.status(400).json({ error: 'Elegí qué pasó con la mercadería.' });
  if (!['descuento', 'reposicion'].includes(resolucion)) return res.status(400).json({ error: 'Elegí cómo lo resuelve el proveedor.' });
  const reclamo = await registrarReclamo(req.negocioId, { compraId, productoId, cantidad, motivo, resolucion, nota });
  const mensaje = resolucion === 'descuento'
    ? `Reclamo registrado: quedan ${pesos.format(reclamo.monto)} a favor con ${reclamo.proveedor}`
    : `Reclamo registrado: ${reclamo.proveedor} tiene que reponer ${cantidad} ${reclamo.producto}`;
  res.status(201).json({ mensaje });
}));

app.post('/reclamos/:id/reposicion', rutaConValidacion('No se pudo registrar la reposición', async (req, res) => {
  const reclamo = await recibirReposicion(req.negocioId, Number.parseInt(req.params.id, 10) || 0);
  res.json({ mensaje: `Reposición registrada: volvieron ${reclamo.cantidad} ${reclamo.producto} al stock` });
}));

// ---------- Pedidos de clientes y envíos ----------

// Texto opcional: recortado y, si queda vacío, null.
const textoOpcional = (valor, largo) => String(valor ?? '').trim().slice(0, largo) || null;

function leerPedido(cuerpo, { desdeTienda = false } = {}) {
  const clienteId = cuerpo.clienteId ? Number(cuerpo.clienteId) : null;
  const nombre = String(cuerpo.cliente?.nombre || '').trim();
  const telefono = textoOpcional(cuerpo.cliente?.telefono, 40);
  const entrega = cuerpo.entrega;
  const itemsRecibidos = Array.isArray(cuerpo.items) ? cuerpo.items : [];
  const fechaEntrega = FECHA_VALIDA.test(cuerpo.fechaEntrega || '') ? cuerpo.fechaEntrega : null;
  const costoEnvio = entrega === 'retiro' ? 0 : Math.round(Number(cuerpo.costoEnvio || 0) * 100) / 100;
  const pagado = cuerpo.pagado === true;
  const medio = cuerpo.medio;

  if (clienteId !== null && !Number.isInteger(clienteId)) return { error: 'Ese cliente no existe.' };
  if (!clienteId && (nombre.length < 2 || nombre.length > 100)) return { error: 'Escribí el nombre del cliente.' };
  if (!FORMAS_ENTREGA.includes(entrega)) return { error: 'Elegí cómo se entrega el pedido.' };
  if (itemsRecibidos.length < 1 || itemsRecibidos.length > 50) return { error: 'Agregá al menos un producto al pedido.' };
  if (!(costoEnvio >= 0)) return { error: 'El costo de envío tiene que ser un número de 0 o más.' };
  if (entrega !== 'retiro' && !String(cuerpo.direccion || '').trim()) return { error: 'Para enviarlo, cargá la dirección.' };
  if (entrega === 'correo' && !String(cuerpo.localidad || '').trim()) return { error: 'Para mandarlo por correo, cargá la localidad.' };
  // Por correo (fuera de la ciudad) se cobra todo antes de despachar, y no en efectivo.
  if (entrega === 'correo' && !pagado && !desdeTienda) return { error: 'Los envíos por correo se cobran completos antes de despacharlos.' };
  if (entrega === 'correo' && medio === 'efectivo') return { error: 'Un envío por correo no se puede cobrar en efectivo.' };
  if (pagado && !MEDIOS_PAGO.includes(medio)) return { error: 'Elegí con qué pagó el cliente.' };

  const porProducto = new Map();
  for (const item of itemsRecibidos) {
    const productoId = Number(item.productoId);
    const cantidad = Number(item.cantidad);
    if (!datosValidos(productoId, cantidad) || cantidad > 10000) {
      return { error: 'Cada producto necesita una cantidad entera mayor a 0.' };
    }
    porProducto.set(productoId, { productoId, cantidad: cantidad + (porProducto.get(productoId)?.cantidad || 0) });
  }

  return {
    pedido: {
      clienteId,
      cliente: { nombre, telefono },
      entrega,
      items: [...porProducto.values()],
      fechaEntrega,
      horario: textoOpcional(cuerpo.horario, 40),
      direccion: entrega === 'retiro' ? null : textoOpcional(cuerpo.direccion, 150),
      localidad: entrega === 'retiro' ? null : textoOpcional(cuerpo.localidad, 80),
      costoEnvio,
      correo: entrega === 'correo' ? textoOpcional(cuerpo.correo, 40) : null,
      diasEstimados: entrega === 'correo' ? textoOpcional(cuerpo.diasEstimados, 30) : null,
      pagado,
      medio: pagado ? medio : null,
      nota: textoOpcional(cuerpo.nota, 300),
    },
  };
}

const idDe = (req) => Number.parseInt(req.params.id, 10) || 0;
const NOMBRES_ESTADO = { preparando: 'en preparación', listo: 'listo', en_camino: 'en camino' };

app.get('/clientes', ruta('No se pudieron obtener los clientes', async (req, res) => {
  res.json(await obtenerClientes(req.negocioId));
}));

app.get('/pedidos', ruta('No se pudieron obtener los pedidos', async (req, res) => {
  res.json(await obtenerPedidos(req.negocioId));
}));

app.post('/pedidos', rutaConValidacion('No se pudo crear el pedido', async (req, res) => {
  const { pedido, error } = leerPedido(req.body || {});
  if (error) return res.status(400).json({ error });
  const creado = await crearPedido(req.negocioId, pedido);
  res.status(201).json({ mensaje: `Pedido #${creado.id} creado por ${pesos.format(creado.total)}`, pedido: creado });
}));

app.post('/pedidos/:id/avanzar', rutaConValidacion('No se pudo cambiar el estado', async (req, res) => {
  const estadoNuevo = await avanzarPedido(req.negocioId, idDe(req));
  res.json({ mensaje: `Pedido #${idDe(req)} ${NOMBRES_ESTADO[estadoNuevo]}`, estado: estadoNuevo });
}));

app.post('/pedidos/:id/cobrar', rutaConValidacion('No se pudo cobrar el pedido', async (req, res) => {
  if (!MEDIOS_PAGO.includes(req.body?.medio)) return res.status(400).json({ error: 'Elegí con qué pagó el cliente.' });
  const pedido = await cobrarPedido(req.negocioId, idDe(req), req.body.medio);
  res.json({ mensaje: `Pedido #${pedido.id} cobrado: ${pesos.format(pedido.total)}` });
}));

app.post('/pedidos/:id/entregar', rutaConValidacion('No se pudo entregar el pedido', async (req, res) => {
  const medio = req.body?.medio;
  if (medio !== undefined && medio !== null && !MEDIOS_PAGO.includes(medio)) {
    return res.status(400).json({ error: 'Elegí con qué pagó el cliente.' });
  }
  const pedido = await entregarPedido(req.negocioId, idDe(req), medio || null);
  const cobro = pedido.cobradoAhora ? ` y cobrado (${pesos.format(pedido.total)})` : '';
  res.json({ mensaje: `Pedido #${pedido.id} entregado${cobro}` });
}));

app.post('/pedidos/:id/cancelar', rutaConValidacion('No se pudo cancelar el pedido', async (req, res) => {
  const medio = req.body?.medioDevolucion || null;
  if (medio && !MEDIOS_PAGO.includes(medio)) return res.status(400).json({ error: 'Elegí cómo le devolviste la plata.' });
  const pedido = await cancelarPedido(req.negocioId, idDe(req), medio);
  const devolucion = pedido.pagado ? `: devolución de ${pesos.format(pedido.total)} registrada como gasto` : '';
  res.json({ mensaje: `Pedido #${pedido.id} cancelado${devolucion}` });
}));

app.put('/pedidos/:id/envio', rutaConValidacion('No se pudieron guardar los datos del envío', async (req, res) => {
  const cuerpo = req.body || {};
  await guardarEnvioPedido(req.negocioId, idDe(req), {
    correo: textoOpcional(cuerpo.correo, 40),
    seguimiento: textoOpcional(cuerpo.seguimiento, 60),
    diasEstimados: textoOpcional(cuerpo.diasEstimados, 30),
  });
  res.json({ mensaje: 'Datos del envío guardados' });
}));

// Cada media hora se borran las demos de más de 3 horas (por si alguien cerró sin tocar Salir).
async function limpiarDemos() {
  try {
    const borradas = await borrarDemosViejas(3);
    if (borradas) console.log(`Demos viejas borradas: ${borradas}`);
  } catch (error) {
    console.error('No se pudieron limpiar las demos:', error.message);
  }
}
limpiarDemos();
setInterval(limpiarDemos, 30 * 60 * 1000);

app.listen(PUERTO, () => {
  console.log(`Servidor prendido en http://localhost:${PUERTO}`);
});
