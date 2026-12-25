import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lighten, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'tiles',
    label: 'Tile Density',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 9,
  },
  {
    type: 'slider',
    key: 'sheenWidth',
    label: 'Sheen Width',
    min: 0.15,
    max: 0.6,
    step: 0.05,
    defaultValue: 0.3,
  },
  {
    type: 'slider',
    key: 'sweepCycles',
    label: 'Sweep Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * gilt-sheen-sweep — a gilded mosaic of square gold-leaf tesserae over which a
 * diagonal band of bright highlight sweeps, lighting each tile as the sheen
 * crosses it (the way raking light travels over a gilded Byzantine wall). The
 * sweep position is a sawtooth of loopPhase wrapped to [0,1) so it is seamless;
 * a base offset means t=0 already shows the band partway across.
 */
// scheme-mode: indexed — tesserae cycle through fgColors, lit by a moving sheen
export const giltSheenSweep: PatternGenerator = {
  name: 'gilt-sheen-sweep',
  displayName: 'Gilt Sheen Sweep',
  description:
    'A mosaic of gold-leaf tesserae across which a diagonal band of raking highlight travels, kindling each square as the sheen passes, like light over a gilded Byzantine wall.',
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
    const tiles = Math.round(getParam(options, paramDefs, 'tiles'));
    const sheenWidth = getParam(options, paramDefs, 'sheenWidth');
    const sweepCycles = Math.round(getParam(options, paramDefs, 'sweepCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const phase = loopPhase(options.timeSec, 4, sweepCycles);
    // Sawtooth in [0,1): integer cycles → wraps cleanly. +0.18 offsets the band
    // so the still frame already has the sheen partway across.
    const sweep = ((phase / (Math.PI * 2)) + 0.18) % 1;

    const cell = (Math.min(width, height) / tiles) * (1 / granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const gap = Math.max(1, cell * 0.08);

    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const x = c * cell + ox;
        const y = r * cell + oy;
        const idx = (c + r) % palette.length;
        const base = palette[idx < 0 ? idx + palette.length : idx];

        // Diagonal coordinate of this tile's centre, normalised to [0,1).
        const dpos = (((c + r) % (cols + rows)) + (cols + rows)) % (cols + rows) / (cols + rows);
        // Distance from the moving sheen line, wrapped onto the [0,1) ring.
        let d = Math.abs(dpos - sweep);
        d = Math.min(d, 1 - d);
        const lit = d < sheenWidth ? 1 - d / sheenWidth : 0;

        ctx.fillStyle = lit > 0 ? lighten(base, 0.15 + 0.55 * lit) : base;
        ctx.fillRect(x + gap / 2, y + gap / 2, cell - gap, cell - gap);
        // Bright specular core where the sheen peaks.
        if (lit > 0.6) {
          ctx.fillStyle = withAlpha('#ffffff', (lit - 0.6) * 1.2);
          ctx.fillRect(x + cell * 0.3, y + cell * 0.3, cell * 0.4, cell * 0.4);
        }
      }
    }
  },
};
