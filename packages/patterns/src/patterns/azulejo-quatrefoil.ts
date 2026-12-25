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
    key: 'quatrefoilSize',
    label: 'Quatrefoil Size',
    min: 0.3,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.6,
  },
];

// scheme-mode: semantic
export const azulejoQuatrefoil: PatternGenerator = {
  name: 'azulejo-quatrefoil',
  displayName: 'Azulejo Quatrefoil Repeat',
  description:
    'Portuguese azulejo tiling where quarter-motifs in four corners meet to form interlocking quatrefoil medallions across the wall in cobalt-and-white rhythm.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);
    void bg;

    const granularity = getParam(options, paramDefs, 'granularity');
    const quatrefoilSize = getParam(options, paramDefs, 'quatrefoilSize');

    const tileSize = Math.max(16, (Math.max(width, height) / 4) / granularity);
    const lobeR = tileSize * quatrefoilSize * 0.5;

    const { ox, oy } = centeredGridOrigin(width, height, tileSize);
    const cols = Math.ceil(width / tileSize) + 4;
    const rows = Math.ceil(height / tileSize) + 4;

    const pick = (i: number): string => fgColors[wrapIndex(i, fgColors.length)];

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(1, tileSize * 0.025);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const x = col * tileSize + ox;
        const y = row * tileSize + oy;

        if (x < -tileSize * 2 || x > width + tileSize * 2) continue;
        if (y < -tileSize * 2 || y > height + tileSize * 2) continue;

        const colorBase = Math.floor(rand() * fgColors.length);
        const tileColor = pick(colorBase);
        const accentColor = pick(colorBase + 1);
        const outlineColor = pick(colorBase + 2);

        // Draw quarter-circle arcs at each corner — they combine across
        // tile edges to form quatrefoil medallions
        const corners = [
          { cx: x, cy: y, startA: 0, endA: Math.PI / 2 },
          { cx: x + tileSize, cy: y, startA: Math.PI / 2, endA: Math.PI },
          { cx: x + tileSize, cy: y + tileSize, startA: Math.PI, endA: Math.PI * 1.5 },
          { cx: x, cy: y + tileSize, startA: Math.PI * 1.5, endA: Math.PI * 2 },
        ];

        for (let c = 0; c < corners.length; c++) {
          const corner = corners[c];
          ctx.beginPath();
          ctx.moveTo(corner.cx, corner.cy);
          ctx.arc(corner.cx, corner.cy, lobeR, corner.startA, corner.endA);
          ctx.closePath();
          ctx.fillStyle = c % 2 === 0 ? tileColor : accentColor;
          ctx.fill();
          ctx.strokeStyle = outlineColor;
          ctx.stroke();
        }

        // Fill connecting region between lobes (tile body background)
        // Draw subtle corner decorations (small flowers)
        const midX = x + tileSize / 2;
        const midY = y + tileSize / 2;
        const innerR = Math.max(1, tileSize * 0.06);

        ctx.beginPath();
        ctx.arc(midX, midY, innerR, 0, Math.PI * 2);
        ctx.fillStyle = pick(colorBase + 3);
        ctx.fill();

        // Four connecting lines from center
        ctx.strokeStyle = pick(colorBase + 4);
        ctx.lineWidth = Math.max(1, tileSize * 0.018);
        for (let d = 0; d < 4; d++) {
          const angle = (d / 4) * Math.PI * 2 + Math.PI / 4;
          ctx.beginPath();
          ctx.moveTo(midX, midY);
          ctx.lineTo(midX + Math.cos(angle) * lobeR * 0.85, midY + Math.sin(angle) * lobeR * 0.85);
          ctx.stroke();
        }
        ctx.lineWidth = Math.max(1, tileSize * 0.025);
      }
    }
  },
};
