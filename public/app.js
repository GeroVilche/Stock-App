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
  proveedores: [],
  pendientes: [],
  compromisos: null,
  comprasRecientes: [],
  reclamos: [],
  costos: [],
  pedidos: [],
  clientes: [],
  filtroHistorial: 'todos',
  negocio: '',
  monotributo: null,
  tienda: null,
  esDemo: false,
};

const $ = (selector) => document.querySelector(selector);
const dinero = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 });
const numero = new Intl.NumberFormat('es-AR');
const TIPOS = { venta: 'Venta', entrada: 'Entrada', ajuste: 'Ajuste' };
const VISTAS = {
  resumen: 'Resumen', ventas: 'Ventas', pedidos: 'Pedidos', caja: 'Caja', balance: 'Balance', proveedores: 'Proveedores',
  tienda: 'Mi tienda',
  productos: 'Productos', movimientos: 'Movimientos', reponer: 'Reponer',
};
const MEDIOS = { efectivo: 'Efectivo', transferencia: 'Transferencia', debito: 'Débito', credito: 'Crédito', mercadopago: 'Mercado Pago' };

// Fecha y mes de hoy en Argentina, en el formato que usan los campos de fecha (2026-11-30 y 2026-11).
const hoyArgentina = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date());
const mesArgentina = () => hoyArgentina().slice(0, 7);

// Días que faltan desde hoy hasta una fecha 'YYYY-MM-DD' (negativo si ya pasó).
function diasHasta(fecha) {
  const aDia = (texto) => Date.UTC(...texto.split('-').map((n, i) => (i === 1 ? Number(n) - 1 : Number(n))));
  return Math.round((aDia(fecha) - aDia(hoyArgentina())) / 86400000);
}

// '2026-12-08' → 'mar 8/12'
function fechaCorta(fecha) {
  const [anio, mes, dia] = fecha.split('-').map(Number);
  const nombreDia = new Date(anio, mes - 1, dia).toLocaleDateString('es-AR', { weekday: 'short' }).replace('.', '');
  return `${nombreDia} ${dia}/${mes}`;
}

// Cómo se lee una fecha cercana: "hoy", "mañana", "en 3 días", "hace 2 días".
function cuando(fecha) {
  const dias = diasHasta(fecha);
  if (dias === 0) return 'hoy';
  if (dias === 1) return 'mañana';
  if (dias === -1) return 'ayer';
  return dias > 0 ? `en ${dias} días` : `hace ${-dias} días`;
}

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
// Lo que se puede vender: el stock menos lo reservado para pedidos en curso.
const disponibleDe = (producto) => producto.stock - (producto.reservado || 0);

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
  const [productos, movimientos, resumen, ventasDias, ventas, caja, gastos, categoriasGasto,
    proveedores, pendientes, compromisos, comprasRecientes, reclamos, costos, pedidos, clientes] = await Promise.all([
    api('/stock'),
    api('/movimientos?limite=100'),
    api('/resumen'),
    api('/ventas-por-dia?dias=14'),
    api('/ventas?limite=100'),
    api('/caja/hoy'),
    api(`/gastos?mes=${mesArgentina()}`),
    api('/categorias-gasto'),
    api('/proveedores'),
    api('/compras/pendientes'),
    api('/compromisos'),
    api('/compras/recientes'),
    api('/reclamos'),
    api('/costos'),
    api('/pedidos'),
    api('/clientes'),
  ]);
  Object.assign(estado, {
    productos, movimientos, resumen, ventasDias, ventas, caja, gastos, categoriasGasto,
    proveedores, pendientes, compromisos, comprasRecientes, reclamos, costos, pedidos, clientes,
  });
  dibujar();
  await cargarBalance();
}

async function cargarBalance() {
  const [balance, monotributo] = await Promise.all([
    api(`/balance?mes=${estado.mesBalance}`),
    api('/monotributo'),
  ]);
  estado.balance = balance;
  estado.monotributo = monotributo;
  $('#btn-exportar').href = `/exportar?mes=${estado.mesBalance}`;
  dibujarBalance();
  dibujarMonotributo();
}

// ---------- Tope del monotributo ----------

function dibujarMonotributo() {
  const m = estado.monotributo;
  const panel = $('#panel-monotributo');
  $('#monotributo-periodo').textContent = `Ventas desde el ${m.desde}`;
  if (document.activeElement !== $('#monotributo-tope')) $('#monotributo-tope').value = m.tope ?? '';
  if (!m.tope) {
    panel.className = 'panel panel-monotributo';
    $('#monotributo-texto').innerHTML = `En los últimos 12 meses vendiste <strong>${dinero.format(m.vendido)}</strong>. Cargá el tope de tu categoría y te avisamos cuando te estés acercando.`;
    $('#monotributo-relleno').style.width = '0%';
    return;
  }
  const porcentaje = Math.round((m.vendido / m.tope) * 100);
  let nivel = 'es-bien';
  let aviso = `Vas bien: te quedan ${dinero.format(Math.max(m.tope - m.vendido, 0))} hasta el tope.`;
  if (porcentaje >= 100) {
    nivel = 'es-pasado';
    aviso = 'Pasaste el tope de tu categoría: hablalo con tu contador.';
  } else if (porcentaje >= 80) {
    nivel = 'es-cerca';
    aviso = `Te estás acercando al tope: quedan ${dinero.format(m.tope - m.vendido)}. Conviene avisarle a tu contador.`;
  }
  panel.className = `panel panel-monotributo ${nivel}`;
  $('#monotributo-texto').innerHTML = `<strong>${porcentaje}%</strong> del tope · ${dinero.format(m.vendido)} de ${dinero.format(m.tope)}<span class="sub">${aviso}</span>`;
  $('#monotributo-relleno').style.width = `${Math.min(porcentaje, 100)}%`;
}

$('#form-monotributo').addEventListener('submit', async (evento) => {
  evento.preventDefault();
  const boton = evento.target.querySelector('[type="submit"]');
  boton.disabled = true;
  try {
    const valor = $('#monotributo-tope').value;
    const datos = await api('/monotributo', { method: 'PUT', body: JSON.stringify({ tope: valor === '' ? null : Number(valor) }) });
    estado.monotributo = datos;
    avisar(`${datos.mensaje}.`);
    $('#monotributo-tope').blur();
    dibujarMonotributo();
  } catch (error) {
    avisar(error.message, true);
  } finally {
    boton.disabled = false;
  }
});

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
  dibujarProveedores();
  dibujarPedidos();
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
// Redondea un precio de venta igual que el servidor: desde $1.000, a los $100; abajo, a los $10.
// Siempre para arriba (se resta un centavo para que un precio ya redondo, como 6.800, no suba a 6.900).
const redondearPrecio = (precio) => {
  const paso = precio >= 1000 ? 100 : 10;
  return Math.ceil((precio - 0.01) / paso) * paso;
};
// Margen real entre costo y precio, en %, con un decimal.
const margenDe = (costo, precio) => Math.round(((precio / costo) - 1) * 1000) / 10;
const porcentaje = (n) => `${String(n).replace('.', ',')}%`;

function filaProducto(p, completa = false) {
  const tope = Math.max(p.stock, p.stock_minimo * 2, 1);
  const lleno = (p.stock / tope) * 100;
  const minimo = (p.stock_minimo / tope) * 100;
  const bajo = estaBajo(p);
  return `
    <tr class="${bajo ? 'fila-baja' : ''}">
      <td><strong>${esc(p.nombre)}</strong><span class="sub">${esc(categoriaDe(p))}${p.reservado ? ` · <span class="texto-reservado">${p.reservado} reservados</span>` : ''}${completa && p.en_tienda === false ? ' · no está en la tienda' : ''}</span></td>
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
      ${completa ? `
      <td class="num">${p.costo ? dinero.format(p.costo) : '—'}</td>
      <td class="num">${p.costo ? porcentaje(margenDe(p.costo, p.precio)) : '—'}${p.margen !== null ? '<span class="sub">se mantiene</span>' : ''}</td>` : ''}
      <td class="num">${dinero.format(p.precio)}</td>
      <td>${bajo ? '<span class="estado estado-bajo">Reponer</span>' : '<span class="estado estado-ok">Bien</span>'}</td>
      ${completa ? `<td class="num"><button class="btn-texto" data-editar-producto="${p.id}">Editar</button></td>` : ''}
    </tr>`;
}

function coincideBusqueda(texto) {
  return !estado.busqueda || texto.toLowerCase().includes(estado.busqueda);
}

function dibujarTablas() {
  const visibles = estado.productos.filter((p) => coincideBusqueda(`${p.nombre} ${categoriaDe(p)} ${p.codigo_barras || ''}`));
  const deLaCategoria = visibles.filter((p) => estado.categoria === 'Todas' || categoriaDe(p) === estado.categoria);
  const vacio = (texto) => `<tr><td colspan="5" class="vacio">${texto}</td></tr>`;
  const mensajeVacio = estado.productos.length
    ? 'Ningún producto coincide con la búsqueda.'
    : 'Todavía no cargaste productos. Creá el primero desde Productos.';

  $('#tabla-resumen').innerHTML = deLaCategoria.map((p) => filaProducto(p)).join('') || vacio(mensajeVacio);
  $('#tabla-productos').innerHTML = visibles.map((p) => filaProducto(p, true)).join('')
    || `<tr><td colspan="8" class="vacio">${mensajeVacio}</td></tr>`;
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
          <span class="sub">${fecha.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })}, ${v.pedido_id ? `pedido #${v.pedido_id}` : `venta #${v.id}`}</span></td>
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

// ---------- Proveedores ----------

const FRECUENCIAS = { semanal: 'Cada semana', quincenal: 'Cada 2 semanas', mensual: 'Cada mes', sin_fijo: 'Sin día fijo' };
const formaDePago = (dias) => (dias === 0 ? 'Al recibir' : `A ${dias} días`);
const proveedorPorId = (id) => estado.proveedores.find((p) => p.id === id);

function dibujarProveedores() {
  dibujarAlertaPlata();
  dibujarPedidos();
  dibujarPendientes();
  dibujarReclamos();

  $('#tabla-proveedores').innerHTML = estado.proveedores.map((p) => `
    <tr>
      <td><strong class="celda-nombre">${esc(p.nombre)}</strong>${p.telefono ? `<span class="sub">${esc(p.telefono)}</span>` : ''}</td>
      <td>${FRECUENCIAS[p.frecuencia]}</td>
      <td>${p.proximo_pedido ? fechaCorta(p.proximo_pedido) : '—'}</td>
      <td class="num">${p.monto_estimado != null ? dinero.format(p.monto_estimado) : '—'}</td>
      <td>${formaDePago(p.dias_para_pagar)}</td>
      <td class="num${p.deuda ? ' es-deuda' : ''}">${p.deuda ? dinero.format(p.deuda) : '—'}${p.a_favor ? `<span class="sub texto-a-favor">${dinero.format(p.a_favor)} a favor</span>` : ''}</td>
      <td class="num"><button class="btn-texto" data-editar-proveedor="${p.id}">Editar</button></td>
    </tr>`).join('')
    || '<tr><td colspan="7" class="vacio">Todavía no cargaste proveedores. Empezá con el botón "Nuevo proveedor".</td></tr>';
}

