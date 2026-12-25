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
    key: 'petalCount',
    label: 'Petal Count',
    min: 3,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
];

// scheme-mode: semantic
export const mughalButa: PatternGenerator = {
  name: 'mughal-buta',
  displayName: 'Mughal Floral Buta',
  description:
    'Rows of upright Mughal flowering plants, a single symmetric blossom on a slender stem flanked by paired leaves, repeated as in a pietra-dura palace dado.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);
    void bg;

    const granularity = getParam(options, paramDefs, 'granularity');
    const petalCount = Math.round(getParam(options, paramDefs, 'petalCount'));

    const cellW = Math.max(18, (Math.max(width, height) / 4) / granularity);
    const cellH = Math.max(22, cellW * 1.3);

    const { ox, oy } = centeredGridOrigin(width, height, cellW);
    const cols = Math.ceil(width / cellW) + 4;
    const rows = Math.ceil(height / cellH) + 4;

    const pick = (i: number): string => fgColors[wrapIndex(i, fgColors.length)];

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        // Half-drop offset
        const xOff = (row % 2 + 2) % 2 === 1 ? cellW / 2 : 0;
        const cx = col * cellW + cellW / 2 + ox + xOff;
        const cy = row * cellH + cellH / 2 + oy;

        if (cx < -cellW * 2 || cx > width + cellW * 2) continue;
        if (cy < -cellH * 2 || cy > height + cellH * 2) continue;

        const colorBase = Math.floor(rand() * fgColors.length);
        const h = Math.min(cellW, cellH) * 0.45;
        const lw = Math.max(1, cellW * 0.03);

        // Stem
        ctx.strokeStyle = pick(colorBase + 1);
        ctx.lineWidth = Math.max(1, lw);
        ctx.beginPath();
        ctx.moveTo(cx, cy + h * 0.9);
        ctx.lineTo(cx, cy - h * 0.5);
        ctx.stroke();

        // Paired leaves along stem
        for (let l = 0; l < 2; l++) {
          const ly = cy + h * (0.5 - l * 0.4);
          ctx.strokeStyle = pick(colorBase + 2 + l);
          ctx.lineWidth = Math.max(1, lw);
          for (const side of [-1, 1]) {
            ctx.beginPath();
            ctx.moveTo(cx, ly);
            ctx.quadraticCurveTo(
              cx + side * h * 0.35, ly - h * 0.1,
              cx + side * h * 0.3, ly - h * 0.22,
            );
            ctx.stroke();
          }
        }

        // Central blossom
        const br = h * 0.32;
        const blosY = cy - h * 0.55;
        const petalColor = pick(colorBase);
        const centColor = pick(colorBase + 3);

        for (let p = 0; p < petalCount; p++) {
          const angle = (p / petalCount) * Math.PI * 2 - Math.PI / 2;
          const px = cx + Math.cos(angle) * br;
          const py = blosY + Math.sin(angle) * br;
          ctx.beginPath();
          ctx.ellipse(
            (cx + px) / 2, (blosY + py) / 2,
            br * 0.35, br * 0.2,
            angle, 0, Math.PI * 2,
          );
          ctx.fillStyle = p % 2 === 0 ? petalColor : pick(colorBase + 4);
          ctx.fill();
          ctx.strokeStyle = centColor;
          ctx.lineWidth = Math.max(1, lw * 0.7);
          ctx.stroke();
        }

        // Flower center
        ctx.beginPath();
        ctx.arc(cx, blosY, Math.max(2, br * 0.22), 0, Math.PI * 2);
        ctx.fillStyle = centColor;
        ctx.fill();

        // Small bud tip at top of stem
        ctx.beginPath();
        ctx.ellipse(cx, cy - h * 0.85, Math.max(1, br * 0.15), Math.max(2, br * 0.22), 0, 0, Math.PI * 2);
        ctx.fillStyle = pick(colorBase + 1);
        ctx.fill();
      }
    }
  },
};
