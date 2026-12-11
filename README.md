# Stock App · Control de stock para comercios

Sistema web para que un comercio chico sepa en todo momento **qué tiene, qué vendió y qué tiene que reponer**. Reemplaza la planilla de Excel o el cuaderno: se registran las ventas y la mercadería que llega, y el stock se actualiza solo.

Está armado con datos de una vinoteca de ejemplo, pero el diseño y el código están pensados para adaptarse a otros rubros.

**Demo:** [stock-app-ssrj.onrender.com](https://stock-app-ssrj.onrender.com)
Tocá **"Probar la demo"** en la pantalla de ingreso: se crea una vinoteca de prueba solo para vos, con dos semanas de ventas cargadas. Podés vender, cargar mercadería y crear productos; todo se borra al salir.
Corre en el plan gratuito de Render, así que la primera carga puede tardar unos 30 segundos mientras el servidor se despierta.

![Resumen del sistema](docs/resumen.png)

## Qué hace

- **Resumen del negocio:** valor del stock a precio de venta, unidades en depósito, productos para reponer y lo vendido en el día.
- **Gráfico de ventas** de los últimos 14 días.
- **Stock por producto** con un indicador de nivel: la barra muestra cuánto queda y la marca dorada, el mínimo. Si un producto baja del mínimo, se marca en rojo y aparece en "Para reponer".
- **Ventas con carrito:** varios productos por venta, cinco medios de pago (efectivo, transferencia, débito, crédito y Mercado Pago), pago dividido entre dos medios y cálculo del vuelto. Cada venta guarda el precio cobrado en ese momento.
- **Sección de ventas** con el detalle de cada una y el total del día por medio de pago.
- **Cargar mercadería** desde una ventana rápida, con validaciones: no deja vender más de lo que hay.
- **Reponer en un clic:** desde la lista de faltantes se carga la mercadería con la cantidad sugerida.
- **Historial de movimientos** con filtros por tipo (ventas, entradas, ajustes) y buscador.
- **Caja del día:** muestra cuánto efectivo debería haber (lo que había al abrir, más las ventas en efectivo, menos los gastos en efectivo). Al cerrar, se carga lo contado (escribiendo el total o contando cuántos billetes hay de cada uno) y el sistema avisa si sobra o falta plata.
- **Gastos con categorías propias:** el sistema trae categorías comunes (alquiler, servicios, sueldos...) y cada negocio puede crear las suyas.
- **Balance mensual,** del 1 al último día del mes: cuánto entró, cuánto salió y cuánto quedó, comparado con el mes anterior, con gastos por categoría, ventas por medio de pago, gráfico día a día y el margen de lo vendido según el precio de costo.
- **Proveedores y compras programadas:** cada proveedor tiene su día de pedido (cada semana, cada 2 semanas o cada mes), un monto estimado y su plazo de pago. El sistema muestra los próximos pedidos y las compras a pagar, y avisa si lo que hay que pagar en los próximos 7 días supera lo que entra en promedio por semana.
- **Recibir mercadería de un proveedor:** se cargan los productos que llegaron y lo que costó cada uno. Suma al stock, actualiza el precio de costo y queda para pagar (o se paga en el momento). Al pagarla, se registra sola como gasto de Mercadería en la caja.
- **Pedidos de clientes y envíos:** tablero con los pedidos en curso por estado (nuevo, preparando, listo, en camino), un bloque "Para hoy" con lo urgente y el historial de entregados y cancelados. Tres formas de entrega: retiro en el local, envío en la ciudad (con costo opcional) y correo (con código de seguimiento y cobro por adelantado). Los productos quedan reservados hasta la entrega, el cobro entra en la caja como una venta el día que se cobra, y cada pedido tiene un botón de WhatsApp con el mensaje armado según la etapa. Incluye hoja de reparto para imprimir.
- **Tienda online conectada al stock:** cada negocio tiene su tienda en `/tienda/<nombre>`, con su marca (colores, estilo de letra, logo, portada y textos) configurable desde la sección "Mi tienda", sin tocar código. Muestra el stock disponible en tiempo real; las compras entran solas al tablero de Pedidos (marcadas como "Tienda") y reservan el stock. El cliente termina el pedido con un botón de WhatsApp para coordinar el pago. Si un producto no tiene foto, la tienda dibuja una ilustración.
- **Exportar el mes a Excel para el contador:** un archivo con resumen por medio de pago, ventas (fecha, hora, productos y medio de pago), productos vendidos, gastos y compras. El sistema registra; qué y cómo se factura lo decide el comercio con su contador.
- **Aviso del tope del monotributo:** se carga el tope anual de la categoría y el balance muestra cuánto se vendió en los últimos 12 meses, con aviso al acercarse (80%) y al pasarse.
- **Reclamos a proveedores:** si algo llega roto, vencido, de menos o equivocado, se registra sobre la compra (por ejemplo, 1 botella de una caja de 6). Sale del stock y el proveedor lo descuenta (queda saldo a favor que se usa solo en el próximo pago) o lo repone (vuelve al stock cuando lo trae).
- **Productos con margen:** costo + margen % calcula el precio de venta (o al revés, si se escribe el precio a mano). Si el producto mantiene su margen, cuando llega mercadería con otro costo el precio de venta se actualiza solo, y al recibirla se ve cuánto subió el costo.
- **Alta y edición de productos** con categoría, costo, margen, precio de venta y stock mínimo.
- **Login propio** con sesiones y límite de intentos.
- **Demo pública aislada:** cada visitante recibe su propio negocio temporal, que se borra al salir o a las pocas horas, sin tocar los datos reales.

| | |
|---|---|
| ![Pantalla de login](docs/login.png) | ![Registrar una venta](docs/venta.png) |
| ![Caja del día](docs/caja.png) | ![Balance del mes](docs/balance.png) |
| ![Proveedores y compras](docs/proveedores.png) | ![Pedidos](docs/pedidos.png) |
| ![Tienda online](docs/tienda.png) | ![Configuración de la tienda](docs/mi-tienda.png) |
| ![Historial de movimientos](docs/movimientos.png) | |

## Tecnologías

- **Frontend:** HTML, CSS y JavaScript, sin frameworks.
- **Backend:** Node.js y Express, con una API REST.
- **Base de datos:** PostgreSQL, con la librería `pg`.
- **Deploy:** servidor en Render y base de datos en Neon.
- **Seguridad:** sesiones con cookies firmadas (HMAC), límite de intentos de login con `express-rate-limit`, consultas parametrizadas y variables de entorno para los datos sensibles.

## Cómo está armado

```
Navegador (public/)  ──fetch──▶  Servidor Express (server.js)  ──SQL──▶  PostgreSQL (db.js)
```

Algunas decisiones del diseño:

- **El stock no se guarda, se calcula.** Cada venta, entrada o ajuste es un movimiento, y el stock de un producto es la suma de sus movimientos. Así hay un historial completo y nunca se "pisa" un número a mano. Las correcciones se hacen con un movimiento de tipo `ajuste`.
- **El cierre de caja se calcula en el servidor:** la página muestra la diferencia en vivo, pero el número que se guarda lo vuelve a calcular el servidor con los datos de la base.
- **La tienda es pública pero no confía en el visitante:** el costo de envío, los precios y si el pedido está pagado los decide el servidor, y la tienda tiene límite de pedidos por persona.
- **Stock reservado:** lo que está en un pedido en curso no se puede vender en el mostrador; se calcula a partir de los pedidos activos, no se guarda en un campo aparte.
- **Una compra pagada es una compra con su gasto:** no hay un campo "pagada" que pueda quedar desactualizado. Si se borra el gasto del pago, la compra vuelve sola a "a pagar".
- **Validaciones en el servidor,** no solo en la página: cantidades enteras y positivas, que el producto exista, que haya stock suficiente y que los pagos sumen el total.
- **Cada venta es una transacción:** los productos, el stock y los pagos se guardan todos juntos o no se guarda nada, y los productos se bloquean mientras se registra la venta para que dos ventas simultáneas no vendan el mismo stock.
- **Consultas parametrizadas** (`$1`, `$2`) en todas las consultas, para evitar inyección SQL.
- **La página escapa todo el texto** que muestra, así un nombre de producto con código no se ejecuta.
- **Hora de Argentina** en la base, para que "hoy" y el gráfico usen el día de acá aunque el servidor esté en otro país.
- **Preparado para varios negocios:** cada producto pertenece a un negocio (`negocio_id`).
- **Colores en variables de CSS,** para adaptar la identidad a otro negocio cambiando pocas líneas.

## Correrlo en tu compu

Necesitás [Node.js](https://nodejs.org) y [PostgreSQL](https://www.postgresql.org).

```bash
git clone https://github.com/GeroVilche/Stock-App.git
cd Stock-App
npm install
```

1. Creá una base de datos vacía (por ejemplo `stock`) y corré el archivo [`db/esquema.sql`](db/esquema.sql). Crea todas las tablas y carga datos de ejemplo. (Las bases que ya existían se actualizan con los archivos de [`db/migraciones`](db/migraciones).)
2. Copiá `.env.example` como `.env` y completá tus datos.
3. Prendé el servidor:

```bash
npm start
```

4. Entrá a `http://localhost:3000` con el usuario y la contraseña que pusiste en el `.env`.

## Próximos pasos

- Venta con lector de código de barras y con la cámara del celular (para kioscos).
- Demo adaptada a cada rubro.
- Importar productos desde Excel.
- Cobro con Mercado Pago en la tienda y conexión con el posnet Point.
- Variantes de producto (talle y color) para comercios de ropa.
- División de ganancias entre socios.

## Autor

**Gerónimo Vilche**, desarrollador full stack junior, Tandil, Argentina.
[GitHub](https://github.com/GeroVilche) · [Portfolio](https://gerovilche.github.io/Portfolio/) · [LinkedIn](https://www.linkedin.com/in/geronimo-vilche-160ab4274/)
