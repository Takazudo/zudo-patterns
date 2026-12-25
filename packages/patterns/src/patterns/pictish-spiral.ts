import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam({ label: 'Scroll Size (Granularity)' }),
  {
    key: 'turns',
    label: 'Scroll Turns',
    type: 'slider',
    min: 1.5,
    max: 4,
    step: 0.25,
    defaultValue: 2.5,
  },
  {
    key: 'strandWidth',
    label: 'Strand Width',
    type: 'slider',
    min: 0.04,
    max: 0.16,
    step: 0.01,
    defaultValue: 0.08,
  },
];

/**
 * Pictish Spiral — Pictish double-spiral S-scrolls connected in rows. Each tile
 * draws two opposed Archimedean spirals joined into an S-scroll, and adjacent
 * tiles link end-to-end producing a continuous running spiral frieze.
 */
// scheme-mode: semantic — bg + S-scroll strands from fg pool
export const pictishSpiral: PatternGenerator = {
  name: 'pictish-spiral',
  displayName: 'Pictish Spiral',
  description: 'Pictish double-spiral S-scrolls connected in rows',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const turns = getParam(options, paramDefs, 'turns');
    const strandFactor = getParam(options, paramDefs, 'strandWidth');

    const tile = Math.max(10, (Math.max(width, height) / 5) / granularity);
    const radius = tile * 0.4;
    const strandWidth = Math.max(1, tile * strandFactor);

    const cols = Math.ceil(width / tile) + 4;
    const rows = Math.ceil(height / tile) + 4;

    ctx.lineCap = 'round';
    ctx.lineWidth = strandWidth;

    const drawSpiral = (cx: number, cy: number, dir: number, startAng: number): void => {
      const steps = 40;
      ctx.beginPath();
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        const ang = startAng + dir * t * turns * Math.PI;
        const r = radius * (1 - t * 0.92);
        const px = cx + Math.cos(ang) * r;
        const py = cy + Math.sin(ang) * r;
        if (s === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    };

    for (let row = -2; row < rows; row++) {
      const cy = row * tile + tile / 2;
      for (let col = -2; col < cols; col++) {
        const cx = col * tile + tile / 2;
        const colorIdx = Math.floor(rand() * fgColors.length);
        if (cx < -tile || cx > width + tile || cy < -tile || cy > height + tile) continue;

        ctx.strokeStyle = fgColors[wrapIndex(colorIdx, fgColors.length)];

        // S-scroll: two opposed spirals offset horizontally, joined by a link
        const lx = cx - radius * 0.55;
        const rx = cx + radius * 0.55;
        drawSpiral(lx, cy, 1, Math.PI);
        drawSpiral(rx, cy, -1, 0);
        // connecting link between this tile and the next (continuous frieze)
        ctx.beginPath();
        ctx.moveTo(rx + radius, cy);
        ctx.lineTo((col + 1) * tile + tile / 2 - radius * 0.55 - radius, cy);
        ctx.stroke();
      }
    }
  },
};
