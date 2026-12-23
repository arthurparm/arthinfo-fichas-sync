// Redução de imagem do Foundry para o site (FDD-71). Um caminho do Foundry
// (worlds/.../foto.png) não existe no site, e a URL absoluta
// (http://localhost:30000/...) só abre pra quem tem aquele Foundry. O módulo lê
// a imagem (mesma origem do Foundry), reduz num canvas e devolve WebP.
// Quem usa: image-store.js (envia pra API e vira referência por hash) e, como
// reserva quando a API não aceita imagens, o retrato embutido na ficha.

// Retrato e arte de carta: a ficha mostra com até ~350 px de largura, e a tela do
// celular tem 2 a 3 pontos por pixel. 768 cobre isso e cabe em IMAGE_MAX_BYTES.
export const PORTRAIT_MAX_SIDE = 768;
// Cópia embutida na ficha (reserva): pequena, porque viaja dentro do draft.
export const EMBEDDED_PORTRAIT_MAX_SIDE = 256;
export const ICON_MAX_SIDE = 128;
export const IMAGE_QUALITY = 0.8;
// Teto do texto gravado no draft quando o retrato vai embutido (reserva).
export const PORTRAIT_MAX_CHARS = 80_000;
// Teto dos bytes de uma imagem enviada à API (ela aceita 128 KB).
export const IMAGE_MAX_BYTES = 96 * 1024;

const SVG_BACKDROP = '#1c1915';

function isSvgPath(img) {
  return /\.svg(?:[?#].*)?$/i.test(String(img));
}

// Silhueta vazia: mystery-man, a caixa, e o ator padrão do dnd5e
// (icons/svg/actors/*.svg). Ícone de item em icons/svg/items (e o resto)
// é arte de verdade e sobe para a API (FDD-154).
export function isGenericPortrait(img) {
  if (!img) return true;
  const path = String(img).replace(/\\/g, '/').split(/[?#]/, 1)[0];
  if (path.includes('mystery-man') || path.includes('icons/svg/item-bag')) return true;
  return /icons\/svg\/actors\/[^/]+\.svg$/i.test(path);
}

export function fitWithin(width, height, max = PORTRAIT_MAX_SIDE) {
  if (!(width > 0) || !(height > 0)) return { width: 0, height: 0 };
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** SVG que herda a cor do texto sai preto num canvas e some no fundo escuro: vai branco. */
export function whiteGlyph(svg) {
  return /currentColor/i.test(svg) ? svg.replace(/currentColor/gi, '#fff') : null;
}

async function glyphUrl(src) {
  const response = await fetch(src);
  const svg = response.ok ? whiteGlyph(await response.text()) : null;
  return svg ? URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' })) : null;
}

async function loadImage(src, doc) {
  const glyph = isSvgPath(src) ? await glyphUrl(src).catch(() => null) : null;
  try {
    return await new Promise((resolve, reject) => {
      const image = new doc.defaultView.Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error(`Não foi possível carregar a imagem ${src}`));
      image.src = glyph ?? src;
    });
  } finally {
    if (glyph) URL.revokeObjectURL(glyph);
  }
}

/**
 * Lê uma imagem do Foundry e devolve um data URL WebP reduzido (lado maior até
 * `maxSide`, com tentativas menores se passar de `maxChars`), ou ''
 * quando não dá. Nunca lança: imagem é enfeite e não pode impedir o sync.
 */
export async function encodeImage(
  img,
  { maxSide = ICON_MAX_SIDE, maxChars = Math.ceil((IMAGE_MAX_BYTES * 4) / 3), doc = globalThis.document, load = loadImage } = {},
) {
  if (!img || !doc) return '';
  try {
    const image = await load(String(img), doc);
    const sourceWidth = image.naturalWidth || image.width || maxSide;
    const sourceHeight = image.naturalHeight || image.height || maxSide;
    const attempts = [
      { side: maxSide, quality: IMAGE_QUALITY },
      { side: Math.round(maxSide * 0.8), quality: 0.75 },
      { side: Math.round(maxSide * 0.6), quality: 0.6 },
    ];
    for (const { side, quality } of attempts) {
      const size = fitWithin(sourceWidth, sourceHeight, side);
      if (!size.width) return '';
      const canvas = doc.createElement('canvas');
      canvas.width = size.width;
      canvas.height = size.height;
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      // SVG do dnd5e é glifo branco (var(--icon-fill, #fff)) sem fundo: sobre o
      // cartão branco da ficha some. Fundo escuro opaco, igual ao marcador.
      if (isSvgPath(img) && ctx.fillRect) {
        ctx.fillStyle = SVG_BACKDROP;
        ctx.fillRect(0, 0, size.width, size.height);
      }
      ctx.drawImage(image, 0, 0, size.width, size.height);
      const url = canvas.toDataURL('image/webp', quality);
      if (url.startsWith('data:image/webp') && url.length <= maxChars) return url;
    }
    return '';
  } catch (error) {
    console.warn('Arthinfo Fichas | Imagem do Foundry não foi reduzida:', error);
    return '';
  }
}

/** Reserva: retrato embutido na ficha, para quando a API ainda não guarda imagens. */
export async function encodePortrait(img, options = {}) {
  if (isGenericPortrait(img)) return '';
  return encodeImage(img, { maxSide: EMBEDDED_PORTRAIT_MAX_SIDE, maxChars: PORTRAIT_MAX_CHARS, ...options });
}
