import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getRole, getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    // pgen#2190 flow-a: angle in degrees; int step → heuristic 'stepped'.
    key: 'direction',
    label: 'Direction',
    type: 'slider',
    min: 0,
    max: 360,
    step: 1,
    defaultValue: 0,
  },
  {
    // pgen#2190 flow-a: key contains 'count' → heuristic 'structural' (re-seeds the
    // line layout); no explicit profile needed.
    key: 'lineCount',
    label: 'Line Count',
    type: 'slider',
    min: 20,
    max: 200,
    step: 1,
    defaultValue: 80,
  },
  {
    // pgen#2190 flow-a: 0–100 magnitude, int step 1 (fine) → accept heuristic 'stepped'.
    key: 'curvature',
    label: 'Curvature',
    type: 'slider',
    min: 0,
    max: 100,
    step: 1,
    defaultValue: 10,
  },
  {
    key: 'taperLength',
    label: 'Taper Length',
    type: 'slider',
    min: 0,
    max: 100,
    step: 1,
    defaultValue: 35,
  },
  {
    key: 'clustering',
    label: 'Clustering',
    type: 'slider',
    min: 0,
    max: 100,
    step: 1,
    defaultValue: 50,
  },
  // Pattern Granularity Refactor (pgen#2103): replaces options.zoom. B-lin M1.
  // granularity > 1 → shorter, narrower lines (denser); < 1 → longer, wider.
  // migrationFormula: identity (oldZoom → newValue); default 1 = zoom=1.
  // pgen#2190 flow-a: deliberately NOT modulatable — granularity modulation forces
  // full CPU regen per frame (no GPU fast-path); pattern does not opt in.
  granularityParam(),
  // Max line width ratio — hardcoded-const: 0.6% of canvas diagonal (min 8% of max).
  // Exposed as a slider for direct control of line thickness.
  { key: 'lineWidthRatio', label: 'Max Line Width', type: 'slider', min: 0.002, max: 0.02, step: 0.001, defaultValue: 0.006, advanced: true },
  // Base line length ratio — hardcoded-const: 0.65x diagonal.
  { key: 'lineLengthRatio', label: 'Line Length', type: 'slider', min: 0.3, max: 1.2, step: 0.05, defaultValue: 0.65, advanced: true },
  // Max curvature bow — hardcoded-const: 0.08x diagonal at curvature=100.
  { key: 'maxBow', label: 'Max Bow', type: 'slider', min: 0.02, max: 0.2, step: 0.01, defaultValue: 0.08, advanced: true },
];

/**
 * Manga speed lines — directional parallel lines indicating motion.
 * Generates bundles of roughly-parallel lines that taper at their ends,
 * mimicking the hand-drawn speed lines found in manga action sequences.
 * Lines are clustered together with natural gaps between bundles.
 */
// scheme-mode: semantic — bg + single line color (curl-noise flow trails)
export const flowLines: PatternGenerator = {
  name: 'flow-lines',
  displayName: 'Flow Lines',
  description: 'Manga speed lines — directional parallel lines with natural bundling and tapering ends',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const palette = colorScheme.palette;
    const bg = getRole(colorScheme, 'bg');
    const lineColor = getRole(colorScheme, 'fg');

    // Fill background
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    // Parameters
    const directionDeg = getParam(options, paramDefs, 'direction');
    const lineCount = Math.round(getParam(options, paramDefs, 'lineCount'));
    const curvature = getParam(options, paramDefs, 'curvature') / 100; // 0–1
    const taperLength = getParam(options, paramDefs, 'taperLength') / 100; // 0–1
    const clustering = getParam(options, paramDefs, 'clustering') / 100; // 0–1

    // Direction angle in radians — lines flow along this direction
    const angle = (directionDeg * Math.PI) / 180;
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);

    // Canvas diagonal — used as the base length for lines
    const diagonal = Math.sqrt(width * width + height * height);

    // Center of canvas
    const cx = width / 2;
    const cy = height / 2;

    // Perpendicular spread — how far lines extend perpendicular to direction
    const spreadRange = diagonal * 1.1;

    const granularity = getParam(options, paramDefs, 'granularity');
    const lineWidthRatio = getParam(options, paramDefs, 'lineWidthRatio');
    const lineLengthRatio = getParam(options, paramDefs, 'lineLengthRatio');
    const maxBow = getParam(options, paramDefs, 'maxBow');
    // Max line width (scales with canvas size and granularity)
    const maxLineWidth = (diagonal * lineWidthRatio) / granularity;
    const minLineWidth = Math.max(0.3, maxLineWidth * 0.08);

    // Build clustered line positions along the perpendicular axis.
    // Clustering controls how much lines group together:
    // - low: evenly spaced
    // - high: tight bundles with gaps between them
    const positions: number[] = buildClusteredPositions(
      rand,
      lineCount,
      spreadRange,
      clustering,
    );

    // Draw each line
    for (let i = 0; i < lineCount; i++) {
      // Perpendicular offset from center
      const offset = positions[i];

      // Point on the perpendicular axis (perpendicular to direction angle)
      // Perpendicular direction: (-sinA, cosA)
      const startCenterX = cx - sinA * offset;
      const startCenterY = cy + cosA * offset;

      // Line extends along the direction vector, going from -halfLen to +halfLen
      // Full length varies per line for dynamism (60%–100% of base length)
      const lengthFactor = 0.6 + rand() * 0.4;
      const halfLen = (diagonal * lineLengthRatio * lengthFactor) / granularity;

      // Start and end points along the direction axis
      const x0 = startCenterX - cosA * halfLen;
      const y0 = startCenterY - sinA * halfLen;
      const x1 = startCenterX + cosA * halfLen;
      const y1 = startCenterY + sinA * halfLen;

      // Bezier control points for optional curvature
      // Curvature displaces the midpoints perpendicular to the line direction
      const curvatureAmount = curvature * diagonal * maxBow * (rand() * 2 - 1);
      const perpX = -sinA * curvatureAmount;
      const perpY = cosA * curvatureAmount;

      // Control points at 1/3 and 2/3 along the line
      const cp1x = x0 + (x1 - x0) / 3 + perpX * 0.5;
      const cp1y = y0 + (y1 - y0) / 3 + perpY * 0.5;
      const cp2x = x0 + (2 * (x1 - x0)) / 3 + perpX * 0.5;
      const cp2y = y0 + (2 * (y1 - y0)) / 3 + perpY * 0.5;

      // Line width — base width with slight randomness
      const baseWidth = minLineWidth + rand() * (maxLineWidth - minLineWidth);

      // Draw the line with tapering using multiple sub-segments
      // Taper: line is thickest in the middle, thin at endpoints
      drawTaperedLine(
        ctx,
        lineColor,
        x0, y0,
        cp1x, cp1y,
        cp2x, cp2y,
        x1, y1,
        baseWidth,
        taperLength,
      );
    }
  },
};

