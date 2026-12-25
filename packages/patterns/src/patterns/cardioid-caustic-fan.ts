import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Caustic: connect point i on a circle to point (i·mult) mod N. mult=2 → cardioid.
  { type: 'slider', key: 'multiplier', label: 'Multiplier', min: 2, max: 9, step: 1, defaultValue: 2 },
  // Number of points around the generating circle = chord count.
  { type: 'slider', key: 'pointCount', label: 'Points', min: 60, max: 400, step: 10, defaultValue: 180 },
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 0.3, max: 2.5, step: 0.1, defaultValue: 0.7 },
  // granularity (pgen#2095, B-type) scales the generating-circle radius about center.
  granularityParam({ label: 'Scale' }),
  colorOffsetParam(),
  { type: 'slider', key: 'baseOpacity', label: 'Base Opacity', min: 0.1, max: 0.8, step: 0.05, defaultValue: 0.4, advanced: true },
];

/**
 * Cardioid caustic fan — the string-art caustic formed by connecting point i on a
 * circle to point (i·multiplier) mod N. multiplier=2 traces a cardioid envelope;
 * higher multipliers fan out nephroid/epicycloid caustics.
 */
// scheme-mode: semantic — bg + chord fan from fg pool
export const cardioidCausticFan: PatternGenerator = {
  name: 'cardioid-caustic-fan',
  displayName: 'Cardioid Caustic Fan',
  description: 'String-art caustic chords enveloping a cardioid / nephroid curve',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const multiplier = getParam(options, paramDefs, 'multiplier');
    const pointCount = getParam(options, paramDefs, 'pointCount');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const scale = getParam(options, paramDefs, 'granularity');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const baseOpacity = getParam(options, paramDefs, 'baseOpacity');

    const cx = width / 2;
    const cy = height / 2;
    const R = (Math.min(width, height) / 2) * 0.95 * scale;
    const n = Math.round(pointCount);

    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(0.3, lineWidth * Math.sqrt(scale));
    const baseColorIdx = colorOffset % fgColors.length;

    for (let i = 0; i < n; i++) {
      const a1 = (i / n) * Math.PI * 2;
      const a2 = ((i * multiplier) % n / n) * Math.PI * 2;
      const color = fgColors[(baseColorIdx + (i % fgColors.length)) % fgColors.length];
      const alpha = Math.min(1, baseOpacity + rand() * 0.25);
      ctx.strokeStyle = withAlpha(color, alpha);
      ctx.beginPath();
      ctx.moveTo(cx + R * Math.cos(a1), cy + R * Math.sin(a1));
      ctx.lineTo(cx + R * Math.cos(a2), cy + R * Math.sin(a2));
      ctx.stroke();
    }
  },
};
