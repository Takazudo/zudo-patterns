import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Screen Cell',
    type: 'slider',
    min: 6,
    max: 28,
    step: 1,
    defaultValue: 12,
  },
  {
    key: 'rampAngle',
    label: 'Tone Sweep Angle',
    type: 'slider',
    min: 0,
    max: 180,
    step: 5,
    defaultValue: 45,
  },
  {
    // Spread of the clustered-dot threshold matrix across the tonal range.
    // Lower = harder posterized steps; higher = smoother dot growth.
    key: 'toneSpread',
    label: 'Tone Spread',
    type: 'slider',
    min: 0.4,
    max: 1.6,
    step: 0.05,
    defaultValue: 1,
    advanced: true,
  },
  granularityParam(),
];

/**
 * Clustered-dot ordered dither — the classic printing screen where dots grow
 * outward from each cell's cluster center as the underlying tone darkens.
 * Unlike Bayer's dispersed dither, ink coalesces into solid round dots, so a
 * smooth tonal sweep reads as a true halftone screen of swelling spots.
 */
// scheme-mode: semantic — bg + clustered dot ink from fg pool
export const clusteredDotDither: PatternGenerator = {
  name: 'clustered-dot-dither',
  displayName: 'Clustered-Dot Dither',
  description:
    'Clustered-dot ordered dither screen: round ink spots swell from each cell center as a tonal sweep darkens, the way newspaper presses render gradients.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = Math.max(3, getParam(options, paramDefs, 'cellSize') / granularity);
    const rampAngle = (getParam(options, paramDefs, 'rampAngle') * Math.PI) / 180;
    const toneSpread = getParam(options, paramDefs, 'toneSpread');

    // Unconditional rand draws: seed which two ink colors sweep across the screen.
    const inkA = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
    const inkB = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Tone sweep direction (linear gradient over the canvas diagonal extent).
    const dx = Math.cos(rampAngle);
    const dy = Math.sin(rampAngle);
    const diag = Math.abs(width * dx) + Math.abs(height * dy) || 1;

    const maxR = (cell / 2) * Math.SQRT2;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;

        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        // Tone value 0..1 along the sweep — drives clustered-dot growth.
        let tone = (cx * dx + cy * dy) / diag;
        tone = Math.min(1, Math.max(0, tone * toneSpread + (1 - toneSpread) * 0.5));

        // Dot radius grows with ink coverage (sqrt keeps perceived tone linear).
        const radius = Math.sqrt(tone) * maxR;
        if (radius < 0.4) continue;

        ctx.fillStyle = tone < 0.5 ? inkA : inkB;
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
