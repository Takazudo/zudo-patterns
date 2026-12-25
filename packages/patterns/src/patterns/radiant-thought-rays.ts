import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Diameter of one radiant thought bubble before granularity.
  { type: 'slider', key: 'bubbleSize', label: 'Bubble Size', min: 70, max: 220, step: 4, defaultValue: 130 },
  // Number of short radiating rays emitted around the rim (interior monologue cue).
  { type: 'slider', key: 'rays', label: 'Ray Count', min: 10, max: 30, step: 1, defaultValue: 18 },
  // Ray length as a fraction of the bubble radius.
  { type: 'slider', key: 'rayLength', label: 'Ray Length', min: 0.18, max: 0.55, step: 0.02, defaultValue: 0.34 },
  colorOffsetParam(),
  // Granularity divides the bubble size: higher = smaller, denser thought bursts.
  granularityParam({ label: 'Burst Density' }),
];

/**
 * Radiant Thought Rays — a tail-less thought-bubble motif: a clean open circle
 * ringed by short radiating rays (the "interior speech" / sudden-realization
 * burst). No pointer tail, by design. The disc interior stays OPEN (bg) with a
 * colored rim and surrounding spokes so photo/text reads through the center.
 */
// scheme-mode: semantic — bg interior disc, fg rim + radiating rays
export const radiantThoughtRays: PatternGenerator = {
  name: 'radiant-thought-rays',
  displayName: 'Radiant Thought Rays',
  description: 'Tail-less thought bubbles ringed by short radiating interior-speech rays',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const bubbleSize = getParam(options, paramDefs, 'bubbleSize') / granularity;
    const rays = Math.round(getParam(options, paramDefs, 'rays'));
    const rayLength = getParam(options, paramDefs, 'rayLength');
    const colorOffset = Math.floor(getParam(options, paramDefs, 'colorOffset'));

    const r = bubbleSize / 2;
    const rayMax = r * (1 + rayLength + 0.1);
    const cell = Math.max(26, rayMax * 1.55);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const jx = (rand() - 0.5) * cell * 0.4;
        const jy = (rand() - 0.5) * cell * 0.4;
        const phase = rand() * Math.PI * 2;
        const colorIdx = (Math.floor(rand() * fgColors.length) + colorOffset) % fgColors.length;

        const cx = col * cell + cell / 2 + jx;
        const cy = row * cell + cell / 2 + jy;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const color = fgColors[colorIdx];
        ctx.strokeStyle = color;
        ctx.lineCap = 'round';

        // Radiating rays around the rim — short spokes pointing outward.
        ctx.lineWidth = Math.max(1, r * 0.06);
        const inner = r * 1.08;
        const outer = r * (1.08 + rayLength);
        ctx.beginPath();
        for (let k = 0; k < rays; k++) {
          const a = phase + (k / rays) * Math.PI * 2;
          const ca = Math.cos(a);
          const sa = Math.sin(a);
          ctx.moveTo(cx + ca * inner, cy + sa * inner);
          ctx.lineTo(cx + ca * outer, cy + sa * outer);
        }
        ctx.stroke();

        // Open disc: bg fill + colored rim.
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fillStyle = bg;
        ctx.fill();
        ctx.lineWidth = Math.max(1, r * 0.08);
        ctx.stroke();
      }
    }
  },
};
