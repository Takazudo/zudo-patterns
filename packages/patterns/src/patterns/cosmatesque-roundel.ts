import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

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
    key: 'ringCount',
    label: 'Ring Count',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 4,
  },
];

// scheme-mode: indexed
export const cosmatesqueRoundel: PatternGenerator = {
  name: 'cosmatesque-roundel',
  displayName: 'Cosmatesque Star Roundel',
  description:
    'Cosmati floor roundels of small marble triangles and stars radiating from a central disc, banded rings of geometric tesserae spiraling outward like a wheel window.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);
    void bg;

    const granularity = getParam(options, paramDefs, 'granularity');
    const ringCount = Math.round(getParam(options, paramDefs, 'ringCount'));

    const cellSize = Math.max(20, (Math.max(width, height) / 3) / granularity);
    const maxR = cellSize * 0.46;

    const { ox, oy } = centeredGridOrigin(width, height, cellSize);
    const cols = Math.ceil(width / cellSize) + 4;
    const rows = Math.ceil(height / cellSize) + 4;

    const pick = (i: number): string => fgColors[wrapIndex(i, fgColors.length)];

    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cellSize + cellSize / 2 + ox;
        const cy = row * cellSize + cellSize / 2 + oy;

        if (cx < -cellSize * 2 || cx > width + cellSize * 2) continue;
        if (cy < -cellSize * 2 || cy > height + cellSize * 2) continue;

        const colorBase = Math.floor(rand() * fgColors.length);

        // Draw concentric rings of tesserae from center outward
        for (let ring = ringCount; ring >= 0; ring--) {
          const outerR = maxR * ((ring + 1) / (ringCount + 1));
          const innerR = ring === 0 ? 0 : maxR * (ring / (ringCount + 1));
          const ringColor = pick(colorBase + ring);

          if (ring === 0) {
            // Central disc
            ctx.beginPath();
            ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
            ctx.fillStyle = ringColor;
            ctx.fill();
            ctx.strokeStyle = pick(colorBase + 1);
            ctx.lineWidth = Math.max(0.5, maxR * 0.02);
            ctx.stroke();
          } else {
            // Ring of alternating triangular/wedge tesserae
            const tessCount = Math.max(4, ring * 6 + 6);
            for (let t = 0; t < tessCount; t++) {
              const a1 = (t / tessCount) * Math.PI * 2;
              const a2 = ((t + 1) / tessCount) * Math.PI * 2;
              const aMid = (a1 + a2) / 2;

              ctx.beginPath();
              ctx.moveTo(cx + Math.cos(a1) * innerR, cy + Math.sin(a1) * innerR);
              ctx.arc(cx, cy, outerR, a1, a2);
              ctx.arc(cx, cy, innerR, a2, a1, true);
              ctx.closePath();

              // Alternate colors for checkerboard tessera look
              ctx.fillStyle = t % 2 === 0 ? ringColor : pick(colorBase + ring + 2);
              ctx.fill();

              ctx.strokeStyle = pick(colorBase + ring + 1);
              ctx.lineWidth = Math.max(0.5, maxR * 0.015);
              ctx.stroke();

              // Star point accent at outer midpoint of alternating tesserae
              if (t % 2 === 0 && ring === ringCount) {
                const starR = outerR * 1.08;
                const sLen = Math.max(1, (outerR - innerR) * 0.3);
                ctx.beginPath();
                ctx.moveTo(cx + Math.cos(aMid) * outerR, cy + Math.sin(aMid) * outerR);
                ctx.lineTo(cx + Math.cos(aMid) * (outerR + sLen), cy + Math.sin(aMid) * (outerR + sLen));
                void starR;
                ctx.strokeStyle = ringColor;
                ctx.lineWidth = Math.max(1, maxR * 0.03);
                ctx.stroke();
              }
            }
          }
        }

        // Outer circle border
        ctx.beginPath();
        ctx.arc(cx, cy, maxR, 0, Math.PI * 2);
        ctx.strokeStyle = pick(colorBase);
        ctx.lineWidth = Math.max(1, maxR * 0.035);
        ctx.stroke();
      }
    }
  },
};
