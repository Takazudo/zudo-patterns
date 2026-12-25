import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  darken,
  getParam,
  getStaticParamKeys,
  lerpColor,
  lighten,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { centeredGridOrigin, granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const TAU = Math.PI * 2;
const MAX_TABLETS = 54;
const MAX_STAMPS_PER_TABLET = 24;
const MAX_WEAR_MARKS_PER_TABLET = 24;

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'tabletScale', label: 'Tablet Scale', min: 0.65, max: 1.45, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'stampDensity', label: 'Stamp Density', min: 0.35, max: 1, step: 0.05, defaultValue: 0.72 },
  { type: 'slider', key: 'wedgeLength', label: 'Wedge Length', min: 0.65, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'orientationVariety', label: 'Orientation Variety', min: 1, max: 5, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'wear', label: 'Surface Wear', min: 0, max: 1, step: 0.05, defaultValue: 0.35 },
  granularityParam({ min: 0.5, max: 3, step: 0.05 }),
];

export interface WedgePoint {
  x: number;
  y: number;
}

export interface WedgeImpressionGeometry {
  outline: WedgePoint[];
  head: [WedgePoint, WedgePoint, WedgePoint];
  tail: WedgePoint[];
  lip: [WedgePoint, WedgePoint];
  shadowOffset: WedgePoint;
  length: number;
  headWidth: number;
}

interface Tablet {
  row: number;
  column: number;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  chipDepths: [number, number, number, number];
  chipShifts: [number, number, number, number];
  colorIndex: number;
}

function rotatePoint(point: WedgePoint, angle: number, cx: number, cy: number): WedgePoint {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return {
    x: cx + point.x * cos - point.y * sin,
    y: cy + point.x * sin + point.y * cos,
  };
}

/**
 * Construct a recessed reed stamp as geometry rather than a font glyph. The
 * broad triangular head narrows into a tapering tail; `lip` is selected from
 * the two tail edges by the supplied light direction.
 */
export function buildWedgeImpression(
  cx: number,
  cy: number,
  length: number,
  angle: number,
  lightX: number,
  lightY: number,
): WedgeImpressionGeometry {
  const safeLength = Math.max(1, Math.abs(length));
  const headWidth = safeLength * 0.42;
  const front = { x: -safeLength * 0.5, y: 0 };
  const upper = { x: -safeLength * 0.2, y: -headWidth * 0.5 };
  const tailUpper = { x: safeLength * 0.43, y: -headWidth * 0.075 };
  const tip = { x: safeLength * 0.52, y: 0 };
  const tailLower = { x: safeLength * 0.43, y: headWidth * 0.075 };
  const lower = { x: -safeLength * 0.2, y: headWidth * 0.5 };
  const transform = (point: WedgePoint): WedgePoint => rotatePoint(point, angle, cx, cy);
  const outline = [front, upper, tailUpper, tip, tailLower, lower].map(transform);

  // Upper/lower outward normals in canvas space. Whichever points farther
  // toward the light becomes the raised clay lip around the recess.
  const upperNormal = { x: Math.sin(angle), y: -Math.cos(angle) };
  const lowerNormal = { x: -upperNormal.x, y: -upperNormal.y };
  const upperLit = upperNormal.x * lightX + upperNormal.y * lightY >= lowerNormal.x * lightX + lowerNormal.y * lightY;
  const lip: [WedgePoint, WedgePoint] = upperLit
    ? [transform(upper), transform(tailUpper)]
    : [transform(lower), transform(tailLower)];

  return {
    outline,
    head: [transform(front), transform(upper), transform(lower)],
    tail: [transform(upper), transform(tailUpper), transform(tip), transform(tailLower), transform(lower)],
    lip,
    shadowOffset: { x: -lightX * headWidth * 0.12, y: -lightY * headWidth * 0.12 },
    length: safeLength,
    headWidth,
  };
}

