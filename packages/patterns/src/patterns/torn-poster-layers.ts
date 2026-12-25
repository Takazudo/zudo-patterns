import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  darken,
  getParam,
  getStaticParamKeys,
  lighten,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

interface Point {
  x: number;
  y: number;
}

interface PrintMark {
  kind: number;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  weight: number;
}

interface GrainMark {
  x: number;
  y: number;
  length: number;
  bend: number;
  rotation: number;
  alpha: number;
}

interface SheetSeed {
  offsetX: number;
  offsetY: number;
  rotation: number;
  skew: number;
  widthJitter: number;
  heightJitter: number;
  fillPick: number;
  printPick: number;
  shadowDirection: number;
  edgeJitter: number[];
  prints: PrintMark[];
  grain: GrainMark[];
}

interface FiberSeed {
  sample: number;
  side: number;
  length: number;
  tangent: number;
  direction: number;
  alpha: number;
}

interface TearSeed {
  centerX: number;
  centerY: number;
  halfLength: number;
  halfWidth: number;
  rotation: number;
  broadPhase: number;
  finePhase: number;
  lipSide: number;
  upperJitter: number[];
  lowerJitter: number[];
  fibers: FiberSeed[];
}

interface TearContour {
  center: Point;
  ring: Point[];
  upper: Point[];
  lower: Point[];
}

const MAX_SHEETS = 7;
const MAX_TEARS = 6;
const TEAR_SAMPLES = 24;
const MAX_PRINT_MARKS = 14;
const MAX_GRAIN_MARKS = 24;
const MAX_FIBERS = 18;

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'layers', label: 'Paper Layers', min: 3, max: MAX_SHEETS, step: 1, defaultValue: 5 },
  { type: 'slider', key: 'tearCount', label: 'Interior Tears', min: 1, max: MAX_TEARS, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'raggedness', label: 'Tear Raggedness', min: 0.08, max: 0.34, step: 0.01, defaultValue: 0.2 },
  { type: 'slider', key: 'curlDepth', label: 'Curl Depth', min: 0.012, max: 0.06, step: 0.002, defaultValue: 0.032 },
  { type: 'slider', key: 'overlap', label: 'Sheet Overlap', min: 0.55, max: 1.25, step: 0.05, defaultValue: 0.9 },
  { type: 'slider', key: 'paperGrain', label: 'Paper Grain', min: 4, max: MAX_GRAIN_MARKS, step: 1, defaultValue: 13 },
  granularityParam({ min: 0.6, max: 3 }),
];

export interface TornPosterSceneMetrics {
  sheetBaseSpan: number;
  offsetSpread: number;
  curlDepth: number;
  shadowDistance: number;
}

/** Resolve center-rooted sheet, offset, curl and shadow dimensions. */
export function getTornPosterSceneMetrics(
  width: number,
  height: number,
  overlap: number,
  curlDepthParam: number,
  granularity: number,
): TornPosterSceneMetrics {
  const safeGranularity = Math.max(Number.EPSILON, granularity);
  const minDim = Math.min(width, height);
  const maxDim = Math.max(width, height);
  return {
    sheetBaseSpan: (maxDim * (0.92 + overlap * 0.39)) / safeGranularity,
    offsetSpread: (
      minDim * Math.max(0.045, 0.25 - overlap * 0.11)
    ) / safeGranularity,
    curlDepth: Math.max(0.8, (minDim * curlDepthParam) / safeGranularity),
    shadowDistance: Math.max(1, (minDim * 0.008) / safeGranularity),
  };
}

