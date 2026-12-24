import sharp from "sharp";

/**
 * Places `sourceBuffer` onto a fixed `targetWidth x targetHeight` canvas using
 * exact floating-point scale and `(left, top)` translation via two-step bicubic
 * `sharp().affine()` -> `extract()`/`composite()`.
 *
 * Never `Math.round()` animated zoom/pan sizes or offsets independently —
 * integer rounding makes slow moves freeze for 2-5 frames then snap 1px
 * (the handheld-shake bug fixed in broll-renderer.mjs on 2026-11-25).
 */
export async function renderSubpixelLayer(sourceBuffer, {
  srcWidth,
  srcHeight,
  targetWidth,
  targetHeight,
  scaleX = 1,
  scaleY = scaleX,
  left = 0,
  top = 0,
  pad = 4,
  extendWith = "copy",
  background = { r: 0, g: 0, b: 0, alpha: 0 },
}) {
  const offsetX = pad * scaleX - left;
  const offsetY = pad * scaleY - top;
  const wholeX = Math.floor(offsetX);
  const wholeY = Math.floor(offsetY);

  const padded = await sharp(sourceBuffer)
    .resize(srcWidth, srcHeight, { fit: "fill" })
    .extend({ top: pad, bottom: pad, left: pad, right: pad, extendWith, background })
    .toBuffer();

  // sharp ignores libvips `oarea`, and runs extract before affine in a single
  // pipeline, so affine and extract must execute as two separate calls.
  const scaled = await sharp(padded)
    .affine([scaleX, 0, 0, scaleY], {
      interpolator: "bicubic",
      odx: -(offsetX - wholeX),
      ody: -(offsetY - wholeY),
      background,
    })
    .raw()
    .toBuffer({ resolveWithObject: true });

  const sx0 = Math.max(0, wholeX);
  const sy0 = Math.max(0, wholeY);
  const sx1 = Math.min(scaled.info.width, wholeX + targetWidth);
  const sy1 = Math.min(scaled.info.height, wholeY + targetHeight);
  const sw = sx1 - sx0;
  const sh = sy1 - sy0;

  const canvas = sharp({
    create: { width: targetWidth, height: targetHeight, channels: 4, background },
  });
  if (sw <= 0 || sh <= 0) return canvas.png().toBuffer();

  const piece = await sharp(scaled.data, {
    raw: { width: scaled.info.width, height: scaled.info.height, channels: scaled.info.channels },
  })
    .extract({ left: sx0, top: sy0, width: sw, height: sh })
    .png()
    .toBuffer();

  return canvas
    .composite([{ input: piece, left: sx0 - wholeX, top: sy0 - wholeY }])
    .png()
    .toBuffer();
}
