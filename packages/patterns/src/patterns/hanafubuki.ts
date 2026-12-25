import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { paletteAt, getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';

// Modulation audit (pgen#2185/pgen#2190): all sliders modulatable (expose-all).
// Profiles via heuristic — petalCount → structural ("count" needle + int step),
// sizeRange → stepped (int; A-type granularity LABEL but no `granularity` flag,
// so NOT the 'granularity' profile), depthEffect → stepped (int).
// petalType (select) and motionTrails (toggle) are not sliders → never modulatable.
const paramDefs: ParamDef[] = [
  {
    key: 'petalCount',
    label: 'Petal Count',
    type: 'slider',
    min: 10,
    max: 100,
    step: 1,
    defaultValue: 40,
  },
  {
    key: 'petalType',
    label: 'Petal Type',
    type: 'select',
    options: [
      { value: 0, label: 'Single' },
      { value: 1, label: 'Flower' },
      { value: 2, label: 'Mixed' },
    ],
    defaultValue: 2,
  },
  {
    // Pattern Granularity Refactor (pgen#2095): A-type — relabelled existing backing slider.
    // Spec paramKey was listed as 'size' but the actual slider is 'sizeRange';
    // baseSize = (canvas/800) * zoom * sizeRange, and zoom was the granularity multiplier.
    // Zoom is now folded in at rest (zoom=1 identity — drop '* zoom' from baseSize).
    key: 'sizeRange',
    label: 'Size Range (Granularity)',
    type: 'slider',
    min: 10,
    max: 80,
    step: 1,
    defaultValue: 40,
  },
  {
    key: 'motionTrails',
    label: 'Motion Trails',
    type: 'toggle',
    defaultValue: 1,
  },
  {
    key: 'depthEffect',
    label: 'Depth Effect',
    type: 'slider',
    min: 0,
    max: 100,
    step: 1,
    defaultValue: 50,
  },
  // Flower-vs-petal probability in Mixed mode. Default 0.4 = hardcoded value.
  // seedRandomize:false — PRNG-neutral (coin-flip draws are per-petal, not params).
  { type: 'slider', key: 'flowerRatio', label: 'Flower Ratio', min: 0, max: 1, step: 0.05, defaultValue: 0.4, advanced: true },
  // Drift angle spread: petals drift within ±spread*PI from downward. Default 0.3.
  { type: 'slider', key: 'driftSpread', label: 'Drift Spread', min: 0, max: 0.5, step: 0.05, defaultValue: 0.3, advanced: true },
  // Minimum petal opacity. Default 0.15 = hardcoded minAlpha.
  { type: 'slider', key: 'minAlpha', label: 'Min Opacity', min: 0, max: 0.5, step: 0.05, defaultValue: 0.15, advanced: true },
  // Maximum petal opacity. Default 0.92 = hardcoded maxAlpha.
  { type: 'slider', key: 'maxAlpha', label: 'Max Opacity', min: 0.5, max: 1, step: 0.02, defaultValue: 0.92, advanced: true },
  // Trail opacity as fraction of petal alpha. Default 0.25 = hardcoded value.
  { type: 'slider', key: 'trailOpacity', label: 'Trail Opacity', min: 0, max: 1, step: 0.05, defaultValue: 0.25, advanced: true },
];

interface Petal {
  x: number;
  y: number;
  depth: number; // 0 = far, 1 = near
  rotation: number;
  driftAngle: number;
  colorIdx: number;
  isFlower: boolean;
  /** Pre-computed random for trail length variation — consumed unconditionally to keep PRNG stable. */
  trailRand: number;
}

/**
 * Draws a single sakura petal at the origin, pointing upward.
 * The petal has a rounded base and a characteristic notched tip.
 */
function drawSinglePetal(ctx: CanvasRenderingContext2D, size: number): void {
  const w = size * 0.38;
  const h = size;

  ctx.beginPath();
  ctx.moveTo(0, 0);
  // Left curve: sweeps wide then narrows toward tip
  ctx.bezierCurveTo(-w * 0.6, -h * 0.12, -w, -h * 0.52, -w * 0.22, -h * 0.87);
  // Notch at tip (characteristic cherry blossom cleft)
  ctx.quadraticCurveTo(0, -h * 0.77, w * 0.22, -h * 0.87);
  // Right curve back to base
  ctx.bezierCurveTo(w, -h * 0.52, w * 0.6, -h * 0.12, 0, 0);
  ctx.closePath();
}

/**
 * Hanafubuki — scattered cherry blossom (sakura) petals floating across the frame.
 * The dreamy, romantic manga/anime visual of petals in mid-flight.
 *
 * Depth layering: smaller/fainter petals are drawn first (far), larger/vivid last (near).
 */
// scheme-mode: indexed — sakura petals deliberately use slots 1..3 as a tight cluster
export const hanafubuki: PatternGenerator = {
  name: 'hanafubuki',
  displayName: 'Hanafubuki',
  description: 'Scattered cherry blossom petals floating with depth layering — the iconic manga sakura scene',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const bg = paletteAt(colorScheme, 0);
    // Intentionally use palette[1-3] only: sakura petals read best as a tight
    // cluster of similar soft hues. Using all 7 slots risks including dark/bold
    // accent colors that clash with the delicate petal aesthetic.
    const petalColors = [
      paletteAt(colorScheme, 1),
      paletteAt(colorScheme, 2),
      paletteAt(colorScheme, 3),
    ];

    // Fill background
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    const petalCount = Math.round(getParam(options, paramDefs, 'petalCount'));
    const petalType = getParam(options, paramDefs, 'petalType');
    const sizeRange = getParam(options, paramDefs, 'sizeRange');
    const motionTrails = getParam(options, paramDefs, 'motionTrails') === 1;
    const depthStrength = getParam(options, paramDefs, 'depthEffect') / 100;
    const flowerRatio = getParam(options, paramDefs, 'flowerRatio');
    const driftSpread = getParam(options, paramDefs, 'driftSpread');
    const minAlphaParam = getParam(options, paramDefs, 'minAlpha');
    const maxAlphaParam = getParam(options, paramDefs, 'maxAlpha');
    const trailOpacityFrac = getParam(options, paramDefs, 'trailOpacity');

    // Base petal size scaled with canvas size (granularity now folded into sizeRange — pgen#2095)
    const baseSize = (Math.min(width, height) / 800) * sizeRange;

    // Generate all petals with random properties.
    // All rand() calls happen here unconditionally so PRNG sequence is stable
    // regardless of which params (e.g. motionTrails toggle) are active.
    const petals: Petal[] = [];
    for (let i = 0; i < petalCount; i++) {
      const depth = rand();
      const flowerRand = rand();
      const isFlower = petalType === 1 || (petalType === 2 && flowerRand < flowerRatio);

      petals.push({
        // Scatter across canvas, allow slight overflow for natural feel
        x: rand() * (width * 1.1) - width * 0.05,
        y: rand() * (height * 1.1) - height * 0.05,
        depth,
        rotation: rand() * Math.PI * 2,
        // Petals drift diagonally downward — slight randomness in angle
        driftAngle: Math.PI / 2 + (rand() - 0.5) * Math.PI * driftSpread * 2,
        colorIdx: Math.floor(rand() * petalColors.length),
        isFlower,
        trailRand: rand(), // consumed unconditionally to keep PRNG stable
      });
    }

    // Sort far-to-near so near petals render on top
    petals.sort((a, b) => a.depth - b.depth);

    for (const petal of petals) {
      const { x, y, depth, rotation, driftAngle, colorIdx, isFlower, trailRand } = petal;

      // Depth-based size: far petals are smaller
      const depthFactor = 1 - depthStrength + depthStrength * depth;
      const size = baseSize * (0.25 + depthFactor * 0.75);

      // Depth-based opacity: far petals are more transparent
      const alpha = minAlphaParam + (maxAlphaParam - minAlphaParam) * (0.2 + depthFactor * 0.8);

      const color = petalColors[colorIdx];
      const fillColor = withAlpha(color, alpha);

      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(rotation);

      // Motion trail for larger (nearer) petals
      if (motionTrails && depth > 0.3) {
        const trailAlpha = alpha * trailOpacityFrac;
        const trailColor = withAlpha(color, trailAlpha);
        const trailLen = size * (1.2 + trailRand * 0.8);
        const wobble = size * 0.35;
        const perpAngle = driftAngle + Math.PI / 2;

        ctx.save();
        // Undo petal rotation so trail aligns to world drift direction
        ctx.rotate(-rotation);
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.quadraticCurveTo(
          Math.cos(perpAngle) * wobble,
          Math.sin(perpAngle) * wobble,
          -Math.cos(driftAngle) * trailLen,
          -Math.sin(driftAngle) * trailLen,
        );
        ctx.strokeStyle = trailColor;
        ctx.lineWidth = size * 0.12;
        ctx.lineCap = 'round';
        ctx.stroke();
        ctx.restore();
      }

      ctx.fillStyle = fillColor;

      if (isFlower) {
        // 5-petal flower: draw petals arranged radially
        const petalSize = size * 0.55;
        const offsetFromCenter = size * 0.18;
        for (let p = 0; p < 5; p++) {
          const petalAngle = (p / 5) * Math.PI * 2 - Math.PI / 2;
          ctx.save();
          ctx.rotate(petalAngle);
          ctx.translate(0, -offsetFromCenter);
          drawSinglePetal(ctx, petalSize);
          ctx.fill();
          ctx.restore();
        }
      } else {
        // Single petal
        drawSinglePetal(ctx, size);
        ctx.fill();
      }

      ctx.restore();
    }
  },
};
