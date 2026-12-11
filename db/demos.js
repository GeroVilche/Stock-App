// Datos de las demos por rubro. Cada visitante elige un rubro y recibe un negocio de prueba
// armado con estos datos (lo arma crearNegocioDemo, en db.js). Sumar un rubro = sumar un bloque acá.
//
// Los códigos de barras son reales (sacados de Open Food Facts): en la recorrida, el comerciante
// puede escanear un producto de su mostrador y verlo aparecer. Los precios son de ejemplo.

// Qué secciones ve cada rubro. 'general' (los negocios reales, por ahora) ve todo.
const MODULOS_POR_RUBRO = {
  general: ['pedidos', 'tienda'],
  vinoteca: ['pedidos', 'tienda'],
  kiosco: [],
  almacen: ['pedidos'],
  distribuidora: ['pedidos'],
  petshop: ['pedidos', 'tienda'],
};

// Gastos fijos que tiene cualquier comercio: [categoría, descripción, medio, monto, cuándo]
// "cuándo" es SQL: algunos van a principio de mes y otros hace unos días.
const PRINCIPIO_DE_MES = (dias, horas) => `date_trunc('month', NOW()) + interval '${dias} days ${horas} hours'`;
const HACE = (texto) => `NOW() - interval '${texto}'`;