function traceSheetOutline(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  edgeJitter: number[],
): void {
  const jx = width * 0.012;
  const jy = height * 0.012;
  const p: Point[] = [
    { x: -width / 2 + (edgeJitter[0] - 0.5) * jx, y: -height / 2 + (edgeJitter[1] - 0.5) * jy },
    { x: (edgeJitter[2] - 0.5) * jx, y: -height / 2 + (edgeJitter[3] - 0.5) * jy },
    { x: width / 2 + (edgeJitter[4] - 0.5) * jx, y: -height / 2 + (edgeJitter[5] - 0.5) * jy },
    { x: width / 2 + (edgeJitter[6] - 0.5) * jx, y: (edgeJitter[7] - 0.5) * jy },
    { x: width / 2 + (edgeJitter[8] - 0.5) * jx, y: height / 2 + (edgeJitter[9] - 0.5) * jy },
    { x: (edgeJitter[10] - 0.5) * jx, y: height / 2 + (edgeJitter[11] - 0.5) * jy },
    { x: -width / 2 + (edgeJitter[12] - 0.5) * jx, y: height / 2 + (edgeJitter[13] - 0.5) * jy },
    { x: -width / 2 + (edgeJitter[14] - 0.5) * jx, y: (edgeJitter[15] - 0.5) * jy },
  ];
  ctx.moveTo(p[0].x, p[0].y);
  for (let i = 1; i < p.length; i++) ctx.lineTo(p[i].x, p[i].y);
  ctx.closePath();
}

function traceRing(ctx: CanvasRenderingContext2D, ring: Point[]): void {
  ctx.moveTo(ring[0].x, ring[0].y);
  for (let i = 1; i < ring.length; i++) ctx.lineTo(ring[i].x, ring[i].y);
  ctx.closePath();
}

function traceCompositeSheet(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  edgeJitter: number[],
  tears: TearContour[],
): void {
  ctx.beginPath();
  traceSheetOutline(ctx, width, height, edgeJitter);
  for (const tear of tears) traceRing(ctx, tear.ring);
}

/**
 * Build a tapered split from two independently ragged banks. The broad sine,
 * fine sine and per-sample perturbation form controlled multi-scale fibers,
 * while the closed upper+lower ring guarantees a genuine interior removal.
 */
function buildTearContour(
  seed: TearSeed,
  sheetWidth: number,
  sheetHeight: number,
  raggedness: number,
): TearContour {
  const unit = Math.min(sheetWidth, sheetHeight);
  const cx = seed.centerX * sheetWidth;
  const cy = seed.centerY * sheetHeight;
  const major = seed.halfLength * unit;
  const minor = seed.halfWidth * unit;
  const ux = Math.cos(seed.rotation);
  const uy = Math.sin(seed.rotation);
  const nx = -uy;
  const ny = ux;
  const upper: Point[] = [];
  const lower: Point[] = [];

  for (let i = 0; i <= TEAR_SAMPLES; i++) {
    const t = -1 + (i / TEAR_SAMPLES) * 2;
    const taper = Math.sqrt(Math.max(0, 1 - t * t));
    const broad = Math.sin((t + 1) * Math.PI * 2.4 + seed.broadPhase);
    const fine = Math.sin((t + 1) * Math.PI * 8.5 + seed.finePhase);
    const centerWobble = minor * raggedness * (broad * 0.28 + fine * 0.1);
    const upperNoise = (seed.upperJitter[i] * 2 - 1) * 0.52 + broad * 0.23 + fine * 0.12;
    const lowerNoise = (seed.lowerJitter[i] * 2 - 1) * 0.52 - broad * 0.19 + fine * 0.14;
    const upperWidth = Math.max(0, minor * taper * (0.82 + raggedness * upperNoise));
    const lowerWidth = Math.max(0, minor * taper * (0.82 + raggedness * lowerNoise));
    const axis = t * major;
    const bx = cx + ux * axis + nx * centerWobble;
    const by = cy + uy * axis + ny * centerWobble;
    upper.push({ x: bx + nx * upperWidth, y: by + ny * upperWidth });
    lower.push({ x: bx - nx * lowerWidth, y: by - ny * lowerWidth });
  }

  return {
    center: { x: cx, y: cy },
    upper,
    lower,
    ring: [...upper, ...[...lower].reverse()],
  };
}

function tracePolyline(ctx: CanvasRenderingContext2D, points: Point[]): void {
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y);
}

function pointTowardCenter(point: Point, center: Point, distance: number): Point {
  const dx = center.x - point.x;
  const dy = center.y - point.y;
  const len = Math.hypot(dx, dy) || 1;
  return { x: point.x + (dx / len) * distance, y: point.y + (dy / len) * distance };
}

function pointAwayFromCenter(point: Point, center: Point, distance: number): Point {
  return pointTowardCenter(point, center, -distance);
}

