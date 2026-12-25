import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, darken, withAlpha, createNoise2D } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'sampleStep', label: 'Edge Detail (Granularity)', min: 2, max: 12, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'layerCount', label: 'Paper Layers', min: 3, max: 8, step: 1, defaultValue: 5 },
  { type: 'slider', key: 'amplitude', label: 'Wave Depth', min: 0.05, max: 0.4, step: 0.02, defaultValue: 0.18 },
  { type: 'slider', key: 'edgeShade', label: 'Cut Edge Shadow', min: 0.1, max: 0.5, step: 0.05, defaultValue: 0.3 },
  colorOffsetParam(),
];

/**
 * Papercut layers — stacked sheets of cut paper, each a horizontal band whose
 * top edge is a smooth noise wave. Layers are drawn back-to-front (deepest
 * first) so each upper sheet overlaps the one beneath; a soft drop shadow under
 * each cut edge sells the layered-paper depth. Edge waves are sampled along x
 * at sampleStep px; portions fully offscreen contribute nothing.
 */
// scheme-mode: indexed — layer index -> fg color
export const papercutLayers: PatternGenerator = {
  name: 'papercut-layers',
  displayName: 'Papercut Layers',
  description: 'Stacked cut-paper sheets with wavy shadowed edges',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);
    const noise = createNoise2D(rand);

    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset')) % fgColors.length;
    const rotatedFg = [...fgColors.slice(colorOffset), ...fgColors.slice(0, colorOffset)];

    const sampleStep = getParam(options, paramDefs, 'sampleStep');
    const layerCount = getParam(options, paramDefs, 'layerCount');
    const amplitude = getParam(options, paramDefs, 'amplitude');
    const edgeShade = getParam(options, paramDefs, 'edgeShade');

    const amp = amplitude * height;
    const band = height / (layerCount - 1);

    // Pre-roll wave params over the param MAX (8) so the rand() draw count is
    // constant regardless of layerCount (seedRandomize:false) — keeps the seed
    // stable when the user changes the layer count.
    const MAX_LAYERS = 8;
    const phases: number[] = [];
    const freqs: number[] = [];
    for (let i = 0; i < MAX_LAYERS; i++) {
      phases.push(rand() * 1000);
      freqs.push(1.5 + rand() * 1.5);
    }

    // Back-to-front: bottom-most (largest baseline y) is deepest. Draw deepest
    // first so shallower sheets paint over it.
    for (let i = layerCount - 1; i >= 0; i--) {
      const phase = phases[i];
      const freq = freqs[i];
      const baseY = band * i - band * 0.5;
      const color = rotatedFg[i % rotatedFg.length];

      const edgeAt = (x: number): number =>
        baseY + noise((x / width) * freq + phase, i * 0.7) * amp;

      // Drop shadow under the cut edge (offset down), drawn before the sheet.
      ctx.fillStyle = withAlpha(darken(color, edgeShade + 0.15), 0.4);
      traceSheet(ctx, width, height, sampleStep, (x) => edgeAt(x) + amp * 0.5);
      ctx.fill();

      // The paper sheet itself.
      ctx.fillStyle = color;
      traceSheet(ctx, width, height, sampleStep, edgeAt);
      ctx.fill();
    }
  },
};

function traceSheet(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  step: number,
  edgeAt: (x: number) => number,
): void {
  ctx.beginPath();
  ctx.moveTo(0, edgeAt(0));
  for (let x = step; x <= width; x += step) {
    ctx.lineTo(x, edgeAt(x));
  }
  ctx.lineTo(width, edgeAt(width));
  ctx.lineTo(width, height);
  ctx.lineTo(0, height);
  ctx.closePath();
}
