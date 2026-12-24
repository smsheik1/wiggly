import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { renderSubpixelLayer } from "../runtime/subpixel-layer.mjs";

test("renderSubpixelLayer moves alpha centroid strictly monotonically across fractional offsets", async () => {
  const w = 40;
  const h = 20;
  const raw = Buffer.alloc(w * h * 4, 0);
  raw[(10 * w + 20) * 4 + 0] = 255;
  raw[(10 * w + 20) * 4 + 1] = 255;
  raw[(10 * w + 20) * 4 + 2] = 255;
  raw[(10 * w + 20) * 4 + 3] = 255;
  const src = await sharp(raw, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer();

  const centroids = [];
  for (const left of [0, 0.25, 0.5, 0.75, 1.0]) {
    const png = await renderSubpixelLayer(src, {
      srcWidth: w,
      srcHeight: h,
      targetWidth: w,
      targetHeight: h,
      scaleX: 1,
      left,
      top: 0,
      pad: 4,
      extendWith: "background",
    });
    const out = await sharp(png).ensureAlpha().raw().toBuffer();
    let sum = 0;
    let wsum = 0;
    for (let x = 0; x < w; x += 1) {
      const a = out[(10 * w + x) * 4 + 3];
      sum += a;
      wsum += x * a;
    }
    centroids.push(wsum / sum);
  }

  for (let i = 1; i < centroids.length; i += 1) {
    assert.ok(
      centroids[i] > centroids[i - 1],
      `expected strictly increasing centroid at step ${i}: ${centroids.join(", ")}`,
    );
  }
  assert.ok(Math.abs(centroids[0] - 20) < 0.01);
  assert.ok(Math.abs(centroids[2] - 20.5) < 0.02);
  assert.ok(Math.abs(centroids[4] - 21) < 0.01);
});
