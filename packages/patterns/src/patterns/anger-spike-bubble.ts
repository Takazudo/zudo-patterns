import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Cell size at granularity 1 — sets the bubble footprint.
  { type: 'slider', key: 'cellSize', label: 'Bubble Size', min: 30, max: 110, step: 1, defaultValue: 60 },
  // Number of small hostile barbs around the round body.
  { type: 'slider', key: 'barbs', label: 'Barb Count', min: 14, max: 40, step: 1, defaultValue: 24 },
  // Barb length as a fraction of body radius (small = angry little teeth).
  { type: 'slider', key: 'barbLength', label: 'Barb Length', min: 0.12, max: 0.4, step: 0.01, defaultValue: 0.18 },
  // Outline stroke width in px (interior open).
  { type: 'slider', key: 'lineWidth', label: 'Outline Width', min: 1, max: 5, step: 0.5, defaultValue: 2 },
  colorOffsetParam(),
  granularityParam({ label: 'Bubble Density' }),
];

/**
 * Anger Spike Bubble — a grid of round speech bubbles each ringed with many
 * small hostile barbs (sawtooth teeth) jutting outward, the manga "furious"
 * balloon. The body interior is left OPEN (stroked only) so a photo and text
 * sit inside; the aggression reads from the dense ring of little spikes.
 */
// scheme-mode: semantic — bg base, fg-colored spiky outlines
export const angerSpikeBubble: PatternGenerator = {
  name: 'anger-spike-bubble',
  displayName: 'Anger Spike Bubble',
  description: 'Round bubbles ringed with small hostile barbs; open interior',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize');
    const barbs = Math.round(getParam(options, paramDefs, 'barbs'));
    // Clamp AFTER the getParam draw so PRNG draw count is unchanged. Floor
    // matches the paramDef `barbLength` min (pgen#3357): tiny barbs collapse the star
    // outline toward a thin near-circle, shrinking the colored area too far.
    const barbLength = Math.max(0.12, getParam(options, paramDefs, 'barbLength'));
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const colorOffset = Math.floor(getParam(options, paramDefs, 'colorOffset'));

    // Tiling: divide cell by granularity (higher = smaller, denser bubbles).
    const cell = Math.max(14, cellSize / granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.lineJoin = 'round';

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const phase = rand() * Math.PI * 2;
        const colorIdx = Math.floor(rand() * fgColors.length);
        const wobble = rand();

        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const inner = cell * 0.32;
        const outer = inner * (1 + barbLength);

        ctx.strokeStyle = fgColors[(colorIdx + colorOffset) % fgColors.length];
        ctx.lineWidth = lineWidth;
        ctx.beginPath();
        const steps = barbs * 2;
        for (let i = 0; i < steps; i++) {
          // Outer barb tips alternate with inner body points; slight per-bubble
          // wobble keeps the teeth from looking machined.
          const r = i % 2 === 0 ? outer * (0.92 + wobble * 0.16) : inner;
          const a = phase + (i / steps) * Math.PI * 2;
          const px = cx + Math.cos(a) * r;
          const py = cy + Math.sin(a) * r;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.stroke();
      }
    }
  },
};
