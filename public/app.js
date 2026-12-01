// ---------- Estado y utilidades ----------

const estado = {
  productos: [],
  movimientos: [],
  ventas: [],
  resumen: null,
  ventasDias: [],
  categoria: 'Todas',
  filtroMovimientos: 'todos',
  busqueda: '',
  caja: null,
  gastos: [],
  categoriasGasto: [],
  balance: null,
  mesBalance: '',
};

const $ = (selector) => document.querySelector(selector);
const dinero = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 });
const numero = new Intl.NumberFormat('es-AR');
const TIPOS = { venta: 'Venta', entrada: 'Entrada', ajuste: 'Ajuste' };
const VISTAS = {
  resumen: 'Resumen', ventas: 'Ventas', caja: 'Caja', balance: 'Balance',
  productos: 'Productos', movimientos: 'Movimientos', reponer: 'Reponer',
};
const MEDIOS = { efectivo: 'Efectivo', transferencia: 'Transferencia', debito: 'Débito', credito: 'Crédito', mercadopago: 'Mercado Pago' };

// Fecha y mes de hoy en Argentina, en el formato que usan los campos de fecha (2026-11-30 y 2026-11).
const hoyArgentina = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date());
const mesArgentina = () => hoyArgentina().slice(0, 7);

// Evita que un nombre con símbolos raros (ej: <script>) se interprete como código.
function esc(texto) {
  return String(texto ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

// Todas las llamadas al servidor pasan por acá.
async function api(ruta, opciones = {}) {
  const respuesta = await fetch(ruta, { headers: { 'Content-Type': 'application/json' }, ...opciones });
  if (respuesta.status === 401) {
    window.location.href = '/login';
    throw new Error('Tu sesión venció. Volvé a ingresar.');
  }
  const datos = await respuesta.json().catch(() => ({}));
  if (!respuesta.ok) throw new Error(datos.error || 'Algo salió mal. Probá de nuevo.');
  return datos;
}

function hace(fechaTexto) {
  const fecha = new Date(fechaTexto);
  const minutos = Math.round((Date.now() - fecha) / 60000);
  if (minutos < 1) return 'recién';
  if (minutos < 60) return `hace ${minutos} min`;
  const horas = Math.round(minutos / 60);
  if (horas < 24) return `hace ${horas} h`;
  const dias = Math.round(horas / 24);
  if (dias === 1) return 'ayer';
  if (dias < 7) return `hace ${dias} días`;
  return fecha.toLocaleDateString('es-AR', { day: 'numeric', month: 'short' });
}

// Cuánto cambia el stock un movimiento: las ventas restan, el resto suma (los ajustes ya traen su signo).
const cambioDe = (movimiento) => (movimiento.tipo === 'venta' ? -movimiento.cantidad : movimiento.cantidad);
const conSigno = (n) => (n > 0 ? `+${n}` : `−${Math.abs(n)}`);
const categoriaDe = (producto) => producto.categoria || 'Sin categoría';
const estaBajo = (producto) => producto.stock < producto.stock_minimo;

function avisar(texto, esError = false) {
  const aviso = $('#aviso');
  aviso.textContent = texto;
  aviso.classList.toggle('es-error', esError);
  aviso.classList.add('visible');
  clearTimeout(avisar.temporizador);
  avisar.temporizador = setTimeout(() => aviso.classList.remove('visible'), 4000);
}

// ---------- Carga de datos ----------

async function cargarTodo() {
  const [productos, movimientos, resumen, ventasDias, ventas, caja, gastos, categoriasGasto] = await Promise.all([
    api('/stock'),
    api('/movimientos?limite=100'),
    api('/resumen'),
    api('/ventas-por-dia?dias=14'),
    api('/ventas?limite=100'),
    api('/caja/hoy'),
    api(`/gastos?mes=${mesArgentina()}`),
    api('/categorias-gasto'),
  ]);
  Object.assign(estado, { productos, movimientos, resumen, ventasDias, ventas, caja, gastos, categoriasGasto });
  dibujar();
  await cargarBalance();
}

async function cargarBalance() {
  estado.balance = await api(`/balance?mes=${estado.mesBalance}`);
  dibujarBalance();
}

function dibujar() {
  dibujarIndicadores();
  dibujarGrafico();
  dibujarPestanas();
  dibujarTablas();
  dibujarReponer();
  dibujarMovimientos();
  dibujarVentas();
  dibujarCaja();
  dibujarGastos();
  dibujarFormularios();
}

// ---------- Dibujo de cada parte ----------

function dibujarIndicadores() {
  const r = estado.resumen;
  $('#ind-valor').textContent = dinero.format(r.valor_stock);
  $('#ind-unidades').textContent = numero.format(r.unidades);
  $('#ind-unidades-detalle').textContent = `en ${r.productos} ${r.productos === 1 ? 'producto' : 'productos'}`;
  $('#ind-reponer').textContent = r.para_reponer;
  $('#ind-reponer').classList.toggle('es-alerta', r.para_reponer > 0);
  $('#ind-hoy').textContent = dinero.format(r.ingresos_hoy);
  $('#ind-hoy-detalle').textContent = r.ventas_hoy
    ? `${r.ventas_hoy} ${r.ventas_hoy === 1 ? 'venta' : 'ventas'}, ${numero.format(r.vendido_hoy)} unidades`
    : 'todavía sin ventas';

  const contador = $('#contador-reponer');
  contador.textContent = r.para_reponer;
  contador.hidden = r.para_reponer === 0;
}

function dibujarGrafico() {
  const dias = estado.ventasDias;
  const maximo = Math.max(...dias.map((d) => d.unidades), 1);
  const total = dias.reduce((suma, d) => suma + d.unidades, 0);
  $('#grafico-total').textContent = `${numero.format(total)} unidades vendidas`;

  $('#grafico').innerHTML = dias.map((d, i) => {
    const esHoy = i === dias.length - 1;
    const [anio, mes, dia] = d.dia.split('-').map(Number);
    const fecha = new Date(anio, mes - 1, dia);
    const alto = d.unidades ? Math.max((d.unidades / maximo) * 100, 4) : 0;
    const descripcion = `${fecha.toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' })}: ${d.unidades} vendidas`;
    return `
      <div class="dia${esHoy ? ' es-hoy' : ''}" title="${descripcion}">
        <span class="dia-valor">${d.unidades || ''}</span>
        <span class="dia-columna"><span class="dia-barra" style="height:${alto}%"></span></span>
        <span class="dia-etiqueta">${esHoy ? 'Hoy' : fecha.getDate()}</span>
      </div>`;
  }).join('');
}

function dibujarPestanas() {
  const conteo = {};
  for (const p of estado.productos) conteo[categoriaDe(p)] = (conteo[categoriaDe(p)] || 0) + 1;
  const lista = [['Todas', estado.productos.length], ...Object.entries(conteo).sort()];
  if (!lista.some(([c]) => c === estado.categoria)) estado.categoria = 'Todas';

  $('#pestanas').innerHTML = lista.map(([categoria, cantidad]) => `
    <button role="tab" data-categoria="${esc(categoria)}" aria-selected="${categoria === estado.categoria}">
      ${esc(categoria)} <span>${cantidad}</span>
    </button>`).join('');
}

// La barra muestra el stock como el nivel de una botella; la marca dorada es el mínimo.
function filaProducto(p) {
  const tope = Math.max(p.stock, p.stock_minimo * 2, 1);
  const lleno = (p.stock / tope) * 100;
  const minimo = (p.stock_minimo / tope) * 100;
  const bajo = estaBajo(p);
  return `
    <tr class="${bajo ? 'fila-baja' : ''}">
      <td><strong>${esc(p.nombre)}</strong><span class="sub">${esc(categoriaDe(p))}</span></td>
      <td>
        <div class="stock">
          <span class="stock-cantidad">${p.stock}</span>
          <span class="nivel${bajo ? ' es-bajo' : ''}" role="img" aria-label="${p.stock} en stock, mínimo ${p.stock_minimo}">
            <span class="nivel-lleno" style="width:${lleno}%"></span>
            <span class="nivel-minimo" style="left:${minimo}%"></span>
          </span>
        </div>
      </td>
      <td class="num">${p.stock_minimo}</td>
      <td class="num">${dinero.format(p.precio)}</td>
      <td>${bajo ? '<span class="estado estado-bajo">Reponer</span>' : '<span class="estado estado-ok">Bien</span>'}</td>
    </tr>`;
}

function coincideBusqueda(texto) {
  return !estado.busqueda || texto.toLowerCase().includes(estado.busqueda);
}

function dibujarTablas() {
  const visibles = estado.productos.filter((p) => coincideBusqueda(`${p.nombre} ${categoriaDe(p)}`));
  const deLaCategoria = visibles.filter((p) => estado.categoria === 'Todas' || categoriaDe(p) === estado.categoria);
  const vacio = (texto) => `<tr><td colspan="5" class="vacio">${texto}</td></tr>`;
  const mensajeVacio = estado.productos.length
    ? 'Ningún producto coincide con la búsqueda.'
    : 'Todavía no cargaste productos. Creá el primero desde Productos.';

  $('#tabla-resumen').innerHTML = deLaCategoria.map(filaProducto).join('') || vacio(mensajeVacio);
  $('#tabla-productos').innerHTML = visibles.map(filaProducto).join('') || vacio(mensajeVacio);
  $('#conteo-stock').textContent = `${deLaCategoria.length} de ${estado.productos.length} productos`;
}

function dibujarReponer() {
  const bajos = estado.productos
    .filter(estaBajo)
    .sort((a, b) => (a.stock - a.stock_minimo) - (b.stock - b.stock_minimo));

  const html = bajos.map((p) => {
    const faltan = p.stock_minimo - p.stock;
    return `
      <li class="item">
        <div class="item-texto">
          <strong>${esc(p.nombre)}</strong>
          <span class="sub">Quedan ${p.stock}, faltan ${faltan} para el mínimo</span>
        </div>
        <button class="btn btn-claro btn-chico" data-reponer="${p.id}" data-faltan="${faltan}">Cargar</button>
      </li>`;
  }).join('') || '<li class="vacio">Todo el stock está por encima del mínimo.</li>';

  $('#lista-reponer').innerHTML = html;
  $('#lista-reponer-completa').innerHTML = html;
}

function dibujarMovimientos() {
  $('#lista-movimientos').innerHTML = estado.movimientos.slice(0, 6).map((m) => {
    const cambio = cambioDe(m);
    return `
      <li class="item">
        <span class="mov-icono ${cambio > 0 ? 'sube' : 'baja'}" aria-hidden="true">${cambio > 0 ? '↑' : '↓'}</span>
        <div class="item-texto">
          <strong>${esc(m.nombre)}</strong>
          <span class="sub">${TIPOS[m.tipo]}, ${hace(m.fecha)}</span>
        </div>
        <span class="mov-cantidad ${cambio > 0 ? 'sube' : 'baja'}">${conSigno(cambio)}</span>
      </li>`;
  }).join('') || '<li class="vacio">Todavía no hay movimientos.</li>';

  const filtrados = estado.movimientos
    .filter((m) => estado.filtroMovimientos === 'todos' || m.tipo === estado.filtroMovimientos)
    .filter((m) => coincideBusqueda(m.nombre));

  $('#tabla-movimientos').innerHTML = filtrados.map((m) => {
    const cambio = cambioDe(m);
    const fecha = new Date(m.fecha);
    return `
      <tr>
        <td class="fecha-celda">${fecha.toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit' })}
          <span class="sub">${fecha.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })}</span></td>
        <td><strong>${esc(m.nombre)}</strong></td>
        <td><span class="tipo tipo-${m.tipo}">${TIPOS[m.tipo]}</span></td>
        <td class="num mov-cantidad ${cambio > 0 ? 'sube' : 'baja'}">${conSigno(cambio)}</td>
        <td class="nota">${esc(m.nota || '')}</td>
      </tr>`;
  }).join('') || '<tr><td colspan="5" class="vacio">No hay movimientos con ese filtro.</td></tr>';
}

function dibujarVentas() {
  const visibles = estado.ventas.filter((v) => coincideBusqueda((v.items || []).map((i) => i.nombre).join(' ')));
  $('#conteo-ventas').textContent = `${estado.ventas.length} ${estado.ventas.length === 1 ? 'venta' : 'ventas'}`;

  $('#tabla-ventas').innerHTML = visibles.map((v) => {
    const fecha = new Date(v.fecha);
    const varios = (v.pagos || []).length > 1;
    return `
      <tr>
        <td class="fecha-celda">${fecha.toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit' })}
          <span class="sub">${fecha.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })}, venta #${v.id}</span></td>
        <td class="detalle-venta">${(v.items || []).map((i) => `${i.cantidad} × ${esc(i.nombre)}`).join('<br>')}</td>
        <td>${(v.pagos || []).map((p) => `<span class="medio medio-${p.medio}">${MEDIOS[p.medio]}${varios ? ` ${dinero.format(p.monto)}` : ''}</span>`).join(' ')}</td>
        <td class="num"><strong>${dinero.format(v.total)}</strong></td>
      </tr>`;
  }).join('') || '<tr><td colspan="4" class="vacio">Todavía no hay ventas. Registrá la primera con el botón Registrar venta.</td></tr>';

  // Totales de hoy separados por medio de pago (la base de la caja).
  const hoy = new Date().toDateString();
  const porMedio = {};
  let totalHoy = 0;
  let cantidadHoy = 0;
  for (const v of estado.ventas) {
    if (new Date(v.fecha).toDateString() !== hoy) continue;
    cantidadHoy += 1;
    for (const p of v.pagos || []) {
      porMedio[p.medio] = (porMedio[p.medio] || 0) + p.monto;
      totalHoy += p.monto;
    }
  }
  $('#medios-hoy').innerHTML = Object.entries(MEDIOS).map(([clave, nombre]) => `
    <li class="item">
      <span class="item-texto"><span class="medio medio-${clave}">${nombre}</span></span>
      <strong class="${porMedio[clave] ? '' : 'apagado'}">${dinero.format(porMedio[clave] || 0)}</strong>
    </li>`).join('');
  $('#total-medios-hoy').textContent = cantidadHoy
    ? `Total de hoy: ${dinero.format(totalHoy)} en ${cantidadHoy} ${cantidadHoy === 1 ? 'venta' : 'ventas'}`
    : 'Todavía no hubo ventas hoy.';
}

// ---------- Caja ----------

function dibujarCaja() {
  const c = estado.caja;
  $('#caja-inicial').textContent = dinero.format(c.efectivo_inicial);
  $('#caja-ingresos').textContent = `+ ${dinero.format(c.ingresos_efectivo)}`;
  $('#caja-egresos').textContent = `− ${dinero.format(c.egresos_efectivo)}`;
  $('#caja-esperado').textContent = dinero.format(c.efectivo_esperado);

  const resultado = $('#caja-resultado');
  if (c.cierre) {
    const d = c.cierre.diferencia;
    $('#caja-estado').textContent = `Cerrada a las ${c.cierre.hora}`;
    resultado.hidden = false;
    resultado.className = `resultado-cierre ${d === 0 ? 'es-justo' : d > 0 ? 'es-sobra' : 'es-falta'}`;
    resultado.textContent = d === 0
      ? `Contaste ${dinero.format(c.cierre.efectivo_contado)}: coincide justo.`
      : `Contaste ${dinero.format(c.cierre.efectivo_contado)}: ${d > 0 ? 'sobran' : 'faltan'} ${dinero.format(Math.abs(d))}.`;
    $('#btn-cerrar-caja').textContent = 'Volver a cerrar';
  } else {
    $('#caja-estado').textContent = 'Abierta';
    resultado.hidden = true;
    $('#btn-cerrar-caja').textContent = 'Cerrar caja';
  }

  $('#caja-medios').innerHTML = Object.entries(MEDIOS).map(([medio, nombre]) => {
    const entro = c.ventas_por_medio[medio] || 0;
    const salio = c.gastos_por_medio[medio] || 0;
    return `<tr${entro || salio ? '' : ' class="es-vacio"'}>
      <td>${nombre}</td>
      <td class="num">${entro ? dinero.format(entro) : '—'}</td>
      <td class="num">${salio ? dinero.format(salio) : '—'}</td>
    </tr>`;
  }).join('');
}

function dibujarGastos() {
  const lista = estado.gastos;
  if (!lista.length) {
    $('#tabla-gastos').innerHTML = '<tr><td colspan="6" class="vacio">Todavía no hay gastos este mes. Registrá el primero con el botón de arriba.</td></tr>';
    return;
  }
  $('#tabla-gastos').innerHTML = lista.map((g) => `
    <tr>
      <td>${new Date(g.fecha).toLocaleDateString('es-AR', { day: 'numeric', month: 'short' })}</td>
      <td>${esc(g.categoria)}</td>
      <td class="texto-suave">${esc(g.descripcion || '—')}</td>
      <td>${MEDIOS[g.medio]}</td>
      <td class="num">${dinero.format(g.monto)}</td>
      <td class="num"><button class="btn-texto btn-borrar" data-borrar-gasto="${g.id}" aria-label="Borrar gasto de ${dinero.format(g.monto)}">Borrar</button></td>
    </tr>`).join('');
}

function dibujarCategoriasGasto(elegida) {
  const select = $('#gasto-categoria');
  const anterior = elegida ?? select.value;
  select.innerHTML = estado.categoriasGasto.map((c) => `<option value="${c.id}">${esc(c.nombre)}</option>`).join('');
  if (anterior) select.value = anterior;
}

// ---------- Balance ----------

function variacion(actual, anterior) {
  if (!anterior) return '';
  const cambio = Math.round(((actual - anterior) / anterior) * 100);
  if (cambio === 0) return 'igual que el mes anterior';
  return `${cambio > 0 ? '+' : '−'}${Math.abs(cambio)}% que el mes anterior`;
}

function listaConBarras(filas) {
  if (!filas.length) return '<li class="vacio">Sin movimientos este mes.</li>';
  const maximo = Math.max(...filas.map((f) => f.monto), 1);
  return filas.map((f) => `
    <li>
      <span class="barra-nombre">${esc(f.nombre)}</span>
      <span class="barra-monto">${dinero.format(f.monto)}</span>
      <span class="barra-fondo"><span class="barra-relleno" style="width:${(f.monto / maximo) * 100}%"></span></span>
    </li>`).join('');
}

function dibujarBalance() {
  const b = estado.balance;
  if (!b) return;
  const quedo = b.ingresos - b.gastos;

  $('#bal-entro').textContent = dinero.format(b.ingresos);
  $('#bal-entro-detalle').textContent = [
    `${b.cantidad_ventas} ${b.cantidad_ventas === 1 ? 'venta' : 'ventas'}`,
    variacion(b.ingresos, b.anterior.ingresos),
  ].filter(Boolean).join(', ');
  $('#bal-salio').textContent = dinero.format(b.gastos);
  $('#bal-salio-detalle').textContent = variacion(b.gastos, b.anterior.gastos) || 'en gastos del negocio';
  $('#bal-quedo').textContent = dinero.format(quedo);
  $('#bal-quedo').classList.toggle('es-alerta', quedo < 0);

  $('#bal-categorias').innerHTML = listaConBarras(b.gastos_por_categoria.map((g) => ({ nombre: g.categoria, monto: g.monto })));
  $('#bal-medios').innerHTML = listaConBarras(
    Object.entries(b.ingresos_por_medio)
      .map(([medio, monto]) => ({ nombre: MEDIOS[medio] || medio, monto }))
      .sort((x, y) => y.monto - x.monto)
  );

  const margen = b.ventas_con_costo - b.costo_vendido;
  const porcentaje = b.ventas_con_costo ? Math.round((margen / b.ventas_con_costo) * 100) : 0;
  $('#bal-margen').innerHTML = `
    <div><dt>Vendiste</dt><dd>${dinero.format(b.ventas_con_costo)}</dd></div>
    <div><dt>Te costó</dt><dd>− ${dinero.format(b.costo_vendido)}</dd></div>
    <div class="cuenta-total"><dt>Ganaste${b.ventas_con_costo ? ` (${porcentaje}%)` : ''}</dt><dd>${dinero.format(margen)}</dd></div>`;
  $('#bal-margen-nota').textContent = b.items_sin_costo
    ? `No se cuentan ${b.items_sin_costo} ${b.items_sin_costo === 1 ? 'producto vendido' : 'productos vendidos'} sin precio de costo cargado.`
    : 'Calculado con el precio de costo de cada producto.';

  const maximo = Math.max(...b.por_dia.flatMap((d) => [d.ingresos, d.gastos]), 1);
  const hoy = hoyArgentina();
  $('#grafico-mes').innerHTML = b.por_dia.map((d) => {
    const numeroDia = Number(d.dia.slice(8));
    const fecha = new Date(`${d.dia}T12:00:00`).toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric' });
    const titulo = `${fecha}: entró ${dinero.format(d.ingresos)}, salió ${dinero.format(d.gastos)}`;
    return `
      <div class="dia-mes${d.dia === hoy ? ' es-hoy' : ''}${d.dia > hoy ? ' es-futuro' : ''}" title="${titulo}">
        <span class="dia-mes-columnas">
          <span class="dia-mes-barra entro" style="height:${(d.ingresos / maximo) * 100}%"></span>
          <span class="dia-mes-barra salio" style="height:${(d.gastos / maximo) * 100}%"></span>
        </span>
        <span class="dia-etiqueta">${numeroDia === 1 || numeroDia % 5 === 0 ? numeroDia : ''}</span>
      </div>`;
  }).join('');
}

function dibujarFormularios() {
  for (const select of [$('#venta-producto'), $('#entrada-producto')]) {
    const elegido = select.value;
    select.innerHTML = estado.productos
      .map((p) => `<option value="${p.id}">${esc(p.nombre)} (hay ${p.stock})</option>`)
      .join('');
    if (elegido) select.value = elegido;
  }
  const categorias = [...new Set(estado.productos.map((p) => p.categoria).filter(Boolean))];
  $('#lista-categorias').innerHTML = categorias.map((c) => `<option value="${esc(c)}">`).join('');
}

// ---------- Navegación entre secciones ----------

function mostrarVista() {
  const pedida = location.hash.slice(1);
  const vista = VISTAS[pedida] ? pedida : 'resumen';
  for (const id of Object.keys(VISTAS)) $(`#vista-${id}`).hidden = id !== vista;
  document.querySelectorAll('.menu a').forEach((enlace) => {
    if (enlace.dataset.vista === vista) enlace.setAttribute('aria-current', 'page');
    else enlace.removeAttribute('aria-current');
  });
  $('#titulo-vista').textContent = VISTAS[vista];
  window.scrollTo(0, 0);
}

window.addEventListener('hashchange', mostrarVista);

// ---------- Ventanas y botones ----------

function abrirDialogo(id) {
  const dialogo = document.getElementById(id);
  dialogo.querySelector('.dialogo-error').textContent = '';
  if (id === 'dialogo-venta') dibujarCarrito();
  if (id === 'dialogo-gasto') {
    dibujarCategoriasGasto();
    $('#gasto-fecha').value = hoyArgentina();
    $('#gasto-fecha').max = hoyArgentina();
    $('#bloque-nueva-categoria').hidden = true;
  }
  if (id === 'dialogo-cierre') {
    const c = estado.caja;
    $('#cierre-inicial').value = c.efectivo_inicial;
    $('#cierre-contado').value = c.cierre ? c.cierre.efectivo_contado : '';
    $('#cierre-nota').value = c.cierre?.nota || '';
    document.querySelectorAll('#lista-billetes input').forEach((campo) => { campo.value = ''; });
    mostrarContador(false);
    dibujarDiferencia();
  }
  dialogo.showModal();
}

document.addEventListener('click', (evento) => {
  const objetivo = evento.target;

  const abrir = objetivo.closest('[data-abrir]');
  if (abrir) abrirDialogo(abrir.dataset.abrir);

  const cerrar = objetivo.closest('[data-cerrar]');
  if (cerrar) cerrar.closest('dialog').close();

  const reponer = objetivo.closest('[data-reponer]');
  if (reponer) {
    $('#entrada-producto').value = reponer.dataset.reponer;
    $('#entrada-cantidad').value = reponer.dataset.faltan;
    abrirDialogo('dialogo-entrada');
  }

  const pestana = objetivo.closest('[data-categoria]');
  if (pestana) {
    estado.categoria = pestana.dataset.categoria;
    dibujarPestanas();
    dibujarTablas();
  }

  const borrarGasto = objetivo.closest('[data-borrar-gasto]');
  if (borrarGasto) borrarUnGasto(Number(borrarGasto.dataset.borrarGasto), borrarGasto);

  const filtro = objetivo.closest('[data-filtro]');
  if (filtro) {
    estado.filtroMovimientos = filtro.dataset.filtro;
    document.querySelectorAll('[data-filtro]').forEach((b) => b.setAttribute('aria-selected', b === filtro));
    dibujarMovimientos();
  }
});

// Clic afuera de la ventana = cerrarla.
document.querySelectorAll('dialog').forEach((dialogo) => {
  dialogo.addEventListener('click', (evento) => {
    if (evento.target === dialogo) dialogo.close();
  });
});

function conectarFormulario(idFormulario, ruta, armarDatos) {
  const formulario = document.getElementById(idFormulario);
  formulario.addEventListener('submit', async (evento) => {
    evento.preventDefault();
    const boton = formulario.querySelector('[type="submit"]');
    boton.disabled = true;
    try {
      const datos = await api(ruta, { method: 'POST', body: JSON.stringify(armarDatos()) });
      formulario.closest('dialog').close();
      if (formulario.dataset.limpiar === 'todo') formulario.reset();
      else formulario.querySelector('input[type="number"]').value = 1;
      avisar(datos.quedan !== undefined ? `${datos.mensaje}. Quedan ${datos.quedan}.` : datos.mensaje);
      await cargarTodo();
    } catch (error) {
      formulario.querySelector('.dialogo-error').textContent = error.message;
    } finally {
      boton.disabled = false;
    }
  });
}

conectarFormulario('form-entrada', '/entradas', () => ({
  productoId: Number($('#entrada-producto').value),
  cantidad: Number($('#entrada-cantidad').value),
}));

conectarFormulario('form-producto', '/productos', () => ({
  nombre: $('#nuevo-nombre').value,
  categoria: $('#nuevo-categoria').value,
  precioVenta: Number($('#nuevo-precio').value),
  stockMinimo: Number($('#nuevo-minimo').value),
  precioCosto: $('#nuevo-costo').value === '' ? null : Number($('#nuevo-costo').value),
}));

// ---------- Gastos y cierre de caja ----------

$('#gasto-medio').innerHTML = Object.entries(MEDIOS)
  .map(([valor, nombre]) => `<option value="${valor}">${nombre}</option>`).join('');

$('#btn-nueva-categoria').addEventListener('click', () => {
  const bloque = $('#bloque-nueva-categoria');
  bloque.hidden = !bloque.hidden;
  if (!bloque.hidden) $('#nueva-categoria').focus();
});

async function guardarCategoria() {
  const campo = $('#nueva-categoria');
  const error = $('#form-gasto .dialogo-error');
  try {
    const categoria = await api('/categorias-gasto', { method: 'POST', body: JSON.stringify({ nombre: campo.value }) });
    if (!estado.categoriasGasto.some((c) => c.id === categoria.id)) {
      estado.categoriasGasto.push(categoria);
      estado.categoriasGasto.sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
    }
    dibujarCategoriasGasto(categoria.id);
    campo.value = '';
    $('#bloque-nueva-categoria').hidden = true;
    error.textContent = '';
  } catch (e) {
    error.textContent = e.message;
  }
}

$('#btn-guardar-categoria').addEventListener('click', guardarCategoria);
// Enter dentro del campo de categoría crea la categoría (y no registra el gasto).
$('#nueva-categoria').addEventListener('keydown', (evento) => {
  if (evento.key === 'Enter') {
    evento.preventDefault();
    guardarCategoria();
  }
});

$('#form-gasto').addEventListener('submit', async (evento) => {
  evento.preventDefault();
  const formulario = evento.target;
  const boton = formulario.querySelector('[type="submit"]');
  boton.disabled = true;
  try {
    const datos = await api('/gastos', {
      method: 'POST',
      body: JSON.stringify({
        categoriaId: Number($('#gasto-categoria').value),
        descripcion: $('#gasto-descripcion').value,
        medio: $('#gasto-medio').value,
        monto: Number($('#gasto-monto').value),
        fecha: $('#gasto-fecha').value,
      }),
    });
    formulario.closest('dialog').close();
    $('#gasto-descripcion').value = '';
    $('#gasto-monto').value = '';
    avisar(`${datos.mensaje}.`);
    await cargarTodo();
  } catch (error) {
    formulario.querySelector('.dialogo-error').textContent = error.message;
  } finally {
    boton.disabled = false;
  }
});

async function borrarUnGasto(id, boton) {
  // Primer clic: pide confirmación en el mismo botón. Segundo clic: borra.
  if (boton.dataset.confirmar !== 'si') {
    boton.dataset.confirmar = 'si';
    boton.textContent = '¿Seguro?';
    setTimeout(() => {
      boton.dataset.confirmar = '';
      boton.textContent = 'Borrar';
    }, 3000);
    return;
  }
  try {
    const datos = await api(`/gastos/${id}`, { method: 'DELETE' });
    avisar(datos.mensaje);
    await cargarTodo();
  } catch (error) {
    avisar(error.message, true);
  }
}

// Mientras se escribe lo contado, se muestra al instante si sobra o falta.
function dibujarDiferencia() {
  const c = estado.caja;
  const inicial = Number($('#cierre-inicial').value) || 0;
  const esperado = centavos(inicial + c.ingresos_efectivo - c.egresos_efectivo);
  $('#cierre-esperado').textContent = `Debería haber ${dinero.format(esperado)}`;
  const campo = $('#cierre-contado');
  const texto = $('#cierre-diferencia');
  if (campo.value === '') {
    texto.textContent = '';
    texto.className = 'cierre-diferencia';
    return;
  }
  const diferencia = centavos(Number(campo.value) - esperado);
  texto.className = `cierre-diferencia ${diferencia === 0 ? 'es-justo' : diferencia > 0 ? 'es-sobra' : 'es-falta'}`;
  texto.textContent = diferencia === 0
    ? 'Coincide justo.'
    : `${diferencia > 0 ? 'Sobran' : 'Faltan'} ${dinero.format(Math.abs(diferencia))}.`;
}

// Contador de billetes: en vez de sumar a mano, se carga cuántos hay de cada uno.
const BILLETES = [20000, 10000, 2000, 1000, 500, 200, 100];

$('#lista-billetes').innerHTML = BILLETES.map((valor) => `
  <div class="billete">
    <label for="billete-${valor}">${dinero.format(valor)}</label>
    <span class="billete-por">×</span>
    <input type="number" id="billete-${valor}" data-billete="${valor}" min="0" step="1" inputmode="numeric" placeholder="0">
    <span class="billete-subtotal" id="subtotal-${valor}"></span>
  </div>`).join('') + `
  <div class="billete billete-sueltos">
    <label for="billete-sueltos">Monedas y sueltos ($)</label>
    <input type="number" id="billete-sueltos" min="0" step="0.01" placeholder="0">
  </div>`;

function sumarBilletes() {
  let total = 0;
  for (const valor of BILLETES) {
    const cantidad = Math.max(0, Math.floor(Number($(`#billete-${valor}`).value) || 0));
    total += cantidad * valor;
    $(`#subtotal-${valor}`).textContent = cantidad ? dinero.format(cantidad * valor) : '';
  }
  total += Math.max(0, Number($('#billete-sueltos').value) || 0);
  $('#cierre-contado').value = centavos(total);
  dibujarDiferencia();
}

function mostrarContador(abrir) {
  $('#contador-billetes').hidden = !abrir;
  $('#btn-contar-billetes').setAttribute('aria-expanded', abrir);
  $('#btn-contar-billetes').textContent = abrir ? 'Escribir a mano' : 'Contar por billetes';
  // Con el contador abierto, el total lo calcula el sistema y no se puede tocar.
  $('#cierre-contado').readOnly = abrir;
  if (abrir) {
    sumarBilletes();
    $(`#billete-${BILLETES[0]}`).focus();
  }
}

$('#btn-contar-billetes').addEventListener('click', () => mostrarContador($('#contador-billetes').hidden));
$('#lista-billetes').addEventListener('input', sumarBilletes);

$('#cierre-inicial').addEventListener('input', dibujarDiferencia);
$('#cierre-contado').addEventListener('input', dibujarDiferencia);

$('#form-cierre').addEventListener('submit', async (evento) => {
  evento.preventDefault();
  const formulario = evento.target;
  const boton = formulario.querySelector('[type="submit"]');
  boton.disabled = true;
  try {
    const datos = await api('/caja/cierre', {
      method: 'POST',
      body: JSON.stringify({
        efectivoInicial: Number($('#cierre-inicial').value),
        efectivoContado: Number($('#cierre-contado').value),
        nota: $('#cierre-nota').value,
      }),
    });
    formulario.closest('dialog').close();
    avisar(datos.mensaje, datos.diferencia < 0);
    await cargarTodo();
  } catch (error) {
    formulario.querySelector('.dialogo-error').textContent = error.message;
  } finally {
    boton.disabled = false;
  }
});

$('#mes-balance').addEventListener('change', (evento) => {
  if (!evento.target.value) return;
  estado.mesBalance = evento.target.value;
  cargarBalance().catch((error) => avisar(error.message, true));
});

// ---------- Carrito de venta ----------

const venta = { items: [], pagos: [{ medio: 'efectivo', monto: 0 }], dividido: false };
const productoPorId = (id) => estado.productos.find((p) => p.id === id);
const centavos = (n) => Math.round(n * 100) / 100;
const totalVenta = () => centavos(venta.items.reduce(
  (suma, item) => suma + item.cantidad * (productoPorId(item.productoId)?.precio || 0), 0
));
const errorVenta = (texto) => { $('#form-venta .dialogo-error').textContent = texto; };

function agregarItem() {
  const producto = productoPorId(Number($('#venta-producto').value));
  const cantidad = Number($('#venta-cantidad').value);
  if (!producto) return;
  if (!Number.isInteger(cantidad) || cantidad < 1) return errorVenta('La cantidad tiene que ser un número entero mayor a 0.');

  const existente = venta.items.find((item) => item.productoId === producto.id);
  const nuevaCantidad = (existente?.cantidad || 0) + cantidad;
  if (nuevaCantidad > producto.stock) {
    return errorVenta(`No hay stock suficiente de ${producto.nombre}: hay ${producto.stock}.`);
  }
  if (existente) existente.cantidad = nuevaCantidad;
  else venta.items.push({ productoId: producto.id, cantidad });

  errorVenta('');
  $('#venta-cantidad').value = 1;
  dibujarCarrito();
}

function dibujarCarrito() {
  venta.items = venta.items.filter((item) => productoPorId(item.productoId));
  const total = totalVenta();
  $('#carrito-vacio').hidden = venta.items.length > 0;
  $('#carrito-items').innerHTML = venta.items.map((item, i) => {
    const p = productoPorId(item.productoId);
    return `
      <li class="carrito-item">
        <div class="item-texto"><strong>${esc(p.nombre)}</strong><span class="sub">${dinero.format(p.precio)} c/u, hay ${p.stock}</span></div>
        <input type="number" class="carrito-cantidad" min="1" max="${p.stock}" value="${item.cantidad}"
               data-indice="${i}" aria-label="Cantidad de ${esc(p.nombre)}">
        <span class="carrito-subtotal">${dinero.format(item.cantidad * p.precio)}</span>
        <button type="button" class="btn-quitar" data-quitar="${i}" aria-label="Quitar ${esc(p.nombre)}">×</button>
      </li>`;
  }).join('');
  $('#carrito-total').textContent = dinero.format(total);
  $('#btn-cobrar').textContent = total ? `Cobrar ${dinero.format(total)}` : 'Cobrar';
  dibujarPagos();
}

// Con un solo medio, el monto es siempre el total. Si se divide, el segundo es "lo que falta".
function ajustarPagos() {
  const total = totalVenta();
  if (!venta.dividido) {
    venta.pagos = [{ medio: venta.pagos[0].medio, monto: total }];
  } else {
    venta.pagos[0].monto = centavos(Math.min(Math.max(venta.pagos[0].monto || 0, 0), total));
    venta.pagos[1].monto = centavos(total - venta.pagos[0].monto);
  }
}

function dibujarPagos() {
  ajustarPagos();
  $('#lista-pagos').innerHTML = venta.pagos.map((pago, i) => `
    <div class="pago">
      <select data-pago-medio="${i}" aria-label="Medio de pago ${i + 1}">
        ${Object.entries(MEDIOS).map(([valor, nombre]) => `<option value="${valor}"${valor === pago.medio ? ' selected' : ''}>${nombre}</option>`).join('')}
      </select>
      <input type="number" data-pago-monto="${i}" min="0" step="0.01" value="${pago.monto}"
             aria-label="Monto del pago ${i + 1}"${venta.dividido && i === 0 ? '' : ' readonly'}>
    </div>`).join('');
  $('#btn-dividir').textContent = venta.dividido ? 'Pagar con un solo medio' : 'Dividir el pago entre dos medios';
  dibujarVuelto();
}

function dibujarVuelto() {
  const enEfectivo = venta.pagos.filter((p) => p.medio === 'efectivo').reduce((suma, p) => suma + p.monto, 0);
  $('#bloque-vuelto').hidden = enEfectivo <= 0;
  const pagaCon = Number($('#paga-con').value);
  const texto = $('#vuelto');
  if (!pagaCon || enEfectivo <= 0) texto.textContent = '';
  else if (pagaCon < enEfectivo) texto.textContent = `Faltan ${dinero.format(enEfectivo - pagaCon)} en efectivo.`;
  else texto.textContent = `Vuelto: ${dinero.format(pagaCon - enEfectivo)}`;
}

function vaciarVenta() {
  venta.items = [];
  venta.pagos = [{ medio: 'efectivo', monto: 0 }];
  venta.dividido = false;
  $('#paga-con').value = '';
}

$('#btn-agregar-item').addEventListener('click', agregarItem);
$('#venta-cantidad').addEventListener('keydown', (evento) => {
  if (evento.key === 'Enter') {
    evento.preventDefault();
    agregarItem();
  }
});

$('#carrito-items').addEventListener('change', (evento) => {
  const campo = evento.target.closest('.carrito-cantidad');
  if (!campo) return;
  const item = venta.items[Number(campo.dataset.indice)];
  const producto = productoPorId(item.productoId);
  const cantidad = Number(campo.value);
  if (!Number.isInteger(cantidad) || cantidad < 1) errorVenta('La cantidad tiene que ser un número entero mayor a 0.');
  else if (cantidad > producto.stock) errorVenta(`No hay stock suficiente de ${producto.nombre}: hay ${producto.stock}.`);
  else {
    item.cantidad = cantidad;
    errorVenta('');
  }
  dibujarCarrito();
});

$('#carrito-items').addEventListener('click', (evento) => {
  const boton = evento.target.closest('[data-quitar]');
  if (!boton) return;
  venta.items.splice(Number(boton.dataset.quitar), 1);
  dibujarCarrito();
});

$('#btn-dividir').addEventListener('click', () => {
  const total = totalVenta();
  if (venta.dividido) {
    venta.dividido = false;
    venta.pagos = [venta.pagos[0]];
  } else {
    const otro = venta.pagos[0].medio === 'efectivo' ? 'transferencia' : 'efectivo';
    venta.dividido = true;
    venta.pagos = [{ medio: venta.pagos[0].medio, monto: centavos(total / 2) }, { medio: otro, monto: 0 }];
  }
  dibujarPagos();
});

$('#lista-pagos').addEventListener('change', (evento) => {
  const select = evento.target.closest('[data-pago-medio]');
  if (!select) return;
  venta.pagos[Number(select.dataset.pagoMedio)].medio = select.value;
  dibujarVuelto();
});

// Mientras se escribe el primer monto, el segundo se completa solo (sin redibujar, para no perder el foco).
$('#lista-pagos').addEventListener('input', (evento) => {
  const campo = evento.target.closest('[data-pago-monto="0"]');
  if (!campo || !venta.dividido) return;
  venta.pagos[0].monto = Number(campo.value) || 0;
  ajustarPagos();
  $('[data-pago-monto="1"]').value = venta.pagos[1].monto;
  dibujarVuelto();
});
$('#lista-pagos').addEventListener('focusout', (evento) => {
  if (evento.target.closest('[data-pago-monto="0"]')) dibujarPagos();
});

$('#paga-con').addEventListener('input', dibujarVuelto);

$('#form-venta').addEventListener('submit', async (evento) => {
  evento.preventDefault();
  if (!venta.items.length) return errorVenta('Agregá al menos un producto a la venta.');
  ajustarPagos();
  if (venta.pagos.some((p) => p.monto <= 0)) {
    return errorVenta('Si dividís el pago, los dos montos tienen que ser mayores a $0.');
  }

  const boton = $('#btn-cobrar');
  boton.disabled = true;
  try {
    const datos = await api('/ventas', {
      method: 'POST',
      body: JSON.stringify({ items: venta.items, pagos: venta.pagos }),
    });
    $('#dialogo-venta').close();
    vaciarVenta();
    avisar(`${datos.mensaje}.`);
    await cargarTodo();
  } catch (error) {
    errorVenta(error.message);
  } finally {
    boton.disabled = false;
  }
});

// ---------- Búsqueda ----------

$('#buscador').addEventListener('input', (evento) => {
  estado.busqueda = evento.target.value.trim().toLowerCase();
  dibujarTablas();
  dibujarMovimientos();
  dibujarVentas();
});

// Atajo: la tecla "/" va directo al buscador.
document.addEventListener('keydown', (evento) => {
  const escribiendo = ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement.tagName);
  if (evento.key === '/' && !escribiendo && !document.querySelector('dialog[open]')) {
    evento.preventDefault();
    $('#buscador').focus();
  }
});

$('#btn-salir').addEventListener('click', async () => {
  await fetch('/logout', { method: 'POST' });
  window.location.href = '/login';
});

// ---------- Arranque ----------

async function iniciar() {
  mostrarVista();
  estado.mesBalance = mesArgentina();
  $('#mes-balance').value = estado.mesBalance;
  $('#mes-balance').max = estado.mesBalance;
  const hoy = new Date().toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' });
  $('#fecha-hoy').textContent = hoy.charAt(0).toUpperCase() + hoy.slice(1);

  try {
    const negocio = await api('/negocio');
    $('#nombre-negocio').textContent = negocio.nombre;
    document.title = `Stock de ${negocio.nombre}`;
    $('#nombre-usuario').textContent = negocio.usuario;
    $('#avatar').textContent = negocio.usuario.slice(0, 2).toUpperCase();
    if (negocio.demo) {
      $('#banda-demo').hidden = false;
      $('#rol-usuario').textContent = 'Modo demo';
    }
    await cargarTodo();
  } catch (error) {
    avisar(error.message, true);
  }
}

iniciar();
// Cada minuto se actualiza solo (por si alguien más cargó algo).
setInterval(() => cargarTodo().catch(() => {}), 60000);
