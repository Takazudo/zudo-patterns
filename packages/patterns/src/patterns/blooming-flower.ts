import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cols',
    label: 'Columns',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  {
    type: 'slider',
    key: 'petals',
    label: 'Petals per Flower',
    min: 5,
    max: 12,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'bloomCycles',
    label: 'Bloom Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
    // Structural motion-rate choice — kept deterministic so the loop phase is stable.
  },
  granularityParam(),
];

/**
 * blooming-flower — a grid of radial flowers whose petals open from a tight bud
 * and fan fully out, then close again, cycling over the 4s loop. Petals are
 * teardrop wedges drawn around each flower centre; their length and angular
 * spread both grow with the bloom phase.
 *
 * Motion: bloom = ½−½·cos(phase) eases 0→1→0 so t=0 is the closed bud and the
 * loop is seamless; alternate cells are phase-offset so the field breathes
 * unevenly like a real bed of flowers.
 */
// scheme-mode: indexed — petals and centres cycle through fgColors per flower
export const bloomingFlower: PatternGenerator = {
  name: 'blooming-flower',
  displayName: 'Blooming Flower',
  description: 'A grid of radial flowers whose teardrop petals open from a tight bud to a full fan and close again, neighbouring blooms offset in phase',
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
    const cols = Math.round(getParam(options, paramDefs, 'cols'));
    const petals = Math.round(getParam(options, paramDefs, 'petals'));
    const bloomCycles = Math.round(getParam(options, paramDefs, 'bloomCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const phase = loopPhase(options.timeSec, 4, bloomCycles);

    // Granularity sets how many flower rows fit — coarser knob = larger, fewer blooms.
    const cell = width / cols;
    const rows = Math.max(1, Math.ceil(height / cell));
    const maxR = (cell / 2) * 0.9 * Math.min(1.6, granularity);

    let idx = 0;
    for (let r = 0; r < rows + 4; r++) {
      if (r >= rows) break;
      for (let c = 0; c < cols + 4; c++) {
        if (c >= cols) break;
        const cx = cell * (c + 0.5);
        const cy = cell * (r + 0.5);
        // Checkerboard phase offset so the bed breathes unevenly.
        const off = ((r + c) & 1) === 0 ? 0 : Math.PI;
        const bloom = 0.5 - 0.5 * Math.cos(phase + off);
        const petalLen = maxR * (0.25 + 0.75 * bloom);
        const spread = (Math.PI / petals) * (0.4 + 0.6 * bloom);
        const color = palette[idx % palette.length];

        ctx.fillStyle = color;
        for (let p = 0; p < petals; p++) {
          const a = (p / petals) * Math.PI * 2;
          const tipX = cx + Math.cos(a) * petalLen;
          const tipY = cy + Math.sin(a) * petalLen;
          const mid = petalLen * 0.5;
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(cx + Math.cos(a - spread) * mid, cy + Math.sin(a - spread) * mid);
          ctx.lineTo(tipX, tipY);
          ctx.lineTo(cx + Math.cos(a + spread) * mid, cy + Math.sin(a + spread) * mid);
          ctx.closePath();
          ctx.fill();
        }

        // Flower centre — a small disc that swells slightly with the bloom.
        ctx.fillStyle = palette[(idx + 1) % palette.length];
        ctx.beginPath();
        ctx.arc(cx, cy, maxR * 0.18 * (0.6 + 0.4 * bloom), 0, Math.PI * 2);
        ctx.fill();
        idx++;
      }
    }
  },
};
