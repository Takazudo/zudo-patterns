import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'ringGap',
    label: 'Ring Gap',
    min: 5,
    max: 14,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'driftCycles',
    label: 'Drift Cycles',
    min: 1,
    max: 3,
    // Odd-only (1 or 3): an even cycle count makes a 2s half-loop coincide with
    // a whole sub-period, freezing the apparent motion at the loop midpoint.
    step: 2,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * ring-interference-drift — two overlapping fields of concentric rings centered
 * at separate points; as the two centers drift along small loops, their rings
 * cross to form shifting moiré interference fringes (a Newton's-rings beat).
 *
 * Motion: per-pixel each field's ring index is computed from distance; their
 * sum drives the color, and the moving centers (loopPhase) slide the fringes.
 * Centers travel a closed orbit so the field returns to itself at t=4s.
 */
// scheme-mode: gradient — the combined ring phase blends across the palette
export const ringInterferenceDrift: PatternGenerator = {
  name: 'ring-interference-drift',
  displayName: 'Ring Interference Drift',
  description: 'Two overlapping concentric-ring fields whose drifting centers cross to weave shifting moiré interference fringes, like Newton rings beating',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs — per-pixel moiré is heavier than vector draws.
  perfScore: {
    reference: { isolated_p75_ms: 2, composite_4_p75_ms: 4 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternColors(options);

    const { width, height } = options;
    const baseGap = getParam(options, paramDefs, 'ringGap');
    const driftCycles = Math.round(getParam(options, paramDefs, 'driftCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    // Granularity tightens ring spacing: bigger granularity = finer fringes.
    const gap = Math.max(2.5, baseGap / granularity);
    const phase = loopPhase(options.timeSec, 4, driftCycles);

    const orbit = Math.min(width, height) * 0.12;
    const c1x = width * 0.4 + Math.cos(phase) * orbit;
    const c1y = height * 0.45 + Math.sin(phase) * orbit;
    const c2x = width * 0.6 - Math.cos(phase) * orbit;
    const c2y = height * 0.55 - Math.sin(phase) * orbit;

    // Per-pixel moiré at a coarse step (then blit) keeps cost low.
    const step = Math.max(1, Math.round(2 / granularity));
    const img = ctx.createImageData(width, height);
    const data = img.data;

    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        const d1 = Math.hypot(x - c1x, y - c1y);
        const d2 = Math.hypot(x - c2x, y - c2y);
        const ringSum = Math.cos((d1 / gap) * Math.PI) + Math.cos((d2 / gap) * Math.PI);
        // Map [-2,2] → palette index.
        const u = ((ringSum + 2) / 4) * (palette.length - 1);
        const lo = Math.floor(u);
        const hi = Math.min(lo + 1, palette.length - 1);
        const [rr, gg, bb] = hexToRgb(lerpColor(palette[lo], palette[hi], u - lo));
        for (let dy = 0; dy < step && y + dy < height; dy++) {
          for (let dx = 0; dx < step && x + dx < width; dx++) {
            const idx = ((y + dy) * width + (x + dx)) * 4;
            data[idx] = rr;
            data[idx + 1] = gg;
            data[idx + 2] = bb;
            data[idx + 3] = 255;
          }
        }
      }
    }
    ctx.putImageData(img, 0, 0);
  },
};