/**
 * Build line positions along a perpendicular axis using clustered distribution.
 * `clustering` controls the tendency to form tight groups (bundles).
 * Returns an array of offsets from center, ranging over [-spreadRange/2, +spreadRange/2].
 */
function buildClusteredPositions(
  rand: () => number,
  count: number,
  spreadRange: number,
  clustering: number,
): number[] {
  const positions: number[] = [];
  const halfSpread = spreadRange / 2;

  if (clustering < 0.05) {
    // Nearly uniform: evenly spaced with slight jitter
    const step = spreadRange / count;
    for (let i = 0; i < count; i++) {
      const base = -halfSpread + (i + 0.5) * step;
      const jitter = step * 0.2 * (rand() * 2 - 1);
      positions.push(base + jitter);
    }
    return positions;
  }

  // Create bundle centers
  // More clustering = fewer, tighter bundles with bigger gaps
  const bundleCount = Math.max(2, Math.round(3 + (1 - clustering) * 6));
  const bundleSpread = halfSpread * (0.2 + (1 - clustering) * 0.8);

  // Generate bundle centers (distributed across canvas)
  const bundleCenters: number[] = [];
  for (let b = 0; b < bundleCount; b++) {
    const t = (b + 0.5) / bundleCount;
    const center = -halfSpread + t * spreadRange;
    // Small random offset for each bundle center
    const offset = halfSpread * 0.15 * (rand() * 2 - 1);
    bundleCenters.push(center + offset);
  }

  // Assign lines to bundles and cluster them
  for (let i = 0; i < count; i++) {
    // Pick a bundle (weighted toward random bundles)
    const bundleIdx = Math.floor(rand() * bundleCount);
    const bundleCenter = bundleCenters[bundleIdx];

    // Within the bundle, use a gaussian-like distribution (sum of 3 uniforms)
    const u1 = rand() - 0.5;
    const u2 = rand() - 0.5;
    const u3 = rand() - 0.5;
    const gaussApprox = (u1 + u2 + u3) / 3; // range ~[-0.5, 0.5]

    // Bundle tightness: high clustering = tight bundles (floor at 0.15 to keep lines distinct)
    const tightness = bundleSpread * (0.15 + (1 - clustering) * 0.4);
    const pos = bundleCenter + gaussApprox * tightness * 4;

    // Clamp to spread range
    positions.push(Math.max(-halfSpread, Math.min(halfSpread, pos)));
  }

  return positions;
}

/**
 * Draw a single tapered line as a bezier curve.
 * The line width varies from 0 at both endpoints to `baseWidth` at the midpoint.
 * We approximate this by drawing multiple short segments with varying widths.
 */
function drawTaperedLine(
  ctx: CanvasRenderingContext2D,
  color: string,
  x0: number, y0: number,
  cp1x: number, cp1y: number,
  cp2x: number, cp2y: number,
  x1: number, y1: number,
  baseWidth: number,
  taperLength: number,
): void {
  const segments = 12;
  ctx.strokeStyle = color;
  ctx.lineCap = 'round';

  let prevX = x0;
  let prevY = y0;

  for (let s = 0; s < segments; s++) {
    const t1 = (s + 1) / segments;
    const tMid = (s + 0.5) / segments;

    // Taper factor: 0 at endpoints, 1 in middle
    // taperLength controls how quickly the line reaches full width
    const taper = taperLength > 0
      ? Math.min(1, Math.min(tMid, 1 - tMid) / taperLength)
      : 1;

    const lineWidth = Math.max(0.1, baseWidth * taper);

    // Sample the cubic bezier at t1
    const nextX = cubicBezier(x0, cp1x, cp2x, x1, t1);
    const nextY = cubicBezier(y0, cp1y, cp2y, y1, t1);

    ctx.beginPath();
    ctx.moveTo(prevX, prevY);
    ctx.lineTo(nextX, nextY);
    ctx.lineWidth = lineWidth;
    ctx.stroke();

    prevX = nextX;
    prevY = nextY;
  }
}

/**
 * Evaluate a cubic bezier at parameter t.
 */
function cubicBezier(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const mt = 1 - t;
  return mt * mt * mt * p0
    + 3 * mt * mt * t * p1
    + 3 * mt * t * t * p2
    + t * t * t * p3;
}
