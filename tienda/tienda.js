// Tienda online: lee la configuración y los productos del negocio desde el sistema de stock,
// y manda los pedidos al tablero de Pedidos.

const $ = (selector) => document.querySelector(selector);
const slug = location.pathname.split('/').filter(Boolean)[1] || '';
const dinero = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 });

const estado = { config: null, productos: [], categoria: 'Todo', carrito: {}, entrega: null };

function esc(texto) {
  return String(texto ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

// ---------- Marca: colores y tipografías de la configuración ----------

const ESTILOS = {
  clasica: { titulos: 'Spectral', texto: 'Instrument Sans', peso: 600, url: 'family=Spectral:wght@500;600&family=Instrument+Sans:wght@400;500;600' },
  moderna: { titulos: 'Bricolage Grotesque', texto: 'Instrument Sans', peso: 700, url: 'family=Bricolage+Grotesque:wght@600;700&family=Instrument+Sans:wght@400;500;600' },
  amable: { titulos: 'Fredoka', texto: 'Nunito', peso: 600, url: 'family=Fredoka:wght@500;600&family=Nunito:wght@400;600;700' },
};

function aplicarMarca(config) {
  const raiz = document.documentElement.style;
  raiz.setProperty('--principal', config.color_principal);
  raiz.setProperty('--fondo', config.color_fondo);
  raiz.setProperty('--texto', config.color_texto);
  const estilo = ESTILOS[config.estilo] || ESTILOS.clasica;
  raiz.setProperty('--fuente-titulos', `'${estilo.titulos}', Georgia, serif`);
  raiz.setProperty('--fuente-texto', `'${estilo.texto}', system-ui, sans-serif`);
  raiz.setProperty('--peso-titulos', estilo.peso);
  // Texto sobre el color principal: blanco o casi negro, el que se lea mejor.
  raiz.setProperty('--sobre-principal', esClaro(config.color_principal) ? '#1d1517' : '#ffffff');
  const fuentes = document.createElement('link');
  fuentes.rel = 'stylesheet';
  fuentes.href = `https://fonts.googleapis.com/css2?${estilo.url}&display=swap`;
  document.head.append(fuentes);
  document.title = config.nombre;
}

function esClaro(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return (r * 299 + g * 587 + b * 114) / 1000 > 160;
}

// ---------- Ilustración cuando el producto no tiene foto ----------

// Para vinos, una botella del color del vino; para el resto, la inicial del producto.
const TIPOS_VINO = [
  [/espum|champ|brut/i, '#cdb86a', true],
  [/rosad/i, '#e2949e', false],
  [/blanc|torront|chardon|sauvignon blanc/i, '#d8c07a', false],
  [/tint|malbec|cabernet|bonarda|pinot|merlot|syrah|vino/i, '#5d1627', false],
];

function botella(color, conCapsula) {
  return `<svg viewBox="0 0 60 240" aria-hidden="true">
    <path d="M24 0h12v52c0 12 18 20 18 40v138a10 10 0 0 1-10 10H16A10 10 0 0 1 6 230V92c0-20 18-28 18-40Z" fill="${color}"/>
    <path d="M24 0h12v52c0 12 18 20 18 40v138a10 10 0 0 1-10 10H16A10 10 0 0 1 6 230V92c0-20 18-28 18-40Z" fill="none" stroke="rgba(0,0,0,.18)"/>
    <rect x="${conCapsula ? 22 : 24}" y="0" width="${conCapsula ? 16 : 12}" height="${conCapsula ? 46 : 14}" rx="2" fill="${conCapsula ? '#b49a45' : 'rgba(0,0,0,.35)'}"/>
    <rect x="12" y="132" width="36" height="52" rx="3" fill="#f7f1e6"/>
    <rect x="18" y="144" width="24" height="3" rx="1.5" fill="${color}" opacity=".7"/>
    <rect x="21" y="152" width="18" height="2" rx="1" fill="rgba(0,0,0,.25)"/>
    <path d="M14 96c0-14 8-22 10-30" stroke="rgba(255,255,255,.35)" stroke-width="3" fill="none" stroke-linecap="round"/>
  </svg>`;
}

function ilustracion(producto) {
  const texto = `${producto.categoria || ''} ${producto.nombre}`;
  const vino = TIPOS_VINO.find(([patron]) => patron.test(texto));
  if (vino) return botella(vino[1], vino[2]);
  return `<span class="inicial">${esc(producto.nombre.charAt(0).toUpperCase())}</span>`;
}

function imagenDe(producto) {
  if (producto.imagen_url) return `<img src="${esc(producto.imagen_url)}" alt="${esc(producto.nombre)}" loading="lazy">`;
  return ilustracion(producto);
}

// ---------- Carga ----------

async function iniciar() {
  try {
    const respuesta = await fetch(`/api/tienda/${encodeURIComponent(slug)}`);
    const datos = await respuesta.json();
    if (!respuesta.ok) throw new Error(datos.error);
    estado.config = datos.config;
    estado.productos = datos.productos;
  } catch (error) {
    document.body.innerHTML = `<div class="no-existe"><h1>Tienda no disponible</h1><p>${esc(error.message || 'No pudimos cargar la tienda.')}</p></div>`;
    return;
  }
  leerCarrito();
  aplicarMarca(estado.config);
  dibujarPortada();
  dibujarCategorias();
  dibujarCatalogo();
  dibujarCarrito();
  $('#cargando').hidden = true;
  $('#tienda').hidden = false;
}

// El carrito se guarda en el navegador, así no se pierde si se recarga la página.
const claveCarrito = () => `carrito-${slug}`;
function leerCarrito() {
  try {
    const guardado = JSON.parse(localStorage.getItem(claveCarrito()) || '{}');
    for (const [id, cantidad] of Object.entries(guardado)) {
      const producto = productoPorId(Number(id));
      if (producto && producto.disponible > 0) estado.carrito[id] = Math.min(cantidad, producto.disponible);
    }
  } catch { /* si no se puede leer, se arranca vacío */ }
}
function guardarCarrito() {
  try { localStorage.setItem(claveCarrito(), JSON.stringify(estado.carrito)); } catch { /* navegación privada */ }
}

const productoPorId = (id) => estado.productos.find((p) => p.id === id);

// ---------- Portada, categorías y catálogo ----------

function dibujarPortada() {
  const c = estado.config;
  $('#nombre-tienda').textContent = c.nombre;
  if (c.logo_url) {
    $('#logo').src = c.logo_url;
    $('#logo').hidden = false;
  }
  $('#titulo').textContent = c.titulo || c.nombre;
  $('#bajada').textContent = c.bajada || '';
  const datos = [c.direccion, c.horarios, c.envio ? `Envíos ${c.zona_envio ? `en ${c.zona_envio}` : 'a domicilio'}${c.costo_envio ? '' : ' sin cargo'}` : null, c.correo ? 'Envíos por correo a todo el país' : null];
  $('#datos').innerHTML = datos.filter(Boolean).map((d) => `<li>${esc(d)}</li>`).join('');

  const contacto = [];
  if (c.instagram) contacto.push(`<a href="https://instagram.com/${encodeURIComponent(c.instagram)}" target="_blank" rel="noopener">Instagram</a>`);
  if (c.whatsapp) contacto.push(`<a href="${enlaceWhatsApp('¡Hola! Tengo una consulta.')}" target="_blank" rel="noopener">WhatsApp</a>`);
  $('#contacto').innerHTML = contacto.join('');

  // Con foto de portada se muestra la foto; si no, una góndola con los productos.
  if (c.portada_url) {
    $('#portada-imagen').innerHTML = `<img src="${esc(c.portada_url)}" alt="">`;
  } else {
    const conIlustracion = estado.productos.filter((p) => !p.imagen_url).slice(0, 6);
    $('#portada-imagen').innerHTML = conIlustracion.length
      ? `<div class="gondola">${conIlustracion.map(ilustracion).join('')}</div>`
      : '';
  }

  $('#pie').innerHTML = `
    <div><strong>${esc(c.nombre)}</strong>${esc([c.direccion, c.horarios].filter(Boolean).join(' · '))}</div>
    <div>${c.whatsapp ? `WhatsApp ${esc(c.whatsapp)}` : ''}${c.instagram ? ` · @${esc(c.instagram)}` : ''}</div>`;
}

function categorias() {
  return [...new Set(estado.productos.map((p) => p.categoria || 'Otros'))];
}

function dibujarCategorias() {
  const lista = categorias();
  if (lista.length < 2) {
    $('#categorias').hidden = true;
    return;
  }
  $('#categorias').innerHTML = ['Todo', ...lista].map((c) => `
    <button type="button" data-categoria="${esc(c)}" aria-pressed="${c === estado.categoria}">${esc(c)}</button>`).join('');
}

function tarjeta(p) {
  const enCarrito = estado.carrito[p.id] || 0;
  const agotado = p.disponible === 0;
  let etiqueta = '';
  if (agotado) etiqueta = '<span class="etiqueta-stock">Agotado</span>';
  else if (p.disponible <= 3) etiqueta = `<span class="etiqueta-stock">Quedan ${p.disponible}</span>`;
  const accion = enCarrito
    ? `<div class="cantidad" aria-label="Cantidad de ${esc(p.nombre)}">
         <button type="button" data-restar="${p.id}" aria-label="Uno menos">−</button>
         <span>${enCarrito}</span>
         <button type="button" data-sumar="${p.id}" aria-label="Uno más"${enCarrito >= p.disponible ? ' disabled' : ''}>+</button>
       </div>`
    : `<button class="boton-agregar" type="button" data-sumar="${p.id}"${agotado ? ' disabled' : ''}>${agotado ? 'Sin stock' : 'Agregar'}</button>`;
  return `
    <article class="producto${agotado ? ' agotado' : ''}">
      <div class="producto-imagen">${imagenDe(p)}${etiqueta}</div>
      <h3>${esc(p.nombre)}</h3>
      ${p.descripcion ? `<p class="producto-desc">${esc(p.descripcion)}</p>` : ''}
      <div class="producto-pie"><span class="precio">${dinero.format(p.precio)}</span>${accion}</div>
    </article>`;
}

function dibujarCatalogo() {
  const elegidas = estado.categoria === 'Todo' ? categorias() : [estado.categoria];
  $('#catalogo').innerHTML = elegidas.map((categoria) => {
    const productos = estado.productos.filter((p) => (p.categoria || 'Otros') === categoria);
    return `
      <section class="grupo">
        ${elegidas.length > 1 ? `<h2>${esc(categoria)}</h2>` : ''}
        <div class="grilla">${productos.map(tarjeta).join('')}</div>
      </section>`;
  }).join('') || '<p class="vacio">Todavía no hay productos en la tienda.</p>';
}

// ---------- Carrito ----------

function cambiarCantidad(id, cambio) {
  const producto = productoPorId(id);
  const nueva = Math.max(0, Math.min((estado.carrito[id] || 0) + cambio, producto.disponible));
  if (nueva === 0) delete estado.carrito[id];
  else estado.carrito[id] = nueva;
  guardarCarrito();
  dibujarCatalogo();
  dibujarCarrito();
}

const itemsCarrito = () => Object.entries(estado.carrito)
  .map(([id, cantidad]) => ({ producto: productoPorId(Number(id)), cantidad }))
  .filter((i) => i.producto);
const subtotal = () => itemsCarrito().reduce((suma, i) => suma + i.cantidad * i.producto.precio, 0);
const unidades = () => itemsCarrito().reduce((suma, i) => suma + i.cantidad, 0);
const costoEnvio = () => (estado.entrega === 'envio' ? estado.config.costo_envio : 0);

function filasTotal() {
  const filas = [`<div><span>Productos</span><span>${dinero.format(subtotal())}</span></div>`];
  if (estado.entrega === 'envio') filas.push(`<div><span>Envío</span><span>${costoEnvio() ? dinero.format(costoEnvio()) : 'Sin cargo'}</span></div>`);
  if (estado.entrega === 'correo') filas.push('<div><span>Correo</span><span>A coordinar</span></div>');
  filas.push(`<div class="gran-total"><span>Total</span><span>${dinero.format(subtotal() + costoEnvio())}</span></div>`);
  return filas.join('');
}

function dibujarCarrito() {
  const items = itemsCarrito();
  const cantidad = unidades();
  $('#contador-carrito').textContent = cantidad;
  $('#contador-carrito').hidden = cantidad === 0;
  $('#barra-pedido').hidden = cantidad === 0;
  $('#barra-pedido').textContent = `Ver tu pedido · ${cantidad} ${cantidad === 1 ? 'producto' : 'productos'} · ${dinero.format(subtotal())}`;

  $('#carrito-vacio').hidden = items.length > 0;
  $('#continuar').hidden = items.length === 0;
  $('#lineas').innerHTML = items.map(({ producto, cantidad: n }) => `
    <li class="linea">
      <span>${esc(producto.nombre)}</span>
      <strong>${dinero.format(n * producto.precio)}</strong>
      <div class="cantidad">
        <button type="button" data-restar="${producto.id}" aria-label="Uno menos">−</button>
        <span>${n}</span>
        <button type="button" data-sumar="${producto.id}" aria-label="Uno más"${n >= producto.disponible ? ' disabled' : ''}>+</button>
      </div>
    </li>`).join('');
  $('#total-carrito').innerHTML = items.length ? filasTotal() : '';
  $('#total-datos').innerHTML = items.length ? filasTotal() : '';
}

// ---------- Panel: carrito → datos → listo ----------

function mostrarPaso(paso) {
  for (const id of ['paso-carrito', 'paso-datos', 'paso-listo']) $(`#${id}`).hidden = id !== paso;
  $('#titulo-panel').textContent = { 'paso-carrito': 'Tu pedido', 'paso-datos': 'Tus datos', 'paso-listo': '' }[paso];
}

function abrirPanel() {
  mostrarPaso('paso-carrito');
  $('#panel').showModal();
}

const ENTREGAS = {
  retiro: ['Retiro en el local', (c) => c.direccion || 'Te avisamos cuando esté listo'],
  envio: ['Envío a domicilio', (c) => `${c.zona_envio ? `En ${c.zona_envio}` : 'En la ciudad'} · ${c.costo_envio ? dinero.format(c.costo_envio) : 'sin cargo'}`],
  correo: ['Envío por correo', () => 'A todo el país · el costo se coordina por WhatsApp'],
};

function dibujarEntregas() {
  const disponibles = Object.keys(ENTREGAS).filter((clave) => estado.config[clave]);
  if (!disponibles.includes(estado.entrega)) estado.entrega = disponibles[0];
  $('#entregas').innerHTML = '<legend>¿Cómo lo recibís?</legend>' + disponibles.map((clave) => `
    <label class="entrega">
      <input type="radio" name="entrega" value="${clave}"${clave === estado.entrega ? ' checked' : ''}>
      <span><strong>${ENTREGAS[clave][0]}</strong><small>${esc(ENTREGAS[clave][1](estado.config))}</small></span>
    </label>`).join('');
  cambioDeEntrega();
}

function cambioDeEntrega() {
  const conDireccion = estado.entrega !== 'retiro';
  $('#bloque-direccion').hidden = !conDireccion;
  if (conDireccion && !$('#cliente-localidad').value && estado.entrega === 'envio') {
    $('#cliente-localidad').value = estado.config.zona_envio || '';
  }
  $('#aviso-pago').textContent = estado.config.texto_pago
    || 'Cuando confirmes, te escribimos por WhatsApp para coordinar el pago.';
  dibujarCarrito();
}

$('#entregas').addEventListener('change', (evento) => {
  if (evento.target.name !== 'entrega') return;
  estado.entrega = evento.target.value;
  cambioDeEntrega();
});

function numeroWhatsApp(telefono) {
  let digitos = String(telefono || '').replace(/\D/g, '').replace(/^0+/, '');
  if (!digitos) return '';
  if (!digitos.startsWith('54')) digitos = `549${digitos}`;
  return digitos;
}
function enlaceWhatsApp(mensaje) {
  const numero = numeroWhatsApp(estado.config.whatsapp);
  return numero ? `https://wa.me/${numero}?text=${encodeURIComponent(mensaje)}` : '';
}

$('#paso-datos').addEventListener('submit', async (evento) => {
  evento.preventDefault();
  const error = $('#error');
  const nombre = $('#cliente-nombre').value.trim();
  const telefono = $('#cliente-telefono').value.trim();
  const direccion = $('#cliente-direccion').value.trim();
  const localidad = $('#cliente-localidad').value.trim();
  if (nombre.length < 2) return (error.textContent = 'Escribí tu nombre.');
  if (telefono.replace(/\D/g, '').length < 8) return (error.textContent = 'Dejanos un WhatsApp para coordinar el pedido.');
  if (estado.entrega !== 'retiro' && !direccion) return (error.textContent = 'Escribí la dirección de entrega.');
  if (estado.entrega === 'correo' && !localidad) return (error.textContent = 'Escribí la localidad.');
  error.textContent = '';

  const boton = $('#confirmar');
  boton.disabled = true;
  boton.textContent = 'Enviando…';
  try {
    const items = itemsCarrito();
    const respuesta = await fetch(`/api/tienda/${encodeURIComponent(slug)}/pedidos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        cliente: { nombre, telefono },
        entrega: estado.entrega,
        direccion,
        localidad,
        nota: $('#cliente-nota').value,
        items: items.map((i) => ({ productoId: i.producto.id, cantidad: i.cantidad })),
      }),
    });
    const datos = await respuesta.json().catch(() => ({}));
    if (!respuesta.ok) throw new Error(datos.error || 'No se pudo enviar el pedido.');

    const detalle = items.map((i) => `${i.cantidad} ${i.producto.nombre}`).join(', ');
    $('#listo-titulo').textContent = `¡Pedido #${datos.id} recibido!`;
    $('#listo-texto').textContent = `${detalle}. Total: ${dinero.format(datos.total)}${estado.entrega === 'correo' ? ' más el correo' : ''}. ${estado.config.texto_pago || 'Te escribimos por WhatsApp para coordinar el pago.'}`;
    const enlace = enlaceWhatsApp(`¡Hola! Soy ${nombre}, hice el pedido #${datos.id} en la tienda: ${detalle}. Total: ${dinero.format(datos.total)}.`);
    $('#listo-whatsapp').hidden = !enlace;
    $('#listo-whatsapp').href = enlace || '#';
    estado.carrito = {};
    guardarCarrito();
    // Se recargan los productos para mostrar el stock actualizado.
    const nuevos = await fetch(`/api/tienda/${encodeURIComponent(slug)}`).then((r) => r.json()).catch(() => null);
    if (nuevos?.productos) estado.productos = nuevos.productos;
    dibujarCatalogo();
    dibujarCarrito();
    mostrarPaso('paso-listo');
  } catch (e) {
    error.textContent = e.message;
  } finally {
    boton.disabled = false;
    boton.textContent = 'Confirmar pedido';
  }
});

// ---------- Botones ----------

document.addEventListener('click', (evento) => {
  const sumar = evento.target.closest('[data-sumar]');
  if (sumar) cambiarCantidad(Number(sumar.dataset.sumar), 1);
  const restar = evento.target.closest('[data-restar]');
  if (restar) cambiarCantidad(Number(restar.dataset.restar), -1);
  const categoria = evento.target.closest('[data-categoria]');
  if (categoria) {
    estado.categoria = categoria.dataset.categoria;
    dibujarCategorias();
    dibujarCatalogo();
  }
});

$('#boton-carrito').addEventListener('click', abrirPanel);
$('#barra-pedido').addEventListener('click', abrirPanel);
$('#cerrar-panel').addEventListener('click', () => $('#panel').close());
$('#seguir').addEventListener('click', () => $('#panel').close());
$('#continuar').addEventListener('click', () => {
  dibujarEntregas();
  mostrarPaso('paso-datos');
  $('#cliente-nombre').focus();
});
$('#volver').addEventListener('click', () => mostrarPaso('paso-carrito'));
$('#panel').addEventListener('click', (evento) => {
  if (evento.target === $('#panel')) $('#panel').close();
});
$('#marca').addEventListener('click', (evento) => {
  evento.preventDefault();
  window.scrollTo({ top: 0, behavior: 'smooth' });
});

iniciar();
