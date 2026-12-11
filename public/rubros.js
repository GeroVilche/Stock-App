// Identidad de cada rubro: el ícono de la marca, el dibujo del inicio y su frase.
// Los colores están en style.css ([data-rubro="..."]). Lo usan login.html e index.html.

const ICONOS_RUBRO = {
  // Una caja: stock en general
  general: '<path d="M3.5 8 12 4l8.5 4v8L12 20l-8.5-4Z"/><path d="M3.5 8 12 12l8.5-4M12 12v8"/>',
  // Una copa
  vinoteca: '<path d="M8 3h8l-.6 6.2a3.4 3.4 0 0 1-6.8 0L8 3Z"/><path d="M12 13v7M8.5 21h7"/>',
  // Un caramelo envuelto
  kiosco: '<rect x="8" y="8.5" width="8" height="7" rx="3.5"/><path d="M8 12 3.5 8.5v7Zm8 0 4.5-3.5v7Z"/>',
  // Un frasco
  almacen: '<path d="M8 4.5h8M9 4.5v2.2c-1.8.6-3 2-3 3.8v7A2.5 2.5 0 0 0 8.5 20h7a2.5 2.5 0 0 0 2.5-2.5v-7c0-1.8-1.2-3.2-3-3.8V4.5"/><path d="M6 13h12"/>',
  // Un camión de reparto
  distribuidora: '<path d="M3 6.5h11v9.5H3zM14 10h3.8l3.2 3.2V16H14z"/><circle cx="7" cy="17.6" r="1.8"/><circle cx="17.2" cy="17.6" r="1.8"/>',
  // Una huella
  petshop: '<ellipse cx="12" cy="15.6" rx="4" ry="3.3"/><circle cx="6.4" cy="10.6" r="1.7"/><circle cx="9.7" cy="6.8" r="1.7"/><circle cx="14.3" cy="6.8" r="1.7"/><circle cx="17.6" cy="10.6" r="1.7"/>',
};

const FRASES_RUBRO = {
  general: 'Sabé qué tenés, qué vendiste y qué hay que reponer, desde cualquier lado.',
  vinoteca: 'Cada botella, contada: qué tenés, qué vendiste y qué hay que reponer.',
  kiosco: 'Escaneá, cobrá y sabé qué pedirle al preventista antes de quedarte sin nada.',
  almacen: 'Del mostrador al delivery: qué tenés, qué vendiste y qué hay que reponer.',
  distribuidora: 'Los pedidos de tus clientes, el reparto y el depósito, en un solo lugar.',
  petshop: 'Alimentos, accesorios y envíos: sabé qué tenés y qué hay que reponer.',
};

const rubroValido = (rubro) => (Object.hasOwn(ICONOS_RUBRO, rubro) ? rubro : 'general');

function iconoRubro(rubro, tamanio = 20) {
  return `<svg viewBox="0 0 24 24" width="${tamanio}" height="${tamanio}" fill="none" stroke="currentColor"
    stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${ICONOS_RUBRO[rubroValido(rubro)]}</svg>`;
}

// ---------- El dibujo del inicio ----------
// Siempre cuenta lo mismo: cinco productos, cuánto queda de cada uno y la marca del mínimo
// (la línea dorada). Uno está por debajo y se pinta de otro color. Cambia el envase según el rubro.

// Envases que se "llenan": la forma (path), su ancho y su alto, y algún detalle que va arriba.
const ENVASES = {
  vinoteca: { // botella
    forma: 'M24 0h12v52c0 12 18 20 18 40v138a10 10 0 0 1-10 10H16A10 10 0 0 1 6 230V92c0-20 18-28 18-40Z',
    ancho: 60, alto: 240, minimo: 0.3,
  },
  kiosco: { // lata
    forma: 'M10 4h40l6 10v116l-6 10H10l-6-10V14Z',
    ancho: 60, alto: 144, minimo: 0.32, detalle: '<path class="vidrio" d="M10 14h40M10 130h40"/>',
  },
  almacen: { // frasco con tapa
    forma: 'M14 30c-6 4-9 10-9 18v108a12 12 0 0 0 12 12h26a12 12 0 0 0 12-12V48c0-8-3-14-9-18Z',
    ancho: 60, alto: 168, minimo: 0.3, detalle: '<rect class="tapa" x="10" y="14" width="40" height="14" rx="3"/>',
  },
  petshop: { // bolsa de alimento: más ancha abajo, con el cierre dentado arriba y una huella
    forma: 'M9 12h42l3 22v162a8 8 0 0 1-8 8H14a8 8 0 0 1-8-8V34Z',
    ancho: 60, alto: 204, minimo: 0.3,
    detalle: `<path class="vidrio" d="M9 12l3.5-6 3.5 6 3.5-6 3.5 6 3.5-6 3.5 6 3.5-6 3.5 6 3.5-6 3.5 6 3.5-6 3.5 6M8 26h44"/>
      <g class="huella"><circle cx="30" cy="62" r="6"/><circle cx="21" cy="52" r="2.6"/><circle cx="26.5" cy="46" r="2.6"/>
      <circle cx="33.5" cy="46" r="2.6"/><circle cx="39" cy="52" r="2.6"/></g>`,
  },
};

