import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'innerRatio',
    label: 'Inner Radius',
    type: 'slider',
    min: 0.3,
    max: 0.6,
    step: 0.01,
    defaultValue: 0.42,
    advanced: true,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): scales cell size.
  granularityParam(),
];

// scheme-mode: semantic
export const sixteenfoldKhatam: PatternGenerator = {
  name: 'sixteenfold-khatam',
  displayName: 'Sixteenfold Khatam',
  description: 'A sixteen-pointed khatam star expanded into its surround of half-stars and kites, the high-order rosette radiating sixteen rays into an Isfahan dome geometry.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const innerRatio = getParam(options, paramDefs, 'innerRatio');

    const cell = Math.max(8, (Math.min(width, height) * 0.30) / granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const outerR = cell * 0.46;
    const innerR = outerR * innerRatio;
    const points = 16;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell * 1.5 || cx > width + cell * 1.5 || cy < -cell * 1.5 || cy > height + cell * 1.5) {
          continue;
        }

        // Draw kite shapes between rays for surround geometry
        for (let i = 0; i < points; i++) {
          const a0 = -Math.PI / 2 + (i * Math.PI * 2) / points;
          const a1 = a0 + Math.PI / points;
          const a2 = a0 + (2 * Math.PI) / points;

          // Kite: center → outer tip → mid inner → outer tip + 1
          ctx.fillStyle = fgColors[(i + 1) % fgColors.length];
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(cx + Math.cos(a0) * outerR, cy + Math.sin(a0) * outerR);
          ctx.lineTo(cx + Math.cos(a1) * innerR, cy + Math.sin(a1) * innerR);
          ctx.lineTo(cx + Math.cos(a2) * outerR, cy + Math.sin(a2) * outerR);
          ctx.closePath();
          ctx.fill();
        }

        // Draw 16-pointed star on top with ray colors
        for (let i = 0; i < points; i++) {
          const a0 = -Math.PI / 2 + (i * Math.PI * 2) / points;
          const a1 = a0 + Math.PI / points;
          const a2 = a0 + (2 * Math.PI) / points;

          ctx.fillStyle = fgColors[i % fgColors.length];
          ctx.beginPath();
          ctx.moveTo(cx + Math.cos(a0) * outerR, cy + Math.sin(a0) * outerR);
          ctx.lineTo(cx + Math.cos(a1) * innerR, cy + Math.sin(a1) * innerR);
          ctx.lineTo(cx + Math.cos(a2) * outerR, cy + Math.sin(a2) * outerR);
          ctx.lineTo(cx, cy);
          ctx.closePath();
          ctx.fill();
        }

        // Draw outline
        ctx.beginPath();
        for (let i = 0; i < points * 2; i++) {
          const angle = -Math.PI / 2 + (i * Math.PI) / points;
          const r = i % 2 === 0 ? outerR : innerR;
          if (i === 0) ctx.moveTo(cx + Math.cos(angle) * r, cy + Math.sin(angle) * r);
          else ctx.lineTo(cx + Math.cos(angle) * r, cy + Math.sin(angle) * r);
        }
        ctx.closePath();
        ctx.strokeStyle = bg;
        ctx.lineWidth = Math.max(0.5, cell * 0.02);
        ctx.stroke();
      }
    }
  },
};
