import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'ringScale',
    label: 'Ring Scale',
    min: 20,
    max: 90,
    step: 5,
    defaultValue: 50,
  },
  {
    type: 'slider',
    key: 'pulseCycles',
    label: 'Pulse Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 2,
  },
  granularityParam(),
];

/**
 * cairo-pentagon-pulse — the Cairo-style pentagonal tiling built from four
 * pentagons per square block, recolored by concentric pulse rings that expand
 * outward from the canvas center through the pentagon mesh.
 *
 * Motion: each pentagon samples the palette at (distance-to-center · ringScale −
 * loopPhase), so colored rings emanate from the middle and ripple outward,
 * seamlessly looping. The pentagon geometry is fixed — distinct from breathing
 * scale (no geometry change) and from the diagonal color wave (radial vs. linear).
 */
// scheme-mode: gradient — pentagons sample a radial position along the palette
export const cairoPentagonPulse: PatternGenerator = {
  name: 'cairo-pentagon-pulse',
  displayName: 'Cairo Pentagon Pulse',
  description: 'The Cairo pentagonal tiling recolored by concentric pulse rings that expand outward from the canvas center through the pentagon mesh',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 1, composite_4_p75_ms: 2 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const ringScale = getParam(options, paramDefs, 'ringScale') / 10;
    const pulseCycles = Math.round(getParam(options, paramDefs, 'pulseCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Granularity scales the square block that holds 4 pentagons.
    const block = Math.max(20, Math.round(48 * granularity));
    const cols = Math.ceil(width / block) + 4;
    const rows = Math.ceil(height / block) + 4;

    const phase = loopPhase(options.timeSec, 4, pulseCycles);
    const sweep = phase / (2 * Math.PI);
    const cx0 = width / 2;
    const cy0 = height / 2;
    const maxDist = Math.hypot(width, height) / 2 + 1;

    const sampleColor = (t: number): string => {
      const u = ((t % 1) + 1) % 1;
      const scaled = u * palette.length;
      const lo = Math.floor(scaled) % palette.length;
      const hi = (lo + 1) % palette.length;
      return lerpColor(palette[lo], palette[hi], scaled - Math.floor(scaled));
    };

    // One Cairo block = a square subdivided into 4 congruent pentagons meeting
    // at the block center, each pointing toward a different edge.
    const drawPentagon = (ox: number, oy: number, q: number): void => {
      const m = block / 2;
      const k = block * 0.28; // notch depth toward the center
      // Verts for the "north" pentagon, rotated by q quarter-turns.
      const local: Array<[number, number]> = [
        [-m, -m],
        [m, -m],
        [m - k, 0],
        [0, 0],
        [-m + k, 0],
      ];
      ctx.beginPath();
      for (let i = 0; i < local.length; i++) {
        let [lx, ly] = local[i];
        for (let r = 0; r < q; r++) {
          const nx = -ly;
          const ny = lx;
          lx = nx;
          ly = ny;
        }
        const px = ox + m + lx;
        const py = oy + m + ly;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
    };

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const ox = col * block;
        const oy = row * block;
        const bcx = ox + block / 2;
        const bcy = oy + block / 2;
        const dist = Math.hypot(bcx - cx0, bcy - cy0) / maxDist;
        for (let q = 0; q < 4; q++) {
          ctx.fillStyle = sampleColor(dist * ringScale + q * 0.08 - sweep);
          drawPentagon(ox, oy, q);
        }
      }
    }
  },
};