function dibujarAlertaPlata() {
  const c = estado.compromisos;
  const panel = $('#alerta-plata');
  panel.classList.toggle('es-peligro', !c.alcanza);
  const sobra = c.promedio_semanal - c.a_pagar_7_dias;

  if (c.a_pagar_7_dias === 0) {
    $('#alerta-titulo').textContent = 'No tenés pagos a proveedores en los próximos 7 días.';
  } else if (c.alcanza) {
    $('#alerta-titulo').textContent = `Alcanza: te quedaría un margen de ${dinero.format(sobra)} esta semana.`;
  } else {
    $('#alerta-titulo').textContent = `Ojo: esta semana tenés que pagar ${dinero.format(-sobra)} más de lo que entra en promedio.`;
  }
  const partes = [];
  if (c.compras_7_dias) partes.push(`${dinero.format(c.compras_7_dias)} de compras que ya llegaron`);
  if (c.estimados_7_dias) partes.push(`${dinero.format(c.estimados_7_dias)} estimados de pedidos que vienen`);
  $('#alerta-detalle').textContent = partes.length
    ? `En los próximos 7 días: ${partes.join(' y ')}. Lo que entra se calcula con el promedio de ventas de las últimas 4 semanas.`
    : 'Lo que entra se calcula con el promedio de ventas de las últimas 4 semanas.';

  const maximo = Math.max(c.a_pagar_7_dias, c.promedio_semanal, 1);
  $('#barra-pagar').style.width = `${(c.a_pagar_7_dias / maximo) * 100}%`;
  $('#barra-entra').style.width = `${(c.promedio_semanal / maximo) * 100}%`;
  $('#alerta-pagar').textContent = dinero.format(c.a_pagar_7_dias);
  $('#alerta-entra').textContent = dinero.format(c.promedio_semanal);
}

function dibujarPedidos() {
  const conFecha = estado.proveedores
    .filter((p) => p.proximo_pedido)
    .sort((a, b) => a.proximo_pedido.localeCompare(b.proximo_pedido));
  $('#lista-pedidos').innerHTML = conFecha.map((p) => {
    const dias = diasHasta(p.proximo_pedido);
    const etiqueta = dias < 0 ? `atrasado ${-dias} ${dias === -1 ? 'día' : 'días'}` : cuando(p.proximo_pedido);
    return `
      <li class="item">
        <span class="fecha-pedido${dias <= 0 ? ' es-hoy' : ''}${dias < 0 ? ' es-atrasado' : ''}">
          <strong>${fechaCorta(p.proximo_pedido).split(' ')[1]}</strong>${fechaCorta(p.proximo_pedido).split(' ')[0]}
        </span>
        <div class="item-texto">
          <strong>${esc(p.nombre)}</strong>
          <span class="sub">${etiqueta}${p.monto_estimado ? ` · unos ${dinero.format(p.monto_estimado)}` : ''} · ${formaDePago(p.dias_para_pagar).toLowerCase()}</span>
        </div>
        <div class="item-botones">
          <button class="btn btn-claro btn-chico" data-recibir="${p.id}">Llegó</button>
          <button class="btn-texto" data-saltar="${p.id}" title="Esta vez no se pide: pasa a la fecha siguiente">Saltar</button>
        </div>
      </li>`;
  }).join('') || '<li class="vacio">Cuando cargues proveedores con día fijo, acá vas a ver qué pedido toca cada día.</li>';
}

function dibujarPendientes() {
  const total = estado.pendientes.reduce((suma, c) => suma + c.total - c.descuento, 0);
  $('#deuda-total').textContent = total ? `${dinero.format(total)} en total` : '';
  $('#lista-pendientes').innerHTML = estado.pendientes.map((c) => {
    const dias = c.dias_para_vencer;
    const vence = dias < 0 ? `venció ${cuando(c.vence)}` : `vence ${cuando(c.vence)} (${fechaCorta(c.vence)})`;
    const detalle = (c.items || []).map((i) => `${i.cantidad} ${esc(i.nombre)}`).join(', ');
    return `
      <li class="item">
        <div class="item-texto">
          <strong>${esc(c.proveedor)} <span class="apagado">· compra #${c.id}</span></strong>
          <span class="sub ${dias < 0 ? 'texto-vencido' : dias <= 3 ? 'texto-por-vencer' : ''}">${vence}</span>
          <span class="sub detalle-compra" title="${detalle}">${detalle}</span>
        </div>
        <span class="monto-item">
          <strong>${dinero.format(c.total - c.descuento)}</strong>
          ${c.a_favor ? `<span class="sub texto-a-favor">− ${dinero.format(Math.min(c.a_favor, c.total - c.descuento))} a favor</span>` : ''}
        </span>
        <button class="btn btn-claro btn-chico" data-pagar="${c.id}">Pagar</button>
      </li>`;
  }).join('') || '<li class="vacio">No le debés nada a ningún proveedor.</li>';
}

// ---------- Pedidos ----------

const ESTADOS_PEDIDO = {
  nuevo: 'Nuevo', preparando: 'Preparando', listo: 'Listo', en_camino: 'En camino',
  entregado: 'Entregado', cancelado: 'Cancelado',
};
const COLUMNAS_TABLERO = [
  ['nuevo', 'Nuevos'], ['preparando', 'Preparando'], ['listo', 'Listos'], ['en_camino', 'En camino'],
];
const ENTREGAS = { retiro: 'Retira', envio: 'Envío', correo: 'Correo' };
const estaActivo = (p) => !['entregado', 'cancelado'].includes(p.estado);
const pedidoPorId = (id) => estado.pedidos.find((p) => p.id === id);

// El paso que sigue: el que retira no pasa por "en camino".
function siguientePaso(p) {
  const pasos = p.entrega === 'retiro'
    ? ['nuevo', 'preparando', 'listo', 'entregado']
    : ['nuevo', 'preparando', 'listo', 'en_camino', 'entregado'];
  return pasos[pasos.indexOf(p.estado) + 1];
}
const TEXTO_PASO = { preparando: 'Preparar', listo: 'Marcar listo', en_camino: 'Despachar', entregado: 'Entregar' };

const resumenItems = (p) => (p.items || []).map((i) => `${i.cantidad} ${i.nombre}`).join(', ');

// Para cuándo es: "hoy", "mañana", "atrasado 2 días" o la fecha.
function textoFecha(p) {
  if (!p.fecha_entrega) return '';
  const dias = diasHasta(p.fecha_entrega);
  if (dias < 0 && estaActivo(p)) return `atrasado ${-dias} ${dias === -1 ? 'día' : 'días'}`;
  if (dias === 0) return 'hoy';
  if (dias === 1) return 'mañana';
  return fechaCorta(p.fecha_entrega);
}

function textoEntrega(p) {
  if (p.entrega === 'retiro') return ['Retira', p.horario].filter(Boolean).join(' · ');
  if (p.entrega === 'envio') return `Envío · ${p.direccion || ''}`;
  return [p.correo || 'Correo', p.seguimiento || p.localidad].filter(Boolean).join(' · ');
}

function chipPago(p) {
  if (p.pago) return '<span class="chip-pago es-pagado">Pagado</span>';
  return `<span class="chip-pago es-pendiente">Cobra al ${p.entrega === 'retiro' ? 'retirar' : 'entregar'}</span>`;
}

// Teléfono argentino → formato de WhatsApp (549 + característica + número).
function numeroWhatsApp(telefono) {
  let digitos = String(telefono || '').replace(/\D/g, '').replace(/^0+/, '');
  if (!digitos) return '';
  if (!digitos.startsWith('54')) digitos = `549${digitos}`;
  return digitos;
}

// El mensaje cambia según en qué etapa está el pedido.
function mensajeWhatsApp(p) {
  const nombre = p.cliente.split(' ')[0];
  const cobro = p.pago ? '' : ` El total es ${dinero.format(p.total)}.`;
  if (p.estado === 'listo' && p.entrega === 'retiro') {
    return `¡Hola ${nombre}! Tu pedido #${p.id} ya está listo para retirar en ${estado.negocio}.${cobro}`;
  }
  if (p.estado === 'en_camino' && p.entrega === 'correo') {
    return `¡Hola ${nombre}! Tu pedido #${p.id} ya fue despachado por ${p.correo || 'correo'}. Código de seguimiento: ${p.seguimiento}.${p.dias_estimados ? ` Tarda aproximadamente ${p.dias_estimados}.` : ''}`;
  }
  if (p.estado === 'en_camino' || (p.estado === 'listo' && p.entrega === 'envio')) {
    return `¡Hola ${nombre}! Tu pedido #${p.id} ya sale para ${p.direccion || 'tu casa'}.${cobro}`;
  }
  if (p.estado === 'entregado') return `¡Gracias por tu compra, ${nombre}! Cualquier cosa, estamos a disposición.`;
  return `¡Hola ${nombre}! Recibimos tu pedido #${p.id}: ${resumenItems(p)}. Total: ${dinero.format(p.total)}. Te avisamos cuando esté listo.`;
}

function enlaceWhatsApp(p) {
  const numero = numeroWhatsApp(p.telefono);
  return numero ? `https://wa.me/${numero}?text=${encodeURIComponent(mensajeWhatsApp(p))}` : '';
}

function botonesPedido(p) {
  const paso = siguientePaso(p);
  const whatsapp = enlaceWhatsApp(p);
  return `
    <div class="tarjeta-botones">
      ${paso ? `<button class="btn btn-claro btn-chico" data-avanzar="${p.id}">${TEXTO_PASO[paso]}</button>` : ''}
      ${whatsapp ? `<a class="btn-icono" data-whatsapp href="${whatsapp}" target="_blank" rel="noopener" aria-label="Escribirle a ${esc(p.cliente)} por WhatsApp" title="Avisar por WhatsApp">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 20.5l1.3-4A8.5 8.5 0 1 1 8 19.4z"/><path d="M9 9.5c0 3 2.5 5.5 5.5 5.5l1-1.5-2-1-1 .8a4 4 0 0 1-2-2l.8-1-1-2z"/></svg>
      </a>` : ''}
    </div>`;
}

// Para hoy: lo que vence hoy o está atrasado, y lo que hay que despachar por correo.
function esParaHoy(p) {
  if (!estaActivo(p)) return false;
  if (p.origen === 'tienda' && p.estado === 'nuevo') return true;
  if (p.fecha_entrega && diasHasta(p.fecha_entrega) <= 0) return true;
  return p.entrega === 'correo' && p.estado !== 'en_camino';
}

function dibujarPedidos() {
  const activos = estado.pedidos.filter(estaActivo);
  const paraHoy = activos.filter(esParaHoy);
  const contador = $('#contador-pedidos');
  contador.textContent = paraHoy.length;
  contador.hidden = paraHoy.length === 0;

  $('#lista-hoy').innerHTML = paraHoy.map((p) => {
    const atrasado = p.fecha_entrega && diasHasta(p.fecha_entrega) < 0;
    let cuandoTexto = p.fecha_entrega ? textoFecha(p) : 'despachar';
    if (!p.fecha_entrega && p.origen === 'tienda' && p.estado === 'nuevo') cuandoTexto = 'nuevo online';
    return `
      <li class="item fila-hoy" data-ver-pedido="${p.id}">
        <span class="etiqueta-hoy${atrasado ? ' es-atrasado' : ''}">${cuandoTexto}</span>
        <div class="item-texto">
          <strong>#${p.id} ${esc(p.cliente)} <span class="apagado">· ${ESTADOS_PEDIDO[p.estado]}</span>${p.origen === 'tienda' ? ' <span class="chip-tienda">Tienda</span>' : ''}</strong>
          <span class="sub">${esc(textoEntrega(p))} · ${esc(resumenItems(p))}</span>
        </div>
        ${chipPago(p)}
        ${botonesPedido(p)}
      </li>`;
  }).join('') || '<li class="vacio">No hay nada pendiente para hoy.</li>';

  $('#tablero').innerHTML = COLUMNAS_TABLERO.map(([clave, titulo]) => {
    const deLaColumna = activos.filter((p) => p.estado === clave);
    return `
      <section class="columna-tablero">
        <h3>${titulo} <span>${deLaColumna.length}</span></h3>
        ${deLaColumna.map((p) => {
          const fecha = textoFecha(p);
          return `
            <article class="tarjeta-pedido${esParaHoy(p) ? ' es-hoy' : ''}" data-ver-pedido="${p.id}" tabindex="0">
              <div class="tarjeta-cabecera">
                <strong>#${p.id} ${esc(p.cliente)}</strong>
                ${p.origen === 'tienda' ? '<span class="chip-tienda">Tienda</span>' : ''}
                ${fecha ? `<span class="fecha-tarjeta${fecha.startsWith('atrasado') ? ' es-atrasado' : ''}">${fecha}</span>` : ''}
              </div>
              <p class="tarjeta-items">${esc(resumenItems(p))}</p>
              <p class="tarjeta-entrega">${esc(textoEntrega(p))}</p>
              <div class="tarjeta-pie">${chipPago(p)}<strong>${dinero.format(p.total)}</strong></div>
              ${botonesPedido(p)}
            </article>`;
        }).join('') || '<p class="columna-vacia">—</p>'}
      </section>`;
  }).join('');

  dibujarHistorial();
}

