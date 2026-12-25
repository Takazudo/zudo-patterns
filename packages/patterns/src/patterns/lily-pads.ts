import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'padScale',
    label: 'Pad Size',
    type: 'slider',
    min: 0.3,
    max: 0.8,
    step: 0.02,
    defaultValue: 0.55,
  },
  {
    key: 'notch',
    label: 'Notch Width',
    type: 'slider',
    min: 0.1,
    max: 0.6,
    step: 0.02,
    defaultValue: 0.32,
  },
  {
    key: 'jitter',
    label: 'Pad Scatter',
    type: 'slider',
    min: 0,
    max: 0.8,
    step: 0.05,
    defaultValue: 0.5,
  },
  colorOffsetParam(),
];

/**
 * Lily Pads — scattered lily-pad discs, each a filled circle with a radial
 * wedge notch cut out and a subtle rim highlight, jittered within a loose grid
 * so they float like pads on a pond.
 */
// scheme-mode: semantic — bg pond + pad discs from fg pool
export const lilyPads: PatternGenerator = {
  name: 'lily-pads',
  displayName: 'Lily Pads',
  description: 'Round lily-pad discs, each with a small wedge cut out, scattered across the surface as if floating on a pond',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { width, height } = options;
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const padScale = getParam(options, paramDefs, 'padScale');
    const notch = getParam(options, paramDefs, 'notch');
    const jitter = getParam(options, paramDefs, 'jitter');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const cell = (Math.min(width, height) / 4) * granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Center the lily-pad lattice so granularity scales symmetrically from the canvas center.
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        // Consume rand() unconditionally for PRNG stability.
        const jx = (rand() - 0.5) * cell * jitter;
        const jy = (rand() - 0.5) * cell * jitter;
        const rotation = rand() * Math.PI * 2;
        const sizeJit = 0.8 + rand() * 0.4;
        const colorIdx = Math.floor(rand() * fgColors.length);

        const cx = c * cell + cell / 2 + jx + ox;
        const cy = r * cell + cell / 2 + jy + oy;
        const radius = cell * padScale * 0.5 * sizeJit;
        if (cx < -radius || cx > width + radius || cy < -radius || cy > height + radius) continue;

        const color = fgColors[(colorIdx + colorOffset) % fgColors.length];
        const half = notch * Math.PI; // half-angle of the wedge notch

        // Pad disc with a wedge notch removed.
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.arc(cx, cy, radius, rotation + half, rotation - half + Math.PI * 2);
        ctx.closePath();
        ctx.fill();

        // Rim highlight following the outer edge.
        ctx.strokeStyle = lighten(color, 0.3);
        ctx.lineWidth = Math.max(0.6, radius * 0.06);
        ctx.beginPath();
        ctx.arc(cx, cy, radius * 0.92, rotation + half, rotation - half + Math.PI * 2);
        ctx.stroke();

        // Central vein dot.
        ctx.fillStyle = darken(color, 0.25);
        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(0.5, radius * 0.06), 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
