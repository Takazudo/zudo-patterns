import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'shapeDivisions',
    label: 'Shape Divisions',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'misregister',
    label: 'Misregistration',
    min: 0,
    max: 0.6,
    step: 0.02,
    defaultValue: 0.22,
  },
  granularityParam(),
];

/**
 * Riso duo offset — a two-ink risograph look: a grid of large soft circles
 * printed twice in two different inks with a deliberate registration offset, the
 * overlap multiplying into a third tone. Translucent fills emulate riso ink.
 */
// scheme-mode: semantic — two ink layers from fg pool
export const risoDuoOffset: PatternGenerator = {
  name: 'riso-duo-offset',
  displayName: 'Riso Duo Offset',
  description: 'Two-ink risograph circles printed with a registration offset',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const shapeDivisions = getParam(options, paramDefs, 'shapeDivisions');
    const misregister = getParam(options, paramDefs, 'misregister');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.max(width, height) / shapeDivisions) / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const offset = Math.floor(rand() * fgColors.length);
    const inkA = fgColors[offset % fgColors.length];
    const inkB = fgColors[(offset + 2) % fgColors.length];

    // Per-layer registration offset direction from the seed.
    const angA = rand() * Math.PI * 2;
    const angB = rand() * Math.PI * 2;
    const shift = cell * misregister;
    const ax = Math.cos(angA) * shift;
    const ay = Math.sin(angA) * shift;
    const bx = Math.cos(angB) * shift;
    const by = Math.sin(angB) * shift;

    const radius = cell * 0.42;

    const drawLayer = (ink: string, dx: number, dy: number) => {
      ctx.fillStyle = withAlpha(ink, 0.65);
      for (let row = -2; row < rows; row++) {
        for (let col = -2; col < cols; col++) {
          const cx = col * cell + ox + cell / 2 + dx;
          const cy = row * cell + oy + cell / 2 + dy;
          if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;
          ctx.beginPath();
          ctx.arc(cx, cy, radius, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    };

    drawLayer(inkA, ax, ay);
    drawLayer(inkB, bx, by);
  },
};