// Los cinco productos: dónde va cada uno, su tamaño, cuánto le queda (0 a 1) y a qué altura está el mínimo.
const PRODUCTOS_ESCENA = [
  { x: 10, escala: 1, nivel: 0.78 },
  { x: 92, escala: 1.12, nivel: 0.46 },
  { x: 184, escala: 1.04, nivel: 0.16, bajo: true },
  { x: 272, escala: 1.08, nivel: 0.88 },
  { x: 356, escala: 0.96, nivel: 0.6 },
];

function escenaEnvases(envase) {
  const piezas = PRODUCTOS_ESCENA.map((p, i) => {
    const y = 289 - envase.alto * p.escala;
    const lineaMinimo = envase.alto * (1 - envase.minimo);
    const bajo = p.bajo ? ' es-bajo' : '';
    return `<g transform="translate(${p.x} ${y}) scale(${p.escala})">
        <g clip-path="url(#recorte-envase)"><rect class="vino${bajo}" x="0" y="0" width="${envase.ancho}" height="${envase.alto}"
          style="--nivel:${p.nivel};--demora:${i * 120}ms"/></g>
        <use href="#forma-envase" class="vidrio"/>
        ${envase.detalle || ''}
        <line class="minimo${bajo}" x1="0" x2="${envase.ancho}" y1="${lineaMinimo}" y2="${lineaMinimo}"/>
      </g>`;
  });
  return `<defs><path id="forma-envase" d="${envase.forma}"/>
      <clipPath id="recorte-envase"><use href="#forma-envase"/></clipPath></defs>
    ${piezas.join('')}`;
}

// Cajas apiladas (general) o packs sobre pallets (distribuidora): la altura de cada pila es el stock.
function escenaPilas(conPallet) {
  const CAJA = 34;
  const PILAS = [5, 3, 1, 6, 4]; // cajas de cada pila; la del medio quedó por debajo del mínimo
  const MINIMO = 2; // cajas
  const base = conPallet ? 275 : 289;
  const piezas = PILAS.map((cajas, i) => {
    const x = 14 + i * 82;
    const bajo = cajas < MINIMO ? ' es-bajo' : '';
    let pila = '';
    for (let c = 0; c < cajas; c += 1) {
      const y = base - (c + 1) * CAJA;
      pila += `<g class="caja${bajo}" style="--demora:${i * 90 + c * 70}ms">
          <rect x="${x}" y="${y}" width="58" height="${CAJA - 3}" rx="3"/>
          <path d="${conPallet ? `M${x + 6} ${y + 9}h46` : `M${x + 29} ${y}v8`}"/>
        </g>`;
    }
    const pallet = conPallet
      ? `<path class="pallet" d="M${x - 4} ${base + 2}h66M${x - 4} ${base + 12}h66M${x} ${base + 2}v10M${x + 29} ${base + 2}v10M${x + 58} ${base + 2}v10"/>`
      : '';
    const yMinimo = base - MINIMO * CAJA + 1;
    return `${pila}${pallet}<line class="minimo${bajo}" x1="${x - 6}" x2="${x + 64}" y1="${yMinimo}" y2="${yMinimo}"/>`;
  });
  return piezas.join('');
}

function dibujarEscena(svg, rubro) {
  const elegido = rubroValido(rubro);
  const contenido = ENVASES[elegido]
    ? escenaEnvases(ENVASES[elegido])
    : escenaPilas(elegido === 'distribuidora');
  svg.innerHTML = `${contenido}<line class="estante" x1="0" x2="420" y1="289" y2="289"/>`;
}