function dibujarHistorial() {
  const cerrados = estado.pedidos
    .filter((p) => !estaActivo(p))
    .filter((p) => estado.filtroHistorial === 'todos' || p.estado === estado.filtroHistorial)
    .filter((p) => coincideBusqueda(`#${p.id} ${p.cliente} ${resumenItems(p)}`))
    .sort((a, b) => (b.entregado_el || b.cancelado_el).localeCompare(a.entregado_el || a.cancelado_el) || b.id - a.id);
  $('#conteo-historial').textContent = `${cerrados.length} ${cerrados.length === 1 ? 'pedido' : 'pedidos'}`;
  $('#tabla-historial').innerHTML = cerrados.map((p) => `
    <tr class="fila-clic" data-ver-pedido="${p.id}">
      <td class="fecha-celda">#${p.id}<span class="sub">${fechaCorta(p.entregado_el || p.cancelado_el)}</span></td>
      <td>${esc(p.cliente)}</td>
      <td class="detalle-venta">${esc(resumenItems(p))}</td>
      <td>${ENTREGAS[p.entrega]}${p.entrega === 'correo' && p.seguimiento ? `<span class="sub">${esc(p.seguimiento)}</span>` : ''}</td>
      <td><span class="estado-pedido estado-${p.estado}">${ESTADOS_PEDIDO[p.estado]}</span></td>
      <td class="num"><strong>${dinero.format(p.total)}</strong></td>
    </tr>`).join('')
    || '<tr><td colspan="6" class="vacio">Acá van a quedar los pedidos entregados y cancelados.</td></tr>';
}

async function accionPedido(url, cuerpo = {}) {
  const datos = await api(url, { method: 'POST', body: JSON.stringify(cuerpo) });
  avisar(`${datos.mensaje}.`);
  await cargarTodo();
}

// Desde la tarjeta: avanza un paso. Si toca entregar y falta cobrar, abre el detalle para elegir el medio.
async function avanzarPedido(id, boton) {
  const p = pedidoPorId(id);
  if (siguientePaso(p) === 'entregado' && !p.pago) {
    abrirDialogo('dialogo-detalle-pedido', { pedidoId: id });
    $('#dialogo-detalle-pedido .dialogo-error').textContent = 'Falta cobrarlo: elegí con qué paga y tocá "Cobrar y entregar".';
    return;
  }
  if (siguientePaso(p) === 'en_camino' && p.entrega === 'correo' && !p.seguimiento) {
    abrirDialogo('dialogo-detalle-pedido', { pedidoId: id });
    $('#dialogo-detalle-pedido .dialogo-error').textContent = 'Escribí el código de seguimiento que te dio el correo y tocá "Despachar".';
    $('#envio-seguimiento').focus();
    return;
  }
  boton.disabled = true;
  try {
    await accionPedido(siguientePaso(p) === 'entregado' ? `/pedidos/${id}/entregar` : `/pedidos/${id}/avanzar`);
  } catch (error) {
    avisar(error.message, true);
    boton.disabled = false;
  }
}

// ---------- Detalle de un pedido ----------

let pedidoAbierto = null;

function dibujarDetallePedido(id) {
  const p = pedidoPorId(id);
  pedidoAbierto = p;
  const activo = estaActivo(p);
  $('#titulo-detalle-pedido').textContent = `Pedido #${p.id}${p.origen === 'tienda' ? ' · tienda online' : ''}`;
  $('#detalle-estado').className = `estado-pedido estado-${p.estado}`;
  $('#detalle-estado').textContent = ESTADOS_PEDIDO[p.estado];

  const productos = (p.items || []).reduce((suma, i) => suma + i.cantidad * i.precio, 0);
  const fechas = [`Creado el ${fechaCorta(p.creado.slice(0, 10))}`];
  if (p.entregado_el) fechas.push(`entregado el ${fechaCorta(p.entregado_el)}`);
  if (p.cancelado_el) fechas.push(`cancelado el ${fechaCorta(p.cancelado_el)}`);
  let entrega = ENTREGAS[p.entrega];
  if (p.fecha_entrega) entrega += ` · ${textoFecha(p)}${p.horario ? `, ${esc(p.horario)}` : ''}`;
  if (p.entrega !== 'retiro') entrega += `<br>${esc([p.direccion, p.localidad].filter(Boolean).join(', '))}`;
  if (p.entrega === 'correo' && p.dias_estimados) entrega += `<br>Tarda ${esc(p.dias_estimados)}`;

  $('#detalle-cuerpo').innerHTML = `
    <dl class="datos-pedido">
      <div><dt>Cliente</dt><dd>${esc(p.cliente)}${p.telefono ? `<span class="sub">${esc(p.telefono)}</span>` : ''}</dd></div>
      <div><dt>Entrega</dt><dd>${entrega}</dd></div>
      <div><dt>Pago</dt><dd>${p.pago
        ? `Pagado con ${MEDIOS[p.pago.medio]} el ${fechaCorta(p.pago.fecha)}`
        : `<span class="texto-pendiente">Falta cobrar ${dinero.format(p.total)}</span>`}</dd></div>
      ${p.nota ? `<div><dt>Nota</dt><dd>${esc(p.nota)}</dd></div>` : ''}
    </dl>
    <ul class="lineas-pedido">
      ${(p.items || []).map((i) => `<li><span>${i.cantidad} × ${esc(i.nombre)}</span><span>${dinero.format(i.cantidad * i.precio)}</span></li>`).join('')}
      ${p.entrega !== 'retiro' ? `<li class="apagado"><span>Envío</span><span>${p.costo_envio ? dinero.format(p.costo_envio) : 'Gratis'}</span></li>` : ''}
      <li class="total-pedido"><span>Total</span><strong>${dinero.format(productos + p.costo_envio)}</strong></li>
    </ul>
    <p class="sub">${fechas.join(' · ')}</p>`;

  // Datos del correo, editables mientras el pedido está en curso.
  const conCorreo = p.entrega === 'correo' && activo;
  $('#detalle-envio').hidden = !conCorreo;
  if (conCorreo) {
    $('#envio-correo').value = p.correo || '';
    $('#envio-seguimiento').value = p.seguimiento || '';
    $('#envio-dias').value = p.dias_estimados || '';
  }

  // Cobro: solo si está en curso y sin cobrar.
  const sinCobrar = activo && !p.pago;
  $('#detalle-cobro').hidden = !sinCobrar;
  $('#detalle-medio').innerHTML = Object.entries(MEDIOS).map(([valor, nombre]) => `<option value="${valor}">${nombre}</option>`).join('');

  const paso = siguientePaso(p);
  $('#btn-avanzar-pedido').hidden = !paso;
  $('#btn-avanzar-pedido').textContent = paso === 'entregado' && !p.pago ? 'Cobrar y entregar' : TEXTO_PASO[paso] || '';
  $('#btn-cancelar-pedido').hidden = !activo;
  $('#btn-cancelar-pedido').textContent = 'Cancelar pedido';
  delete $('#btn-cancelar-pedido').dataset.confirmar;
  const whatsapp = enlaceWhatsApp(p);
  $('#detalle-whatsapp').hidden = !whatsapp;
  $('#detalle-whatsapp').href = whatsapp || '#';
}

const errorDetalle = (texto) => { $('#dialogo-detalle-pedido .dialogo-error').textContent = texto; };

async function accionDetalle(boton, url, cuerpo) {
  boton.disabled = true;
  try {
    await accionPedido(url, cuerpo);
    $('#dialogo-detalle-pedido').close();
  } catch (error) {
    errorDetalle(error.message);
  } finally {
    boton.disabled = false;
  }
}

// Guarda lo que está escrito en los datos del correo (sin tener que tocar "Guardar datos del envío").
async function guardarEnvioEscrito(p) {
  await api(`/pedidos/${p.id}/envio`, {
    method: 'PUT',
    body: JSON.stringify({
      correo: $('#envio-correo').value,
      seguimiento: $('#envio-seguimiento').value,
      diasEstimados: $('#envio-dias').value,
    }),
  });
}

$('#btn-avanzar-pedido').addEventListener('click', async (evento) => {
  const p = pedidoAbierto;
  const paso = siguientePaso(p);
  if (paso === 'entregado') {
    accionDetalle(evento.target, `/pedidos/${p.id}/entregar`, p.pago ? {} : { medio: $('#detalle-medio').value });
    return;
  }
  // Al despachar por correo, primero se guarda el código de seguimiento que se escribió.
  if (paso === 'en_camino' && p.entrega === 'correo') {
    if (!$('#envio-seguimiento').value.trim()) {
      errorDetalle('Escribí el código de seguimiento que te dio el correo y tocá "Despachar".');
      $('#envio-seguimiento').focus();
      return;
    }
    try {
      await guardarEnvioEscrito(p);
    } catch (error) {
      errorDetalle(error.message);
      return;
    }
  }
  accionDetalle(evento.target, `/pedidos/${p.id}/avanzar`);
});

$('#btn-cobrar-pedido').addEventListener('click', (evento) => {
  accionDetalle(evento.target, `/pedidos/${pedidoAbierto.id}/cobrar`, { medio: $('#detalle-medio').value });
});

$('#btn-guardar-envio').addEventListener('click', async (evento) => {
  const boton = evento.target;
  boton.disabled = true;
  try {
    await guardarEnvioEscrito(pedidoAbierto);
    avisar('Datos del envío guardados.');
    await cargarTodo();
    errorDetalle('');
    dibujarDetallePedido(pedidoAbierto.id);
  } catch (error) {
    errorDetalle(error.message);
  } finally {
    boton.disabled = false;
  }
});

// Cancelar pide confirmación en el mismo botón. Si estaba cobrado, se registra la devolución.
$('#btn-cancelar-pedido').addEventListener('click', (evento) => {
  const boton = evento.target;
  const p = pedidoAbierto;
  if (boton.dataset.confirmar !== 'si') {
    boton.dataset.confirmar = 'si';
    boton.textContent = p.pago
      ? `¿Seguro? Se registra la devolución de ${dinero.format(p.total)} con ${MEDIOS[p.pago.medio]}`
      : '¿Seguro? Tocá de nuevo para cancelar';
    return;
  }
  accionDetalle(boton, `/pedidos/${p.id}/cancelar`, p.pago ? { medioDevolucion: p.pago.medio } : {});
});

// ---------- Hoja de reparto ----------

function dibujarReparto() {
  const envios = estado.pedidos
    .filter((p) => estaActivo(p) && p.entrega === 'envio' && (!p.fecha_entrega || diasHasta(p.fecha_entrega) <= 0))
    .sort((a, b) => (a.direccion || '').localeCompare(b.direccion || ''));
  const hoy = new Date().toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' });
  const aCobrar = envios.filter((p) => !p.pago).reduce((suma, p) => suma + p.total, 0);
  $('#reparto-fecha').textContent = envios.length
    ? `${hoy.charAt(0).toUpperCase() + hoy.slice(1)} · ${envios.length} ${envios.length === 1 ? 'envío' : 'envíos'} · a cobrar ${dinero.format(aCobrar)}`
    : 'No hay envíos para hoy.';
  $('#lista-reparto').innerHTML = envios.map((p) => `
    <li>
      <div class="reparto-direccion"><strong>${esc(p.direccion || 'Sin dirección')}</strong>${p.localidad ? `, ${esc(p.localidad)}` : ''}</div>
      <div>#${p.id} ${esc(p.cliente)}${p.telefono ? ` · ${esc(p.telefono)}` : ''}${p.horario ? ` · ${esc(p.horario)}` : ''}</div>
      <div class="sub">${esc(resumenItems(p))}${p.nota ? ` · ${esc(p.nota)}` : ''}</div>
      <div class="reparto-cobro${p.pago ? '' : ' es-cobrar'}">${p.pago ? 'Pagado' : `Cobrar ${dinero.format(p.total)}`}</div>
    </li>`).join('');
}