function sampleBoundary(boundary: Point[], t: number): { point: Point; tangent: Point } {
  const scaled = Math.min(boundary.length - 1.000001, Math.max(0, t) * (boundary.length - 1));
  const index = Math.floor(scaled);
  const frac = scaled - index;
  const a = boundary[index];
  const b = boundary[Math.min(boundary.length - 1, index + 1)];
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  return {
    point: { x: a.x + dx * frac, y: a.y + dy * frac },
    tangent: { x: dx / len, y: dy / len },
  };
}

function drawTearDepth(
  ctx: CanvasRenderingContext2D,
  contour: TearContour,
  seed: TearSeed,
  curlDepth: number,
  fiberCount: number,
  paperColor: string,
  inkColor: string,
): void {
  const boundary = seed.lipSide < 0.5 ? contour.upper : contour.lower;

  // Offset shadow lies inside the removed region, so it shades the already
  // painted lower stratum without re-filling the hole.
  const shadowLine = boundary.map((point) => pointTowardCenter(point, contour.center, curlDepth * 1.15));
  tracePolyline(ctx, shadowLine);
  ctx.strokeStyle = withAlpha(darken(inkColor, 0.42), 0.46);
  ctx.lineWidth = Math.max(0.8, curlDepth * 1.55);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.stroke();

  // The curl is a narrow strip rolled into the opening, bounded by the actual
  // jagged bank and a center-directed inset copy of it.
  ctx.beginPath();
  ctx.moveTo(boundary[0].x, boundary[0].y);
  for (let i = 1; i < boundary.length; i++) ctx.lineTo(boundary[i].x, boundary[i].y);
  for (let i = boundary.length - 1; i >= 0; i--) {
    const inset = pointTowardCenter(boundary[i], contour.center, curlDepth);
    ctx.lineTo(inset.x, inset.y);
  }
  ctx.closePath();
  ctx.fillStyle = withAlpha(lighten(paperColor, 0.44), 0.9);
  ctx.fill();

  tracePolyline(ctx, boundary);
  ctx.strokeStyle = withAlpha(darken(inkColor, 0.26), 0.78);
  ctx.lineWidth = Math.max(0.55, curlDepth * 0.18);
  ctx.stroke();

  // A fine highlight on the rolled edge distinguishes it from an ordinary
  // dark outline even in a one-foreground fallback palette.
  const highlight = boundary.map((point) => pointTowardCenter(point, contour.center, curlDepth * 0.28));
  tracePolyline(ctx, highlight);
  ctx.strokeStyle = withAlpha(lighten(paperColor, 0.58), 0.82);
  ctx.lineWidth = Math.max(0.45, curlDepth * 0.13);
  ctx.stroke();

  const visibleFibers = Math.min(MAX_FIBERS, fiberCount);
  ctx.strokeStyle = withAlpha(darken(inkColor, 0.2), 0.58);
  ctx.lineWidth = Math.max(0.35, curlDepth * 0.09);
  for (let i = 0; i < visibleFibers; i++) {
    const fiber = seed.fibers[i];
    const bank = fiber.side < 0.5 ? contour.upper : contour.lower;
    const sampled = sampleBoundary(bank, fiber.sample);
    const toward = pointTowardCenter(sampled.point, contour.center, curlDepth * fiber.length);
    const direction = fiber.direction < 0.76 ? 1 : -0.45;
    const end = direction > 0
      ? toward
      : pointAwayFromCenter(sampled.point, contour.center, curlDepth * fiber.length * 0.45);
    const tangentOffset = (fiber.tangent * 2 - 1) * curlDepth * 0.5;
    ctx.strokeStyle = withAlpha(darken(inkColor, 0.2), 0.34 + fiber.alpha * 0.36);
    ctx.beginPath();
    ctx.moveTo(sampled.point.x, sampled.point.y);
    ctx.quadraticCurveTo(
      (sampled.point.x + end.x) / 2 + sampled.tangent.x * tangentOffset,
      (sampled.point.y + end.y) / 2 + sampled.tangent.y * tangentOffset,
      end.x,
      end.y,
    );
    ctx.stroke();
  }

  // Nearby wrinkles run away from the hole on the intact paper side. They are
  // derived from the same capped seeds rather than from full-canvas pixel noise.
  const wrinkleCount = Math.min(6, Math.ceil(visibleFibers / 3));
  ctx.strokeStyle = withAlpha(darken(paperColor, 0.28), 0.3);
  ctx.lineWidth = Math.max(0.4, curlDepth * 0.1);
  for (let i = 0; i < wrinkleCount; i++) {
    const fiber = seed.fibers[i];
    const sampled = sampleBoundary(boundary, 0.12 + fiber.sample * 0.76);
    const end = pointAwayFromCenter(sampled.point, contour.center, curlDepth * (1.3 + fiber.length));
    const tangentOffset = (fiber.tangent * 2 - 1) * curlDepth * 0.75;
    ctx.beginPath();
    ctx.moveTo(sampled.point.x, sampled.point.y);
    ctx.quadraticCurveTo(
      (sampled.point.x + end.x) / 2 + sampled.tangent.x * tangentOffset,
      (sampled.point.y + end.y) / 2 + sampled.tangent.y * tangentOffset,
      end.x,
      end.y,
    );
    ctx.stroke();
  }
}

