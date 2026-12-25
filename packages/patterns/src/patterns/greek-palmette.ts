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
    key: 'palmFronds',
    label: 'Palmette Fronds',
    min: 3,
    max: 9,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'strokeWeight',
    label: 'Stroke Weight',
    min: 0.02,
    max: 0.12,
    step: 0.01,
    defaultValue: 0.05,
    advanced: true,
  },
];

// scheme-mode: semantic
export const greekPalmette: PatternGenerator = {
  name: 'greek-palmette',
  displayName: 'Greek Palmette Frieze',
  description:
    'A classical anthemion band of fanned palmettes alternating with curling lotus buds, linked by sweeping tendril volutes along a continuous Hellenic border.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);
    void bg;

    const granularity = getParam(options, paramDefs, 'granularity');
    const palmFronds = Math.round(getParam(options, paramDefs, 'palmFronds'));
    const strokeWeight = getParam(options, paramDefs, 'strokeWeight');

    // Cell width for each motif unit (palmette + lotus alternation)
    const cellW = Math.max(16, (Math.max(width, height) / 5) / granularity);
    const cellH = Math.max(16, cellW * 0.7);

    const { ox, oy } = centeredGridOrigin(width, height, cellW);

    const cols = Math.ceil(width / cellW) + 4;
    const rows = Math.ceil(height / cellH) + 4;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(1, cellW * strokeWeight);

    const pick = (i: number): string => fgColors[wrapIndex(i, fgColors.length)];

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cellW + cellW / 2 + ox;
        const cy = row * cellH + cellH / 2 + oy;
        if (cx < -cellW * 2 || cx > width + cellW * 2) continue;
        if (cy < -cellH * 2 || cy > height + cellH * 2) continue;

        const isPalmette = ((col + row) % 2 + 2) % 2 === 0;
        const colorIdx = Math.floor(rand() * fgColors.length);
        const primary = pick(colorIdx + col + row);
        const secondary = pick(colorIdx + col + row + 2);

        const r = Math.min(cellW, cellH) * 0.42;
        const lw = ctx.lineWidth;

        if (isPalmette) {
          // Fanned palmette — arcing fronds radiating upward
          ctx.strokeStyle = primary;
          ctx.fillStyle = secondary;

          const fronds = palmFronds;
          const spread = Math.PI * 0.85;
          const startA = -Math.PI / 2 - spread / 2;

          for (let f = 0; f < fronds; f++) {
            const t = fronds > 1 ? f / (fronds - 1) : 0.5;
            const angle = startA + t * spread;
            const frondLen = r * (0.6 + 0.4 * Math.sin(t * Math.PI));

            const cpAngle = angle - 0.15;
            const cpR = frondLen * 0.6;

            ctx.beginPath();
            ctx.moveTo(cx, cy + r * 0.2);
            ctx.quadraticCurveTo(
              cx + Math.cos(cpAngle) * cpR,
              cy + Math.sin(cpAngle) * cpR,
              cx + Math.cos(angle) * frondLen,
              cy + Math.sin(angle) * frondLen,
            );
            ctx.stroke();
          }

          // Central stem
          ctx.beginPath();
          ctx.moveTo(cx, cy + r * 0.2);
          ctx.lineTo(cx, cy - r * 0.25);
          ctx.stroke();

          // Base volute scrolls
          ctx.strokeStyle = secondary;
          for (const side of [-1, 1]) {
            ctx.beginPath();
            ctx.arc(cx + side * r * 0.28, cy + r * 0.15, r * 0.13, 0, Math.PI * 1.5, side < 0);
            ctx.stroke();
          }
        } else {
          // Lotus bud — upright closed bud with curling sepals
          ctx.strokeStyle = secondary;
          ctx.fillStyle = primary;

          // Bud body (pointed oval)
          ctx.beginPath();
          ctx.ellipse(cx, cy - r * 0.15, r * 0.22, r * 0.4, 0, 0, Math.PI * 2);
          ctx.stroke();

          // Three bud petals
          for (let p = -1; p <= 1; p++) {
            const pAngle = -Math.PI / 2 + p * 0.35;
            const pLen = r * (0.4 - Math.abs(p) * 0.08);
            ctx.beginPath();
            ctx.moveTo(cx, cy + r * 0.25);
            ctx.quadraticCurveTo(
              cx + p * r * 0.18,
              cy - r * 0.05,
              cx + Math.cos(pAngle) * pLen,
              cy + Math.sin(pAngle) * pLen,
            );
            ctx.stroke();
          }

          // Curling sepals
          ctx.strokeStyle = pick(colorIdx + col + row + 1);
          for (const side of [-1, 1]) {
            ctx.beginPath();
            ctx.arc(cx + side * r * 0.2, cy + r * 0.2, r * 0.12, Math.PI * 0.5, Math.PI * 1.6, side > 0);
            ctx.stroke();
          }
        }

        // Connecting tendril S-scroll between motifs (horizontal link)
        ctx.strokeStyle = pick(colorIdx + 3);
        ctx.lineWidth = Math.max(1, lw * 0.6);
        const linkY = cy + r * 0.25;
        ctx.beginPath();
        ctx.moveTo(cx - cellW / 2, linkY);
        ctx.bezierCurveTo(
          cx - cellW * 0.15, linkY - r * 0.15,
          cx + cellW * 0.15, linkY + r * 0.15,
          cx + cellW / 2, linkY,
        );
        ctx.stroke();
        ctx.lineWidth = lw;
      }
    }
  },
};
