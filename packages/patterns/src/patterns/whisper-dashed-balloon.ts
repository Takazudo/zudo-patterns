import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Cell size at granularity 1 — sets the bubble footprint.
  { type: 'slider', key: 'cellSize', label: 'Bubble Size', min: 34, max: 120, step: 1, defaultValue: 68 },
  // Dash segment length in px (the visible part of the dashed outline).
  { type: 'slider', key: 'dashLength', label: 'Dash Length', min: 2, max: 12, step: 0.5, defaultValue: 5 },
  // Gap length in px between dashes (larger = sparser, quieter whisper).
  { type: 'slider', key: 'gapLength', label: 'Dash Gap', min: 2, max: 14, step: 0.5, defaultValue: 5 },
  // Outline stroke width in px (interior open).
  { type: 'slider', key: 'lineWidth', label: 'Outline Width', min: 1, max: 4, step: 0.25, defaultValue: 1.5 },
  colorOffsetParam(),
  granularityParam({ label: 'Bubble Density' }),
];

/**
 * Whisper Dashed Balloon — rounded speech bubbles drawn with a DASHED outline,
 * the manga convention for a hushed / whispered line. The dotted-dash perimeter
 * keeps the balloon present but quiet, and the interior is left fully OPEN so a
 * photo and text show through. A small dashed tail nub hints at the speaker.
 */
// scheme-mode: semantic — bg base, fg-colored dashed outlines
export const whisperDashedBalloon: PatternGenerator = {
  name: 'whisper-dashed-balloon',
  displayName: 'Whisper Dashed Balloon',
  description: 'Hushed speech bubbles drawn as dashed outlines with open interiors',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize');
    const dashLength = getParam(options, paramDefs, 'dashLength');
    const gapLength = getParam(options, paramDefs, 'gapLength');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const colorOffset = Math.floor(getParam(options, paramDefs, 'colorOffset'));

    // Tiling: divide cell by granularity (higher = smaller, denser bubbles).
    const cell = Math.max(16, cellSize / granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.setLineDash([dashLength, gapLength]);

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const dashOffset = rand() * (dashLength + gapLength);
        const colorIdx = Math.floor(rand() * fgColors.length);
        const aspect = 0.78 + rand() * 0.3;

        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const rx = cell * 0.36;
        const ry = rx * aspect;

        ctx.strokeStyle = fgColors[(colorIdx + colorOffset) % fgColors.length];
        ctx.lineWidth = lineWidth;
        ctx.lineDashOffset = dashOffset;

        // Rounded oval body.
        ctx.beginPath();
        ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
        ctx.stroke();

        // Small dashed tail nub at the lower-left — a couple of converging dashes.
        ctx.beginPath();
        ctx.moveTo(cx - rx * 0.45, cy + ry * 0.78);
        ctx.lineTo(cx - rx * 0.75, cy + ry * 1.25);
        ctx.stroke();
      }
    }

    ctx.setLineDash([]);
    ctx.lineDashOffset = 0;
  },
};