function drawPrintFragments(
  ctx: CanvasRenderingContext2D,
  seed: SheetSeed,
  width: number,
  height: number,
  color: string,
): void {
  ctx.fillStyle = withAlpha(color, 0.76);
  ctx.strokeStyle = withAlpha(color, 0.83);

  // Each sheet has a guaranteed central print passage. A top-sheet tear clips
  // and interrupts it, while a lower sheet contributes a different passage
  // beneath the opening.
  ctx.save();
  ctx.rotate(seed.shadowDirection * 0.36);
  ctx.fillRect(-width * 0.68, -height * 0.085, width * 1.36, height * 0.17);
  ctx.restore();
  ctx.lineWidth = Math.max(1, Math.min(width, height) * 0.018);
  ctx.beginPath();
  ctx.arc(width * 0.08, -height * 0.04, Math.min(width, height) * 0.19, 0, Math.PI * 2);
  ctx.stroke();

  for (const mark of seed.prints) {
    const x = mark.x * width;
    const y = mark.y * height;
    const w = mark.width * width;
    const h = mark.height * height;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(mark.rotation);
    ctx.lineWidth = Math.max(0.65, mark.weight * Math.min(width, height));
    if (mark.kind === 0) {
      ctx.fillRect(-w / 2, -h / 2, w, h);
    } else if (mark.kind === 1) {
      ctx.beginPath();
      ctx.arc(0, 0, Math.max(1, Math.min(w, h) / 2), 0, Math.PI * 2);
      ctx.stroke();
    } else if (mark.kind === 2) {
      ctx.strokeRect(-w / 2, -h / 2, w, h);
    } else {
      ctx.beginPath();
      ctx.moveTo(-w / 2, -h * 0.28);
      ctx.lineTo(w / 2, -h * 0.28);
      ctx.moveTo(-w / 2, h * 0.28);
      ctx.lineTo(w / 2, h * 0.28);
      ctx.stroke();
    }
    ctx.restore();
  }
}

function drawSheetGrain(
  ctx: CanvasRenderingContext2D,
  seed: SheetSeed,
  width: number,
  height: number,
  grainCount: number,
  color: string,
): void {
  ctx.lineCap = 'round';
  ctx.lineWidth = Math.max(0.35, Math.min(width, height) * 0.0014);
  const visible = Math.min(MAX_GRAIN_MARKS, grainCount);
  for (let i = 0; i < visible; i++) {
    const grain = seed.grain[i];
    const x = grain.x * width;
    const y = grain.y * height;
    const length = grain.length * Math.min(width, height);
    const dx = Math.cos(grain.rotation) * length;
    const dy = Math.sin(grain.rotation) * length;
    const nx = -Math.sin(grain.rotation) * grain.bend * length;
    const ny = Math.cos(grain.rotation) * grain.bend * length;
    ctx.strokeStyle = withAlpha(color, 0.08 + grain.alpha * 0.18);
    ctx.beginPath();
    ctx.moveTo(x - dx / 2, y - dy / 2);
    ctx.quadraticCurveTo(x + nx, y + ny, x + dx / 2, y + dy / 2);
    ctx.stroke();
  }
}

