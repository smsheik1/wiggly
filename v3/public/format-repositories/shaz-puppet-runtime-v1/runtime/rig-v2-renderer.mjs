import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import sharp from "sharp";

import {
  identity,
  multiply,
  worldMatrices,
} from "./vendor/scene_transforms.mjs";
import {
  indexColumns,
  resolveReadDrawing,
  sampleNode,
} from "./vendor/runtime_channels.mjs";
import { deformRegisteredAsset } from "./vendor/deformation_chains.mjs";

const ELEMENT_ASSET_IDS = Object.freeze({
  Back_Hair: "back-hair",
  Bangs_back: "bangs-back",
  Bangs_front: "bangs-front",
  Body: "body",
  Collar: "collar",
  Eyebrows: "eyebrows",
  Hair: "hair",
  Head_Base: "head-base",
  Left_Arm: "left-arm",
  Left_Eye: "left-eye",
  Left_Forearm: "left-forearm",
  Left_Hand: "left-hand",
  Left_Pupil: "left-pupil",
  Left_eye: "left-eye",
  Mouth: "mouth",
  Nose: "nose",
  OL_Hand: "ol-hand",
  Pouch: "pouch",
  Right_Arm: "right-arm",
  Right_Eye: "right-eye",
  Right_Forearm: "right-forearm",
  Right_Hand: "right-hand",
  Right_Pupil: "right-pupil",
  Strings: "strings",
});

// Light hoodie band shared by the torso stripe and the rolled collar.
const SHAZ_COLLAR_COLOR = Object.freeze({ r: 255, g: 170, b: 153, alpha: 255 });
const SHAZ_SKIN_COLOR = Object.freeze({ r: 255, g: 187, b: 152, alpha: 255 });
const SHAZ_EYELID_COLOR = Object.freeze({ r: 226, g: 128, b: 91, alpha: 255 });
const SHAZ_HOODIE_COLOR = Object.freeze({ r: 237, g: 113, b: 111, alpha: 255 });
const OUTLINE_ALPHA_THRESHOLD = 24;
// Match the 18px 1280x720 forehead-shade expansion (asset scale 0.192) in model-asset space
// so high-res renders keep the same coverage without per-frame erosion overhead.
const FOREHEAD_SHADE_EXPANSION_ASSET_PX = 94;
// Match Body / elbow-overlay stroke weight (~20-21px in tight model-asset space -> ~10.7px at 2560x1440 @ 1.33x).
const SLEEVE_OUTLINE_ASSET_PX = 21;

// Rebuild the visible result of each source arm composite. Harmony's Auto-Patch
// hides the construction overlap: only a clipped upper-arm colour bridge joins
// torso to sleeve, sleeve art covers it, and the hand remains visible on top.
const READ_PAINT_ORDER = Object.freeze([
  "Top/Shaz_Rig/Body_Group/Left_Hand",
  "Top/Shaz_Rig/Body_Group/Left_Forearm",
  "Top/Shaz_Rig/Body_Group/Left_Arm",
  "Top/Shaz_Rig/Body_Group/Body",
  "Top/Shaz_Rig/Body_Group/Pouch",
  "Top/Shaz_Rig/Body_Group/Strings",
  "Top/Shaz_Rig/Body_Group/Collar",
  "Top/Shaz_Rig/Body_Group/Right_Hand",
  "Top/Shaz_Rig/Body_Group/Right_Forearm",
  "Top/Shaz_Rig/Body_Group/Right_Arm",
  "Top/Shaz_Rig/Head_Group/Back_Hair",
  "Top/Shaz_Rig/Head_Group/Hair",
  "Top/Shaz_Rig/Head_Group/Head_Base",
  "Top/Shaz_Rig/Head_Group/Mouth",
  "Top/Shaz_Rig/Head_Group/Bangs_back",
  "Top/Shaz_Rig/Head_Group/Bangs_front",
  "Top/Shaz_Rig/Head_Group/Right_Eye",
  "Top/Shaz_Rig/Head_Group/Right_Pupil",
  "Top/Shaz_Rig/Head_Group/Left_Eye",
  "Top/Shaz_Rig/Head_Group/Left_Pupil",
  "Top/Shaz_Rig/Head_Group/Nose",
  "Top/Shaz_Rig/Head_Group/Eyebrows",
  "Top/Shaz_Rig/Head_Group/OL_Hand",
]);

const READ_PAINT_PLAN = Object.freeze([
  { nodePath: READ_PAINT_ORDER[2], variant: "main" },
  { nodePath: READ_PAINT_ORDER[9], variant: "main" },
  { nodePath: READ_PAINT_ORDER[1], variant: "main" },
  { nodePath: READ_PAINT_ORDER[1], variant: "color" },
  { nodePath: READ_PAINT_ORDER[1], variant: "overlay" },
  { nodePath: READ_PAINT_ORDER[0], variant: "main" },
  ...READ_PAINT_ORDER.slice(3, 7).map((nodePath) => ({ nodePath, variant: "main" })),
  { nodePath: READ_PAINT_ORDER[8], variant: "main" },
  { nodePath: READ_PAINT_ORDER[8], variant: "color" },
  { nodePath: READ_PAINT_ORDER[8], variant: "overlay" },
  { nodePath: READ_PAINT_ORDER[7], variant: "main" },
  ...READ_PAINT_ORDER.slice(10).map((nodePath) => ({ nodePath, variant: "main" })),
]);

function translation(x, y) {
  return [1, 0, 0, 1, x, y];
}