const DEMOS = {
  vinoteca: {
    nombre: 'Vinoteca de prueba',
    etiqueta: 'Vinoteca',
    // Ventas por día: [mínimo, máximo], hasta cuántos productos distintos y cuántas unidades de cada uno.
    ventas: { porDia: [1, 3], productos: 3, unidades: 2 },
    // [nombre, categoría, costo, precio, mínimo, stock inicial, código de barras, descripción (para la tienda)]
    productos: [
      ['Malbec Reserva 750ml', 'Tintos', 4500, 7900, 6, 30, null, 'Mendoza. Frutos rojos maduros, 12 meses en roble.'],
      ['Cabernet Sauvignon 750ml', 'Tintos', 4200, 7400, 6, 11, null, 'Valle de Uco. Pimiento rojo, taninos firmes.'],
      ['Bonarda Joven 750ml', 'Tintos', 2600, 4800, 8, 26, null, 'Joven y frutado, para el día a día.'],
      ['Pinot Noir Patagonia 750ml', 'Tintos', 7800, 13900, 4, 10, null, 'Patagonia. Liviano, elegante, frutos rojos frescos.'],
      ['Torrontés Salta 750ml', 'Blancos', 3100, 5600, 6, 10, null, 'Cafayate. Floral y fresco, ideal para empanadas.'],
      ['Chardonnay Barrica 750ml', 'Blancos', 5400, 9600, 4, 12, null, 'Con paso por barrica: manteca y vainilla suaves.'],
      ['Rosado de Malbec 750ml', 'Rosados', 3300, 6200, 4, 11, null, 'Rosado seco y frutado, para el verano.'],
      ['Espumante Brut Nature', 'Espumantes', 5200, 9200, 5, 9, null, 'Método tradicional, burbuja fina y seca.'],
    ],
    // Estas categorías mantienen su margen: si cambia el costo, el precio se actualiza solo.
    margenFijo: ['Tintos'],
    // Una pérdida de stock para que se vea en Movimientos: [producto, nota]
    ajuste: [4, 'Botella rota'],
    gastos: [
      ['Alquiler', 'Alquiler del local', 'transferencia', 350000, PRINCIPIO_DE_MES(0, 10)],
      ['Contador', 'Honorarios del mes', 'transferencia', 45000, PRINCIPIO_DE_MES(2, 11)],
      ['Servicios (luz, agua, internet)', 'Luz', 'debito', 38000, HACE('6 days 3 hours')],
      ['Insumos (bolsas, limpieza)', 'Bolsas y papel de regalo', 'efectivo', 12000, HACE('3 days 2 hours')],
      ['Insumos (bolsas, limpieza)', 'Artículos de limpieza', 'efectivo', 6500, HACE('1 day 4 hours')],
    ],
    // [nombre, teléfono, frecuencia, próximo pedido en (días), monto estimado, días para pagar]
    proveedores: [
      ['Distribuidora Andes', '249 412-3456', 'semanal', 3, 55000, 0],
      ['Bodega Patagonia', '299 455-7788', 'quincenal', 2, 90000, 15],
      ['Espumantes del Sur', '261 430-1122', 'mensual', 12, 60000, 30],
    ],
    // [proveedor, hace cuánto, días para pagar, pagada, [[producto, cantidad, costo]]]
    compras: [
      [0, '4 days 5 hours', 0, true, [[0, 12, 4500]]],
      [1, '12 days 3 hours', 15, false, [[3, 4, 7800], [5, 6, 5400]]],
    ],
    // [compra, producto, motivo, resolución, hace cuánto, nota]
    reclamos: [
      [0, 0, 'roto', 'reposicion', '4 days 2 hours', 'llegó roto'],
      [1, 5, 'roto', 'descuento', '11 days 5 hours', 'llegó roto'],
    ],
    clientes: [
      ['Juan Pérez', '249 455-1020', 'Av. Santamarina 820', 'Tandil'],
      ['Ana Gómez', '2281 43-5566', 'Belgrano 455', 'Azul'],
      ['Lucía Ruiz', '249 461-7788', null, 'Tandil'],
      ['Marcos Díaz', '249 430-2211', null, 'Tandil'],
      ['Sofía Lima', '223 512-3344', 'Güemes 2900', 'Mar del Plata'],
      ['Carla Benítez', '249 448-9900', 'Pinto 1150', 'Tandil'],
    ],
    // cliente, estado, entrega, creado hace, entrega en (días), horario, [[producto, cantidad]], envío,
    // [medio, cobrado hace] o null, [correo, seguimiento, demora] o null, cerrado hace
    pedidos: [
      [4, 'en_camino', 'correo', '3 days', null, null, [[3, 2]], 6500, ['mercadopago', '3 days'], ['Andreani', 'AR-48213-0', '3 a 5 días hábiles'], null],
      [3, 'listo', 'retiro', '1 day 3 hours', 1, 'después de las 18', [[1, 3]], 0, null, null, null],
      [2, 'preparando', 'retiro', '5 hours', 0, '18 h', [[7, 1]], 0, ['mercadopago', '5 hours'], null, null],
      [0, 'nuevo', 'envio', '2 hours', 0, 'a la tarde', [[0, 2], [6, 1]], 0, null, null, null],
      [1, 'nuevo', 'correo', '1 hour', null, null, [[2, 6]], 7800, ['transferencia', '1 hour'], ['Correo Argentino', null, '4 a 6 días hábiles'], null],
      [5, 'entregado', 'envio', '6 days', -5, null, [[0, 2]], 0, ['efectivo', '5 days 2 hours'], null, '5 days 2 hours'],
      [0, 'entregado', 'retiro', '9 days', -8, null, [[5, 1], [0, 1]], 0, ['transferencia', '9 days'], null, '8 days 4 hours'],
      [2, 'cancelado', 'retiro', '4 days', -3, null, [[6, 2]], 0, null, null, '3 days'],
    ],
    tienda: {
      titulo: 'Vinos elegidos uno por uno, en Tandil.',
      bajada: 'Pedí online y retiralo en el local, o te lo llevamos a tu casa. Envíos sin cargo dentro de la ciudad.',
      whatsapp: '249 400-1122', instagram: 'vinotecadeprueba', direccion: 'Pinto 450, Tandil',
      horarios: 'Lunes a sábados de 10 a 20',
    },
  },

  kiosco: {
    nombre: 'Kiosco de prueba',
    etiqueta: 'Kiosco',
    ventas: { porDia: [9, 16], productos: 3, unidades: 2 },
    productos: [
      ['Alfajor Jorgito 55 g', 'Alfajores', 550, 900, 12, 105, '77905741'],
      ['Alfajor Terrabusi 50 g', 'Alfajores', 620, 1000, 12, 79, '77939234'],
      ['Alfajor Tofi negro 46 g', 'Alfajores', 560, 900, 12, 66, '7790040116610'],
      ['Alfajor Bon o Bon 60 g', 'Alfajores', 740, 1200, 10, 52, '7790040614000'],
      ['Alfajor Cachafaz mousse 50 g', 'Alfajores', 1450, 2300, 6, 30, '77930057'],
      ['Coca-Cola 500 ml', 'Bebidas', 1250, 2000, 18, 105, '77716064'],
      ['Coca-Cola 1,5 l', 'Bebidas', 2300, 3600, 8, 44, '7790895005138'],
      ['Aquarius pera 500 ml', 'Bebidas', 1050, 1700, 10, 52, '7790895640445'],
      ['Gatorade naranja 500 ml', 'Bebidas', 1400, 2200, 8, 39, '7792170042012'],
      ['Cerveza Quilmes lata 354 ml', 'Bebidas', 1100, 1800, 12, 66, '7792798011018'],
      ['Menthoplus ácidos cherry', 'Golosinas', 420, 700, 15, 88, '77944405'],
      ['Galletitas Oreo 117 g', 'Galletitas', 1100, 1800, 8, 44, '7622300864934'],
    ],
    margenFijo: ['Alfajores', 'Golosinas'],
    ajuste: [5, 'Botella pinchada'],
    gastos: [
      ['Alquiler', 'Alquiler del local', 'transferencia', 280000, PRINCIPIO_DE_MES(0, 10)],
      ['Servicios (luz, agua, internet)', 'Luz (heladeras)', 'debito', 64000, HACE('8 days 3 hours')],
      ['Servicios (luz, agua, internet)', 'Internet', 'debito', 22000, HACE('5 days 2 hours')],
      ['Insumos (bolsas, limpieza)', 'Bolsitas y rollos de posnet', 'efectivo', 9000, HACE('2 days 5 hours')],
    ],
    proveedores: [
      ['Coca-Cola (preventista)', '249 412-0011', 'semanal', 2, 120000, 0],
      ['Distribuidora de golosinas Centro', '249 430-5566', 'semanal', 4, 150000, 7],
      ['Cervecería (distribuidor)', '249 440-7788', 'quincenal', 9, 80000, 15],
    ],
    compras: [
      [0, '5 days 4 hours', 0, true, [[5, 24, 1250], [6, 12, 2300], [7, 12, 1050]]],
      [1, '3 days 6 hours', 7, false, [[0, 24, 550], [1, 24, 620], [10, 30, 420]]],
    ],
    reclamos: [
      [0, 5, 'roto', 'reposicion', '5 days 2 hours', 'botella pinchada'],
    ],
    clientes: [],
    pedidos: [],
    tienda: null,
  },

  almacen: {
    nombre: 'Almacén de prueba',
    etiqueta: 'Almacén',
    ventas: { porDia: [6, 11], productos: 3, unidades: 2 },
    productos: [
      ['Yerba Playadito 500 g', 'Almacén', 3000, 4700, 8, 72, '7793704000911'],
      ['Yerba Amanda 500 g', 'Almacén', 2700, 4200, 8, 60, '7792710000021'],
      ['Leche La Serenísima entera 1 l', 'Lácteos', 1050, 1600, 12, 90, '7790742357502'],
      ['Leche La Serenísima liviana 1 l', 'Lácteos', 1100, 1700, 8, 54, '7790742335609'],
      ['Dulce de leche La Serenísima 250 g', 'Lácteos', 1500, 2300, 6, 36, '7790742104205'],
      ['Casancrem light 480 g', 'Lácteos', 3200, 4900, 4, 24, '7791337003378'],
      ['Fideos Matarazzo nidos fettuccine 500 g', 'Almacén', 1100, 1700, 10, 72, '7790070318671'],
      ['Fideos Matarazzo penne rigate 500 g', 'Almacén', 1100, 1700, 10, 60, '7790070318633'],
      ['Arroz Dos Hermanos largo fino', 'Almacén', 1250, 1900, 8, 54, '7790503198474'],
      ['Puré de papas Maggi 125 g', 'Almacén', 850, 1300, 6, 36, '7613034497062'],
      ['Galletitas Granix Granovita 140 g', 'Galletitas', 1250, 1900, 6, 36, '7790045000860'],
      ['Coca-Cola 1,5 l', 'Bebidas', 2300, 3600, 8, 60, '7790895005138'],
      ['Jugo Cepita manzana 1 l', 'Bebidas', 1450, 2200, 6, 36, '7790895647017'],
    ],
    margenFijo: ['Almacén'],
    ajuste: [2, 'Vencida'],
    gastos: [
      ['Alquiler', 'Alquiler del local', 'transferencia', 300000, PRINCIPIO_DE_MES(0, 10)],
      ['Servicios (luz, agua, internet)', 'Luz (heladera y freezer)', 'debito', 58000, HACE('7 days 3 hours')],
      ['Insumos (bolsas, limpieza)', 'Bolsas', 'efectivo', 11000, HACE('4 days 2 hours')],
      ['Otros', 'Nafta del reparto', 'efectivo', 15000, HACE('2 days 6 hours')],
    ],
    proveedores: [
      ['Mayorista del Centro', '249 420-3344', 'semanal', 3, 250000, 0],
      ['Lácteos (reparto)', '249 455-9911', 'semanal', 1, 90000, 7],
      ['Coca-Cola (preventista)', '249 412-0011', 'quincenal', 8, 70000, 0],
    ],
    compras: [
      [0, '6 days 4 hours', 0, true, [[0, 12, 3000], [6, 12, 1100], [8, 12, 1250]]],
      [1, '2 days 7 hours', 7, false, [[2, 24, 1050], [4, 6, 1500]]],
    ],
    reclamos: [
      [1, 2, 'vencido', 'descuento', '2 days 6 hours', 'llegó vencida'],
    ],
    clientes: [
      ['Marta Sosa', '249 455-2030', 'Sarmiento 640', 'Tandil'],
      ['Raúl Medina', '249 461-4455', 'Chacabuco 1220', 'Tandil'],
      ['Elena Paz', '249 430-8877', 'Rivadavia 310', 'Tandil'],
    ],
    pedidos: [
      [0, 'nuevo', 'envio', '1 hour', 0, 'antes de las 12', [[0, 1], [2, 3], [6, 2]], 0, null, null, null],
      [1, 'preparando', 'envio', '3 hours', 0, 'a la tarde', [[11, 2], [8, 1]], 0, ['transferencia', '3 hours'], null, null],
      [2, 'entregado', 'envio', '3 days', -3, null, [[2, 2], [4, 1], [9, 1]], 0, ['efectivo', '3 days'], null, '3 days'],
    ],
    tienda: null,
  },

  distribuidora: {
    nombre: 'Distribuidora de prueba',
    etiqueta: 'Distribuidora',
    ventas: { porDia: [1, 3], productos: 3, unidades: 4 },
    productos: [
      ['Coca-Cola 2,25 l (pack x 6)', 'Gaseosas', 30000, 39000, 10, 40],
      ['Sprite 2,25 l (pack x 6)', 'Gaseosas', 27000, 35000, 6, 24],
      ['Agua mineral 2 l (pack x 6)', 'Aguas', 9500, 13000, 8, 30],
      ['Cerveza Quilmes lata 473 ml (x 24)', 'Cervezas', 42000, 54000, 6, 20],
      ['Cerveza Brahma lata 473 ml (x 24)', 'Cervezas', 39000, 50000, 6, 16],
      ['Fernet Branca 750 ml (caja x 6)', 'Aperitivos', 78000, 96000, 3, 10],
      ['Vino tinto tetra 1 l (caja x 12)', 'Vinos', 24000, 31000, 5, 18],
      ['Energizante Speed 250 ml (x 24)', 'Energizantes', 33000, 43000, 4, 12],
    ],
    margenFijo: ['Gaseosas', 'Aguas'],
    ajuste: [2, 'Pack roto en el depósito'],
    gastos: [
      ['Alquiler', 'Alquiler del depósito', 'transferencia', 450000, PRINCIPIO_DE_MES(0, 10)],
      ['Sueldos', 'Repartidor (quincena)', 'transferencia', 380000, PRINCIPIO_DE_MES(1, 12)],
      ['Otros', 'Gasoil del camión', 'debito', 95000, HACE('3 days 4 hours')],
      ['Servicios (luz, agua, internet)', 'Luz del depósito', 'debito', 47000, HACE('6 days 2 hours')],
    ],
    proveedores: [
      ['Embotelladora (Coca-Cola)', '11 4321-0000', 'semanal', 2, 1200000, 15],
      ['Cervecería Quilmes', '11 4349-1111', 'quincenal', 6, 900000, 30],
      ['Bodegas y licores', '261 420-3030', 'mensual', 18, 600000, 30],
    ],
    compras: [
      [0, '6 days 5 hours', 15, false, [[0, 20, 30000], [1, 12, 27000], [2, 20, 9500]]],
      [1, '9 days 3 hours', 30, true, [[3, 10, 42000], [4, 8, 39000]]],
    ],
    reclamos: [
      [0, 1, 'roto', 'reposicion', '6 days 2 hours', 'pack con botellas golpeadas'],
    ],
    clientes: [
      ['Kiosco El Paso', '249 455-1001', 'Av. España 900', 'Tandil'],
      ['Almacén Doña Rosa', '249 461-2002', 'Paz 1450', 'Tandil'],
      ['Bar La Esquina', '249 430-3003', '9 de Julio 500', 'Tandil'],
      ['Despensa Los Pinos', '2292 45-4004', 'San Martín 120', 'Gardey'],
    ],
    pedidos: [
      [0, 'nuevo', 'envio', '2 hours', 1, 'a la mañana', [[0, 3], [2, 2]], 0, null, null, null],
      [2, 'listo', 'envio', '1 day', 0, 'antes de las 19', [[3, 4], [5, 1]], 0, null, null, null],
      [1, 'en_camino', 'envio', '1 day 4 hours', 0, null, [[0, 2], [6, 2]], 0, ['transferencia', '1 day'], null, null],
      [3, 'nuevo', 'envio', '5 hours', 2, 'martes (reparto a Gardey)', [[0, 2], [1, 1], [7, 1]], 8000, null, null, null],
      [0, 'entregado', 'envio', '7 days', -6, null, [[0, 4], [3, 2]], 0, ['efectivo', '6 days'], null, '6 days'],
      [2, 'entregado', 'envio', '4 days', -3, null, [[4, 3], [5, 1]], 0, ['transferencia', '3 days'], null, '3 days'],
    ],
    tienda: null,
  },

  petshop: {
    nombre: 'Pet shop de prueba',
    etiqueta: 'Pet shop',
    ventas: { porDia: [3, 6], productos: 2, unidades: 1 },
    productos: [
      ['Alimento perro adulto 15 kg', 'Alimento perros', 38000, 52000, 4, 15, null, 'Croquetas para perros adultos de todas las razas.'],
      ['Alimento perro cachorro 3 kg', 'Alimento perros', 11000, 15500, 4, 13, null, 'Para cachorros hasta 12 meses.'],
      ['Alimento gato adulto 7,5 kg', 'Alimento gatos', 26000, 36000, 3, 10, null, 'Con taurina, para gatos adultos.'],
      ['Alimento gato castrado 3 kg', 'Alimento gatos', 12500, 17500, 3, 10, null, 'Ayuda a mantener el peso ideal.'],
      ['Piedras sanitarias 4 kg', 'Higiene', 3200, 4800, 8, 26, null, 'Aglomerantes, controlan el olor.'],
      ['Pipeta antipulgas perro mediano', 'Salud', 6500, 9800, 5, 15, null, 'Protección por 30 días contra pulgas y garrapatas.'],
      ['Collar regulable nylon', 'Accesorios', 2800, 4500, 4, 13, null, 'Varios colores. Talle M.'],
      ['Juguete hueso de goma', 'Accesorios', 1900, 3200, 4, 15, null, 'Resistente, para perros medianos.'],
      ['Snacks dentales perro', 'Alimento perros', 2100, 3300, 6, 20, null, 'Ayudan a la limpieza de los dientes.'],
    ],
    margenFijo: ['Alimento perros', 'Alimento gatos'],
    ajuste: [4, 'Bolsa rota'],
    gastos: [
      ['Alquiler', 'Alquiler del local', 'transferencia', 320000, PRINCIPIO_DE_MES(0, 10)],
      ['Servicios (luz, agua, internet)', 'Luz', 'debito', 31000, HACE('6 days 3 hours')],
      ['Otros', 'Nafta del reparto', 'efectivo', 18000, HACE('2 days 4 hours')],
      ['Insumos (bolsas, limpieza)', 'Bolsas', 'efectivo', 7000, HACE('1 day 3 hours')],
    ],
    proveedores: [
      ['Distribuidora de alimentos balanceados', '249 420-6060', 'semanal', 3, 280000, 15],
      ['Accesorios Mascotas Mayorista', '11 4555-1212', 'mensual', 14, 90000, 30],
    ],
    compras: [
      [0, '5 days 4 hours', 15, false, [[0, 6, 38000], [2, 4, 26000], [4, 10, 3200]]],
      [1, '12 days 2 hours', 30, true, [[6, 6, 2800], [7, 8, 1900]]],
    ],
    reclamos: [
      [0, 4, 'roto', 'descuento', '5 days 2 hours', 'bolsa rota'],
    ],
    clientes: [
      ['Laura Fernández', '249 455-7070', 'Av. Colón 1500', 'Tandil'],
      ['Diego Romero', '249 461-8080', 'Maipú 780', 'Tandil'],
      ['Paula Herrera', '249 430-9090', null, 'Tandil'],
      ['Germán Ortiz', '2281 44-1010', 'Moreno 300', 'Azul'],
    ],
    pedidos: [
      [0, 'nuevo', 'envio', '1 hour', 0, 'a la tarde', [[0, 1]], 0, null, null, null],
      [1, 'preparando', 'envio', '4 hours', 0, 'después de las 17', [[2, 1], [4, 2]], 0, ['transferencia', '4 hours'], null, null],
      [2, 'listo', 'retiro', '1 day', 0, null, [[5, 1], [8, 2]], 0, ['mercadopago', '1 day'], null, null],
      [3, 'en_camino', 'correo', '2 days', null, null, [[3, 1]], 5500, ['mercadopago', '2 days'], ['Andreani', 'AR-55120-7', '2 a 4 días hábiles'], null],
      [0, 'entregado', 'envio', '8 days', -7, null, [[0, 1], [8, 1]], 0, ['efectivo', '7 days'], null, '7 days'],
    ],
    tienda: {
      titulo: 'Todo para tu mascota, con envío en Tandil.',
      bajada: 'Alimentos, accesorios y salud. Pedí online y te lo llevamos a tu casa el mismo día.',
      whatsapp: '249 400-3344', instagram: 'petshopdeprueba', direccion: 'Av. Colón 1200, Tandil',
      horarios: 'Lunes a sábados de 9 a 20',
    },
  },
};

module.exports = { DEMOS, MODULOS_POR_RUBRO };