function hash32(seed: number, a: number, b: number, c = 0): number {
  let value = seed ^ Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca77) ^ Math.imul(c | 0, 0xc2b2ae3d);
  value = Math.imul(value ^ (value >>> 16), 0x7feb352d);
  value = Math.imul(value ^ (value >>> 15), 0x846ca68b);
  return (value ^ (value >>> 16)) >>> 0;
}

function hashUnit(seed: number, a: number, b: number, c = 0): number {
  return hash32(seed, a, b, c) / 0x1_0000_0000;
}

function traceTabletPath(ctx: CanvasRenderingContext2D, tablet: Tablet): void {
  const hw = tablet.width * 0.5;
  const hh = tablet.height * 0.5;
  const radius = Math.min(hw, hh) * 0.17;
  const [topChip, rightChip, bottomChip, leftChip] = tablet.chipDepths;
  const [topShift, rightShift, bottomShift, leftShift] = tablet.chipShifts;

  ctx.beginPath();
  ctx.moveTo(-hw + radius, -hh);
  ctx.lineTo(topShift - tablet.width * 0.055, -hh);
  ctx.lineTo(topShift, -hh + topChip);
  ctx.lineTo(topShift + tablet.width * 0.055, -hh);
  ctx.lineTo(hw - radius, -hh);
  ctx.quadraticCurveTo(hw, -hh, hw, -hh + radius);
  ctx.lineTo(hw, rightShift - tablet.height * 0.065);
  ctx.lineTo(hw - rightChip, rightShift);
  ctx.lineTo(hw, rightShift + tablet.height * 0.065);
  ctx.lineTo(hw, hh - radius);
  ctx.quadraticCurveTo(hw, hh, hw - radius, hh);
  ctx.lineTo(bottomShift + tablet.width * 0.055, hh);
  ctx.lineTo(bottomShift, hh - bottomChip);
  ctx.lineTo(bottomShift - tablet.width * 0.055, hh);
  ctx.lineTo(-hw + radius, hh);
  ctx.quadraticCurveTo(-hw, hh, -hw, hh - radius);
  ctx.lineTo(-hw, leftShift + tablet.height * 0.065);
  ctx.lineTo(-hw + leftChip, leftShift);
  ctx.lineTo(-hw, leftShift - tablet.height * 0.065);
  ctx.lineTo(-hw, -hh + radius);
  ctx.quadraticCurveTo(-hw, -hh, -hw + radius, -hh);
  ctx.closePath();
}

function tracePolygon(ctx: CanvasRenderingContext2D, points: WedgePoint[], offsetX = 0, offsetY = 0): void {
  if (points.length === 0) return;
  ctx.beginPath();
  ctx.moveTo(points[0].x + offsetX, points[0].y + offsetY);
  for (let index = 1; index < points.length; index++) {
    ctx.lineTo(points[index].x + offsetX, points[index].y + offsetY);
  }
  ctx.closePath();
}

/**
 * Worn clay slabs carrying orderly rows of geometric reed impressions. No text
 * or glyph data is used: every mark is a wedge-head, tapered-tail recess with a
 * light-facing lip and an opposite trough shadow.
 */
