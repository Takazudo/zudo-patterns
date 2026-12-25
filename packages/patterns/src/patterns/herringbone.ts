import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Pattern Granularity Refactor (pgen#2099): relabelled as granularity control (A-type).
  // Table pgen#2095 named this "brickWidth" after the derived quantity, but the actual
  // backing slider is gridDivisions (code: brickW = max/gridDivisions/zoom). Key
  // kept as gridDivisions to avoid orphaning saved compositions. Cited voxel-iso-blocks
  // row (same code shape) as precedent.
  { type: 'slider', key: 'gridDivisions', label: 'Grid Divisions (Granularity)', min: 5, max: 20, step: 1, defaultValue: 10 },
  { type: 'slider', key: 'gapFactor', label: 'Gap Factor', min: 0, max: 0.2, step: 0.01, defaultValue: 0.08 },
  { type: 'slider', key: 'colorVariation', label: 'Color Variation', min: 0, max: 0.3, step: 0.01, defaultValue: 0.15 },
  // Brick aspect ratio (width:height). Default 3 = hardcoded 3:1 ratio.
  // seedRandomize:false — PRNG-neutral.
  { type: 'slider', key: 'brickAspect', label: 'Brick Aspect', min: 1.5, max: 6, step: 0.5, defaultValue: 3, advanced: true },
  // Edge highlight strength. Default 0.15 = hardcoded lighten(color, 0.15).
  { type: 'slider', key: 'highlightStrength', label: 'Highlight Strength', min: 0, max: 0.4, step: 0.01, defaultValue: 0.15, advanced: true },
  // Edge shadow darkness. Default 0.8 = hardcoded darken(color, 0.8).
  { type: 'slider', key: 'shadowStrength', label: 'Shadow Strength', min: 0.5, max: 1, step: 0.01, defaultValue: 0.8, advanced: true },
];

/**
 * Herringbone pattern — Rectangular bricks arranged in V-shaped zigzag.
 * Classic parquet flooring pattern with alternating horizontal and vertical bricks.
 */
