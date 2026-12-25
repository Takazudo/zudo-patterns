import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'bandWidth',
    label: 'Shimmer Width',
    min: 10,
    max: 40,
    step: 5,
    defaultValue: 22,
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
 * tessellation-shimmer-sweep — a pointy-top hexagonal tiling held at a fixed
 * base color, lit by a narrow diagonal shimmer band that sweeps across the
 * surface, brightening the hexes it currently overlaps (a metallic-foil glint).
 *
 * Motion: a Gaussian highlight centered on a position driven by loopPhase slides
 * along the canvas diagonal; each hex is lightened proportional to its distance
 * from the band center. Base hue/geometry never change — distinct from full
 * palette waves and from rotation.
 */
// scheme-mode: indexed — hexes hold an fgColor, lightened transiently by the band
export const tessellationShimmerSweep: PatternGenerator = {
  name: 'tessellation-shimmer-sweep',
  displayName: 'Tessellation Shimmer Sweep',
  description: 'A honeycomb tiling lit by a narrow diagonal shimmer band that sweeps across it like a foil glint, brightening only the hexagons it passes over',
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
    const bandWidth = getParam(options, paramDefs, 'bandWidth');
    const sweepCycles = Math.round(getParam(options, paramDefs, 'sweepCycles'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Granularity scales hex size.
    const r = Math.max(6, Math.round(15 * granularity));
    const rowStep = r * 1.5;
    const colStep = r * Math.sqrt(3);

    const ang = Math.PI / 4;
    const dx = Math.cos(ang);
    const dy = Math.sin(ang);
    const span = Math.abs(dx) * width + Math.abs(dy) * height + 1;

    const phase = loopPhase(options.timeSec, 4, sweepCycles);
    const bandPos = (phase / (2 * Math.PI)) % 1; // 0..1 along diagonal
    const sigma = bandWidth / span;

    const cols = Math.ceil(width / colStep) + 4;
    const rows = Math.ceil(height / rowStep) + 4;

    const drawHex = (cx: number, cy: number): void => {
      ctx.beginPath();
      for (let i = 0; i < 6; i++) {
        const a = (Math.PI / 3) * i + Math.PI / 6;
        const px = cx + r * Math.cos(a);
        const py = cy + r * Math.sin(a);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
    };

    for (let row = -2; row < rows; row++) {
      const yOff = row % 2 === 0 ? 0 : colStep / 2;
      const cy = row * rowStep;
      for (let col = -2; col < cols; col++) {
        const cx = col * colStep + yOff;
        const proj = (cx * dx + cy * dy) / span;
        // Wrap-aware distance to the moving band center.
        let d = Math.abs(proj - bandPos);
        d = Math.min(d, 1 - d);
        const glow = Math.exp(-(d * d) / (2 * sigma * sigma));
        const base = palette[(((col + row) % palette.length) + palette.length) % palette.length];
        ctx.fillStyle = glow > 0.02 ? lighten(base, glow * 0.6) : base;
        drawHex(cx, cy);
      }
    }
  },
};