function svgTransform(
  image,
  width,
  height,
  matrix,
  imageWidth,
  imageHeight,
  opacity = 1,
) {
  const [a, b, c, d, e, f] = matrix;
  const href = `data:image/png;base64,${image.toString("base64")}`;
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`
      + `<image href="${href}" width="${imageWidth}" height="${imageHeight}" opacity="${opacity}" transform="matrix(${a} ${b} ${c} ${d} ${e} ${f})"/>`
      + "</svg>",
  );
}

function rotationMatrix(degrees) {
  const radians = degrees * Math.PI / 180;
  const cosine = Math.cos(radians);
  const sine = Math.sin(radians);
  return [cosine, sine, -sine, cosine, 0, 0];
}

function scaleMatrix(x, y) {
  return [x, 0, 0, y, 0, 0];
}

function normalizeStageView(value = {}) {
  const scale = value.scale ?? 1;
  const offset = value.offset ?? [0, 0];
  if (!Number.isFinite(scale) || scale < 0.5 || scale > 1.4) {
    throw new Error("stageView.scale must be a number from 0.5 to 1.4");
  }
  if (!Array.isArray(offset) || offset.length !== 2
    || offset.some((entry) => !Number.isFinite(entry) || Math.abs(entry) > 0.25)) {
    throw new Error("stageView.offset must contain two normalized numbers from -0.25 to 0.25");
  }
  return { scale, offset: [...offset] };
}

function assetFilename(drawing, variant = "main") {
  const assetId = ELEMENT_ASSET_IDS[drawing.element];
  if (!assetId) throw new Error(`no TVG asset mapping for ${drawing.element}`);
  const suffix = variant === "main" ? "" : `--${variant}`;
  return `${assetId}-${String(drawing.drawing).padStart(2, "0")}${suffix}.png`;
}

function fieldGridForManifest(manifest) {
  const resolutionHeight = manifest.stage?.resolution?.size?.[1];
  const pixelsPerModelUnit = manifest.stage?.pixelPerModelUnitForVectorLayers;
  const metrics = manifest.stage?.metrics;
  if (!resolutionHeight || !pixelsPerModelUnit
    || !metrics?.unitAspectRatioX || !metrics?.unitAspectRatioY
    || !metrics?.numberOfUnitsX || !metrics?.numberOfUnitsY) {
    throw new Error("manifest is missing resolution, vector model scale, or field metrics");
  }
  const modelHeight = resolutionHeight / pixelsPerModelUnit;
  return {
    x: modelHeight
      * (metrics.unitAspectRatioX / metrics.unitAspectRatioY)
      / metrics.numberOfUnitsX,
    y: modelHeight / metrics.numberOfUnitsY,
  };
}

function tightStageMatrix(
  worldMatrix,
  manifest,
  outputWidth,
  outputHeight,
  modelOrigin,
  modelUnitsPerPixel = 1,
  stageView = { scale: 1, offset: [0, 0] },
) {
  const [sourceWidth, sourceHeight] = manifest.stage.resolution.size;
  const pixelsPerModelUnit = manifest.stage.pixelPerModelUnitForVectorLayers;
  const stage = [
    pixelsPerModelUnit * outputWidth / sourceWidth * stageView.scale,
    0,
    0,
    pixelsPerModelUnit * outputHeight / sourceHeight * stageView.scale,
    outputWidth / 2 + stageView.offset[0] * outputWidth,
    outputHeight / 2 + stageView.offset[1] * outputHeight,
  ];
  return multiply(stage, multiply(
    worldMatrix,
    multiply(
      translation(modelOrigin.x, modelOrigin.y),
      scaleMatrix(modelUnitsPerPixel, modelUnitsPerPixel),
    ),
  ));
}

async function loadAssetRegistration(assetRoot, sourceXstageSha256) {
  const receipt = JSON.parse(await fs.readFile(path.join(assetRoot, "receipt.json"), "utf8"));
  if (receipt.schemaVersion !== "shaz-tvg-asset-receipt-v2") {
    throw new Error(`unsupported Shaz asset receipt ${receipt.schemaVersion}`);
  }
  if (receipt.artistRenderedFramesUsed !== false) {
    throw new Error("asset receipt does not prove artist-frame exclusion");
  }
  if (receipt.sourceXstageSha256 !== sourceXstageSha256) {
    throw new Error("asset receipt was compiled from a different Xstage source");
  }
  const assets = new Map(receipt.assets.map((asset) => [asset.filename, asset]));
  if (assets.size === 0 || assets.size !== receipt.assets.length
    || [...assets.values()].some((asset) => (
      !Number.isFinite(asset.canvas?.width)
      || !Number.isFinite(asset.canvas?.height)
      || !Number.isFinite(asset.modelOrigin?.x)
      || !Number.isFinite(asset.modelOrigin?.y)
    ))) {
    throw new Error("asset receipt contains invalid model-space registrations");
  }
  return { assets, receipt };
}

async function readTightAsset(assetRoot, filename, registration, cache) {
  const record = registration.assets.get(filename);
  if (!record) return null;
  const source = path.join(assetRoot, filename);
  if (!cache.has(source)) {
    cache.set(source, fs.readFile(source).then((buffer) => {
      const checksum = crypto.createHash("sha256").update(buffer).digest("hex");
      if (checksum !== record.outputSha256) {
        throw new Error(`compiled asset checksum mismatch for ${filename}`);
      }
      return buffer;
    }));
  }
  return { buffer: await cache.get(source), ...record };
}

async function fillEnclosedOutline(
  image,
  width,
  height,
  color,
  preserveOutline = true,
  {
    barrierDilation = 2,
    bleedIntoStroke = 0,
    skipIfNoInterior = false,
  } = {},
) {
  const { data, info } = await sharp(image)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  if (info.width !== width || info.height !== height) {
    throw new Error("outline-fill dimensions do not match the registered asset");
  }
  const pixels = width * height;
  let barrier = new Uint8Array(pixels);
  for (let pixel = 0; pixel < pixels; pixel += 1) {
    if (data[pixel * 4 + 3] > OUTLINE_ALPHA_THRESHOLD) barrier[pixel] = 1;
  }
  // TVG strokes are exported as independent antialiased segments. Close their
  // sub-pixel joins before flood filling so a visually closed collar remains a
  // closed shape in the raster mask.
  for (let pass = 0; pass < barrierDilation; pass += 1) {
    const expanded = barrier.slice();
    for (let pixel = 0; pixel < pixels; pixel += 1) {
      if (!barrier[pixel]) continue;
      const x = pixel % width;
      const y = Math.floor(pixel / width);
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const nextX = x + dx;
          const nextY = y + dy;
          if (nextX >= 0 && nextX < width && nextY >= 0 && nextY < height) {
            expanded[nextY * width + nextX] = 1;
          }
        }
      }
    }
    barrier = expanded;
  }
  const exterior = new Uint8Array(pixels);
  const queue = new Int32Array(pixels);
  let head = 0;
  let tail = 0;
  const enqueue = (pixel) => {
    if (exterior[pixel] || barrier[pixel]) return;
    exterior[pixel] = 1;
    queue[tail++] = pixel;
  };
  for (let x = 0; x < width; x += 1) {
    enqueue(x);
    enqueue((height - 1) * width + x);
  }
  for (let y = 0; y < height; y += 1) {
    enqueue(y * width);
    enqueue(y * width + width - 1);
  }
  while (head < tail) {
    const pixel = queue[head++];
    const x = pixel % width;
    const y = Math.floor(pixel / width);
    if (x > 0) enqueue(pixel - 1);
    if (x + 1 < width) enqueue(pixel + 1);
    if (y > 0) enqueue(pixel - width);
    if (y + 1 < height) enqueue(pixel + width);
  }
  let interiorCount = 0;
  const interior = new Uint8Array(pixels);
  for (let pixel = 0; pixel < pixels; pixel += 1) {
    if (!exterior[pixel] && data[pixel * 4 + 3] <= OUTLINE_ALPHA_THRESHOLD) {
      interior[pixel] = 1;
      interiorCount += 1;
    }
  }
  if (skipIfNoInterior && interiorCount === 0) return image;
  let paintMask = null;
  if (bleedIntoStroke > 0) {
    const touchesExterior = new Uint8Array(pixels);
    for (let pixel = 0; pixel < pixels; pixel += 1) {
      if (!exterior[pixel]) continue;
      const x = pixel % width;
      const y = Math.floor(pixel / width);
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const nextX = x + dx;
          const nextY = y + dy;
          if (nextX >= 0 && nextX < width && nextY >= 0 && nextY < height) {
            touchesExterior[nextY * width + nextX] = 1;
          }
        }
      }
    }
    paintMask = interior.slice();
    for (let pass = 0; pass < bleedIntoStroke; pass += 1) {
      const next = paintMask.slice();
      for (let pixel = 0; pixel < pixels; pixel += 1) {
        if (!paintMask[pixel]) continue;
        const x = pixel % width;
        const y = Math.floor(pixel / width);
        for (let dy = -1; dy <= 1; dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) {
            const nextX = x + dx;
            const nextY = y + dy;
            if (nextX < 0 || nextX >= width || nextY < 0 || nextY >= height) continue;
            const neighbor = nextY * width + nextX;
            if (!exterior[neighbor] && !touchesExterior[neighbor]) next[neighbor] = 1;
          }
        }
      }
      paintMask = next;
    }
  }
  const fill = Buffer.alloc(pixels * 4);
  for (let pixel = 0; pixel < pixels; pixel += 1) {
    const shouldPaint = paintMask
      ? paintMask[pixel]
      : (!exterior[pixel] && !(preserveOutline && data[pixel * 4 + 3] > OUTLINE_ALPHA_THRESHOLD));
    if (!shouldPaint) continue;
    const offset = pixel * 4;
    fill[offset] = color.r;
    fill[offset + 1] = color.g;
    fill[offset + 2] = color.b;
    fill[offset + 3] = color.alpha;
  }
  const filled = sharp(fill, { raw: { width, height, channels: 4 } });
  return preserveOutline
    ? filled.composite([{ input: image }]).png().toBuffer()
    : filled.png().toBuffer();
}

async function hideUpperBackBangPatch(image) {
  const { data, info } = await sharp(image)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const pixels = info.width * info.height;
  const filled = new Uint8Array(pixels);
  for (let pixel = 0; pixel < pixels; pixel += 1) {
    const offset = pixel * info.channels;
    if (data[offset + 3] > OUTLINE_ALPHA_THRESHOLD
      && Math.max(data[offset], data[offset + 1], data[offset + 2]) > 80) filled[pixel] = 1;
  }
  const visited = new Uint8Array(pixels);
  const labels = new Uint32Array(pixels);
  const queue = new Int32Array(pixels);
  const components = [];
  for (let start = 0; start < pixels; start += 1) {
    if (!filled[start] || visited[start]) continue;
    const label = components.length + 1;
    let head = 0;
    let tail = 0;
    let size = 0;
    let maxY = -1;
    queue[tail++] = start;
    visited[start] = 1;
    labels[start] = label;
    while (head < tail) {
      const pixel = queue[head++];
      const x = pixel % info.width;
      const y = Math.floor(pixel / info.width);
      size += 1;
      maxY = Math.max(maxY, y);
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          if (dx === 0 && dy === 0) continue;
          const nextX = x + dx;
          const nextY = y + dy;
          if (nextX < 0 || nextX >= info.width || nextY < 0 || nextY >= info.height) continue;
          const next = nextY * info.width + nextX;
          if (!filled[next] || visited[next]) continue;
          visited[next] = 1;
          labels[next] = label;
          queue[tail++] = next;
        }
      }
    }
    components.push({ size, label, maxY });
  }
  const keptLabels = new Set(components
    .filter(({ maxY }) => maxY >= info.height / 2)
    .map(({ label }) => label));
  if (keptLabels.size === components.length) {
    return {
      buffer: image,
      sourceFillComponentCount: components.length,
      hiddenFillComponentCount: 0,
    };
  }
  if (keptLabels.size === 0) throw new Error("back-bang masking found no lower visible artwork");
  const output = Buffer.alloc(data.length);
  for (let pixel = 0; pixel < pixels; pixel += 1) {
    const offset = pixel * info.channels;
    let keep = keptLabels.has(labels[pixel]);
    if (!filled[pixel] && data[offset + 3] > 0) {
      const x = pixel % info.width;
      const y = Math.floor(pixel / info.width);
      for (let dy = -8; dy <= 8 && !keep; dy += 1) {
        for (let dx = -8; dx <= 8; dx += 1) {
          const nextX = x + dx;
          const nextY = y + dy;
          if (nextX < 0 || nextX >= info.width || nextY < 0 || nextY >= info.height) continue;
          if (keptLabels.has(labels[nextY * info.width + nextX])) {
            keep = true;
            break;
          }
        }
      }
    }
    if (keep) data.copy(output, offset, offset, offset + info.channels);
  }
  return {
    buffer: await sharp(output, {
      raw: { width: info.width, height: info.height, channels: info.channels },
    }).png().toBuffer(),
    sourceFillComponentCount: components.length,
    hiddenFillComponentCount: components.length - keptLabels.size,
  };
}

async function extractHeadBaseForeheadShade(image) {
  const { data, info } = await sharp(image)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const output = Buffer.alloc(data.length);
  let shadePixelCount = 0;
  const shadeColorTotal = [0, 0, 0];
  for (let offset = 0; offset < data.length; offset += info.channels) {
    const isArtistShade = data[offset + 3] > 0
      && data[offset] >= 180 && data[offset] <= 250
      && data[offset + 1] >= 80 && data[offset + 1] <= 170
      && data[offset + 2] >= 40 && data[offset + 2] <= 130;
    if (!isArtistShade) continue;
    data.copy(output, offset, offset, offset + info.channels);
    for (let channel = 0; channel < 3; channel += 1) {
      shadeColorTotal[channel] += data[offset + channel];
    }
    shadePixelCount += 1;
  }
  if (shadePixelCount === 0) throw new Error("head-base drawing contains no forehead shade pixels");
  return {
    buffer: await sharp(output, {
      raw: { width: info.width, height: info.height, channels: info.channels },
    }).png().toBuffer(),
    shadePixelCount,
    shadeColor: shadeColorTotal.map((total) => Math.round(total / shadePixelCount)),
  };
}

async function expandFlatShade(image, color, radius) {
  const alpha = await sharp(image).ensureAlpha().extractChannel(3).erode(radius).raw().toBuffer();
  const metadata = await sharp(image).metadata();
  const output = Buffer.alloc(metadata.width * metadata.height * 4);
  for (let pixel = 0; pixel < alpha.length; pixel += 1) {
    const offset = pixel * 4;
    output[offset] = color[0];
    output[offset + 1] = color[1];
    output[offset + 2] = color[2];
    output[offset + 3] = alpha[pixel];
  }
  return sharp(output, {
    raw: { width: metadata.width, height: metadata.height, channels: 4 },
  }).png().toBuffer();
}

async function clipToRearHairShadow(image, artwork, width, height) {
  const [imageRaw, artworkRaw] = await Promise.all([
    sharp(image).ensureAlpha().raw().toBuffer(),
    sharp(artwork).ensureAlpha().raw().toBuffer(),
  ]);
  const clipped = Buffer.from(imageRaw);
  let replacedPixelCount = 0;
  for (let pixel = 0; pixel < width * height; pixel += 1) {
    const offset = pixel * 4;
    const isRearHairShadow = artworkRaw[offset + 3] > OUTLINE_ALPHA_THRESHOLD
      && artworkRaw[offset] >= 60 && artworkRaw[offset] <= 130
      && artworkRaw[offset + 1] >= 15 && artworkRaw[offset + 1] <= 75
      && artworkRaw[offset + 2] >= 10 && artworkRaw[offset + 2] <= 70;
    if (!isRearHairShadow) {
      clipped[offset + 3] = 0;
    } else if (clipped[offset + 3] > OUTLINE_ALPHA_THRESHOLD) {
      replacedPixelCount += 1;
    }
  }
  return {
    buffer: await sharp(clipped, { raw: { width, height, channels: 4 } }).png().toBuffer(),
    replacedPixelCount,
  };
}

async function clipHandBehindSleeve(hand, sleeve, width, height) {
  const [handRaw, sleeveRaw] = await Promise.all([
    sharp(hand).ensureAlpha().raw().toBuffer(),
    sharp(sleeve).ensureAlpha().raw().toBuffer(),
  ]);
  const clipped = Buffer.from(handRaw);
  for (let pixel = 0; pixel < width * height; pixel += 1) {
    const offset = pixel * 4;
    clipped[offset + 3] = Math.round(
      clipped[offset + 3] * (255 - sleeveRaw[offset + 3]) / 255,
    );
  }
  return sharp(clipped, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

async function createRoundEyeEnvelope(image) {
  const { data, info } = await sharp(image)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let minX = info.width;
  let minY = info.height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < info.height; y += 1) {
    for (let x = 0; x < info.width; x += 1) {
      if (data[(y * info.width + x) * 4 + 3] <= OUTLINE_ALPHA_THRESHOLD) continue;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }
  if (maxX < minX || maxY < minY) throw new Error("eye drawing has no visible envelope seed");
  const diameter = maxX - minX + 1;
  const centerX = (minX + maxX) / 2;
  const centerY = maxY - (diameter - 1) / 2;
  const radius = diameter / 2;
  const output = Buffer.alloc(info.width * info.height * 4);
  let envelopePixelCount = 0;
  for (let y = 0; y < info.height; y += 1) {
    for (let x = 0; x < info.width; x += 1) {
      const normalizedX = (x + 0.5 - centerX) / radius;
      const normalizedY = (y + 0.5 - centerY) / radius;
      if (normalizedX ** 2 + normalizedY ** 2 > 1) continue;
      const offset = (y * info.width + x) * 4;
      output[offset] = 255;
      output[offset + 1] = 255;
      output[offset + 2] = 255;
      output[offset + 3] = 255;
      envelopePixelCount += 1;
    }
  }
  return {
    buffer: await sharp(output, {
      raw: { width: info.width, height: info.height, channels: 4 },
    }).png().toBuffer(),
    envelopePixelCount,
  };
}

async function clipPupilInsideEyeSclera(pupil, eye, width, height, performanceRig = false) {
  const [pupilRaw, eyeRaw] = await Promise.all([
    sharp(pupil).ensureAlpha().raw().toBuffer(),
    sharp(eye).ensureAlpha().raw().toBuffer(),
  ]);
  const clipped = Buffer.from(pupilRaw);
  for (let pixel = 0; pixel < width * height; pixel += 1) {
    const offset = pixel * 4;
    if (clipped[offset + 3] === 0) continue;
    const eyeAlpha = eyeRaw[offset + 3];
    if (eyeAlpha <= OUTLINE_ALPHA_THRESHOLD) {
      clipped[offset + 3] = 0;
      continue;
    }
    const minChannel = Math.min(eyeRaw[offset], eyeRaw[offset + 1], eyeRaw[offset + 2]);
    if (performanceRig) {
      // Keep the pupil solid across the grey edge of the eye white, but never over the lid or skin (coloured pixels).
      const spread = Math.max(eyeRaw[offset], eyeRaw[offset + 1], eyeRaw[offset + 2]) - minChannel;
      const factor = spread < 12 ? Math.min(1, minChannel / 18) * (eyeAlpha / 255) : 0;
      clipped[offset + 3] = Math.round(clipped[offset + 3] * factor);
      continue;
    }
    if (minChannel <= 180) {
      clipped[offset + 3] = 0;
      continue;
    }
    const scleraFactor = Math.min(1, (minChannel - 180) / 60) * (eyeAlpha / 255);
    clipped[offset + 3] = Math.round(clipped[offset + 3] * scleraFactor);
  }
  return sharp(clipped, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

async function clipArtworkBehindMasks(artwork, masks, width, height) {
  const [artworkRaw, ...maskRaws] = await Promise.all([
    sharp(artwork).ensureAlpha().raw().toBuffer(),
    ...masks.map((mask) => sharp(mask).ensureAlpha().raw().toBuffer()),
  ]);
  const clipped = Buffer.from(artworkRaw);
  let clearedPixelCount = 0;
  for (let pixel = 0; pixel < width * height; pixel += 1) {
    const offset = pixel * 4;
    const maskAlpha = Math.max(...maskRaws.map((mask) => mask[offset + 3]));
    if (maskAlpha <= OUTLINE_ALPHA_THRESHOLD || clipped[offset + 3] === 0) continue;
    clipped[offset + 3] = Math.round(clipped[offset + 3] * (255 - maskAlpha) / 255);
    clearedPixelCount += 1;
  }
  return {
    buffer: await sharp(clipped, { raw: { width, height, channels: 4 } }).png().toBuffer(),
    clearedPixelCount,
  };
}

function sleeveOutlineRadius(manifest, outputHeight, stageView) {
  const sourceHeight = manifest?.stage?.resolution?.size?.[1] || 1080;
  const pixelsPerModelUnit = manifest?.stage?.pixelPerModelUnitForVectorLayers || 0.288;
  return SLEEVE_OUTLINE_ASSET_PX * pixelsPerModelUnit * (outputHeight / sourceHeight) * (stageView?.scale ?? 1);
}

function edt1d(f, n, out, v, z) {
  let k = 0;
  v[0] = 0;
  z[0] = -Infinity;
  z[1] = Infinity;
  for (let q = 1; q < n; q += 1) {
    let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (k > 0 && s <= z[k]) {
      k -= 1;
      s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k += 1;
    v[k] = q;
    z[k] = s;
    z[k + 1] = Infinity;
  }
  k = 0;
  for (let q = 0; q < n; q += 1) {
    while (z[k + 1] < q) k += 1;
    const dx = q - v[k];
    out[q] = dx * dx + f[v[k]];
  }
}

async function createFinishedSleeve(fillParts, overlay, width, height, outlineRadius = 3) {
  const parts = await Promise.all(fillParts.map((part) => (
    sharp(part).ensureAlpha().raw().toBuffer()
  )));
  const pixels = width * height;
  const unionAlpha = new Uint8Array(pixels);
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (const part of parts) {
    for (let y = 0; y < height; y += 1) {
      const rowStart = y * width;
      for (let x = 0; x < width; x += 1) {
        const pixel = rowStart + x;
        const alpha = Math.max(unionAlpha[pixel], part[pixel * 4 + 3]);
        unionAlpha[pixel] = alpha;
        if (alpha > OUTLINE_ALPHA_THRESHOLD) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
  }
  const output = Buffer.alloc(pixels * 4);
  if (maxX >= minX && maxY >= minY) {
    const effectiveRadius = Number.isFinite(outlineRadius) ? Math.max(0, outlineRadius) : 0;
    const pad = Math.ceil(effectiveRadius) + 2;
    const bx0 = Math.max(0, minX - pad);
    const bx1 = Math.min(width - 1, maxX + pad);
    const by0 = Math.max(0, minY - pad);
    const by1 = Math.min(height - 1, maxY + pad);
    const bw = bx1 - bx0 + 1;
    const bh = by1 - by0 + 1;
    const inf = (bw + bh) * (bw + bh) + 1;
    const distSq = new Float64Array(bw * bh);
    const maxDim = Math.max(bw, bh);
    const lineIn = new Float64Array(maxDim);
    const lineOut = new Float64Array(maxDim);
    const v = new Int32Array(maxDim);
    const z = new Float64Array(maxDim + 1);

    for (let lx = 0; lx < bw; lx += 1) {
      const x = bx0 + lx;
      for (let ly = 0; ly < bh; ly += 1) {
        lineIn[ly] = unionAlpha[(by0 + ly) * width + x] > OUTLINE_ALPHA_THRESHOLD ? inf : 0;
      }
      edt1d(lineIn, bh, lineOut, v, z);
      for (let ly = 0; ly < bh; ly += 1) {
        distSq[ly * bw + lx] = lineOut[ly];
      }
    }
    for (let ly = 0; ly < bh; ly += 1) {
      const rowOffset = ly * bw;
      for (let lx = 0; lx < bw; lx += 1) {
        lineIn[lx] = distSq[rowOffset + lx];
      }
      edt1d(lineIn, bw, lineOut, v, z);
      for (let lx = 0; lx < bw; lx += 1) {
        distSq[rowOffset + lx] = lineOut[lx];
      }
    }

    for (let y = minY; y <= maxY; y += 1) {
      const rowOffset = (y - by0) * bw;
      for (let x = minX; x <= maxX; x += 1) {
        const pixel = y * width + x;
        const alpha = unionAlpha[pixel];
        if (alpha <= OUTLINE_ALPHA_THRESHOLD) continue;
        const inkWeight = effectiveRadius <= 0
          ? 0
          : Math.max(0, Math.min(1, effectiveRadius + 0.5 - Math.sqrt(distSq[rowOffset + (x - bx0)])));
        const fillWeight = 1 - inkWeight;
        const offset = pixel * 4;
        output[offset] = Math.round(SHAZ_HOODIE_COLOR.r * fillWeight);
        output[offset + 1] = Math.round(SHAZ_HOODIE_COLOR.g * fillWeight);
        output[offset + 2] = Math.round(SHAZ_HOODIE_COLOR.b * fillWeight);
        output[offset + 3] = alpha;
      }
    }
  }
  const finished = sharp(output, { raw: { width, height, channels: 4 } });
  return overlay
    ? finished.composite([{ input: overlay }]).png().toBuffer()
    : finished.png().toBuffer();
}

async function significantAlphaComponentCount(image, analysisWidth = 640) {
  const { data, info } = await sharp(image)
    .resize({ width: analysisWidth })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const mask = new Uint8Array(info.width * info.height);
  for (let pixel = 0; pixel < mask.length; pixel += 1) {
    if (data[pixel * info.channels + 3] > OUTLINE_ALPHA_THRESHOLD) mask[pixel] = 1;
  }
  const visited = new Uint8Array(mask.length);
  const queue = new Int32Array(mask.length);
  let components = 0;
  for (let start = 0; start < mask.length; start += 1) {
    if (!mask[start] || visited[start]) continue;
    let head = 0;
    let tail = 0;
    let size = 0;
    visited[start] = 1;
    queue[tail++] = start;
    while (head < tail) {
      const pixel = queue[head++];
      size += 1;
      const x = pixel % info.width;
      const y = Math.floor(pixel / info.width);
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          if (dx === 0 && dy === 0) continue;
          const nextX = x + dx;
          const nextY = y + dy;
          if (nextX < 0 || nextX >= info.width || nextY < 0 || nextY >= info.height) continue;
          const next = nextY * info.width + nextX;
          if (!mask[next] || visited[next]) continue;
          visited[next] = 1;
          queue[tail++] = next;
        }
      }
    }
    if (size >= 12) components += 1;
  }
  return components;
}

async function readPropAsset(propRoot, prop, cache) {
  if (!propRoot) throw new Error(`pose ${prop.id} requires --prop-assets`);
  const source = path.join(propRoot, prop.asset);
  if (!cache.has(source)) {
    cache.set(source, fs.readFile(source).then(async (buffer) => {
      const checksum = crypto.createHash("sha256").update(buffer).digest("hex");
      if (checksum !== prop.sha256) throw new Error(`prop checksum mismatch for ${prop.asset}`);
      const normalized = await sharp(buffer).png().toBuffer();
      const metadata = await sharp(normalized).metadata();
      if (!metadata.width || !metadata.height) throw new Error(`prop has no dimensions: ${prop.asset}`);
      return { buffer: normalized, width: metadata.width, height: metadata.height };
    }));
  }
  return cache.get(source);
}

function propStageMatrix(
  prop,
  outputWidth,
  outputHeight,
  imageWidth,
  imageHeight,
  stageView = { scale: 1, offset: [0, 0] },
) {
  const pixelWidth = prop.width * outputWidth * stageView.scale;
  const scale = pixelWidth / imageWidth;
  const [scaleX, scaleY] = prop.scale ?? [1, 1];
  const centerX = outputWidth / 2
    + (prop.position[0] - 0.5) * outputWidth * stageView.scale
    + stageView.offset[0] * outputWidth;
  const centerY = outputHeight / 2
    + (prop.position[1] - 0.5) * outputHeight * stageView.scale
    + stageView.offset[1] * outputHeight;
  return [
    translation(centerX, centerY),
    rotationMatrix(prop.rotation),
    scaleMatrix(scale * scaleX, scale * scaleY),
    translation(-imageWidth / 2, -imageHeight / 2),
  ].reduce(multiply, identity());
}

async function renderRigFrame({
  manifest,
  frame,
  assetRoot,
  propRoot = null,
  poseRuntime = null,
  outputWidth = 1280,
  outputHeight = 720,
  stageView: requestedStageView = undefined,
  background = { r: 255, g: 255, b: 255, alpha: 1 },
  assetCache = new Map(),
  propCache = new Map(),
  includeLayerBuffers = false,
  mouthDrawing = null,
  performanceRig = false,
}) {
  if (manifest.schemaVersion !== "harmony-xstage-runtime-v1") {
    throw new Error(`unsupported manifest schema ${manifest.schemaVersion}`);
  }
  const stageView = normalizeStageView(requestedStageView);
  if (mouthDrawing !== null
    && (!Number.isInteger(Number(mouthDrawing))
      || Number(mouthDrawing) < 1
      || Number(mouthDrawing) > 10)) {
    throw new Error("mouthDrawing must be null or a registered drawing number from 1 to 10");
  }
  const scene = manifest.scenes[0];
  if (!scene) throw new Error("manifest contains no scene");
  const registration = await loadAssetRegistration(assetRoot, manifest.source.sha256);
  const nodes = new Map(scene.nodes.map((node) => [node.path, node]));
  const columns = indexColumns(scene);
  const matrices = worldMatrices(scene, frame, {
    fieldGrid: fieldGridForManifest(manifest),
    ...(poseRuntime ? { sampleNodeAtFrame: poseRuntime.sampleNodeAtFrame } : {}),
  });
  const layers = [];
  const props = [];

  for (const prop of poseRuntime?.propsAtFrame(frame) ?? []) {
    if (prop.opacity <= 0) continue;
    const asset = await readPropAsset(propRoot, prop, propCache);
    const matrix = propStageMatrix(
      prop,
      outputWidth,
      outputHeight,
      asset.width,
      asset.height,
      stageView,
    );
    const transformed = await sharp(svgTransform(
      asset.buffer,
      outputWidth,
      outputHeight,
      matrix,
      asset.width,
      asset.height,
      prop.opacity / 100,
    )).png().toBuffer();
    props.push({ input: transformed, ...prop });
  }

  for (const { nodePath, variant } of READ_PAINT_PLAN) {
    const node = nodes.get(nodePath);
    if (!node) throw new Error(`missing expected rig READ ${nodePath}`);
    const sampled = poseRuntime
      ? poseRuntime.sampleNodeAtFrame(node, columns, frame)
      : sampleNode(node, columns, frame);
    if ((sampled.attrs?.opacity ?? 100) <= 0) continue;
    let drawing = poseRuntime
      ? poseRuntime.resolveDrawing(node, frame)
      : resolveReadDrawing(manifest, scene, node, frame);
    if (mouthDrawing !== null && nodePath.endsWith("/Mouth")) {
      if (!drawing) throw new Error("mouth override requires a visible registered Mouth drawing");
      const drawingNumber = String(mouthDrawing);
      drawing = {
        ...drawing,
        drawing: drawingNumber,
        file: `${drawing.element}/${drawing.element}-${drawingNumber}.tvg`,
      };
    }
    if (!drawing) continue;
    const filename = assetFilename(drawing, variant);
    const asset = await readTightAsset(
      assetRoot,
      filename,
      registration,
      assetCache,
    );
    if (!asset && variant !== "main") continue;
    if (!asset) throw new Error(`compiled asset is missing ${filename}`);
    let renderBuffer = asset.buffer;
    const isBackBang = nodePath.endsWith("/Bangs_back") && variant === "main";
    const hidesUpperBackBangPatch = isBackBang
      && ["1", "3"].includes(String(drawing.drawing));
    let backBangComposite = null;
    if (hidesUpperBackBangPatch) {
      const derivedKey = `derived:${path.join(assetRoot, filename)}:hidden-upper-fill`;
      if (!assetCache.has(derivedKey)) {
        assetCache.set(derivedKey, hideUpperBackBangPatch(asset.buffer));
      }
      backBangComposite = await assetCache.get(derivedKey);
      renderBuffer = backBangComposite.buffer;
    }
    const isHeadBase = nodePath.endsWith("/Head_Base") && variant === "main";
    const restoresForeheadShade = isHeadBase && ["1", "3"].includes(String(drawing.drawing));
    if (nodePath.endsWith("/Collar") && variant === "main") {
      const derivedKey = `derived:${path.join(assetRoot, filename)}:collar-fill`;
      if (!assetCache.has(derivedKey)) {
        assetCache.set(derivedKey, fillEnclosedOutline(
          asset.buffer,
          asset.canvas.width,
          asset.canvas.height,
          SHAZ_COLLAR_COLOR,
        ));
      }
      renderBuffer = await assetCache.get(derivedKey);
    }
    if ((nodePath.endsWith("/Left_Hand") || nodePath.endsWith("/Right_Hand"))
      && variant === "main") {
      const derivedKey = `derived:${path.join(assetRoot, filename)}:skin-fill`;
      if (!assetCache.has(derivedKey)) {
        assetCache.set(derivedKey, fillEnclosedOutline(
          asset.buffer,
          asset.canvas.width,
          asset.canvas.height,
          SHAZ_SKIN_COLOR,
        ));
      }
      renderBuffer = await assetCache.get(derivedKey);
    }
    const isConstructionFill = (nodePath.endsWith("/Left_Arm")
      || nodePath.endsWith("/Right_Arm")) && variant === "main";
    if (isConstructionFill) {
      const derivedKey = `derived:${path.join(assetRoot, filename)}:outline-free-construction-fill`;
      if (!assetCache.has(derivedKey)) {
        assetCache.set(derivedKey, fillEnclosedOutline(
          asset.buffer,
          asset.canvas.width,
          asset.canvas.height,
          SHAZ_HOODIE_COLOR,
          false,
        ));
      }
      renderBuffer = await assetCache.get(derivedKey);
    }
    const isEye = (nodePath.endsWith("/Left_Eye") || nodePath.endsWith("/Right_Eye"))
      && variant === "main";
    if (isEye) {
      const derivedKey = `derived:${path.join(assetRoot, filename)}:eyelid-fill`;
      if (!assetCache.has(derivedKey)) {
        assetCache.set(derivedKey, fillEnclosedOutline(
          asset.buffer,
          asset.canvas.width,
          asset.canvas.height,
          SHAZ_EYELID_COLOR,
          true,
          { barrierDilation: 0, bleedIntoStroke: 2, skipIfNoInterior: true },
        ));
      }
      renderBuffer = await assetCache.get(derivedKey);
    }
    let renderAsset = {
      buffer: renderBuffer,
      canvas: asset.canvas,
      modelOrigin: asset.modelOrigin,
      modelUnitsPerPixel: 1,
    };
    let deformation = null;
    if (variant === "main") {
      const deformationSourceFrame = poseRuntime?.deformationSourceFrameAtFrame(frame) ?? frame;
      const derivedKey = `deformed:${path.join(assetRoot, filename)}:${deformationSourceFrame}`;
      if (!assetCache.has(derivedKey)) {
        assetCache.set(derivedKey, deformRegisteredAsset({
          buffer: renderBuffer,
          asset,
          nodePath,
          nodes,
          columns,
          frame,
          grid: fieldGridForManifest(manifest),
          sampleNodeAtFrame: poseRuntime?.sampleNodeAtFrame,
          performanceRig,
        }));
      }
      deformation = await assetCache.get(derivedKey);
      if (deformation) renderAsset = deformation;
    }
    const matrix = tightStageMatrix(
      matrices.get(nodePath) ?? identity(),
      manifest,
      outputWidth,
      outputHeight,
      renderAsset.modelOrigin,
      renderAsset.modelUnitsPerPixel,
      stageView,
    );
    let transformed = await sharp(svgTransform(
      renderAsset.buffer,
      outputWidth,
      outputHeight,
      matrix,
      renderAsset.canvas.width,
      renderAsset.canvas.height,
    )).png().toBuffer();
    let eyeClearanceMask = null;
    let eyeEnvelopePixelCount;
    if (isEye) {
      const envelopeKey = `derived:${path.join(assetRoot, filename)}:round-eye-envelope:${
        deformation ? frame : "static"
      }`;
      if (!assetCache.has(envelopeKey)) {
        assetCache.set(envelopeKey, createRoundEyeEnvelope(renderAsset.buffer));
      }
      const envelope = await assetCache.get(envelopeKey);
      eyeEnvelopePixelCount = envelope.envelopePixelCount;
      eyeClearanceMask = await sharp(svgTransform(
        envelope.buffer,
        outputWidth,
        outputHeight,
        matrix,
        renderAsset.canvas.width,
        renderAsset.canvas.height,
      )).png().toBuffer();
    }
    let foreheadShadePixelCount;
    if (restoresForeheadShade) {
      const shadeFilename = "head-base-02.png";
      const shadeAsset = await readTightAsset(
        assetRoot,
        shadeFilename,
        registration,
        assetCache,
      );
      if (!shadeAsset) throw new Error(`compiled asset is missing ${shadeFilename}`);
      const shadeKey = `derived:${path.join(assetRoot, shadeFilename)}:forehead-shade-expanded`;
      if (!assetCache.has(shadeKey)) {
        assetCache.set(shadeKey, (async () => {
          const extracted = await extractHeadBaseForeheadShade(shadeAsset.buffer);
          return {
            ...extracted,
            buffer: await expandFlatShade(
              extracted.buffer,
              extracted.shadeColor,
              FOREHEAD_SHADE_EXPANSION_ASSET_PX,
            ),
          };
        })());
      }
      const shade = await assetCache.get(shadeKey);
      foreheadShadePixelCount = shade.shadePixelCount;
      const shadeMatrix = tightStageMatrix(
        matrices.get(nodePath) ?? identity(),
        manifest,
        outputWidth,
        outputHeight,
        shadeAsset.modelOrigin,
        1,
        stageView,
      );
      const expandedShade = await sharp(svgTransform(
        shade.buffer,
        outputWidth,
        outputHeight,
        shadeMatrix,
        shadeAsset.canvas.width,
        shadeAsset.canvas.height,
      )).png().toBuffer();
      const rearHair = layers.find((layer) => (
        layer.nodePath.endsWith("/Hair") && layer.variant === "main"
      ));
      if (!rearHair) throw new Error("head-base shade requires the preceding rear hair layer");
      const containedShade = await clipToRearHairShadow(
        expandedShade,
        rearHair.input,
        outputWidth,
        outputHeight,
      );
      rearHair.input = await sharp(rearHair.input)
        .composite([{ input: containedShade.buffer }])
        .png()
        .toBuffer();
      rearHair.compositeRole = "rear-hair-with-artist-forehead-shade";
      rearHair.foreheadShadePixelCount = foreheadShadePixelCount;
      rearHair.replacedForeheadShadowPixelCount = containedShade.replacedPixelCount;
    }
    layers.push({
      input: transformed,
      nodePath,
      drawing,
      variant,
      filename,
      compositeRole: isConstructionFill
        ? "hidden-construction-fill"
        : (hidesUpperBackBangPatch
          ? "finished-back-bang-with-upper-patch-hidden"
          : "finished-artwork"),
      ...(backBangComposite ? {
        sourceFillComponentCount: backBangComposite.sourceFillComponentCount,
        hiddenFillComponentCount: backBangComposite.hiddenFillComponentCount,
      } : {}),
      ...(deformation ? {
        deformation: {
          sourceFrame: poseRuntime?.deformationSourceFrameAtFrame(frame) ?? frame,
          maximumDisplacement: deformation.maximumDisplacement,
        },
      } : {}),
      ...(eyeClearanceMask ? { eyeClearanceMask, eyeEnvelopePixelCount } : {}),
    });
  }

  for (const side of ["Left", "Right"]) {
    const constructionFill = layers.find((layer) => (
      layer.nodePath.endsWith(`/${side}_Arm`)
      && layer.compositeRole === "hidden-construction-fill"
    ));
    const sleeve = layers.find((layer) => layer.nodePath.endsWith(`/${side}_Forearm`) && layer.variant === "main");
    const sleeveColor = layers.find((layer) => layer.nodePath.endsWith(`/${side}_Forearm`) && layer.variant === "color");
    const sleeveOverlay = layers.find((layer) => layer.nodePath.endsWith(`/${side}_Forearm`) && layer.variant === "overlay");
    const hand = layers.find((layer) => layer.nodePath.endsWith(`/${side}_Hand`) && layer.variant === "main");
    const overlayHand = layers.find((layer) => (
      layer.nodePath.endsWith("/OL_Hand") && layer.variant === "main"
    ));
    if (constructionFill && sleeve) {
      sleeve.input = await createFinishedSleeve(
        [constructionFill.input, sleeve.input, ...(sleeveColor ? [sleeveColor.input] : [])],
        sleeveOverlay?.input ?? null,
        outputWidth,
        outputHeight,
        sleeveOutlineRadius(manifest, outputHeight, stageView),
      );
      sleeve.compositeRole = "finished-sleeve-union";
      sleeve.sourceLayers = [
        constructionFill.nodePath,
        sleeve.nodePath,
        ...(sleeveColor ? [`${sleeveColor.nodePath}:color`] : []),
        ...(sleeveOverlay ? [`${sleeveOverlay.nodePath}:overlay`] : []),
      ];
      constructionFill.consumed = true;
      if (sleeveColor) sleeveColor.consumed = true;
      if (sleeveOverlay) sleeveOverlay.consumed = true;
    }
    if (hand && sleeve) {
      const handPegPath = hand.nodePath.replace(/\/[^/]+$/, `/${side}_Hand-P`);
      const handPegNode = nodes.get(handPegPath)
        ?? [...nodes.values()].find((candidate) => candidate.name === `${side}_Hand-P`);
      const handPegSample = handPegNode
        ? (poseRuntime ? poseRuntime.sampleNodeAtFrame(handPegNode, columns, frame) : sampleNode(handPegNode, columns, frame))
        : null;
      const handZ = Number(handPegSample?.attrs?.position?.attr3dpath?.[2] ?? handPegSample?.attrs?.position?.z ?? 0);
      // Artist front-cuff hands sit at z >= +0.0594 (Ep05 c1, present, point-at-screen, shrug).
      // Mid-transition anticipation frames can drift past 0 (e.g. +0.0209 on excited-celebration f2),
      // so require z > 0.04 to keep tucked hip hands matted behind the sleeve.
      const isFrontCuffHand = String(hand.drawing.drawing) === "2" || handZ > 0.04;
      if (!isFrontCuffHand) {
        hand.input = await clipHandBehindSleeve(
          hand.input,
          sleeve.input,
          outputWidth,
          outputHeight,
        );
        hand.compositeRole = `hand-matted-to-${side.toLowerCase()}-sleeve`;
      } else {
        hand.compositeRole = "authored-open-hand-cuff";
      }
      hand.cuffOwner = side;
    }
    // OL_Hand ("Overlay Hand") wires into Shaz_Head in front of Body_Group/Left_Forearm
    // with no cutter in Harmony. Never matte it behind the sleeve or curled fingers vanish.
    if (overlayHand && side === "Left") {
      overlayHand.compositeRole = "overlay-hand-front";
      overlayHand.cuffOwner = side;
    }
    const eye = layers.find((layer) => layer.nodePath.endsWith(`/${side}_Eye`) && layer.variant === "main");
    const pupil = layers.find((layer) => layer.nodePath.endsWith(`/${side}_Pupil`) && layer.variant === "main");
    if (eye && pupil) {
      pupil.input = await clipPupilInsideEyeSclera(
        pupil.input,
        eye.input,
        outputWidth,
        outputHeight,
        performanceRig,
      );
      pupil.compositeRole = `pupil-clipped-to-${side.toLowerCase()}-sclera`;
    }
  }

  const frontBang = layers.find((layer) => (
    layer.nodePath.endsWith("/Bangs_front") && layer.variant === "main"
  ));
  const eyeLayers = layers.filter((layer) => (
    (layer.nodePath.endsWith("/Left_Eye") || layer.nodePath.endsWith("/Right_Eye"))
    && layer.variant === "main"
  ));
  if (frontBang && eyeLayers.length > 0) {
    const cleared = await clipArtworkBehindMasks(
      frontBang.input,
      eyeLayers.map(({ eyeClearanceMask, input }) => eyeClearanceMask ?? input),
      outputWidth,
      outputHeight,
    );
    frontBang.input = cleared.buffer;
    frontBang.eyeEnvelopeClearancePixelCount = cleared.clearedPixelCount;
  }

  let activeLayers = layers.filter(({ consumed }) => !consumed);
  if (poseRuntime?.recipe.quality?.armPaintOrder === "both-front-left-under-right") {
    const isLeftArmLayer = (layer) => (
      layer.nodePath.endsWith("/Left_Forearm") || layer.nodePath.endsWith("/Left_Hand")
    );
    const isRightArmLayer = (layer) => (
      layer.nodePath.endsWith("/Right_Forearm") || layer.nodePath.endsWith("/Right_Hand")
    );
    const leftArmLayers = activeLayers.filter(isLeftArmLayer);
    const rightArmLayers = activeLayers.filter(isRightArmLayer);
    const withoutArms = activeLayers.filter((layer) => !isLeftArmLayer(layer) && !isRightArmLayer(layer));
    const firstHeadIndex = withoutArms.findIndex((layer) => layer.nodePath.includes("/Head_Group/"));
    const insertionIndex = firstHeadIndex < 0 ? withoutArms.length : firstHeadIndex;
    activeLayers = [
      ...withoutArms.slice(0, insertionIndex),
      ...leftArmLayers,
      ...rightArmLayers,
      ...withoutArms.slice(insertionIndex),
    ];
  }
  const baseCharacter = await sharp({
    create: {
      width: outputWidth,
      height: outputHeight,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  }).composite(activeLayers.map(({ input }) => ({ input }))).png().toBuffer();
  const baseComponentCount = await significantAlphaComponentCount(baseCharacter);
  const firstHeadLayer = activeLayers.findIndex((layer) => (
    layer.nodePath.includes("/Head_Group/")
  ));
  const bodyLayerEnd = firstHeadLayer < 0 ? activeLayers.length : firstHeadLayer;

  const output = await sharp({
    create: { width: outputWidth, height: outputHeight, channels: 4, background },
  }).composite([
    ...props.filter(({ layer }) => layer === "behind").map(({ input }) => ({ input })),
    ...activeLayers.slice(0, bodyLayerEnd).map(({ input }) => ({ input })),
    ...props.filter(({ layer }) => layer === "body-front").map(({ input }) => ({ input })),
    ...activeLayers.slice(bodyLayerEnd).map(({ input }) => ({ input })),
    ...props.filter(({ layer }) => layer === "front").map(({ input }) => ({ input })),
  ]).png().toBuffer();

  return {
    buffer: output,
    ...(includeLayerBuffers ? { analysisLayers: activeLayers } : {}),
    ...(includeLayerBuffers ? {
      analysisConstructionLayers: layers.filter((layer) => (
        layer.compositeRole === "hidden-construction-fill"
      )),
    } : {}),
    ...(includeLayerBuffers ? { analysisProps: props } : {}),
    receipt: {
      schemaVersion: "shaz-rig-v2-frame-receipt-v1",
      sourceXstageSha256: manifest.source.sha256,
      assetReceiptSchema: registration.receipt.schemaVersion,
      frame,
      renderer: "tight-tvg-layers-plus-absolute-rig-world-matrices",
      mode: poseRuntime ? "pose-recipe" : "xstage-calibration",
      ...(poseRuntime ? {
        poseRecipeId: poseRuntime.recipe.id,
        poseRecipeSha256: poseRuntime.recipeSha256,
      } : {}),
      artistRenderedFramesUsed: false,
      ...(mouthDrawing !== null ? { mouthDrawingOverride: String(mouthDrawing) } : {}),
      stageView,
      baseComponentCount,
      props: props.map(({ input, ...prop }) => prop),
      layers: activeLayers.map(({
        nodePath,
        drawing,
        variant,
        filename,
        deformation,
        compositeRole,
        cuffOwner,
        sourceLayers,
        sourceFillComponentCount,
        hiddenFillComponentCount,
        foreheadShadePixelCount,
        replacedForeheadShadowPixelCount,
        eyeEnvelopePixelCount,
        eyeEnvelopeClearancePixelCount,
      }) => ({
        nodePath,
        element: drawing.element,
        drawing: drawing.drawing,
        variant,
        filename,
        compositeRole,
        ...(cuffOwner ? { cuffOwner } : {}),
        ...(sourceLayers ? { sourceLayers } : {}),
        ...(sourceFillComponentCount !== undefined ? { sourceFillComponentCount } : {}),
        ...(hiddenFillComponentCount !== undefined ? { hiddenFillComponentCount } : {}),
        ...(foreheadShadePixelCount !== undefined ? { foreheadShadePixelCount } : {}),
        ...(replacedForeheadShadowPixelCount !== undefined
          ? { replacedForeheadShadowPixelCount }
          : {}),
        ...(eyeEnvelopePixelCount !== undefined ? { eyeEnvelopePixelCount } : {}),
        ...(eyeEnvelopeClearancePixelCount !== undefined
          ? { eyeEnvelopeClearancePixelCount }
          : {}),
        ...(deformation ? { deformation } : {}),
      })),
    },
  };
}

async function loadManifest(manifestPath) {
  return JSON.parse(await fs.readFile(manifestPath, "utf8"));
}

export {
  ELEMENT_ASSET_IDS,
  READ_PAINT_ORDER,
  READ_PAINT_PLAN,
  assetFilename,
  clipHandBehindSleeve,
  clipArtworkBehindMasks,
  clipPupilInsideEyeSclera,
  createFinishedSleeve,
  createRoundEyeEnvelope,
  clipToRearHairShadow,
  expandFlatShade,
  fillEnclosedOutline,
  fieldGridForManifest,
  hideUpperBackBangPatch,
  extractHeadBaseForeheadShade,
  loadAssetRegistration,
  loadManifest,
  propStageMatrix,
  renderRigFrame,
  significantAlphaComponentCount,
  sleeveOutlineRadius,
  tightStageMatrix,
};