// scheme-mode: semantic — bg surrounds palette-derived clay slabs; wedge troughs, chips and lips derive from those surfaces
export const cuneiformWedgeImpressions: PatternGenerator = {
  name: 'cuneiform-wedge-impressions',
  displayName: 'Cuneiform Wedge Impressions',
  description: 'Overlapping worn clay tablets stamped with orderly groups of recessed reed wedges, each with a broad head, tapering tail and directional lip',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const tabletScale = getParam(options, paramDefs, 'tabletScale');
    const stampDensity = getParam(options, paramDefs, 'stampDensity');
    const wedgeLength = getParam(options, paramDefs, 'wedgeLength');
    const orientationVariety = Math.max(1, Math.min(5, Math.round(getParam(options, paramDefs, 'orientationVariety'))));
    const wear = getParam(options, paramDefs, 'wear');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Exactly one post-prelude draw seeds all tablet/stamp/wear hashes. Layout
    // branches and viewport clipping therefore never alter the PRNG stream.
    const layoutSeed = Math.floor(rand() * 0x1_0000_0000) >>> 0;
    let tabletWidth = Math.max(54, (210 * tabletScale) / Math.max(0.2, granularity));
    let tabletHeight = tabletWidth * 0.72;

    for (let guard = 0; guard < 8; guard++) {
      const estimate = (Math.ceil(width / (tabletWidth * 0.86)) + 5) * (Math.ceil(height / (tabletHeight * 0.82)) + 5);
      if (estimate <= MAX_TABLETS) break;
      const scale = Math.sqrt(estimate / MAX_TABLETS) * 1.04;
      tabletWidth *= scale;
      tabletHeight *= scale;
    }

    const pitchX = tabletWidth * 0.86;
    const pitchY = tabletHeight * 0.82;
    const { ox } = centeredGridOrigin(width, height, pitchX);
    const { oy } = centeredGridOrigin(width, height, pitchY);
    const cols = Math.ceil(width / pitchX) + 5;
    const rows = Math.ceil(height / pitchY) + 5;
    const tablets: Tablet[] = [];

    for (let row = -2; row < rows && tablets.length < MAX_TABLETS; row++) {
      for (let column = -2; column < cols && tablets.length < MAX_TABLETS; column++) {
        const stagger = (Math.abs(row) & 1) === 1 ? pitchX * 0.42 : 0;
        const jitterX = (hashUnit(layoutSeed, row, column, 1) * 2 - 1) * tabletWidth * 0.075;
        const jitterY = (hashUnit(layoutSeed, row, column, 2) * 2 - 1) * tabletHeight * 0.075;
        const x = column * pitchX + stagger + ox + jitterX;
        const y = row * pitchY + oy + jitterY;
        const sizeVary = 0.9 + hashUnit(layoutSeed, row, column, 3) * 0.18;
        const rotation = (hashUnit(layoutSeed, row, column, 4) * 2 - 1) * 0.075;
        const tw = tabletWidth * sizeVary;
        const th = tabletHeight * (0.95 + hashUnit(layoutSeed, row, column, 5) * 0.1);
        if (x + tw * 0.72 < 0 || x - tw * 0.72 > width || y + th * 0.72 < 0 || y - th * 0.72 > height) continue;

        const chipDepth = (index: number, edgeSize: number) => edgeSize * (0.018 + hashUnit(layoutSeed, row, column, 10 + index) * 0.045);
        tablets.push({
          row,
          column,
          x,
          y,
          width: tw,
          height: th,
          rotation,
          chipDepths: [chipDepth(0, th), chipDepth(1, tw), chipDepth(2, th), chipDepth(3, tw)],
          chipShifts: [
            (hashUnit(layoutSeed, row, column, 20) * 2 - 1) * tw * 0.17,
            (hashUnit(layoutSeed, row, column, 21) * 2 - 1) * th * 0.18,
            (hashUnit(layoutSeed, row, column, 22) * 2 - 1) * tw * 0.17,
            (hashUnit(layoutSeed, row, column, 23) * 2 - 1) * th * 0.18,
          ],
          colorIndex: hash32(layoutSeed, row, column, 30),
        });
      }
    }

    // Back-to-front overlap follows screen position, with a deterministic row
    // tie-break. The fixed light comes from upper-left; every chip, lip, trough
    // and slab shadow uses this same vector.
    tablets.sort((a, b) => a.y - b.y || a.row - b.row || a.column - b.column);
    const lightX = -0.68;
    const lightY = -0.73;

    for (const tablet of tablets) {
      const source = fgColors[tablet.colorIndex % Math.max(1, fgColors.length)] ?? bg;
      const secondary = fgColors[(tablet.colorIndex + 1) % Math.max(1, fgColors.length)] ?? source;
      const surface = lerpColor(bg, source, 0.84);
      const surfaceAccent = lerpColor(surface, secondary, 0.2);
      const outline = darken(surfaceAccent, 0.45);
      // A recess is consistently darker than its clay surface. The previous
      // background blend could turn impressions pale on a light scheme and
      // separate the triangular heads into confetti-like icons.
      const trough = darken(surfaceAccent, 0.52);
      const troughDeep = darken(surfaceAccent, 0.28);
      const edgeLight = lighten(surfaceAccent, 0.42);
      const wearColor = lerpColor(surfaceAccent, trough, 0.58);
      const shadowOffset = Math.max(1.2, tablet.width * 0.026);

      // Slab cast shadow, away from the same upper-left light used by stamps.
      ctx.save();
      ctx.translate(tablet.x - lightX * shadowOffset, tablet.y - lightY * shadowOffset);
      ctx.rotate(tablet.rotation);
      traceTabletPath(ctx, tablet);
      ctx.fillStyle = darken(lerpColor(bg, source, 0.32), 0.5);
      ctx.globalAlpha = 0.55;
      ctx.fill();
      ctx.restore();

      ctx.save();
      ctx.translate(tablet.x, tablet.y);
      ctx.rotate(tablet.rotation);
      traceTabletPath(ctx, tablet);
      ctx.fillStyle = surfaceAccent;
      ctx.fill();
      ctx.strokeStyle = outline;
      ctx.lineWidth = Math.max(0.8, tablet.width * 0.012);
      ctx.stroke();
      ctx.clip();

      // Wear is deliberately faint and bounded; it precedes the stamps so it
      // cannot compete with or erase their grouped wedge silhouette.
      const wearCount = Math.round(MAX_WEAR_MARKS_PER_TABLET * Math.max(0, Math.min(1, wear)));
      ctx.strokeStyle = wearColor;
      ctx.fillStyle = wearColor;
      ctx.globalAlpha = 0.1 + wear * 0.16;
      for (let index = 0; index < MAX_WEAR_MARKS_PER_TABLET; index++) {
        if (index >= wearCount) continue;
        const px = (hashUnit(layoutSeed, tablet.row, tablet.column, 100 + index * 4) * 2 - 1) * tablet.width * 0.43;
        const py = (hashUnit(layoutSeed, tablet.row, tablet.column, 101 + index * 4) * 2 - 1) * tablet.height * 0.4;
        const markLength = tablet.width * (0.008 + hashUnit(layoutSeed, tablet.row, tablet.column, 102 + index * 4) * 0.035);
        const markAngle = hashUnit(layoutSeed, tablet.row, tablet.column, 103 + index * 4) * TAU;
        if ((index & 2) === 0) {
          ctx.lineWidth = Math.max(0.35, tablet.width * 0.0035);
          ctx.beginPath();
          ctx.moveTo(px - Math.cos(markAngle) * markLength, py - Math.sin(markAngle) * markLength);
          ctx.lineTo(px + Math.cos(markAngle) * markLength, py + Math.sin(markAngle) * markLength);
          ctx.stroke();
        } else {
          ctx.beginPath();
          ctx.arc(px, py, Math.max(0.45, markLength * 0.15), 0, TAU);
          ctx.fill();
        }
      }
      ctx.globalAlpha = 1;

      // Convert the global light into tablet-local coordinates after rotation.
      const cos = Math.cos(tablet.rotation);
      const sin = Math.sin(tablet.rotation);
      const localLightX = lightX * cos + lightY * sin;
      const localLightY = -lightX * sin + lightY * cos;
      const activeRows = stampDensity > 0.62 ? 4 : 3;
      const slotsPerRow = Math.max(3, Math.min(6, Math.round(3 + stampDensity * 3)));
      const baseLength = Math.max(5, Math.min(tablet.width * 0.1, tablet.height * 0.18)) * wedgeLength;
      const rowPitch = tablet.height * 0.17;
      const colPitch = tablet.width * 0.115;
      const orientationSet = [0, -Math.PI / 2, Math.PI / 2, Math.PI / 4, -Math.PI / 4] as const;

      for (let index = 0; index < MAX_STAMPS_PER_TABLET; index++) {
        const stampRow = Math.floor(index / 6);
        const slot = index % 6;
        if (stampRow >= activeRows || slot >= slotsPerRow) continue;
        const groupGap = slot >= 3 ? colPitch * 0.46 : 0;
        const rowWidth = (slotsPerRow - 1) * colPitch + (slotsPerRow > 3 ? groupGap : 0);
        const sx = -rowWidth * 0.5 + slot * colPitch + (slot >= 3 ? groupGap : 0);
        const sy = (stampRow - (activeRows - 1) * 0.5) * rowPitch;
        // Each short three-stamp group shares an orientation. Variety happens
        // between groups/rows, retaining an orderly inscription rhythm rather
        // than scattering independently rotated triangles.
        const stampGroup = Math.floor(slot / 3);
        const pick = hash32(
          layoutSeed,
          tablet.row * 31 + tablet.column,
          stampRow * 3 + stampGroup,
          220,
        ) % orientationVariety;
        const angle = orientationSet[pick];
        const lengthVary = 0.88 + hashUnit(layoutSeed, tablet.row, tablet.column, 240 + index) * 0.2;
        const wedge = buildWedgeImpression(sx, sy, baseLength * lengthVary, angle, localLightX, localLightY);

        tracePolygon(ctx, wedge.outline, wedge.shadowOffset.x, wedge.shadowOffset.y);
        ctx.fillStyle = troughDeep;
        ctx.fill();
        tracePolygon(ctx, wedge.outline);
        ctx.fillStyle = trough;
        ctx.fill();
        tracePolygon(ctx, wedge.head);
        ctx.fillStyle = troughDeep;
        ctx.globalAlpha = 0.88;
        ctx.fill();
        ctx.globalAlpha = 1;
        const tailStartX = (wedge.head[1].x + wedge.head[2].x) * 0.5;
        const tailStartY = (wedge.head[1].y + wedge.head[2].y) * 0.5;
        const tip = wedge.outline[3];
        ctx.strokeStyle = troughDeep;
        ctx.lineWidth = Math.max(0.45, wedge.headWidth * 0.12);
        ctx.beginPath();
        ctx.moveTo(tailStartX, tailStartY);
        ctx.lineTo(tip.x, tip.y);
        ctx.stroke();
        ctx.strokeStyle = edgeLight;
        ctx.lineCap = 'round';
        ctx.lineWidth = Math.max(0.55, wedge.headWidth * 0.14);
        ctx.beginPath();
        ctx.moveTo(wedge.lip[0].x, wedge.lip[0].y);
        ctx.lineTo(wedge.lip[1].x, wedge.lip[1].y);
        ctx.stroke();
      }

      ctx.restore();

      // A final light-facing top/left rim keeps the slab itself consistent with
      // the impressions' relief without outlining every side as equally lit.
      ctx.save();
      ctx.translate(tablet.x, tablet.y);
      ctx.rotate(tablet.rotation);
      ctx.strokeStyle = edgeLight;
      ctx.lineCap = 'round';
      ctx.lineWidth = Math.max(0.55, tablet.width * 0.009);
      ctx.beginPath();
      ctx.moveTo(-tablet.width * 0.35, -tablet.height * 0.5 + tablet.height * 0.015);
      ctx.lineTo(tablet.width * 0.32, -tablet.height * 0.5 + tablet.height * 0.015);
      ctx.moveTo(-tablet.width * 0.5 + tablet.width * 0.015, -tablet.height * 0.3);
      ctx.lineTo(-tablet.width * 0.5 + tablet.width * 0.015, tablet.height * 0.28);
      ctx.stroke();
      ctx.restore();
    }
  },
};
