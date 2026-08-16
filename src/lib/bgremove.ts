import sharp from "sharp";
import { log } from "@/lib/log";

// Background removal for food icons via border flood fill. The icon-gen
// prompt asks for a flat plain white background — white is chosen over a
// garish chroma-key color (e.g. magenta) because white spill onto
// reflective/glossy parts of food reads as natural specular highlight,
// whereas magenta bleed looks broken.
//
// Removal is "smart" rather than a global color distance cut: a pixel is
// only stripped when it is (a) close in color to the measured background
// AND (b) connected to the image border through other background-ish
// pixels. Contiguity means food pixels that happen to match the bg color
// (white rice, a pale plate in the middle of the frame) survive, and
// slight bg texture/noise is tolerated as long as it stays within the
// distance threshold.
//
// Three steps:
//   1. Estimate the bg color as the per-channel median of the border ring
//      (robust to texture + a little food touching the edge).
//   2. BFS flood fill from every border pixel. A pixel counts as
//      background when its RGB distance to the bg color is below
//      SOFT_TOLERANCE. Distance below HARD_TOLERANCE → fully transparent;
//      between the two → partial alpha ramp (smooth anti-aliased edges).
//   3. Un-blend the semi-transparent edge pixels against the bg color so
//      no pale fringe remains on the cutout.
//
// Safety valve: if the fill would strip nearly the whole frame (bg
// estimate gone wrong, or food covering everything), we throw and the
// caller falls back to the un-keyed image.
//
// Returns a PNG buffer with a real alpha channel; caller is responsible
// for any further resize/encode.

// RGB distance to the bg color below this → alpha 0.
const HARD_TOLERANCE = 28;
// Distance between HARD and SOFT fades alpha linearly (smooth edge), and
// is the connectivity threshold for the flood fill.
const SOFT_TOLERANCE = 60;
// Bail out when the fill strips more than this fraction of the frame.
const MAX_STRIPPED_FRACTION = 0.98;

function medianChannel(values: number[]): number {
  values.sort((a, b) => a - b);
  return values[Math.floor(values.length / 2)];
}

export async function stripBackground(imageBuf: Buffer): Promise<Buffer> {
  // Load to raw RGBA. Drop any preexisting alpha — our cutout is the only
  // source of transparency.
  const { data, info } = await sharp(imageBuf)
    .ensureAlpha(1)
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width, height, channels } = info;
  if (channels !== 4) {
    throw new Error(`stripBackground: expected 4 channels, got ${channels}`);
  }
  const px = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  const count = width * height;

  // 1. Estimate bg color from the border ring (per-channel median).
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];
  const sample = (idx: number) => {
    rs.push(px[idx * 4]);
    gs.push(px[idx * 4 + 1]);
    bs.push(px[idx * 4 + 2]);
  };
  for (let x = 0; x < width; x++) {
    sample(x); // top row
    sample((height - 1) * width + x); // bottom row
  }
  for (let y = 1; y < height - 1; y++) {
    sample(y * width); // left col
    sample(y * width + width - 1); // right col
  }
  const bg = {
    r: medianChannel(rs),
    g: medianChannel(gs),
    b: medianChannel(bs),
  };

  const distToBg = (idx: number): number => {
    const dr = px[idx * 4] - bg.r;
    const dg = px[idx * 4 + 1] - bg.g;
    const db = px[idx * 4 + 2] - bg.b;
    return Math.sqrt(dr * dr + dg * dg + db * db);
  };

  // 2. BFS flood fill from all border pixels. 4-connectivity; a pixel
  // expands only when within SOFT_TOLERANCE of the bg color.
  const alpha = new Uint8Array(count).fill(255);
  const visited = new Uint8Array(count);
  const queue = new Int32Array(count);
  let head = 0;
  let tail = 0;
  const seed = (idx: number) => {
    if (!visited[idx]) {
      visited[idx] = 1;
      queue[tail++] = idx;
    }
  };
  for (let x = 0; x < width; x++) {
    seed(x);
    seed((height - 1) * width + x);
  }
  for (let y = 1; y < height - 1; y++) {
    seed(y * width);
    seed(y * width + width - 1);
  }

  let stripped = 0;
  while (head < tail) {
    const idx = queue[head++];
    const d = distToBg(idx);
    if (d >= SOFT_TOLERANCE) continue; // not background — blocks expansion
    if (d < HARD_TOLERANCE) {
      alpha[idx] = 0;
    } else {
      alpha[idx] = Math.round(
        (255 * (d - HARD_TOLERANCE)) / (SOFT_TOLERANCE - HARD_TOLERANCE),
      );
    }
    stripped++;
    const x = idx % width;
    const y = (idx - x) / width;
    if (x > 0 && !visited[idx - 1]) {
      visited[idx - 1] = 1;
      queue[tail++] = idx - 1;
    }
    if (x < width - 1 && !visited[idx + 1]) {
      visited[idx + 1] = 1;
      queue[tail++] = idx + 1;
    }
    if (y > 0 && !visited[idx - width]) {
      visited[idx - width] = 1;
      queue[tail++] = idx - width;
    }
    if (y < height - 1 && !visited[idx + width]) {
      visited[idx + width] = 1;
      queue[tail++] = idx + width;
    }
  }

  if (stripped / count > MAX_STRIPPED_FRACTION) {
    throw new Error(
      `stripBackground: fill stripped ${Math.round((stripped / count) * 100)}% of frame — bg estimate likely wrong`,
    );
  }

  // 3. Write alpha; un-blend semi-transparent edge pixels against the bg
  // color (c = (c - (1-a)·bg) / a) so no pale fringe clings to the food.
  for (let idx = 0; idx < count; idx++) {
    const a = alpha[idx];
    px[idx * 4 + 3] = a;
    if (a > 0 && a < 255) {
      const f = a / 255;
      for (let ch = 0; ch < 3; ch++) {
        const c = px[idx * 4 + ch];
        const bgc = ch === 0 ? bg.r : ch === 1 ? bg.g : bg.b;
        px[idx * 4 + ch] = Math.max(
          0,
          Math.min(255, Math.round((c - (1 - f) * bgc) / f)),
        );
      }
    }
  }

  return sharp(Buffer.from(px), { raw: { width, height, channels: 4 } })
    .png()
    .toBuffer();
}

// Convenience wrapper used by the icon pipeline: strip the bg, then resize
// to 256×256 on a fully transparent canvas and encode as webp.
export async function iconWebp(imageBuf: Buffer): Promise<Buffer> {
  let cut: Buffer;
  try {
    cut = await stripBackground(imageBuf);
  } catch (e) {
    log.warn("icon.bgremove.failed", { error: (e as Error).message.slice(0, 160) });
    cut = imageBuf; // fall back to whatever the gen model produced
  }
  return sharp(cut)
    .resize(256, 256, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .webp({ quality: 80 })
    .toBuffer();
}
