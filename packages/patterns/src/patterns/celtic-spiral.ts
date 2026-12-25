import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam({ label: 'Tile Size (Granularity)' }),
  {
    key: 'turns',
    label: 'Spiral Turns',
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
    defaultValue: 0.09,
  },
];

/**
 * Celtic Spiral — repeating grid of triple-spiral (triskele) motifs.
 * Each tile draws three logarithmic-spiral arms rotated 120° apart from
 * a shared centre, in alternating palette colors.
 */
// scheme-mode: semantic — bg + triskele arms from fg pool
export const celticSpiral: PatternGenerator = {
  name: 'celtic-spiral',
  displayName: 'Celtic Spiral',
  description: 'A repeating grid of Celtic triskele motifs — three curling arms spiralling out from a shared center like an ancient stone carving',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const turns = getParam(options, paramDefs, 'turns');
    const strandFactor = getParam(options, paramDefs, 'strandWidth');

    const tileSize = (Math.max(width, height) / 6) / granularity;
    const radius = tileSize * 0.42;
    const strandWidth = Math.max(1, tileSize * strandFactor);

    const cols = Math.ceil(width / tileSize) + 4;
    const rows = Math.ceil(height / tileSize) + 4;

    ctx.lineCap = 'round';
    ctx.lineWidth = strandWidth;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * tileSize + tileSize / 2;
        const cy = row * tileSize + tileSize / 2;
        // consume rand() unconditionally for stability
        const colorBase = Math.floor(rand() * fgColors.length);
        if (cx < -tileSize || cx > width + tileSize || cy < -tileSize || cy > height + tileSize) continue;

        for (let arm = 0; arm < 3; arm++) {
          const baseAngle = (arm * 2 * Math.PI) / 3;
          ctx.strokeStyle = fgColors[wrapIndex(colorBase + arm, fgColors.length)];
          ctx.beginPath();
          const steps = 36;
          for (let s = 0; s <= steps; s++) {
            const t = s / steps;
            const ang = baseAngle + t * turns * Math.PI;
            const r = radius * t;
            const px = cx + Math.cos(ang) * r;
            const py = cy + Math.sin(ang) * r;
            if (s === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.stroke();
        }
        // central hub dot
        ctx.fillStyle = fgColors[wrapIndex(colorBase, fgColors.length)];
        ctx.beginPath();
        ctx.arc(cx, cy, strandWidth * 0.6, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