/**
 * Torn Poster Layers — skewed printed sheets with true interior removals,
 * exposed lower strata, rolled tear lips, shadows, fibers and nearby wrinkles.
 */
// scheme-mode: semantic — paper, clipped print, curl and shadow roles derive from the shuffled fg palette
export const tornPosterLayers: PatternGenerator = {
  name: 'torn-poster-layers',
  displayName: 'Torn Poster Layers',
  description:
    'Skewed printed sheets torn open from within, exposing lower color strata beneath ragged fibers, rolled paper lips, directional shadows and wrinkles',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { fgColors } = setupPatternRender(ctx, options);

    const layerCount = Math.round(getParam(options, paramDefs, 'layers'));
    const tearCount = Math.round(getParam(options, paramDefs, 'tearCount'));
    const raggedness = getParam(options, paramDefs, 'raggedness');
    const curlDepthParam = getParam(options, paramDefs, 'curlDepth');
    const overlap = getParam(options, paramDefs, 'overlap');
    const paperGrain = Math.round(getParam(options, paramDefs, 'paperGrain'));
    const granularity = getParam(options, paramDefs, 'granularity');

    // Pre-roll every sheet and every possible mark before selecting visible
    // counts. All public controls and clipping branches therefore preserve a
    // fixed deterministic PRNG stream.
    const sheets: SheetSeed[] = [];
    for (let i = 0; i < MAX_SHEETS; i++) {
      const edgeJitter: number[] = [];
      for (let j = 0; j < 16; j++) edgeJitter.push(rand());
      const prints: PrintMark[] = [];
      for (let j = 0; j < MAX_PRINT_MARKS; j++) {
        prints.push({
          kind: Math.min(3, Math.floor(rand() * 4)),
          x: rand() * 1.1 - 0.55,
          y: rand() * 1.1 - 0.55,
          width: 0.08 + rand() * 0.34,
          height: 0.035 + rand() * 0.22,
          rotation: (rand() * 2 - 1) * Math.PI,
          weight: 0.004 + rand() * 0.014,
        });
      }
      const grain: GrainMark[] = [];
      for (let j = 0; j < MAX_GRAIN_MARKS; j++) {
        grain.push({
          x: rand() - 0.5,
          y: rand() - 0.5,
          length: 0.025 + rand() * 0.11,
          bend: rand() * 0.34 - 0.17,
          rotation: rand() * Math.PI * 2,
          alpha: rand(),
        });
      }
      sheets.push({
        offsetX: rand() * 2 - 1,
        offsetY: rand() * 2 - 1,
        rotation: (rand() * 2 - 1) * 0.2,
        skew: (rand() * 2 - 1) * 0.13,
        widthJitter: 0.9 + rand() * 0.2,
        heightJitter: 0.84 + rand() * 0.25,
        fillPick: rand(),
        printPick: rand(),
        shadowDirection: rand() * Math.PI * 2,
        edgeJitter,
        prints,
        grain,
      });
    }

    const tears: TearSeed[] = [];
    for (let i = 0; i < MAX_TEARS; i++) {
      const centerXDraw = rand();
      const centerYDraw = rand();
      const upperJitter: number[] = [];
      const lowerJitter: number[] = [];
      for (let j = 0; j <= TEAR_SAMPLES; j++) {
        upperJitter.push(rand());
        lowerJitter.push(rand());
      }
      const fibers: FiberSeed[] = [];
      for (let j = 0; j < MAX_FIBERS; j++) {
        fibers.push({
          sample: rand(),
          side: rand(),
          length: 0.6 + rand() * 1.65,
          tangent: rand(),
          direction: rand(),
          alpha: rand(),
        });
      }
      tears.push({
        // The first tear is intentionally central enough to guarantee a clear
        // lower printed stratum in every seed; later tears roam farther.
        centerX: i === 0 ? (centerXDraw - 0.5) * 0.1 : (centerXDraw - 0.5) * 0.62,
        centerY: i === 0 ? (centerYDraw - 0.5) * 0.1 : (centerYDraw - 0.5) * 0.58,
        halfLength: 0.25 + rand() * 0.16,
        halfWidth: 0.07 + rand() * 0.075,
        rotation: rand() * Math.PI,
        broadPhase: rand() * Math.PI * 2,
        finePhase: rand() * Math.PI * 2,
        lipSide: rand(),
        upperJitter,
        lowerJitter,
        fibers,
      });
    }

    // All physical sheet dimensions, offsets, curls and shadows use the same
    // homogeneous center-rooted scale, so MUL translation preserves the scene.
    const {
      sheetBaseSpan,
      offsetSpread,
      curlDepth,
      shadowDistance,
    } = getTornPosterSceneMetrics(
      width,
      height,
      overlap,
      curlDepthParam,
      granularity,
    );
    const fiberCount = Math.min(MAX_FIBERS, 4 + Math.round(paperGrain * 0.58));

    // Deepest to nearest. Every tear is assigned to an upper sheet; the first
    // always belongs to the top sheet so it reveals an already-painted stratum.
    for (let sheetIndex = 0; sheetIndex < layerCount; sheetIndex++) {
      const sheet = sheets[sheetIndex];
      const sheetWidth = sheetBaseSpan * sheet.widthJitter;
      const sheetHeight = sheetBaseSpan * sheet.heightJitter;
      const sheetTears: TearContour[] = [];
      const sheetTearSeeds: TearSeed[] = [];
      for (let tearIndex = 0; tearIndex < tearCount; tearIndex++) {
        const assignedSheet = layerCount - 1 - (tearIndex % (layerCount - 1));
        if (assignedSheet !== sheetIndex) continue;
        sheetTears.push(buildTearContour(tears[tearIndex], sheetWidth, sheetHeight, raggedness));
        sheetTearSeeds.push(tears[tearIndex]);
      }

      const fillIndex = Math.floor(sheet.fillPick * fgColors.length) % fgColors.length;
      const printIndex = Math.floor(sheet.printPick * fgColors.length) % fgColors.length;
      const fillBase = fgColors[fillIndex];
      const printBase = fgColors[printIndex];
      const paperColor = sheetIndex % 2 === 0 ? lighten(fillBase, 0.18) : fillBase;
      const printColor = sheetIndex % 2 === 0 ? darken(printBase, 0.28) : lighten(printBase, 0.26);
      const shadowColor = darken(fillBase, 0.48);

      ctx.save();
      ctx.translate(
        width / 2 + sheet.offsetX * offsetSpread,
        height / 2 + sheet.offsetY * offsetSpread,
      );
      ctx.rotate(sheet.rotation);
      ctx.transform(1, 0, sheet.skew, 1, 0, 0);

      ctx.save();
      ctx.translate(
        Math.cos(sheet.shadowDirection) * shadowDistance,
        Math.sin(sheet.shadowDirection) * shadowDistance,
      );
      traceCompositeSheet(ctx, sheetWidth, sheetHeight, sheet.edgeJitter, sheetTears);
      ctx.fillStyle = withAlpha(shadowColor, 0.3);
      ctx.fill('evenodd');
      ctx.restore();

      traceCompositeSheet(ctx, sheetWidth, sheetHeight, sheet.edgeJitter, sheetTears);
      ctx.fillStyle = withAlpha(paperColor, 0.94);
      ctx.fill('evenodd');

      // The same even-odd composite clips print and grain, so every interior
      // removal visibly interrupts this sheet's own graphic language.
      ctx.save();
      traceCompositeSheet(ctx, sheetWidth, sheetHeight, sheet.edgeJitter, sheetTears);
      ctx.clip('evenodd');
      drawPrintFragments(ctx, sheet, sheetWidth, sheetHeight, printColor);
      drawSheetGrain(ctx, sheet, sheetWidth, sheetHeight, paperGrain, darken(paperColor, 0.3));
      ctx.restore();

      for (let i = 0; i < sheetTears.length; i++) {
        drawTearDepth(
          ctx,
          sheetTears[i],
          sheetTearSeeds[i],
          curlDepth,
          fiberCount,
          paperColor,
          printColor,
        );
      }
      ctx.restore();
    }
  },
};
