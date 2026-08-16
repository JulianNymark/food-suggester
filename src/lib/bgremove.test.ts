import { test } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";

const { stripBackground, iconWebp } = await import("@/lib/bgremove");

// Build a raw RGB test image: white background with a centered filled
// circle. `bgPixel` lets tests inject texture; `interior` adds a white
// square inside the circle (must survive the strip — not border-connected).
async function makeImage(opts: {
  size?: number;
  circleColor?: [number, number, number];
  bgPixel?: (x: number, y: number) => [number, number, number];
  interiorWhiteSquare?: boolean;
}): Promise<Buffer> {
  const size = opts.size ?? 128;
  const color = opts.circleColor ?? [200, 30, 30];
  const buf = Buffer.alloc(size * size * 3);
  const c = size / 2;
  const r = size / 4;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 3;
      const inCircle = (x - c) ** 2 + (y - c) ** 2 <= r * r;
      const inSquare =
        opts.interiorWhiteSquare &&
        x >= c - 8 &&
        x < c + 8 &&
        y >= c - 8 &&
        y < c + 8;
      const px = inSquare
        ? [255, 255, 255]
        : inCircle
          ? color
          : (opts.bgPixel?.(x, y) ?? [255, 255, 255]);
      buf[i] = px[0];
      buf[i + 1] = px[1];
      buf[i + 2] = px[2];
    }
  }
  return sharp(buf, { raw: { width: size, height: size, channels: 3 } })
    .png()
    .toBuffer();
}

// Decode the cutout back to raw RGBA for assertions.
async function raw(png: Buffer) {
  const { data, info } = await sharp(png)
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, info };
}

test("flat white bg: background transparent, food opaque", async () => {
  const img = await makeImage({});
  const { data, info } = await raw(await stripBackground(img));
  const { width, height } = info;
  const corner = data[3]; // (0,0) alpha
  assert.equal(corner, 0);
  const center = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4;
  assert.equal(data[center + 3], 255); // circle center opaque
  assert.equal(data[center], 200); // red channel preserved
});

test("textured white bg: noise within tolerance still stripped", async () => {
  // Deterministic pseudo-noise ±12 per channel around white.
  const img = await makeImage({
    bgPixel: (x, y) => {
      const n = ((x * 31 + y * 17) % 25) - 12;
      return [255 - Math.abs(n), 255 - Math.abs(n), 255 - Math.abs(n)];
    },
  });
  const { data, info } = await raw(await stripBackground(img));
  const { width, height } = info;
  assert.equal(data[3], 0); // corner
  assert.equal(data[((height - 1) * width + (width - 1)) * 4 + 3], 0); // opposite corner
  const center = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4;
  assert.equal(data[center + 3], 255);
});

test("interior white region not connected to border survives", async () => {
  const img = await makeImage({ interiorWhiteSquare: true });
  const { data, info } = await raw(await stripBackground(img));
  const { width, height } = info;
  const center = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4;
  assert.equal(data[center + 3], 255); // white square inside red circle stays
  assert.equal(data[center], 255);
  assert.equal(data[3], 0); // real bg still stripped
});

test("full-frame food (no bg) throws so caller can fall back", async () => {
  const size = 64;
  const buf = Buffer.alloc(size * size * 3, 120);
  const img = await sharp(buf, {
    raw: { width: size, height: size, channels: 3 },
  })
    .png()
    .toBuffer();
  await assert.rejects(() => stripBackground(img), /stripped/);
});

test("iconWebp: 256×256 webp with alpha", async () => {
  const img = await makeImage({ size: 512 });
  const webp = await iconWebp(img);
  const { data, info } = await raw(webp);
  assert.equal(info.width, 256);
  assert.equal(info.height, 256);
  assert.equal(info.channels, 4);
  assert.equal(data[3], 0); // corner transparent
  const center = (128 * 256 + 128) * 4;
  assert.equal(data[center + 3], 255);
});
