import { deflateSync, crc32 } from 'node:zlib';
import './round-settings.js';

export const canvasWidth = 900;
export const canvasHeight = 560;
export const { defaultLimitedStrokes, maxLimitedPoints, maxDrawingStrokes, maxDrawingPoints, brush } = globalThis.doodleRoundSettings;

function validPoint(point) {
  return Array.isArray(point) && point.length === 2 && point.every(Number.isInteger)
    && point[0] >= 0 && point[0] <= canvasWidth && point[1] >= 0 && point[1] <= canvasHeight;
}

function unpackStroke(stroke) {
  return Array.isArray(stroke) ? { points: stroke, color: 'ink', width: brush.widths.fine }
    : { points: stroke.points, color: stroke.color ?? 'ink', width: stroke.width ?? brush.widths.fine };
}

export function validDrawing(strokes, { maxStrokes = maxDrawingStrokes, maxPoints = maxDrawingPoints,
  lineOnly = false, allowBrush = true } = {}) {
  return Array.isArray(strokes) && strokes.length > 0 && strokes.length <= maxStrokes && strokes.every(stroke => {
    if (!stroke || typeof stroke !== 'object' || (!allowBrush && !Array.isArray(stroke))) return false;
    const { points, color, width } = unpackStroke(stroke);
    return Array.isArray(points) && points.length > 0 && points.length <= maxPoints
      && Object.hasOwn(brush.colors, color) && Object.values(brush.widths).includes(width)
      && points.every(validPoint) && (!lineOnly || points.some(([x, y]) => x !== points[0][0] || y !== points[0][1]));
  });
}

export function validLimitedDrawing(strokes, maxStrokes = defaultLimitedStrokes) {
  return validDrawing(strokes, { maxStrokes, maxPoints: maxLimitedPoints, lineOnly: true, allowBrush: false });
}

function pngChunk(type, data) {
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write(type, 4, 4, 'ascii');
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, 8 + data.length)), 8 + data.length);
  return chunk;
}

export function drawingPng(strokes, previousStrokes = []) {
  const width = canvasWidth / 2;
  const height = canvasHeight / 2;
  const rowSize = width + 1;
  const pixels = Buffer.alloc(height * rowSize);
  const pigments = ['ffffff'];
  const usedColors = new Set(strokes.map(stroke => stroke.color ?? 'ink'));
  usedColors.add('ink');
  const indexes = new Map();
  for (const [name, color] of Object.entries(brush.colors)) {
    if (!usedColors.has(name)) continue;
    indexes.set(name, pigments.length);
    pigments.push(color.slice(1));
  }
  const fadedIndex = previousStrokes.length ? pigments.push('aeb9cc') - 1 : 0;
  const bitDepth = pigments.length <= 4 ? 2 : 4;
  const palette = Buffer.from(pigments.join(''), 'hex');

  function dot(x, y, ink, radius) {
    const top = Math.max(0, Math.ceil(y - radius));
    const bottom = Math.min(height - 1, Math.floor(y + radius));
    const left = Math.max(0, Math.ceil(x - radius));
    const right = Math.min(width - 1, Math.floor(x + radius));
    const radiusSquared = radius * radius;
    for (let py = top; py <= bottom; py++) {
      const dySquared = (py - y) ** 2;
      const offset = py * rowSize + 1;
      for (let px = left; px <= right; px++) {
        if ((px - x) ** 2 + dySquared <= radiusSquared) pixels[offset + px] = ink;
      }
    }
  }

  function paintStrokes(layer, faded = false) {
    for (const stroke of layer) {
      const { points, color, width: lineWidth } = unpackStroke(stroke);
      const ink = faded ? fadedIndex : indexes.get(color) ?? indexes.get('ink');
      const radius = lineWidth / 4;
      const [firstX, firstY] = points[0];
      dot(firstX / 2, firstY / 2, ink, radius);
      for (let i = 1; i < points.length; i++) {
        const [fromX, fromY] = points[i - 1];
        const [x, y] = points[i];
        const steps = Math.ceil(Math.max(Math.abs(x - fromX), Math.abs(y - fromY)) / 2);
        for (let step = 1; step <= steps; step++) {
          dot((fromX + (x - fromX) * step / steps) / 2, (fromY + (y - fromY) * step / steps) / 2, ink, radius);
        }
      }
    }
  }
  paintStrokes(previousStrokes, true);
  paintStrokes(strokes);

  const packedRow = Math.ceil(width * bitDepth / 8) + 1;
  const packed = Buffer.alloc(height * packedRow);
  for (let y = 0; y < height; y++) {
    const src = y * rowSize + 1;
    const dest = y * packedRow + 1;
    if (bitDepth === 4) {
      for (let x = 0; x < width; x += 2) {
        packed[dest + (x >>> 1)] = (pixels[src + x] << 4) | (x + 1 < width ? pixels[src + x + 1] : 0);
      }
      continue;
    }
    let x = 0;
    for (; x + 3 < width; x += 4) {
      packed[dest + (x >>> 2)] = (pixels[src + x] << 6) | (pixels[src + x + 1] << 4)
        | (pixels[src + x + 2] << 2) | pixels[src + x + 3];
    }
    for (; x < width; x++) packed[dest + (x >>> 2)] |= pixels[src + x] << (6 - 2 * (x & 3));
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = bitDepth;
  header[9] = 3;
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'), pngChunk('IHDR', header), pngChunk('PLTE', palette),
    pngChunk('IDAT', deflateSync(packed)), pngChunk('IEND', Buffer.alloc(0)),
  ]).toString('base64');
}