$('#btn-imprimir-reparto').addEventListener('click', () => window.print());

// ---------- Nuevo pedido ----------

const nuevoPedido = { items: [], clienteId: null };
const errorPedido = (texto) => { $('#form-pedido .dialogo-error').textContent = texto; };
const entregaElegida = () => document.querySelector('input[name="entrega"]:checked').value;

$('#pedido-medio').innerHTML = Object.entries(MEDIOS).map(([valor, nombre]) => `<option value="${valor}">${nombre}</option>`).join('');

function prepararPedido() {
  nuevoPedido.items = [];
  nuevoPedido.clienteId = null;
  $('#form-pedido').reset();
  $('#lista-clientes').innerHTML = estado.clientes
    .map((c) => `<option value="${esc(c.nombre)}">${esc([c.telefono, c.localidad].filter(Boolean).join(' · '))}</option>`).join('');
  $('#pedido-fecha').value = hoyArgentina();
  $('#pedido-fecha').min = hoyArgentina();
  $('#pedido-cliente-ayuda').textContent = '';
  dibujarFormularios();
  cambioDeEntrega();
  dibujarItemsPedido();
}

// Si el nombre coincide con un cliente que ya existe, se usan sus datos.
$('#pedido-cliente').addEventListener('input', () => {
  const nombre = $('#pedido-cliente').value.trim().toLowerCase();
  const encontrado = estado.clientes.find((c) => c.nombre.toLowerCase() === nombre);
  nuevoPedido.clienteId = encontrado ? encontrado.id : null;
  $('#pedido-cliente-ayuda').textContent = encontrado
    ? `Cliente que ya tenés cargado${encontrado.pedidos ? ` (${encontrado.pedidos} ${encontrado.pedidos === 1 ? 'pedido anterior' : 'pedidos anteriores'})` : ''}.`
    : (nombre ? 'Cliente nuevo: se guarda con el pedido.' : '');
  if (encontrado) {
    if (!$('#pedido-telefono').value) $('#pedido-telefono').value = encontrado.telefono || '';
    if (!$('#pedido-direccion').value) $('#pedido-direccion').value = encontrado.direccion || '';
    if (!$('#pedido-localidad').value) $('#pedido-localidad').value = encontrado.localidad || '';
  }
});

// Cada forma de entrega muestra sus campos. Por correo se cobra antes y no en efectivo.
function cambioDeEntrega() {
  const entrega = entregaElegida();
  $('#bloque-fecha').hidden = entrega === 'correo';
  $('#bloque-direccion').hidden = entrega === 'retiro';
  $('#bloque-correo').hidden = entrega !== 'correo';
  $('#bloque-envio').hidden = entrega === 'retiro';
  const pagado = $('#pedido-pagado');
  const efectivo = $('#pedido-medio').querySelector('option[value="efectivo"]');
  if (entrega === 'correo') {
    pagado.checked = true;
    pagado.disabled = true;
    efectivo.disabled = true;
    if ($('#pedido-medio').value === 'efectivo') $('#pedido-medio').value = 'transferencia';
  } else {
    pagado.disabled = false;
    efectivo.disabled = false;
  }
  dibujarPagoPedido();
  dibujarItemsPedido();
}
document.querySelectorAll('input[name="entrega"]').forEach((r) => r.addEventListener('change', cambioDeEntrega));
$('#pedido-pagado').addEventListener('change', dibujarPagoPedido);
$('#pedido-envio').addEventListener('input', dibujarItemsPedido);

function dibujarPagoPedido() {
  const entrega = entregaElegida();
  const pagado = $('#pedido-pagado').checked;
  $('#pedido-medio').hidden = !pagado;
  let ayuda = `Se cobra cuando ${entrega === 'retiro' ? 'lo retira' : 'se entrega'}. Hasta entonces, la plata no entra en la caja.`;
  if (pagado) ayuda = 'Entra en la caja de hoy como una venta.';
  if (entrega === 'correo') ayuda = 'Los envíos por correo se cobran completos antes de despacharlos (sin efectivo).';
  $('#pedido-pago-ayuda').textContent = ayuda;
}

$('#btn-agregar-pedido').addEventListener('click', () => {
  const productoId = Number($('#pedido-producto').value);
  const cantidad = Number($('#pedido-cantidad').value);
  const producto = productoPorId(productoId);
  if (!producto) return errorPedido('Elegí un producto.');
  if (!Number.isInteger(cantidad) || cantidad < 1) return errorPedido('La cantidad tiene que ser un número entero mayor a 0.');
  const existente = nuevoPedido.items.find((i) => i.productoId === productoId);
  const total = cantidad + (existente ? existente.cantidad : 0);
  if (total > disponibleDe(producto)) {
    return errorPedido(`De ${producto.nombre} hay ${disponibleDe(producto)} disponibles${producto.reservado ? ` (${producto.reservado} ya están reservados)` : ''}.`);
  }
  if (existente) existente.cantidad = total;
  else nuevoPedido.items.push({ productoId, cantidad });
  errorPedido('');
  $('#pedido-cantidad').value = 1;
  dibujarItemsPedido();
});

function dibujarItemsPedido() {
  $('#pedido-vacio').hidden = nuevoPedido.items.length > 0;
  $('#pedido-items').innerHTML = nuevoPedido.items.map((item, indice) => {
    const producto = productoPorId(item.productoId);
    return `
      <li class="compra-item">
        <span>${esc(producto.nombre)}<span class="sub">${item.cantidad} × ${dinero.format(producto.precio)}</span></span>
        <span class="carrito-subtotal">${dinero.format(item.cantidad * producto.precio)}</span>
        <button type="button" class="btn-quitar" data-quitar-pedido="${indice}" aria-label="Quitar ${esc(producto.nombre)}">×</button>
      </li>`;
  }).join('');
  const productos = nuevoPedido.items.reduce((suma, i) => suma + i.cantidad * productoPorId(i.productoId).precio, 0);
  const envio = entregaElegida() === 'retiro' ? 0 : Number($('#pedido-envio').value) || 0;
  $('#pedido-total-detalle').textContent = entregaElegida() === 'retiro' ? 'Total' : `Total (envío ${envio ? dinero.format(envio) : 'gratis'})`;
  $('#pedido-total').textContent = dinero.format(productos + envio);
}

$('#pedido-items').addEventListener('click', (evento) => {
  const boton = evento.target.closest('[data-quitar-pedido]');
  if (!boton) return;
  nuevoPedido.items.splice(Number(boton.dataset.quitarPedido), 1);
  dibujarItemsPedido();
});

$('#form-pedido').addEventListener('submit', async (evento) => {
  evento.preventDefault();
  if (!nuevoPedido.items.length) return errorPedido('Agregá al menos un producto con el botón "Agregar".');
  const boton = evento.target.querySelector('[type="submit"]');
  const entrega = entregaElegida();
  boton.disabled = true;
  try {
    const datos = await api('/pedidos', {
      method: 'POST',
      body: JSON.stringify({
        clienteId: nuevoPedido.clienteId,
        cliente: { nombre: $('#pedido-cliente').value, telefono: $('#pedido-telefono').value },
        entrega,
        items: nuevoPedido.items,
        fechaEntrega: entrega === 'correo' ? null : $('#pedido-fecha').value,
        horario: $('#pedido-horario').value,
        direccion: $('#pedido-direccion').value,
        localidad: $('#pedido-localidad').value,
        costoEnvio: Number($('#pedido-envio').value) || 0,
        correo: $('#pedido-correo').value,
        diasEstimados: $('#pedido-dias').value,
        pagado: $('#pedido-pagado').checked,
        medio: $('#pedido-medio').value,
        nota: $('#pedido-nota').value,
      }),
    });
    evento.target.closest('dialog').close();
    avisar(`${datos.mensaje}.`);
    await cargarTodo();
  } catch (error) {
    errorPedido(error.message);
  } finally {
    boton.disabled = false;
  }
});

// ---------- Mi tienda ----------

const CAMPOS_FORM_TIENDA = {
  slug: 'tienda-slug', nombre: 'tienda-nombre', titulo: 'tienda-titulo', bajada: 'tienda-bajada',
  logo_url: 'tienda-logo', portada_url: 'tienda-portada', color_principal: 'tienda-color-principal',
  color_fondo: 'tienda-color-fondo', color_texto: 'tienda-color-texto', estilo: 'tienda-estilo',
  whatsapp: 'tienda-whatsapp', instagram: 'tienda-instagram', direccion: 'tienda-direccion',
  horarios: 'tienda-horarios', costo_envio: 'tienda-costo-envio', zona_envio: 'tienda-zona', texto_pago: 'tienda-pago',
};
const CASILLAS_TIENDA = { activa: 'tienda-activa', retiro: 'tienda-retiro', envio: 'tienda-envio', correo: 'tienda-correo' };
const FUENTES_MUESTRA = {
  clasica: "'Spectral', Georgia, serif",
  moderna: "'Bricolage Grotesque', 'Instrument Sans', sans-serif",
  amable: "'Fredoka', 'Nunito', sans-serif",
};

const linkTienda = () => `${location.origin}/tienda/${estado.tienda?.slug || ''}`;

async function cargarTienda() {
  estado.tienda = await api('/mi-tienda');
  for (const [campo, id] of Object.entries(CAMPOS_FORM_TIENDA)) $(`#${id}`).value = estado.tienda[campo] ?? '';
  for (const [campo, id] of Object.entries(CASILLAS_TIENDA)) $(`#${id}`).checked = Boolean(estado.tienda[campo]);
  $('#tienda-base').textContent = `${location.host}/tienda/`;
  // En la demo, el link lo arma el sistema y no se cambia.
  $('#tienda-slug').readOnly = estado.esDemo;
  dibujarEstadoTienda();
  dibujarMuestraMarca();
}

function dibujarEstadoTienda() {
  const abierta = estado.tienda.activa;
  const enTienda = estado.productos.filter((p) => p.en_tienda !== false).length;
  $('#estado-tienda').classList.toggle('es-abierta', abierta);
  $('#tienda-estado-titulo').textContent = abierta ? 'Tu tienda está abierta' : 'Tu tienda está cerrada';
  $('#tienda-estado-texto').textContent = abierta
    ? `Cualquiera con el link puede comprar. Muestra ${enTienda} ${enTienda === 1 ? 'producto' : 'productos'} con el stock en tiempo real, y los pedidos llegan a Pedidos.`
    : 'Completá los datos, tildá "Tienda abierta al público" y guardá. Mientras tanto, nadie la puede ver.';
  $('#btn-ver-tienda').href = linkTienda();
  $('#btn-ver-tienda').hidden = !abierta;
  $('#btn-copiar-link').hidden = !abierta;
}

// La muestra cambia en vivo mientras se eligen colores y estilo.
function dibujarMuestraMarca() {
  const muestra = $('#muestra-marca');
  muestra.style.setProperty('--m-principal', $('#tienda-color-principal').value);
  muestra.style.setProperty('--m-fondo', $('#tienda-color-fondo').value);
  muestra.style.setProperty('--m-texto', $('#tienda-color-texto').value);
  muestra.style.setProperty('--m-fuente', FUENTES_MUESTRA[$('#tienda-estilo').value]);
  $('#muestra-nombre').textContent = $('#tienda-nombre').value || 'Tu tienda';
  $('#muestra-titulo').textContent = $('#tienda-titulo').value || 'El título de tu portada';
}
for (const id of ['tienda-color-principal', 'tienda-color-fondo', 'tienda-color-texto', 'tienda-estilo', 'tienda-nombre', 'tienda-titulo']) {
  $(`#${id}`).addEventListener('input', dibujarMuestraMarca);
}

