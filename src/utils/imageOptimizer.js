/**
 * Client-side image optimization using Canvas API.
 *
 * Resizes large images and re-encodes as JPEG for smaller file sizes.
 * JPEG rather than WebP because Safari can't encode WebP and silently
 * returns a much larger PNG. No external dependencies required.
 */

const MAX_DIMENSION = 1200;
const QUALITY = 0.82;
const OUTPUT_TYPE = 'image/jpeg';
const SMALL_FILE_SIZE = 200 * 1024;

const EXTENSIONS = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

/**
 * Load an image File into an HTMLImageElement.
 */
function loadImage(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(img.src);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(img.src);
      reject(new Error('Failed to load image'));
    };
    img.src = URL.createObjectURL(file);
  });
}

/**
 * Replace (or add) a file name's extension.
 */
function withExtension(name, ext) {
  return /\.\w+$/.test(name) ? name.replace(/\.\w+$/, `.${ext}`) : `${name}.${ext}`;
}

/**
 * Optimize an image file: resize if larger than MAX_DIMENSION and
 * re-encode as JPEG at the given quality.
 *
 * Returns the original file if it's already small, if the result would
 * not be smaller, or if compression fails for any reason.
 *
 * @param {File} file - The original image file
 * @returns {Promise<File>} Optimized image file
 */
export async function optimizeImage(file) {
  try {
    const img = await loadImage(file);

    let { width, height } = img;

    // Skip optimization if already small
    if (width <= MAX_DIMENSION && height <= MAX_DIMENSION && file.size < SMALL_FILE_SIZE) {
      return file;
    }

    // Calculate new dimensions preserving aspect ratio
    if (width > MAX_DIMENSION || height > MAX_DIMENSION) {
      const ratio = Math.min(MAX_DIMENSION / width, MAX_DIMENSION / height);
      width = Math.round(width * ratio);
      height = Math.round(height * ratio);
    }

    // Draw to canvas and export
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;

    const ctx = canvas.getContext('2d');
    if (!ctx) return file;

    // JPEG has no alpha; without a fill, transparent pixels turn black
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);

    const blob = await new Promise((resolve) => canvas.toBlob(resolve, OUTPUT_TYPE, QUALITY));

    // toBlob yields null on failure; an unknown type can't be named reliably
    if (!blob || !EXTENSIONS[blob.type]) return file;

    if (blob.size >= file.size) {
      return file;
    }

    return new File([blob], withExtension(file.name, EXTENSIONS[blob.type]), {
      type: blob.type,
    });
  } catch {
    return file;
  }
}
