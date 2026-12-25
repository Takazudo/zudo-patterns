import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'waveAngle',
    label: 'Wave Direction',
    min: 0,
    max: 180,
    step: 5,
    defaultValue: 35,
  },
  {
    type: 'slider',
    key: 'waveCycles',
    label: 'Wave Cycles',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * tessellation-color-wave — a flat-top hexagonal tiling whose cells stay fixed
 * while a diagonal color wave travels across the whole tiling, recoloring each
 * hex by its projection onto the wave direction.
 *
 * Motion: each hex samples the palette ramp at (its directional coordinate +
 * loopPhase), so the palette appears to slide across the honeycomb. Geometry is
 * fully static — distinct from rotating/breathing tilings.
 */
// scheme-mode: gradient — hexes sample a moving position along the palette ramp
export const tessellationColorWave: PatternGenerator = {
  name: 'tessellation-color-wave',
  displayName: 'Tessellation Color Wave',
  description: 'A fixed honeycomb tiling across which a diagonal color wave travels, recoloring each hexagon as the palette ramp slides over it',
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
    const waveAngle = getParam(options, paramDefs, 'waveAngle');
    const waveCycles = Math.round(getParam(options, paramDefs, 'waveCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Granularity scales hex size: higher granularity = larger cells.
    const r = Math.max(6, Math.round(16 * granularity));
    const hexW = r * 2;
    const colStep = hexW * 0.75;
    const rowStep = r * Math.sqrt(3);

    const ang = (waveAngle * Math.PI) / 180;
    const dx = Math.cos(ang);
    const dy = Math.sin(ang);
    const span = Math.abs(dx) * width + Math.abs(dy) * height + 1;

    const phase = loopPhase(options.timeSec, 4, waveCycles);
    const sweep = phase / (2 * Math.PI);

    const sampleColor = (t: number): string => {
      const u = ((t % 1) + 1) % 1;
      const scaled = u * palette.length;
      const lo = Math.floor(scaled) % palette.length;
      const hi = (lo + 1) % palette.length;
      return lerpColor(palette[lo], palette[hi], scaled - Math.floor(scaled));
    };

    const cols = Math.ceil(width / colStep) + 4;
    const rows = Math.ceil(height / rowStep) + 4;

    const drawHex = (cx: number, cy: number): void => {
      ctx.beginPath();
      for (let i = 0; i < 6; i++) {
        const a = (Math.PI / 3) * i;
        const px = cx + r * Math.cos(a);
        const py = cy + r * Math.sin(a);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
    };

    for (let col = -2; col < cols; col++) {
      const cx = col * colStep;
      const yOff = col % 2 === 0 ? 0 : rowStep / 2;
      for (let row = -2; row < rows; row++) {
        const cy = row * rowStep + yOff;
        const proj = (cx * dx + cy * dy) / span;
        ctx.fillStyle = sampleColor(proj * 3 - sweep);
        drawHex(cx, cy);
      }
    }
  },
};