$('#form-tienda').addEventListener('submit', async (evento) => {
  evento.preventDefault();
  const boton = evento.target.querySelector('[type="submit"]');
  const datos = {};
  for (const [campo, id] of Object.entries(CAMPOS_FORM_TIENDA)) datos[campo] = $(`#${id}`).value;
  for (const [campo, id] of Object.entries(CASILLAS_TIENDA)) datos[campo] = $(`#${id}`).checked;
  boton.disabled = true;
  try {
    const respuesta = await api('/mi-tienda', { method: 'PUT', body: JSON.stringify(datos) });
    $('#tienda-error').textContent = '';
    avisar(`${respuesta.mensaje}.`);
    await cargarTienda();
  } catch (error) {
    $('#tienda-error').textContent = error.message;
  } finally {
    boton.disabled = false;
  }
});

$('#btn-copiar-link').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(linkTienda());
    avisar('Link copiado. Ya lo podés pegar en Instagram o WhatsApp.');
  } catch {
    avisar(linkTienda());
  }
});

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
  for (const select of [$('#venta-producto'), $('#entrada-producto'), $('#compra-producto'), $('#pedido-producto')]) {
    const elegido = select.value;
    select.innerHTML = estado.productos
      .map((p) => `<option value="${p.id}">${esc(p.nombre)} (hay ${disponibleDe(p)})</option>`)
      .join('');
    if (elegido) select.value = elegido;
  }
  const categorias = [...new Set(estado.productos.map((p) => p.categoria).filter(Boolean))];
  $('#lista-categorias').innerHTML = categorias.map((c) => `<option value="${esc(c)}">`).join('');
}

// ---------- Navegación entre secciones ----------

// Secciones que no todos los rubros usan (un kiosco no tiene tienda ni pedidos).
// El servidor dice cuáles ve este negocio; hasta que responde, se muestran todas.
const SECCIONES_OPCIONALES = ['pedidos', 'tienda'];
const seccionDisponible = (vista) => !SECCIONES_OPCIONALES.includes(vista) || (estado.modulos || SECCIONES_OPCIONALES).includes(vista);

function aplicarModulos() {
  for (const seccion of SECCIONES_OPCIONALES) {
    $(`.menu a[data-vista="${seccion}"]`).hidden = !seccionDisponible(seccion);
  }
  // Sin tienda, en el producto no hace falta la parte de "Tienda online".
  $('#dialogo-producto .mas-opciones').hidden = !seccionDisponible('tienda');
}

function mostrarVista() {
  const pedida = location.hash.slice(1);
  const vista = VISTAS[pedida] && seccionDisponible(pedida) ? pedida : 'resumen';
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

function abrirDialogo(id, extra = {}) {
  const dialogo = document.getElementById(id);
  dialogo.querySelector('.dialogo-error').textContent = '';
  if (id === 'dialogo-proveedor') prepararProveedor(extra.proveedorId ? proveedorPorId(extra.proveedorId) : null);
  if (id === 'dialogo-compra') prepararCompra(extra.proveedorId);
  if (id === 'dialogo-producto') prepararProducto(extra.productoId ? productoPorId(extra.productoId) : null, extra.codigo);
  if (id === 'dialogo-reclamo') prepararReclamo();
  if (id === 'dialogo-pedido') prepararPedido();
  if (id === 'dialogo-detalle-pedido') dibujarDetallePedido(extra.pedidoId);
  if (id === 'dialogo-reparto') dibujarReparto();
  if (id === 'dialogo-pago') {
    const compra = estado.pendientes.find((c) => c.id === extra.compraId);
    $('#pago-compra-id').value = compra.id;
    const resta = compra.total - compra.descuento;
    const aFavor = Math.min(compra.a_favor, resta);
    $('#pago-detalle').innerHTML = aFavor
      ? `Compra #${compra.id} a <strong>${esc(compra.proveedor)}</strong>.
         <dl class="cuenta cuenta-pago">
           <div><dt>Total de la compra</dt><dd>${dinero.format(resta)}</dd></div>
           <div><dt>Saldo a favor (reclamos)</dt><dd>− ${dinero.format(aFavor)}</dd></div>
           <div class="cuenta-total"><dt>Pagás</dt><dd>${dinero.format(resta - aFavor)}</dd></div>
         </dl>`
      : `Compra #${compra.id} a <strong>${esc(compra.proveedor)}</strong> por <strong>${dinero.format(resta)}</strong>.`;
    $('#pago-medio').closest('form').querySelector('label[for="pago-medio"]').hidden = resta - aFavor <= 0;
    $('#pago-medio').hidden = resta - aFavor <= 0;
  }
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

  const editar = objetivo.closest('[data-editar-proveedor]');
  if (editar) abrirDialogo('dialogo-proveedor', { proveedorId: Number(editar.dataset.editarProveedor) });

  const recibir = objetivo.closest('[data-recibir]');
  if (recibir) abrirDialogo('dialogo-compra', { proveedorId: Number(recibir.dataset.recibir) });

  const pagar = objetivo.closest('[data-pagar]');
  if (pagar) abrirDialogo('dialogo-pago', { compraId: Number(pagar.dataset.pagar) });

  // Pedidos: los botones de la tarjeta van primero, para que no abran también el detalle.
  const avanzar = objetivo.closest('[data-avanzar]');
  if (avanzar) {
    avanzarPedido(Number(avanzar.dataset.avanzar), avanzar);
    return;
  }
  if (objetivo.closest('[data-whatsapp]')) return;
  const verPedido = objetivo.closest('[data-ver-pedido]');
  if (verPedido) abrirDialogo('dialogo-detalle-pedido', { pedidoId: Number(verPedido.dataset.verPedido) });

  const pestanaHistorial = objetivo.closest('[data-historial]');
  if (pestanaHistorial) {
    estado.filtroHistorial = pestanaHistorial.dataset.historial;
    document.querySelectorAll('[data-historial]').forEach((b) => b.setAttribute('aria-selected', b === pestanaHistorial));
    dibujarHistorial();
  }

  const editarProducto = objetivo.closest('[data-editar-producto]');
  if (editarProducto) abrirDialogo('dialogo-producto', { productoId: Number(editarProducto.dataset.editarProducto) });

  const reposicion = objetivo.closest('[data-reposicion]');
  if (reposicion) recibirReposicion(Number(reposicion.dataset.reposicion), reposicion);

  const saltar = objetivo.closest('[data-saltar]');
  if (saltar) saltarPedido(Number(saltar.dataset.saltar));

  const borrarGasto = objetivo.closest('[data-borrar-gasto]');
  if (borrarGasto) borrarUnGasto(Number(borrarGasto.dataset.borrarGasto), borrarGasto);

  const filtro = objetivo.closest('[data-filtro]');
  if (filtro) {
    estado.filtroMovimientos = filtro.dataset.filtro;
    document.querySelectorAll('[data-filtro]').forEach((b) => b.setAttribute('aria-selected', b === filtro));
    dibujarMovimientos();
  }
});

// Las tarjetas de pedidos también se abren con Enter (para usar el teclado).
document.addEventListener('keydown', (evento) => {
  const tarjeta = evento.target.closest?.('.tarjeta-pedido');
  if (evento.key === 'Enter' && tarjeta && evento.target === tarjeta) {
    abrirDialogo('dialogo-detalle-pedido', { pedidoId: Number(tarjeta.dataset.verPedido) });
  }
});

