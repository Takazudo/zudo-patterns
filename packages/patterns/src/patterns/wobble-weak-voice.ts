import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Cell size at granularity 1 — sets the bubble footprint.
  { type: 'slider', key: 'cellSize', label: 'Bubble Size', min: 34, max: 120, step: 1, defaultValue: 66 },
  // Number of wobble lobes around the perimeter (low = floppy, high = ripply).
  { type: 'slider', key: 'lobes', label: 'Wobble Lobes', min: 5, max: 14, step: 1, defaultValue: 8 },
  // Wobble amplitude as a fraction of body radius (how wavy the outline is).
  { type: 'slider', key: 'wobble', label: 'Wobble Amount', min: 0.05, max: 0.3, step: 0.01, defaultValue: 0.16 },
  // Outline stroke width in px (interior open).
  { type: 'slider', key: 'lineWidth', label: 'Outline Width', min: 1, max: 4, step: 0.25, defaultValue: 1.75 },
  colorOffsetParam(),
  granularityParam({ label: 'Bubble Density' }),
];

/**
 * Wobble Weak Voice — speech bubbles drawn with soft, wavy, slightly faded
 * outlines for a weak / trembling / fading voice. Each balloon's perimeter
 * undulates through smooth sinusoidal lobes and is stroked at reduced alpha so
 * it looks unsteady. Interior stays OPEN for photo + text underneath.
 */
// scheme-mode: semantic — bg base, faded fg-colored wavy outlines
export const wobbleWeakVoice: PatternGenerator = {
  name: 'wobble-weak-voice',
  displayName: 'Wobble Weak Voice',
  description: 'Soft wavy faded balloon outlines for weak or trembling speech',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize');
    const lobes = Math.round(getParam(options, paramDefs, 'lobes'));
    const wobble = getParam(options, paramDefs, 'wobble');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const colorOffset = Math.floor(getParam(options, paramDefs, 'colorOffset'));

    // Tiling: divide cell by granularity (higher = smaller, denser bubbles).
    const cell = Math.max(16, cellSize / granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const phase = rand() * Math.PI * 2;
        const colorIdx = Math.floor(rand() * fgColors.length);
        const squish = 0.85 + rand() * 0.3;

        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const base = cell * 0.34;

        ctx.strokeStyle = withAlpha(fgColors[(colorIdx + colorOffset) % fgColors.length], 0.7);
        ctx.lineWidth = lineWidth;
        ctx.beginPath();
        const segs = 64;
        for (let i = 0; i <= segs; i++) {
          const a = (i / segs) * Math.PI * 2;
          // Smooth sinusoidal undulation gives the floppy, weak-voice outline.
          const r = base * (1 + wobble * Math.sin(lobes * a + phase));
          const px = cx + Math.cos(a) * r;
          const py = cy + Math.sin(a) * r * squish;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.stroke();
      }
    }
  },
};
