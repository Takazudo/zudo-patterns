import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'trailLength',
    label: 'Trail Length',
    min: 10,
    max: 60,
    step: 5,
    defaultValue: 30,
  },
  {
    type: 'slider',
    key: 'lapCount',
    label: 'Laps',
    min: 1,
    max: 3,
    step: 1,
    defaultValue: 1,
  },
  granularityParam(),
];

/**
 * traveling-highlight-hexgrid — a flat dark honeycomb over which a single bright
 * highlight orbits along a Lissajous path, leaving a fading comet trail of lit
 * hexes behind it as it crosses the tiling.
 *
 * Motion: the highlight position is (cos(phase), sin(2·phase)) scaled to the
 * canvas; each hex's brightness is a falloff of its distance to the moving point,
 * so the lit spot glides smoothly. Cells are static — distinct from a full-width
 * shimmer band (point-source vs. line-source) and from global hue marches.
 */
// scheme-mode: indexed — hexes hold a dim fgColor, lit by the passing highlight
export const travelingHighlightHexgrid: PatternGenerator = {
  name: 'traveling-highlight-hexgrid',
  displayName: 'Traveling Highlight Hexgrid',
  description: 'A dark honeycomb tiling crossed by a single bright highlight that orbits along a Lissajous path, lighting each hexagon as it glides past',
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
    const trailLength = getParam(options, paramDefs, 'trailLength');
    const lapCount = Math.round(getParam(options, paramDefs, 'lapCount'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];

    // Granularity scales hex size.
    const r = Math.max(6, Math.round(15 * granularity));
    const colStep = r * 1.5;
    const rowStep = r * Math.sqrt(3);

    const phase = loopPhase(options.timeSec, 4, lapCount);
    const hx = width / 2 + Math.cos(phase) * (width * 0.42);
    const hy = height / 2 + Math.sin(phase * 2) * (height * 0.42);
    const falloff = trailLength + r;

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
        const d = Math.hypot(cx - hx, cy - hy);
        const glow = Math.max(0, 1 - d / falloff);
        const base = palette[(((col + row) % palette.length) + palette.length) % palette.length];
        ctx.fillStyle = glow > 0.01 ? lighten(base, glow * glow * 0.85) : base;
        drawHex(cx, cy);
      }
    }
  },
};
