import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, lighten, createNoise2D } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'sampleStep', label: 'Ridge Detail (Granularity)', min: 2, max: 12, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'duneCount', label: 'Dune Ridges', min: 4, max: 14, step: 1, defaultValue: 8 },
  { type: 'slider', key: 'rollScale', label: 'Roll Scale', min: 1, max: 5, step: 0.25, defaultValue: 2.5 },
  { type: 'slider', key: 'shadeDepth', label: 'Crest Shading', min: 0.1, max: 0.5, step: 0.05, defaultValue: 0.3 },
  colorOffsetParam(),
];

/**
 * Dune relief bands — rolling sand-dune ridges stacked toward the horizon. Each
 * ridge is a noise-warped wave band shaded with a top-lit gradient (crest
 * bright, trough dark) so the field reads as a relief of dunes. Ridges are drawn
 * back-to-front (farthest, highest baseline first) so nearer dunes overlap the
 * crests behind them, building the sense of depth. Wave sampled along x.
 */
// scheme-mode: indexed — ridge index -> fg color
export const duneReliefBands: PatternGenerator = {
  name: 'dune-relief-bands',
  displayName: 'Dune Relief Bands',
  description: 'Layered noise-warped sand dune ridges with crest shading',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);
    const noise = createNoise2D(rand);

    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset')) % fgColors.length;
    const rotatedFg = [...fgColors.slice(colorOffset), ...fgColors.slice(0, colorOffset)];

    const sampleStep = getParam(options, paramDefs, 'sampleStep');
    const duneCount = getParam(options, paramDefs, 'duneCount');
    const rollScale = getParam(options, paramDefs, 'rollScale');
    const shadeDepth = getParam(options, paramDefs, 'shadeDepth');

    const band = height / (duneCount - 1);
    const amp = band * 0.9;

    // Pre-roll wave params over the param MAX (14) so the rand() draw count is
    // constant regardless of duneCount (seedRandomize:false) — keeps the seed
    // stable when the user changes the ridge count.
    const MAX_DUNES = 14;
    const phases: number[] = [];
    const freqs: number[] = [];
    for (let i = 0; i < MAX_DUNES; i++) {
      phases.push(rand() * 1000);
      freqs.push(rollScale * (0.7 + rand() * 0.6));
    }

    // Back-to-front: farthest ridge (smallest index, top) drawn first.
    for (let i = 0; i < duneCount; i++) {
      const phase = phases[i];
      const freq = freqs[i];
      const baseY = band * i;
      const color = rotatedFg[i % rotatedFg.length];

      const crestAt = (x: number): number =>
        baseY + noise((x / width) * freq + phase, i * 0.9) * amp;

      // Trough fill (darker base) then a lit crest highlight band.
      ctx.fillStyle = darken(color, shadeDepth);
      traceDune(ctx, width, height, sampleStep, crestAt);
      ctx.fill();

      // Crest highlight: a thin lit band just below the ridge line.
      ctx.fillStyle = lighten(color, shadeDepth);
      ctx.beginPath();
      ctx.moveTo(0, crestAt(0));
      for (let x = sampleStep; x <= width; x += sampleStep) ctx.lineTo(x, crestAt(x));
      ctx.lineTo(width, crestAt(width));
      for (let x = width; x >= 0; x -= sampleStep) ctx.lineTo(x, crestAt(x) + amp * 0.35);
      ctx.closePath();
      ctx.fill();
    }
  },
};

function traceDune(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  step: number,
  crestAt: (x: number) => number,
): void {
  ctx.beginPath();
  ctx.moveTo(0, crestAt(0));
  for (let x = step; x <= width; x += step) ctx.lineTo(x, crestAt(x));
  ctx.lineTo(width, crestAt(width));
  ctx.lineTo(width, height);
  ctx.lineTo(0, height);
  ctx.closePath();
}