// Las ventanas que solo muestran información se cierran con un clic afuera.
// Las que tienen un formulario, no: solo con Cancelar o al guardar, para no perder lo que se cargó.
document.querySelectorAll('dialog').forEach((dialogo) => {
  const tieneFormulario = Boolean(dialogo.querySelector('form'));
  dialogo.addEventListener('click', (evento) => {
    if (evento.target === dialogo && !tieneFormulario) dialogo.close();
  });
  // La tecla Escape tampoco cierra un formulario.
  dialogo.addEventListener('cancel', (evento) => {
    if (tieneFormulario) evento.preventDefault();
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

// ---------- Productos: alta y edición, con margen ----------

function prepararProducto(producto, codigo = '') {
  // Si no se abrió desde "Crear producto con este código", no queda nada pendiente de agregar.
  if (!codigo) estado.escaneo = null;
  $('#titulo-producto').textContent = producto ? 'Editar producto' : 'Nuevo producto';
  $('#btn-guardar-producto').textContent = producto ? 'Guardar cambios' : 'Crear producto';
  $('#producto-id').value = producto ? producto.id : '';
  $('#nuevo-nombre').value = producto ? producto.nombre : '';
  $('#nuevo-categoria').value = producto?.categoria || '';
  $('#nuevo-codigo').value = producto?.codigo_barras || codigo;
  $('#nuevo-costo').value = producto?.costo ?? '';
  $('#nuevo-precio').value = producto ? producto.precio : '';
  $('#nuevo-margen').value = producto?.costo ? margenDe(producto.costo, producto.precio) : '';
  $('#mantener-margen').checked = producto ? producto.margen !== null : false;
  $('#nuevo-minimo').value = producto ? producto.stock_minimo : 0;
  $('#nuevo-en-tienda').checked = producto ? producto.en_tienda !== false : true;
  $('#nuevo-descripcion').value = producto?.descripcion || '';
  $('#nuevo-imagen').value = producto?.imagen_url || '';
  dibujarAyudaPrecio();
}

const numeroDe = (selector) => ($(selector).value === '' ? null : Number($(selector).value));

// Costo + margen → precio. Si se escribe el precio a mano, se recalcula el margen.
$('#nuevo-costo').addEventListener('input', () => {
  const costo = numeroDe('#nuevo-costo');
  const margen = numeroDe('#nuevo-margen');
  const precio = numeroDe('#nuevo-precio');
  if (costo > 0 && margen !== null) $('#nuevo-precio').value = redondearPrecio(costo * (1 + margen / 100));
  else if (costo > 0 && precio > 0) $('#nuevo-margen').value = margenDe(costo, precio);
  dibujarAyudaPrecio();
});
$('#nuevo-margen').addEventListener('input', () => {
  const costo = numeroDe('#nuevo-costo');
  const margen = numeroDe('#nuevo-margen');
  if (costo > 0 && margen !== null) $('#nuevo-precio').value = redondearPrecio(costo * (1 + margen / 100));
  dibujarAyudaPrecio();
});
$('#nuevo-precio').addEventListener('input', () => {
  const costo = numeroDe('#nuevo-costo');
  const precio = numeroDe('#nuevo-precio');
  if (costo > 0 && precio > 0) $('#nuevo-margen').value = margenDe(costo, precio);
  dibujarAyudaPrecio();
});

function dibujarAyudaPrecio() {
  const costo = numeroDe('#nuevo-costo');
  const precio = numeroDe('#nuevo-precio');
  const conCosto = costo > 0 && precio > 0;
  $('#bloque-mantener').hidden = !(costo > 0);
  $('#precio-ayuda').textContent = conCosto
    ? `Ganás ${dinero.format(precio - costo)} por unidad (${porcentaje(margenDe(costo, precio))} sobre el costo).`
    : 'Poné el costo y el margen y el precio se calcula solo (redondeado para arriba). También podés escribir el precio a mano.';
  $('#precio-ayuda').classList.toggle('es-perdida', conCosto && precio < costo);
}

$('#form-producto').addEventListener('submit', async (evento) => {
  evento.preventDefault();
  const formulario = evento.target;
  const boton = formulario.querySelector('[type="submit"]');
  const id = $('#producto-id').value;
  const costo = numeroDe('#nuevo-costo');
  const margen = numeroDe('#nuevo-margen');
  boton.disabled = true;
  try {
    const datos = await api(id ? `/productos/${id}` : '/productos', {
      method: id ? 'PUT' : 'POST',
      body: JSON.stringify({
        nombre: $('#nuevo-nombre').value,
        categoria: $('#nuevo-categoria').value,
        precioVenta: Number($('#nuevo-precio').value),
        stockMinimo: Number($('#nuevo-minimo').value),
        precioCosto: costo,
        margen: $('#mantener-margen').checked && costo > 0 && margen !== null ? margen : null,
        enTienda: $('#nuevo-en-tienda').checked,
        descripcion: $('#nuevo-descripcion').value,
        imagenUrl: $('#nuevo-imagen').value.trim(),
        codigoBarras: $('#nuevo-codigo').value,
      }),
    });
    formulario.closest('dialog').close();
    avisar(`${datos.mensaje}.`);
    await cargarTodo();
    terminarEscaneoPendiente();
  } catch (error) {
    formulario.querySelector('.dialogo-error').textContent = error.message;
  } finally {
    boton.disabled = false;
  }
});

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

// ---------- Proveedores: alta y edición ----------

function prepararProveedor(proveedor) {
  $('#titulo-proveedor').textContent = proveedor ? 'Editar proveedor' : 'Nuevo proveedor';
  $('#btn-guardar-proveedor').textContent = proveedor ? 'Guardar cambios' : 'Crear proveedor';
  $('#proveedor-id').value = proveedor ? proveedor.id : '';
  $('#proveedor-nombre').value = proveedor ? proveedor.nombre : '';
  $('#proveedor-telefono').value = proveedor?.telefono || '';
  $('#proveedor-frecuencia').value = proveedor ? proveedor.frecuencia : 'semanal';
  $('#proveedor-proximo').value = proveedor?.proximo_pedido || hoyArgentina();
  $('#proveedor-estimado').value = proveedor?.monto_estimado ?? '';
  $('#proveedor-dias').value = proveedor ? proveedor.dias_para_pagar : 0;
  mostrarProximo();
}

// "Sin día fijo" no necesita fecha de próximo pedido.
function mostrarProximo() {
  const fijo = $('#proveedor-frecuencia').value !== 'sin_fijo';
  $('#bloque-proximo').hidden = !fijo;
  $('#proveedor-proximo').required = fijo;
}
$('#proveedor-frecuencia').addEventListener('change', mostrarProximo);

$('#form-proveedor').addEventListener('submit', async (evento) => {
  evento.preventDefault();
  const formulario = evento.target;
  const boton = formulario.querySelector('[type="submit"]');
  const id = $('#proveedor-id').value;
  boton.disabled = true;
  try {
    const datos = await api(id ? `/proveedores/${id}` : '/proveedores', {
      method: id ? 'PUT' : 'POST',
      body: JSON.stringify({
        nombre: $('#proveedor-nombre').value,
        telefono: $('#proveedor-telefono').value,
        frecuencia: $('#proveedor-frecuencia').value,
        proximoPedido: $('#proveedor-proximo').value,
        montoEstimado: $('#proveedor-estimado').value,
        diasParaPagar: Number($('#proveedor-dias').value),
      }),
    });
    formulario.closest('dialog').close();
    avisar(`${datos.mensaje}.`);
    await cargarTodo();
  } catch (error) {
    formulario.querySelector('.dialogo-error').textContent = error.message;
  } finally {
    boton.disabled = false;
  }
});

async function saltarPedido(id) {
  try {
    const datos = await api(`/proveedores/${id}/saltar`, { method: 'POST' });
    avisar(`${datos.mensaje}: el próximo queda para el ${fechaCorta(datos.proximoPedido)}.`);
    await cargarTodo();
  } catch (error) {
    avisar(error.message, true);
  }
}

// ---------- Recibir mercadería (compra a un proveedor) ----------

const compra = { items: [] };
const totalCompra = () => centavos(compra.items.reduce((suma, i) => suma + i.cantidad * i.costo, 0));
const errorCompra = (texto) => { $('#form-compra .dialogo-error').textContent = texto; };

for (const select of [$('#compra-medio'), $('#pago-medio')]) {
  select.innerHTML = Object.entries(MEDIOS).map(([valor, nombre]) => `<option value="${valor}">${nombre}</option>`).join('');
}

function prepararCompra(proveedorId) {
  const select = $('#compra-proveedor');
  select.innerHTML = estado.proveedores.map((p) => `<option value="${p.id}">${esc(p.nombre)}</option>`).join('');
  if (proveedorId) select.value = proveedorId;
  compra.items = [];
  $('#compra-nota').value = '';
  $('#compra-cantidad').value = 1;
  ponerCostoSugerido();
  cambioDeProveedor();
  dibujarCompra();
  if (!estado.proveedores.length) errorCompra('Primero cargá un proveedor con el botón "Nuevo proveedor".');
}

// El costo se completa con el último precio al que se compró ese producto.
// Lo último que se le pagó a este proveedor por este producto.
const ultimoCosto = (proveedorId, productoId) => estado.costos
  .find((c) => c.proveedor_id === proveedorId && c.producto_id === productoId);

// El costo se completa con lo que se pagó la última vez a este proveedor (o, si nunca se le compró, el costo del producto).
function ponerCostoSugerido() {
  const producto = productoPorId(Number($('#compra-producto').value));
  const ultimo = ultimoCosto(Number($('#compra-proveedor').value), producto?.id);
  $('#compra-costo').value = ultimo?.costo ?? producto?.costo ?? '';
  dibujarAyudaCosto();
}

// Contra qué costo se compara: la última compra a este proveedor, o el costo cargado en el producto.
function costoAnterior(producto) {
  const proveedor = proveedorPorId(Number($('#compra-proveedor').value));
  const ultimo = proveedor && ultimoCosto(proveedor.id, producto.id);
  if (ultimo) return { costo: ultimo.costo, texto: `La última compra a ${proveedor.nombre} (${fechaCorta(ultimo.fecha)}) fue a` };
  if (producto.costo) return { costo: producto.costo, texto: 'Antes costaba' };
  return null;
}
$('#compra-producto').addEventListener('change', ponerCostoSugerido);
$('#compra-costo').addEventListener('input', dibujarAyudaCosto);

// Compara el costo nuevo con el anterior y muestra cómo queda el precio de venta.
function dibujarAyudaCosto() {
  const producto = productoPorId(Number($('#compra-producto').value));
  const costo = Number($('#compra-costo').value);
  const ayuda = $('#compra-costo-ayuda');
  ayuda.className = 'ayuda-campo ayuda-costo';
  if (!producto || !(costo > 0)) {
    ayuda.textContent = '';
    return;
  }
  const partes = [];
  const anterior = costoAnterior(producto);
  if (anterior && costo !== anterior.costo) {
    const cambio = margenDe(anterior.costo, costo);
    partes.push(`${anterior.texto} ${dinero.format(anterior.costo)}: ${cambio > 0 ? 'subió' : 'bajó'} ${porcentaje(Math.abs(cambio))}.`);
    ayuda.classList.add(cambio > 0 ? 'es-suba' : 'es-baja');
  } else if (anterior) {
    partes.push(`${anterior.texto} el mismo costo.`);
  }
  if (producto.margen !== null) {
    const nuevo = redondearPrecio(costo * (1 + producto.margen / 100));
    partes.push(nuevo === producto.precio
      ? `El precio de venta sigue en ${dinero.format(nuevo)}.`
      : `El precio de venta pasa de ${dinero.format(producto.precio)} a ${dinero.format(nuevo)} (mantiene ${porcentaje(producto.margen)}).`);
  } else {
    const margen = margenDe(costo, producto.precio);
    partes.push(`El precio de venta queda en ${dinero.format(producto.precio)}: te deja ${porcentaje(margen)} de margen.`);
    if (margen < 0) ayuda.classList.add('es-perdida');
  }
  ayuda.textContent = partes.join(' ');
}

// Si el proveedor se paga al recibir, ya viene tildado "La pago ahora".
function cambioDeProveedor() {
  const proveedor = proveedorPorId(Number($('#compra-proveedor').value));
  $('#compra-pagar-ahora').checked = proveedor ? proveedor.dias_para_pagar === 0 : true;
  dibujarPagoCompra();
  ponerCostoSugerido();
}
$('#compra-proveedor').addEventListener('change', cambioDeProveedor);
$('#compra-pagar-ahora').addEventListener('change', dibujarPagoCompra);

function dibujarPagoCompra() {
  const proveedor = proveedorPorId(Number($('#compra-proveedor').value));
  const ahora = $('#compra-pagar-ahora').checked;
  $('#compra-medio').hidden = !ahora;
  if (ahora && proveedor?.a_favor) {
    $('#compra-vence').textContent = `Tenés ${dinero.format(proveedor.a_favor)} a favor con este proveedor por reclamos: se descuentan del pago.`;
  } else if (ahora || !proveedor) {
    $('#compra-vence').textContent = 'Se registra como gasto de Mercadería y lo vas a ver en Caja y en Balance.';
  } else {
    const vence = new Date();
    vence.setDate(vence.getDate() + proveedor.dias_para_pagar);
    const fecha = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }).format(vence);
    $('#compra-vence').textContent = `Queda en "Compras a pagar" hasta el ${fechaCorta(fecha)} (${proveedor.dias_para_pagar} días).`;
  }
}

$('#btn-agregar-compra').addEventListener('click', () => {
  if (codigoSinProcesar('compra')) return;
  const productoId = Number($('#compra-producto').value);
  const cantidad = Number($('#compra-cantidad').value);
  const costo = Number($('#compra-costo').value);
  if (!productoId) return errorCompra('Elegí un producto.');
  if (!Number.isInteger(cantidad) || cantidad < 1) return errorCompra('La cantidad tiene que ser un número entero mayor a 0.');
  if (!(costo > 0)) return errorCompra('Poné cuánto te cobró el proveedor cada unidad.');
  const anterior = costoAnterior(productoPorId(productoId));
  const existente = compra.items.find((i) => i.productoId === productoId);
  if (existente) {
    existente.cantidad += cantidad;
    existente.costo = costo;
  } else {
    compra.items.push({ productoId, cantidad, costo, antes: anterior?.costo ?? null });
  }
  errorCompra('');
  $('#compra-cantidad').value = 1;
  // Listo para escanear el próximo producto que llegó.
  avisoEscaner($('#compra-codigo'), '');
  mostrarCodigo($('#compra-codigo'), '');
  $('#compra-codigo').focus();
  dibujarCompra();
});

// "antes $4.500, +33,3%" al lado de cada producto de la compra.
function cambioDeCosto(item) {
  if (!item.antes || item.antes === item.costo) return '';
  const cambio = margenDe(item.antes, item.costo);
  return ` <span class="cambio-costo ${cambio > 0 ? 'es-suba' : 'es-baja'}">antes ${dinero.format(item.antes)}, ${cambio > 0 ? '+' : '−'}${porcentaje(Math.abs(cambio))}</span>`;
}

function dibujarCompra() {
  $('#compra-vacia').hidden = compra.items.length > 0;
  $('#compra-items').innerHTML = compra.items.map((item, indice) => {
    const producto = productoPorId(item.productoId);
    return `
      <li class="compra-item">
        <span>${esc(producto ? producto.nombre : 'Producto')}<span class="sub">${item.cantidad} × ${dinero.format(item.costo)}${cambioDeCosto(item)}</span></span>
        <span class="carrito-subtotal">${dinero.format(item.cantidad * item.costo)}</span>
        <button type="button" class="btn-quitar" data-quitar-compra="${indice}" aria-label="Quitar ${esc(producto?.nombre || '')}">×</button>
      </li>`;
  }).join('');
  $('#compra-total').textContent = dinero.format(totalCompra());
}

$('#compra-items').addEventListener('click', (evento) => {
  const boton = evento.target.closest('[data-quitar-compra]');
  if (!boton) return;
  compra.items.splice(Number(boton.dataset.quitarCompra), 1);
  dibujarCompra();
});

$('#form-compra').addEventListener('submit', async (evento) => {
  evento.preventDefault();
  if (!compra.items.length) return errorCompra('Agregá al menos un producto con el botón "Agregar".');
  const boton = evento.target.querySelector('[type="submit"]');
  boton.disabled = true;
  try {
    const pagarAhora = $('#compra-pagar-ahora').checked;
    const datos = await api('/compras', {
      method: 'POST',
      body: JSON.stringify({
        proveedorId: Number($('#compra-proveedor').value),
        items: compra.items.map(({ productoId, cantidad, costo }) => ({ productoId, cantidad, costo })),
        pagarAhora,
        medio: pagarAhora ? $('#compra-medio').value : undefined,
        nota: $('#compra-nota').value,
      }),
    });
    evento.target.closest('dialog').close();
    avisar(`${datos.mensaje}.`);
    await cargarTodo();
  } catch (error) {
    errorCompra(error.message);
  } finally {
    boton.disabled = false;
  }
});

// ---------- Reclamos a proveedores ----------

const MOTIVOS = { roto: 'llegó roto', vencido: 'vencido', falto: 'faltó', equivocado: 'equivocado', otro: 'otro motivo' };

function dibujarReclamos() {
  $('#lista-reclamos').innerHTML = estado.reclamos.slice(0, 8).map((r) => {
    let estadoReclamo;
    if (r.resolucion === 'descuento') {
      estadoReclamo = `<span class="sub texto-a-favor">${dinero.format(r.monto)} a favor</span>`;
    } else if (r.repuesto_el) {
      estadoReclamo = `<span class="sub">Repuesto el ${fechaCorta(r.repuesto_el)}</span>`;
    } else {
      estadoReclamo = `<button class="btn btn-claro btn-chico" data-reposicion="${r.id}">Llegó la reposición</button>`;
    }
    return `
      <li class="item">
        <div class="item-texto">
          <strong>${r.cantidad} ${esc(r.producto)} <span class="apagado">· ${MOTIVOS[r.motivo]}</span></strong>
          <span class="sub">${esc(r.proveedor)} · compra #${r.compra_id} · ${fechaCorta(r.fecha)}${r.resolucion === 'reposicion' && !r.repuesto_el ? ' · esperando reposición' : ''}</span>
        </div>
        ${estadoReclamo}
      </li>`;
  }).join('') || '<li class="vacio">Si llega algo roto, vencido o de menos, registralo acá.</li>';
}

function prepararReclamo() {
  const conCompras = estado.proveedores.filter((p) => estado.comprasRecientes.some((c) => c.proveedor_id === p.id));
  $('#reclamo-proveedor').innerHTML = conCompras.map((p) => `<option value="${p.id}">${esc(p.nombre)}</option>`).join('');
  $('#reclamo-nota').value = '';
  $('#reclamo-cantidad').value = 1;
  $('#reclamo-motivo').value = 'roto';
  document.querySelector('input[name="resolucion"][value="descuento"]').checked = true;
  dibujarComprasReclamo();
  if (!conCompras.length) {
    $('#form-reclamo .dialogo-error').textContent = 'Todavía no hay compras recibidas en los últimos 60 días para reclamar.';
  }
}

function dibujarComprasReclamo() {
  const proveedorId = Number($('#reclamo-proveedor').value);
  const compras = estado.comprasRecientes.filter((c) => c.proveedor_id === proveedorId);
  $('#reclamo-compra').innerHTML = compras
    .map((c) => `<option value="${c.id}">Compra #${c.id} del ${fechaCorta(c.fecha)} · ${dinero.format(c.total)}${c.pagada ? ' · pagada' : ''}</option>`)
    .join('');
  dibujarProductosReclamo();
}

function dibujarProductosReclamo() {
  const compraElegida = estado.comprasRecientes.find((c) => c.id === Number($('#reclamo-compra').value));
  const items = compraElegida?.items || [];
  $('#reclamo-producto').innerHTML = items.map((i) => {
    const quedan = i.cantidad - i.reclamado;
    return `<option value="${i.producto_id}"${quedan ? '' : ' disabled'}>${esc(i.nombre)} · llegaron ${i.cantidad}${i.reclamado ? `, reclamaste ${i.reclamado}` : ''}</option>`;
  }).join('');
  const primeraDisponible = $('#reclamo-producto').querySelector('option:not([disabled])');
  if (primeraDisponible) $('#reclamo-producto').value = primeraDisponible.value;
  dibujarValorReclamo();
}

function dibujarValorReclamo() {
  const compraElegida = estado.comprasRecientes.find((c) => c.id === Number($('#reclamo-compra').value));
  const item = compraElegida?.items.find((i) => i.producto_id === Number($('#reclamo-producto').value));
  const cantidad = Number($('#reclamo-cantidad').value) || 0;
  const resolucion = document.querySelector('input[name="resolucion"]:checked').value;
  const texto = $('#reclamo-valor');
  texto.classList.remove('es-error');
  if (!item || cantidad < 1) {
    texto.textContent = '';
    return;
  }
  const disponible = item.cantidad - item.reclamado;
  if (cantidad > disponible) {
    texto.classList.add('es-error');
    texto.textContent = `En esta compra llegaron ${item.cantidad} ${item.nombre}${item.reclamado ? ` y ya reclamaste ${item.reclamado}` : ''}: podés reclamar hasta ${disponible}. Si la caja era más grande, fijate si es otra compra.`;
    return;
  }
  const valor = dinero.format(cantidad * item.costo);
  $('#reclamo-valor').textContent = resolucion === 'descuento'
    ? `${cantidad} × ${dinero.format(item.costo)} = ${valor} a favor con este proveedor.`
    : `Salen ${cantidad} del stock ahora y vuelven cuando el proveedor los traiga (valen ${valor}).`;
}

$('#reclamo-proveedor').addEventListener('change', dibujarComprasReclamo);
$('#reclamo-compra').addEventListener('change', dibujarProductosReclamo);
$('#reclamo-producto').addEventListener('change', dibujarValorReclamo);
$('#reclamo-cantidad').addEventListener('input', dibujarValorReclamo);
document.querySelectorAll('input[name="resolucion"]').forEach((r) => r.addEventListener('change', dibujarValorReclamo));

$('#form-reclamo').addEventListener('submit', async (evento) => {
  evento.preventDefault();
  const formulario = evento.target;
  const boton = formulario.querySelector('[type="submit"]');
  boton.disabled = true;
  try {
    const datos = await api('/reclamos', {
      method: 'POST',
      body: JSON.stringify({
        compraId: Number($('#reclamo-compra').value),
        productoId: Number($('#reclamo-producto').value),
        cantidad: Number($('#reclamo-cantidad').value),
        motivo: $('#reclamo-motivo').value,
        resolucion: document.querySelector('input[name="resolucion"]:checked').value,
        nota: $('#reclamo-nota').value,
      }),
    });
    formulario.closest('dialog').close();
    avisar(`${datos.mensaje}.`);
    await cargarTodo();
  } catch (error) {
    formulario.querySelector('.dialogo-error').textContent = error.message;
  } finally {
    boton.disabled = false;
  }
});

async function recibirReposicion(id, boton) {
  boton.disabled = true;
  try {
    const datos = await api(`/reclamos/${id}/reposicion`, { method: 'POST' });
    avisar(`${datos.mensaje}.`);
    await cargarTodo();
  } catch (error) {
    avisar(error.message, true);
    boton.disabled = false;
  }
}

$('#form-pago').addEventListener('submit', async (evento) => {
  evento.preventDefault();
  const boton = evento.target.querySelector('[type="submit"]');
  boton.disabled = true;
  try {
    const datos = await api(`/compras/${$('#pago-compra-id').value}/pagar`, {
      method: 'POST',
      body: JSON.stringify({ medio: $('#pago-medio').value }),
    });
    evento.target.closest('dialog').close();
    avisar(`${datos.mensaje}.`);
    await cargarTodo();
  } catch (error) {
    evento.target.querySelector('.dialogo-error').textContent = error.message;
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

// La cantidad de la venta (si está vacía o mal, se toma 1).
function cantidadVenta() {
  const cantidad = Number($('#venta-cantidad').value);
  return Number.isInteger(cantidad) && cantidad >= 1 ? cantidad : 1;
}

// Suma un producto al carrito. Devuelve un texto de error, o null si salió bien.
function agregarAVenta(producto, cantidad) {
  const existente = venta.items.find((item) => item.productoId === producto.id);
  const nuevaCantidad = (existente?.cantidad || 0) + cantidad;
  if (nuevaCantidad > producto.stock) return `No hay stock suficiente de ${producto.nombre}: hay ${producto.stock}.`;
  if (existente) existente.cantidad = nuevaCantidad;
  else venta.items.push({ productoId: producto.id, cantidad });
  dibujarCarrito();
  return null;
}

function agregarItem() {
  if (codigoSinProcesar('venta')) return;
  const producto = productoPorId(Number($('#venta-producto').value));
  const cantidad = Number($('#venta-cantidad').value);
  if (!producto) return;
  if (!Number.isInteger(cantidad) || cantidad < 1) return errorVenta('La cantidad tiene que ser un número entero mayor a 0.');
  const error = agregarAVenta(producto, cantidad);
  errorVenta(error || '');
  if (!error) $('#venta-cantidad').value = 1;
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
// Enter en la cantidad vuelve al código, listo para escanear.
// Si el lector escribió acá por error (un número enorme), se toma como código.
$('#venta-cantidad').addEventListener('keydown', (evento) => {
  if (evento.key !== 'Enter') return;
  evento.preventDefault();
  const campoCodigo = $('#venta-codigo');
  const escrito = $('#venta-cantidad').value;
  if (escrito.length >= 4) {
    $('#venta-cantidad').value = 1;
    campoCodigo.value = escrito;
    escanear(campoCodigo);
  }
  campoCodigo.focus();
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

// ---------- Lector de código de barras ----------
// Un lector USB funciona como un teclado: escribe los números del código y aprieta Enter.
// Por eso alcanza con un campo de texto que escuche el Enter (y se puede probar tipeando).

let escaneando = false;
const productoPorCodigo = (codigo) => estado.productos.find((p) => p.codigo_barras === codigo);

// Qué hace cada ventana con el producto escaneado. Devuelve { texto, error }.
const ACCIONES_ESCANER = {
  venta(producto) {
    const cantidad = cantidadVenta();
    const error = agregarAVenta(producto, cantidad);
    if (error) return { texto: error, error: true };
    $('#venta-cantidad').value = 1; // la próxima vuelve a ser de a una
    return { texto: `+${cantidad} ${producto.nombre}` };
  },
  entrada(producto) {
    $('#entrada-producto').value = producto.id;
    $('#entrada-cantidad').select();
    return { texto: `${producto.nombre}: poné cuántos llegaron.` };
  },
  compra(producto) {
    $('#compra-producto').value = producto.id;
    escaneando = true; // el "change" lo dispara el escaneo, no la persona
    $('#compra-producto').dispatchEvent(new Event('change')); // trae el último costo
    escaneando = false;
    $('#compra-cantidad').select();
    return { texto: `${producto.nombre}: revisá cantidad y costo, y tocá Agregar.` };
  },
};

function avisoEscaner(campo, texto, tipo = '') {
  const aviso = campo.closest('.escaner').querySelector('.escaner-aviso');
  aviso.className = `escaner-aviso${tipo ? ` es-${tipo}` : ''}`;
  aviso.innerHTML = texto;
}

function escanear(campo) {
  clearTimeout(campo.espera);
  const codigo = campo.value.replace(/\s/g, '');
  if (!codigo) return;
  campo.value = '';
  if (!/^[0-9]{4,14}$/.test(codigo)) {
    avisoEscaner(campo, 'Un código de barras tiene solo números (de 4 a 14). Probá de nuevo.', 'error');
    return;
  }
  const producto = productoPorCodigo(codigo);
  if (!producto) {
    avisoEscaner(campo, `Ningún producto tiene el código ${esc(codigo)}.
      <button type="button" class="btn-texto" data-crear-con-codigo="${esc(codigo)}" data-destino="${campo.dataset.escaner}">
        Crear producto con este código</button>`, 'error');
    return;
  }
  const resultado = ACCIONES_ESCANER[campo.dataset.escaner](producto);
  avisoEscaner(campo, esc(resultado.texto), resultado.error ? 'error' : 'ok');
  // En la venta el campo se vacía para el próximo escaneo. En las cargas queda a la vista,
  // para que se vea que el código y el producto elegido coinciden.
  if (campo.dataset.escaner !== 'venta') mostrarCodigo(campo, codigo);
}

// Deja el código en el campo y lo marca como ya aplicado (no queda "pendiente").
function mostrarCodigo(campo, codigo) {
  campo.value = codigo;
  campo.dataset.aplicado = codigo;
}

document.querySelectorAll('[data-escaner]').forEach((campo) => {
  campo.addEventListener('keydown', (evento) => {
    if (evento.key !== 'Enter') return;
    evento.preventDefault(); // si no, el Enter enviaría el formulario
    escanear(campo);
  });
  // Sin Enter (pegado, o un lector que no lo manda): apenas se deja de escribir,
  // si el código es exactamente el de un producto, se aplica solo.
  campo.addEventListener('input', () => {
    clearTimeout(campo.espera);
    campo.espera = setTimeout(() => {
      if (productoPorCodigo(campo.value.replace(/\s/g, ''))) escanear(campo);
    }, 300);
  });
});

// Si quedó un código escrito sin procesar, se procesa ahora y se frena la acción
// (Agregar, Cargar o Cobrar): así nunca se carga un producto distinto al del código.
function codigoSinProcesar(destino) {
  const campo = document.querySelector(`[data-escaner="${destino}"]`);
  const escrito = campo.value.trim();
  if (!escrito || escrito === campo.dataset.aplicado) return false;
  escanear(campo);
  const aviso = campo.closest('.escaner').querySelector('.escaner-aviso');
  if (aviso.classList.contains('es-ok')) aviso.insertAdjacentHTML('beforeend', ' Revisá y volvé a confirmar.');
  return true;
}

// Va en la fase de captura: corre antes que el envío normal del formulario.
document.addEventListener('submit', (evento) => {
  const campo = evento.target.querySelector('[data-escaner]');
  if (campo && codigoSinProcesar(campo.dataset.escaner)) {
    evento.preventDefault();
    evento.stopImmediatePropagation();
  }
}, true);

// Código desconocido → se abre "Nuevo producto" con el código ya puesto.
// Al guardarlo, el producto nuevo se suma solo a la venta (o se elige en la carga).
document.addEventListener('click', (evento) => {
  const boton = evento.target.closest('[data-crear-con-codigo]');
  if (!boton) return;
  estado.escaneo = { codigo: boton.dataset.crearConCodigo, destino: boton.dataset.destino };
  abrirDialogo('dialogo-producto', { codigo: boton.dataset.crearConCodigo });
});

function terminarEscaneoPendiente() {
  const pendiente = estado.escaneo;
  estado.escaneo = null;
  if (!pendiente) return;
  const producto = productoPorCodigo(pendiente.codigo);
  const campo = document.querySelector(`[data-escaner="${pendiente.destino}"]`);
  if (!producto || !campo.closest('dialog').open) return;
  if (pendiente.destino === 'venta' && producto.stock < 1) {
    avisoEscaner(campo, `${esc(producto.nombre)} quedó creado, pero no tiene stock: cargá la mercadería y volvé a escanearlo.`, 'error');
    return;
  }
  const resultado = ACCIONES_ESCANER[pendiente.destino](producto);
  avisoEscaner(campo, esc(resultado.texto), resultado.error ? 'error' : 'ok');
  if (pendiente.destino === 'venta') campo.focus();
}

// Si se elige el producto a mano en la lista, el campo muestra SU código (o queda vacío):
// el código y el producto siempre coinciden.
for (const destino of ['entrada', 'compra']) {
  $(`#${destino}-producto`).addEventListener('change', (evento) => {
    if (escaneando) return;
    const campo = $(`#${destino}-codigo`);
    avisoEscaner(campo, '');
    mostrarCodigo(campo, productoPorId(Number(evento.target.value))?.codigo_barras || '');
  });
}

// ---------- Escanear con la cámara (celular o compu con cámara) ----------
// La librería ZXing mira el video cuadro por cuadro y avisa cuando reconoce un código.
// Se carga recién la primera vez que alguien toca el botón: así no pesa para quien no la usa.

const camara = { lector: null, campo: null };

// La cámara solo funciona en páginas seguras (https o localhost) y si el navegador la tiene.
if (navigator.mediaDevices?.getUserMedia) {
  document.querySelectorAll('[data-camara]').forEach((boton) => { boton.hidden = false; });
}

function cargarLibreriaCodigos() {
  if (window.ZXing) return Promise.resolve();
  return new Promise((listo, fallo) => {
    const script = document.createElement('script');
    script.src = '/vendor/zxing/index.min.js';
    script.onload = listo;
    script.onerror = () => fallo(new Error('No se pudo cargar el lector de códigos.'));
    document.head.append(script);
  });
}

function estadoCamara(texto, tipo = '') {
  const estadoTexto = $('#camara-estado');
  estadoTexto.className = `camara-estado${tipo ? ` es-${tipo}` : ''}`;
  estadoTexto.textContent = texto;
}

const ERRORES_CAMARA = {
  NotAllowedError: 'No diste permiso para usar la cámara. Activalo desde el candado de la barra de direcciones y volvé a intentar.',
  NotFoundError: 'No encontramos ninguna cámara en este dispositivo.',
  NotReadableError: 'La cámara la está usando otra aplicación. Cerrala y volvé a intentar.',
};

async function abrirCamara(destino) {
  const campo = document.querySelector(`[data-escaner="${destino}"]`);
  camara.campo = campo;
  // En la venta la cámara queda prendida para escanear un producto atrás de otro.
  const seguido = destino === 'venta';
  $('#btn-cerrar-camara').textContent = seguido ? 'Listo' : 'Cancelar';
  estadoCamara('Prendiendo la cámara…');
  $('#dialogo-camara').showModal();

  try {
    await cargarLibreriaCodigos();
    const formatos = new Map([[ZXing.DecodeHintType.POSSIBLE_FORMATS, [
      ZXing.BarcodeFormat.EAN_13, ZXing.BarcodeFormat.EAN_8,
      ZXing.BarcodeFormat.UPC_A, ZXing.BarcodeFormat.UPC_E,
    ]]]);
    camara.lector = new ZXing.BrowserMultiFormatReader(formatos, 250);
    let anterior = { codigo: '', hora: 0 };

    await camara.lector.decodeFromConstraints(
      { video: { facingMode: 'environment' } }, // la cámara de atrás del celular
      $('#camara-video'),
      (resultado) => {
        if (!resultado) return; // en este cuadro no se vio ningún código
        const codigo = resultado.getText();
        // Si el mismo código se sigue viendo, es el mismo producto frente a la cámara: no se suma de nuevo.
        // Para sumar otro igual, se saca de cuadro un momento (o se cambia la cantidad).
        const sigueAhi = codigo === anterior.codigo && Date.now() - anterior.hora < 1500;
        anterior = { codigo, hora: Date.now() };
        if (sigueAhi) return;
        navigator.vibrate?.(80);

        campo.value = codigo;
        escanear(campo);
        const aviso = campo.closest('.escaner').querySelector('.escaner-aviso');
        const salioBien = aviso.classList.contains('es-ok');
        // Código desconocido: se cierra para ver el botón "Crear producto con este código".
        if (!seguido || aviso.querySelector('[data-crear-con-codigo]')) return cerrarCamara();
        estadoCamara(aviso.textContent.trim(), salioBien ? 'ok' : 'error');
      },
    );
    // Si todavía no leyó nada, damos la indicación (si ya leyó, queda el resultado a la vista).
    if (camara.lector && $('#camara-estado').textContent.startsWith('Prendiendo')) {
      estadoCamara(seguido
        ? 'Pasá los productos de a uno por el recuadro. Cuando termines, tocá Listo.'
        : 'Poné el código adentro del recuadro, con buena luz.');
    }
  } catch (error) {
    estadoCamara(ERRORES_CAMARA[error.name] || 'No se pudo prender la cámara.', 'error');
  }
}

function cerrarCamara() {
  if ($('#dialogo-camara').open) $('#dialogo-camara').close();
}

// Al cerrar (con el botón o con Escape) se apaga la cámara: si no, la luz queda prendida.
$('#dialogo-camara').addEventListener('close', () => {
  camara.lector?.reset();
  camara.lector = null;
  // Mientras la cámara está abierta, lo de atrás no puede recibir el foco: se lo damos ahora.
  // En las cargas, si se leyó un producto, se pasa a la cantidad; si no, al código.
  const campo = camara.campo;
  if (!campo?.closest('dialog').open) return;
  const destino = campo.dataset.escaner;
  if (destino !== 'venta' && campo.dataset.aplicado) $(`#${destino}-cantidad`).select();
  else campo.focus();
});

$('#btn-cerrar-camara').addEventListener('click', cerrarCamara);
document.querySelectorAll('[data-camara]').forEach((boton) => {
  boton.addEventListener('click', () => abrirCamara(boton.dataset.camara));
});

// Al cerrar una ventana con lector, el campo y el aviso quedan limpios para la próxima.
document.querySelectorAll('[data-escaner]').forEach((campo) => {
  campo.closest('dialog').addEventListener('close', () => {
    avisoEscaner(campo, '');
    mostrarCodigo(campo, '');
  });
});

$('#buscador').addEventListener('input', (evento) => {
  estado.busqueda = evento.target.value.trim().toLowerCase();
  dibujarTablas();
  dibujarMovimientos();
  dibujarVentas();
  dibujarPedidos();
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
  $('#marca-sello').innerHTML = iconoRubro(document.documentElement.dataset.rubro); // el último conocido
  mostrarVista();
  estado.mesBalance = mesArgentina();
  $('#mes-balance').value = estado.mesBalance;
  $('#mes-balance').max = estado.mesBalance;
  const hoy = new Date().toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' });
  $('#fecha-hoy').textContent = hoy.charAt(0).toUpperCase() + hoy.slice(1);

  try {
    const negocio = await api('/negocio');
    estado.negocio = negocio.nombre;
    estado.esDemo = Boolean(negocio.demo);
    estado.modulos = negocio.modulos;
    aplicarModulos();
    // Colores e ícono del rubro. Se recuerda para la próxima vez que se abra la página.
    document.documentElement.dataset.rubro = negocio.rubro;
    localStorage.setItem('rubro', negocio.rubro);
    $('#marca-sello').innerHTML = iconoRubro(negocio.rubro);
    mostrarVista();
    $('#nombre-negocio').textContent = negocio.nombre;
    document.title = `Stock de ${negocio.nombre}`;
    $('#nombre-usuario').textContent = negocio.usuario;
    $('#avatar').textContent = negocio.usuario.slice(0, 2).toUpperCase();
    if (negocio.demo) {
      $('#banda-demo').hidden = false;
      $('#rol-usuario').textContent = 'Modo demo';
    }
    await cargarTodo();
    await cargarTienda();
  } catch (error) {
    avisar(error.message, true);
  }
}

iniciar();
// Cada minuto se actualiza solo (por si alguien más cargó algo).
setInterval(() => cargarTodo().catch(() => {}), 60000);
