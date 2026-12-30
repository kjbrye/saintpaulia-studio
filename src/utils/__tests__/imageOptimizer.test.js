import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { optimizeImage } from '../imageOptimizer';

// Tests run in Node, so Image, canvas and object URLs are stubbed. Each test
// sets the decoded image size, whether decoding fails, and what toBlob yields.
let imageSize;
let imageFails;
let toBlobResult;
let ctx;
let toBlob;

class FakeImage {
  set src(value) {
    this._src = value;
    queueMicrotask(() => {
      if (imageFails) {
        this.onerror?.();
      } else {
        this.width = imageSize.width;
        this.height = imageSize.height;
        this.onload?.();
      }
    });
  }
  get src() {
    return this._src;
  }
}

const makeFile = (size, name = 'violet.png', type = 'image/png') =>
  new File([new Uint8Array(size)], name, { type });

beforeEach(() => {
  imageSize = { width: 4000, height: 3000 };
  imageFails = false;
  toBlobResult = new Blob([new Uint8Array(100_000)], { type: 'image/jpeg' });
  ctx = { fillStyle: null, fillRect: vi.fn(), drawImage: vi.fn() };
  toBlob = vi.fn((cb) => cb(toBlobResult));

  vi.stubGlobal('Image', FakeImage);
  vi.stubGlobal('document', {
    createElement: () => ({ getContext: () => ctx, toBlob }),
  });
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:fake');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('optimizeImage', () => {
  it('encodes as JPEG at 0.82 and names the file .jpg', async () => {
    const result = await optimizeImage(makeFile(2_000_000, 'violet.png'));

    expect(toBlob).toHaveBeenCalledWith(expect.any(Function), 'image/jpeg', 0.82);
    expect(result.type).toBe('image/jpeg');
    expect(result.name).toBe('violet.jpg');
    expect(result.size).toBe(100_000);
  });

  it('takes the file type from the blob, not the requested type', async () => {
    toBlobResult = new Blob([new Uint8Array(100_000)], { type: 'image/png' });
    const result = await optimizeImage(makeFile(2_000_000, 'violet.jpeg', 'image/jpeg'));

    expect(result.type).toBe('image/png');
    expect(result.name).toBe('violet.png');
  });

  it('fills the canvas white before drawing', async () => {
    const order = [];
    ctx.fillRect.mockImplementation(() => order.push(`fill:${ctx.fillStyle}`));
    ctx.drawImage.mockImplementation(() => order.push('draw'));

    await optimizeImage(makeFile(2_000_000));

    expect(order).toEqual(['fill:#ffffff', 'draw']);
    expect(ctx.fillRect).toHaveBeenCalledWith(0, 0, 1200, 900);
  });

  it('scales the longest side down to 1200px', async () => {
    imageSize = { width: 3000, height: 6000 };
    await optimizeImage(makeFile(2_000_000));
    expect(ctx.drawImage).toHaveBeenCalledWith(expect.any(FakeImage), 0, 0, 600, 1200);
  });

  it('returns the original when toBlob returns null', async () => {
    toBlobResult = null;
    const file = makeFile(2_000_000);
    expect(await optimizeImage(file)).toBe(file);
  });

  it('returns the original when compression throws', async () => {
    const file = makeFile(2_000_000);

    imageFails = true;
    expect(await optimizeImage(file)).toBe(file);

    imageFails = false;
    ctx.drawImage.mockImplementation(() => {
      throw new Error('canvas tainted');
    });
    expect(await optimizeImage(file)).toBe(file);
  });

  it('returns the original when it is already small', async () => {
    imageSize = { width: 800, height: 600 };
    const file = makeFile(150_000);

    expect(await optimizeImage(file)).toBe(file);
    expect(toBlob).not.toHaveBeenCalled();
  });

  it('returns the original when the result would be larger', async () => {
    toBlobResult = new Blob([new Uint8Array(600_000)], { type: 'image/jpeg' });
    const file = makeFile(500_000);
    expect(await optimizeImage(file)).toBe(file);
  });
});