// scheme-mode: semantic — bg + herringbone tile colors from fg pool
export const herringbone: PatternGenerator = {
  name: 'herringbone',
  displayName: 'Herringbone',
  description: 'V-shaped zigzag brick arrangement — classic parquet flooring',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    // Brick dimensions
    // Pattern Granularity Refactor (pgen#2099): gridDivisions slider is now the
    // granularity control (A-type). The former / zoom is dropped; at default
    // gridDivisions=10 output is byte-identical to old zoom=1.
    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const brickAspect = getParam(options, paramDefs, 'brickAspect');
    const highlightStrength = getParam(options, paramDefs, 'highlightStrength');
    const shadowStrength = getParam(options, paramDefs, 'shadowStrength');
    const brickW = Math.max(width, height) / gridDivisions;
    const brickH = brickW / brickAspect;

    // Pre-generate per-brick color assignments for determinism
    const unitW = brickW + brickH;
    const unitH = brickH * 2;
    const estCols = Math.ceil(width / unitW) + 6;
    const estRows = Math.ceil(height / unitH) + 6;
    const colorVariationAmount = getParam(options, paramDefs, 'colorVariation');
    const numColorVariations = estCols * estRows * 4 + 64;
    const colorVariations: string[] = [];
    for (let i = 0; i < numColorVariations; i++) {
      const baseColor = fgColors[Math.floor(rand() * fgColors.length)];
      const variation = rand() * colorVariationAmount;
      colorVariations.push(
        rand() < 0.5 ? darken(baseColor, 1 - variation) : lighten(baseColor, variation),
      );
    }

    // Gap between bricks
    const gapFactor = getParam(options, paramDefs, 'gapFactor');
    const gap = brickH * gapFactor;

    const cols = Math.ceil(width / unitW) + 3;
    const rows = Math.ceil(height / unitH) + 3;
    // Center the grid so granularity scales about the canvas center (not top-left).
    // unitW and unitH differ so compute ox/oy independently against their respective steps.
    const canvasCx = width / 2;
    const canvasCy = height / 2;
    const oxW = canvasCx - Math.round(canvasCx / unitW) * unitW;
    const oyH = canvasCy - Math.round(canvasCy / unitH) * unitH;

    ctx.lineWidth = 0.5;

    let colorIdx = 0;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const baseX = col * unitW + oxW;
        const baseY = row * unitH + oyH;

        // Horizontal brick (top of V)
        {
          const bx = baseX;
          const by = baseY;
          const color = colorVariations[colorIdx % colorVariations.length];
          colorIdx++;

          ctx.fillStyle = color;
          ctx.fillRect(bx + gap, by + gap, brickW - gap * 2, brickH - gap * 2);

          // Top edge highlight
          ctx.strokeStyle = lighten(color, highlightStrength);
          ctx.beginPath();
          ctx.moveTo(bx + gap, by + gap);
          ctx.lineTo(bx + brickW - gap, by + gap);
          ctx.stroke();

          // Bottom edge shadow
          ctx.strokeStyle = darken(color, shadowStrength);
          ctx.beginPath();
          ctx.moveTo(bx + gap, by + brickH - gap);
          ctx.lineTo(bx + brickW - gap, by + brickH - gap);
          ctx.stroke();
        }

        // Vertical brick (bottom of V, offset)
        {
          const vx = baseX + brickW;
          const vy = baseY;
          const color = colorVariations[colorIdx % colorVariations.length];
          colorIdx++;

          ctx.fillStyle = color;
          ctx.fillRect(vx + gap, vy + gap, brickH - gap * 2, brickW - gap * 2);

          // Left edge highlight
          ctx.strokeStyle = lighten(color, highlightStrength);
          ctx.beginPath();
          ctx.moveTo(vx + gap, vy + gap);
          ctx.lineTo(vx + gap, vy + brickW - gap);
          ctx.stroke();

          // Right edge shadow
          ctx.strokeStyle = darken(color, shadowStrength);
          ctx.beginPath();
          ctx.moveTo(vx + brickH - gap, vy + gap);
          ctx.lineTo(vx + brickH - gap, vy + brickW - gap);
          ctx.stroke();
        }

        // Second row: shifted V
        {
          const bx2 = baseX + brickH;
          const by2 = baseY + brickH;
          const color = colorVariations[colorIdx % colorVariations.length];
          colorIdx++;

          ctx.fillStyle = color;
          ctx.fillRect(bx2 + gap, by2 + gap, brickW - gap * 2, brickH - gap * 2);

          ctx.strokeStyle = lighten(color, highlightStrength);
          ctx.beginPath();
          ctx.moveTo(bx2 + gap, by2 + gap);
          ctx.lineTo(bx2 + brickW - gap, by2 + gap);
          ctx.stroke();

          ctx.strokeStyle = darken(color, shadowStrength);
          ctx.beginPath();
          ctx.moveTo(bx2 + gap, by2 + brickH - gap);
          ctx.lineTo(bx2 + brickW - gap, by2 + brickH - gap);
          ctx.stroke();
        }

        {
          const vx2 = baseX + brickH + brickW;
          const vy2 = baseY + brickH;
          const color = colorVariations[colorIdx % colorVariations.length];
          colorIdx++;

          ctx.fillStyle = color;
          ctx.fillRect(vx2 + gap, vy2 + gap, brickH - gap * 2, brickW - gap * 2);

          ctx.strokeStyle = lighten(color, highlightStrength);
          ctx.beginPath();
          ctx.moveTo(vx2 + gap, vy2 + gap);
          ctx.lineTo(vx2 + gap, vy2 + brickW - gap);
          ctx.stroke();

          ctx.strokeStyle = darken(color, shadowStrength);
          ctx.beginPath();
          ctx.moveTo(vx2 + brickH - gap, vy2 + gap);
          ctx.lineTo(vx2 + brickH - gap, vy2 + brickW - gap);
          ctx.stroke();
        }
      }
    }
  },
};
