import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'bandWidth',
    label: 'Band Width (Granularity)',
    type: 'slider',
    min: 4,
    max: 22,
    step: 1,
    defaultValue: 9,
  },
  {
    key: 'amplitude',
    label: 'Wave Amplitude',
    type: 'slider',
    min: 4,
    max: 30,
    step: 1,
    defaultValue: 14,
  },
  {
    key: 'wavelength',
    label: 'Wavelength',
    type: 'slider',
    min: 20,
    max: 120,
    step: 2,
    defaultValue: 60,
  },
  colorOffsetParam(),
];

/**
 * Lehariya — the Rajasthani tie-dye of diagonal rippling wave-stripes. Parallel
 * sinuous bands run on the diagonal, each filled with an alternating palette
 * colour, mimicking the resist-dyed cloth folded and bound on the bias.
 */
// scheme-mode: semantic — bg fill + diagonal wave bands cycled from fg pool
export const lehariyaWaves: PatternGenerator = {
  name: 'lehariya-waves',
  displayName: 'Lehariya Waves',
  description: 'Rajasthani lehariya tie-dye rendered as diagonal rippling wave-stripes in alternating palette colours, echoing cloth folded and resist-dyed on the bias.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const bandWidth = getParam(options, paramDefs, 'bandWidth');
    const amplitude = getParam(options, paramDefs, 'amplitude');
    const wavelength = getParam(options, paramDefs, 'wavelength');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const pick = (i: number): string => palette[wrapIndex(i + colorOffset, palette.length)];

    // Diagonal coordinate d = x + y; each band of width `bandWidth` along the
    // wavy diagonal gets a fill colour. We rasterise band index per pixel-ish
    // via stacked filled wave ribbons.
    const diagMax = width + height;
    const bandCount = Math.ceil(diagMax / bandWidth) + 4;
    const step = Math.max(2, Math.floor(wavelength / 12));

    ctx.lineJoin = 'round';
    for (let b = -2; b < bandCount; b++) {
      const baseD = b * bandWidth;
      ctx.fillStyle = pick(b);
      ctx.beginPath();
      // Top edge of ribbon (d = baseD + wave), swept along the perpendicular axis.
      // t = x − y must span −height..+width to cover the full canvas; using just
      // −amplitude as the lower bound leaves the lower-left triangle unreached.
      let first = true;
      for (let t = -(height + amplitude); t <= width + amplitude; t += step) {
        const wave = Math.sin((t / wavelength) * Math.PI * 2) * amplitude;
        const d = baseD + wave;
        // Map (d, t) where d = x + y, t = x - y → x = (d+t)/2, y = (d-t)/2.
        const x = (d + t) / 2;
        const y = (d - t) / 2;
        if (first) { ctx.moveTo(x, y); first = false; } else ctx.lineTo(x, y);
      }
      // Bottom edge (d = baseD + bandWidth + wave), swept back.
      for (let t = width + amplitude; t >= -(height + amplitude); t -= step) {
        const wave = Math.sin((t / wavelength) * Math.PI * 2) * amplitude;
        const d = baseD + bandWidth + wave;
        const x = (d + t) / 2;
        const y = (d - t) / 2;
        ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fill();
    }
  },
};
