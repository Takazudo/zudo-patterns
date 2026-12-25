import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
  {
    type: 'slider',
    key: 'complexity',
    label: 'Panel Complexity',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 4,
  },
];

// scheme-mode: indexed
export const opusSectile: PatternGenerator = {
  name: 'opus-sectile',
  displayName: 'Opus Sectile Inlay',
  description:
    'Large cut-stone inlay where shaped marble pieces form whole figured panels, geometric interlace and floral medallions assembled from precisely fitted colored slabs.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const complexity = Math.round(getParam(options, paramDefs, 'complexity'));

    const cell = Math.max(24, (Math.max(width, height) / 3) / granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Consume rand unconditionally for color offset
    const colorOffset = Math.floor(rand() * fgColors.length);

    const palette = options.colorScheme.palette;
    const pick = (i: number): string => palette[wrapIndex(i + colorOffset, palette.length - 1) + 1];

    ctx.lineCap = 'round';
    ctx.lineJoin = 'miter';
    ctx.lineWidth = Math.max(1, cell * 0.018);
    ctx.strokeStyle = palette[0]; // bg as grout line

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const bx = col * cell + ox;
        const by = row * cell + oy;
        const cx = bx + cell / 2;
        const cy = by + cell / 2;
        if (cx < -cell * 2 || cx > width + cell * 2) continue;
        if (cy < -cell * 2 || cy > height + cell * 2) continue;

        const r = cell * 0.46;
        const sections = complexity;

        // Draw a geometric medallion made of fitted inlay pieces
        // Outer frame border piece
        ctx.fillStyle = pick((row + col) % palette.length);
        ctx.beginPath();
        ctx.rect(bx + cell * 0.04, by + cell * 0.04, cell * 0.92, cell * 0.92);
        ctx.fill();
        ctx.stroke();

        // Radial inlay sections (like pie slices forming a star)
        for (let s = 0; s < sections * 2; s++) {
          const a0 = (s / (sections * 2)) * Math.PI * 2 - Math.PI / 4;
          const a1 = ((s + 1) / (sections * 2)) * Math.PI * 2 - Math.PI / 4;
          const aMid = (a0 + a1) / 2;

          // Outer trapezoid piece from ring r*0.38 to r*0.9
          const innerR = r * 0.38;
          const outerR = r * 0.9;

          ctx.beginPath();
          ctx.moveTo(cx + Math.cos(a0) * innerR, cy + Math.sin(a0) * innerR);
          ctx.lineTo(cx + Math.cos(a0) * outerR, cy + Math.sin(a0) * outerR);
          ctx.arc(cx, cy, outerR, a0, a1);
          ctx.lineTo(cx + Math.cos(a1) * innerR, cy + Math.sin(a1) * innerR);
          ctx.arc(cx, cy, innerR, a1, a0, true);
          ctx.closePath();
          ctx.fillStyle = pick(s + (row * cols + col) * 3);
          ctx.fill();
          ctx.stroke();

          // Inner ring segment
          const innerR2 = r * 0.18;
          const outerR2 = r * 0.35;
          ctx.beginPath();
          ctx.moveTo(cx + Math.cos(aMid - 0.15) * innerR2, cy + Math.sin(aMid - 0.15) * innerR2);
          ctx.lineTo(cx + Math.cos(aMid - 0.15) * outerR2, cy + Math.sin(aMid - 0.15) * outerR2);
          ctx.arc(cx, cy, outerR2, aMid - 0.15, aMid + 0.15);
          ctx.lineTo(cx + Math.cos(aMid + 0.15) * innerR2, cy + Math.sin(aMid + 0.15) * innerR2);
          ctx.arc(cx, cy, innerR2, aMid + 0.15, aMid - 0.15, true);
          ctx.closePath();
          ctx.fillStyle = pick(s + 2 + (row * cols + col) * 3);
          ctx.fill();
          ctx.stroke();
        }

        // Central circular piece
        ctx.beginPath();
        ctx.arc(cx, cy, r * 0.16, 0, Math.PI * 2);
        ctx.fillStyle = pick((row + col + 1) % palette.length);
        ctx.fill();
        ctx.stroke();
      }
    }
  },
};
