import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Cell Size',
    type: 'slider',
    min: 28,
    max: 110,
    step: 1,
    defaultValue: 60,
  },
  {
    key: 'teeth',
    label: 'Teeth',
    type: 'slider',
    min: 6,
    max: 16,
    step: 1,
    defaultValue: 10,
  },
  {
    key: 'toothDepth',
    label: 'Tooth Depth',
    type: 'slider',
    min: 0.08,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.18,
  },
  colorOffsetParam(),
  granularityParam(),
];

/**
 * Gear Cog Ring Grid — a lattice of toothed gear rings. Each cell holds a
 * cog: an outer rim with radial teeth and a hollow hub forming a ring.
 */
// scheme-mode: semantic — bg + gear fills from fg pool
export const gearCogRingGrid: PatternGenerator = {
  name: 'gear-cog-ring-grid',
  displayName: 'Gear Cog Ring Grid',
  description: 'Lattice of toothed gear rings with hollow hubs',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseCell = getParam(options, paramDefs, 'cellSize');
    const teeth = Math.max(6, Math.round(getParam(options, paramDefs, 'teeth')));
    const toothDepth = getParam(options, paramDefs, 'toothDepth');
    const colorOffset = Math.floor(getParam(options, paramDefs, 'colorOffset'));
    const cell = baseCell / granularity;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const outer = cell * 0.42;
    const inner = outer * (1 - toothDepth);
    const hub = outer * 0.42;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2;
        const cy = row * cell + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const offset = (Math.floor(rand() * fgColors.length) + colorOffset) % fgColors.length;
        ctx.fillStyle = fgColors[offset % fgColors.length];

        // Cog body: alternating outer/inner radius around the rim.
        const step = (Math.PI * 2) / (teeth * 2);
        ctx.beginPath();
        for (let i = 0; i <= teeth * 2; i++) {
          const a = i * step;
          const r = i % 2 === 0 ? outer : inner;
          const px = cx + Math.cos(a) * r;
          const py = cy + Math.sin(a) * r;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();

        // Hollow hub punched back to the background → ring shape.
        ctx.fillStyle = bg;
        ctx.beginPath();
        ctx.arc(cx, cy, hub, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
