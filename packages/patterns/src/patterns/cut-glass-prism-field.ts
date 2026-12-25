import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    // A-type granularity: this backing slider IS the granularity control.
    key: 'prismSize',
    label: 'Prism Size (Granularity)',
    type: 'slider',
    min: 6,
    max: 40,
    step: 1,
    defaultValue: 14,
  },
  { key: 'bevelStrength', label: 'Bevel Strength', type: 'slider', min: 0, max: 0.5, step: 0.05, defaultValue: 0.25 },
  { key: 'jitter', label: 'Prism Jitter', type: 'slider', min: 0, max: 0.4, step: 0.02, defaultValue: 0.1, advanced: true },
];

/**
 * Cut-glass prism field — a grid of diamond prisms, each split into four
 * bevel triangles of lit and shadowed tones, like a sheet of cut crystal glass.
 */
// scheme-mode: semantic — bg + prism colors from fg pool
export const cutGlassPrismField: PatternGenerator = {
  name: 'cut-glass-prism-field',
  displayName: 'Cut Glass Prism Field',
  description: 'A grid of beveled diamond prisms catching light like a sheet of cut crystal glass',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    // A-type granularity: cell derived directly from the prismSize slider.
    const cell = Math.max(width, height) / getParam(options, paramDefs, 'prismSize');
    const bevel = getParam(options, paramDefs, 'bevelStrength');
    const jitter = getParam(options, paramDefs, 'jitter');

    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        // Unconditional rand() draws for color + jitter.
        const colorIdx = Math.floor(rand() * fgColors.length);
        const jx = (rand() - 0.5) * cell * jitter;
        const jy = (rand() - 0.5) * cell * jitter;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const px = cx + jx;
        const py = cy + jy;
        const h = cell / 2;
        const base = fgColors[colorIdx % fgColors.length];
        const top = [px, py - h];
        const right = [px + h, py];
        const bottom = [px, py + h];
        const left = [px - h, py];

        // Four bevel triangles, alternating lit/shadow for a faceted look.
        const faces: [number[], number[], string][] = [
          [top, right, lighten(base, bevel)],
          [right, bottom, darken(base, bevel * 0.6)],
          [bottom, left, darken(base, bevel)],
          [left, top, lighten(base, bevel * 0.4)],
        ];
        for (const [a, b, color] of faces) {
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.moveTo(px, py);
          ctx.lineTo(a[0], a[1]);
          ctx.lineTo(b[0], b[1]);
          ctx.closePath();
          ctx.fill();
        }
      }
    }
  },
};
