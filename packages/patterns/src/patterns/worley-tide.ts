import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam({ label: 'Cell Scale' }),
  {
    type: 'slider',
    key: 'rimWidth',
    label: 'Rim Width',
    min: 0.04,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.14,
  },
  {
    type: 'slider',
    key: 'tideCycles',
    label: 'Tide Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
];

/**
 * Worley Tide — a Worley (cellular) noise field rendered by the F2−F1 edge
 * metric, where the cell rims light up in a radial tide that swells out from
 * the canvas centre and recedes. Each pixel finds its two nearest jittered
 * lattice points; rims (low F2−F1) glow when the expanding tide band reaches
 * their radius, so illumination washes outward across the web of cells.
 *
 * Motion: a single radial wavefront whose phase = cos(loopPhase), so the tide
 * swells and recedes over the loop and t=0 ≡ t=duration (seamless). Per-pixel
 * Worley is heavy, hence the 'medium' perf tier.
 */
// scheme-mode: semantic — bg fill + one fg rim colour brightened along the tide
export const worleyTide: PatternGenerator = {
  name: 'worley-tide',
  displayName: 'Worley Tide',
  description: 'A cellular Worley field whose cell rims kindle in a radial tide of light that swells outward from the centre and ebbs back, washing illumination across the web of cracks',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs. Per-pixel two-nearest Worley scan.
  perfScore: {
    reference: { isolated_p75_ms: 1, composite_4_p75_ms: 2 },
    tier: 'medium',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { width, height } = options;
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const rimWidth = getParam(options, paramDefs, 'rimWidth');
    const tideCycles = Math.round(getParam(options, paramDefs, 'tideCycles'));

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const rimColor = palette[Math.floor(rand() * palette.length)];
    const rimBright = lighten(rimColor, 0.45);

    // Feature-point lattice. Higher granularity => smaller cells (finer scale).
    const baseCell = 46;
    const cell = Math.max(10, baseCell / granularity);
    const cols = Math.ceil(width / cell) + 2;
    const rows = Math.ceil(height / cell) + 2;

    // Precompute jittered feature points per lattice cell (seed-stable).
    const px: number[] = [];
    const py: number[] = [];
    for (let gy = -1; gy < rows; gy++) {
      for (let gx = -1; gx < cols; gx++) {
        px.push((gx + rand()) * cell);
        py.push((gy + rand()) * cell);
      }
    }
    const stride = cols + 1;
    const featAt = (gx: number, gy: number): { x: number; y: number } => {
      const ix = gx + 1;
      const iy = gy + 1;
      const i = iy * stride + ix;
      return { x: px[i], y: py[i] };
    };

    // Radial tide: a band whose radius oscillates in/out over the loop.
    const cx = width / 2;
    const cy = height / 2;
    const maxR = Math.hypot(cx, cy);
    const phase = loopPhase(options.timeSec, 4, tideCycles);
    // tideR sweeps 0..maxR..0 as cos goes 1..-1..1 — swell then ebb.
    const tideR = ((1 - Math.cos(phase)) / 2) * maxR;
    const tideBand = maxR * 0.32;

    // Step size for the per-pixel scan — granularity-independent visual density.
    const step = Math.max(1, Math.round(2 / Math.min(1, granularity)) || 1);

    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        // Two nearest feature points (F1, F2) over the 3×3 lattice neighbourhood.
        const gx = Math.floor(x / cell);
        const gy = Math.floor(y / cell);
        let f1 = Infinity;
        let f2 = Infinity;
        for (let oy = -1; oy <= 1; oy++) {
          for (let ox = -1; ox <= 1; ox++) {
            const f = featAt(gx + ox, gy + oy);
            const dx = f.x - x;
            const dy = f.y - y;
            const d = Math.sqrt(dx * dx + dy * dy);
            if (d < f1) {
              f2 = f1;
              f1 = d;
            } else if (d < f2) {
              f2 = d;
            }
          }
        }
        // Edge metric: small near cell borders (where F1≈F2).
        const edge = (f2 - f1) / cell;
        if (edge > rimWidth) continue;
        const rimIntensity = 1 - edge / rimWidth;

        // Radial tide gate: how close this pixel's radius is to the tide front.
        const r = Math.hypot(x - cx, y - cy);
        const dr = Math.abs(r - tideR);
        if (dr > tideBand) continue;
        const tideIntensity = 1 - dr / tideBand;

        const a = rimIntensity * tideIntensity;
        ctx.fillStyle = withAlpha(a > 0.55 ? rimBright : rimColor, a);
        ctx.fillRect(x, y, step, step);
      }
    }
  },
};
