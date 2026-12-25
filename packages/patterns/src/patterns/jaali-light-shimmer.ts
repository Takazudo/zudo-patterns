import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cells',
    label: 'Lattice Cells',
    min: 4,
    max: 12,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'waveCycles',
    label: 'Light Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * jaali-light-shimmer — a pierced Mughal jaali lattice (overlapping octagon /
 * star fretwork) across which a diagonal band of daylight travels, brightening
 * each pierced opening as the light front sweeps over it, as though sun moves
 * behind a carved marble screen.
 *
 * Motion: the light front's diagonal offset advances by exactly one wavelength
 * per cycle (seamless), so each cell's brightness is a smooth traveling wave.
 * Distinct from jaali-shimmer / jaali-lattice — here a single coherent diagonal
 * LIGHT FRONT sweeps the screen rather than cells twinkling independently.
 */
// scheme-mode: indexed — lattice stroke + lit openings cycle through fgColors
export const jaaliLightShimmer: PatternGenerator = {
  name: 'jaali-light-shimmer',
  displayName: 'Jaali Light Shimmer',
  description: 'A pierced marble jaali screen with a diagonal band of daylight sweeping across it, lighting each carved opening in turn as the sun moves behind the lattice',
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
    const cells = Math.round(getParam(options, paramDefs, 'cells'));
    const waveCycles = Math.round(getParam(options, paramDefs, 'waveCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const cols = Math.max(2, Math.round(cells * granularity));
    const rows = Math.max(2, Math.round((cells * height) / width * granularity));
    const cellW = width / cols;
    const cellH = height / rows;

    const strokeColor = palette[0 % palette.length];
    const litColor = lighten(palette[1 % palette.length], 0.4);

    // Phase offset by 0.5 cycle so t=0 is mid-sweep (avoids half-loop symmetry).
    const phase = loopPhase(options.timeSec, 4, waveCycles) + Math.PI;

    ctx.lineWidth = Math.max(1, Math.min(cellW, cellH) * 0.12);
    ctx.lineJoin = 'round';

    for (let gy = 0; gy < rows; gy++) {
      for (let gx = 0; gx < cols; gx++) {
        const cx = (gx + 0.5) * cellW;
        const cy = (gy + 0.5) * cellH;
        // Diagonal coordinate of the cell, normalised — feeds the traveling wave.
        const diag = (gx + gy) / (cols + rows);
        const lit = (1 + Math.sin(phase - diag * Math.PI * 4)) / 2;

        const rx = cellW * 0.46;
        const ry = cellH * 0.46;

        // Pierced opening — fill the octagon body when lit, like sun coming
        // through. Base openings stay dim.
        const openColor = lit > 0.5 ? litColor : palette[(gx + gy) % palette.length];
        ctx.fillStyle = withAlpha(openColor, 0.18 + 0.72 * lit);
        ctx.beginPath();
        const sides = 8;
        for (let s = 0; s < sides; s++) {
          const a = (s / sides) * Math.PI * 2 + Math.PI / 8;
          const x = cx + Math.cos(a) * rx;
          const y = cy + Math.sin(a) * ry;
          if (s === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.fill();

        // Fretwork stroke outlining the opening.
        ctx.strokeStyle = withAlpha(strokeColor, 0.7);
        ctx.stroke();

        // Connecting star bars between cells (the carved lattice ties).
        ctx.strokeStyle = withAlpha(strokeColor, 0.4 + 0.4 * lit);
        ctx.beginPath();
        ctx.moveTo(cx - rx, cy);
        ctx.lineTo(cx - cellW * 0.5, cy);
        ctx.moveTo(cx, cy - ry);
        ctx.lineTo(cx, cy - cellH * 0.5);
        ctx.stroke();
      }
    }
  },
};
