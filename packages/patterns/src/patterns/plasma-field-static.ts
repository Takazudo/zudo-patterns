import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, hexToRgb, rgbToHex } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of sine harmonics summed into the plasma field. More waves = busier,
  // more turbulent field.
  {
    type: 'slider',
    key: 'harmonics',
    label: 'Harmonics',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
  // Phase shift of the sine sum — seed-randomized so each seed lands on a
  // different slice of the field.
  {
    type: 'slider',
    key: 'phase',
    label: 'Phase',
    min: 0,
    max: 6.2832,
    step: 0.01,
    defaultValue: 0,
  },
  // Cell size of the field sampling grid (px before granularity). Smaller = finer
  // plasma resolution.
  {
    type: 'slider',
    key: 'cell',
    label: 'Cell Size',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 4,
  },
  // B-type granularity — folds into the field spatial frequency.
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
];

/**
 * Plasma Field (static) — classic sine-sum demoscene plasma rendered as a still.
 *
 * A smooth scalar field is built from a sum of sine waves of x, y, x+y and
 * radial distance, then mapped through the shuffled fg palette as flowing
 * organic color bands. Granularity folds into the spatial frequency so higher
 * values produce a finer, busier field. Sampled on a coarse cell grid (bounded
 * by width*height) for cheap full-bleed coverage.
 */
// scheme-mode: cyclic — smooth fg ramp over dark bg
export const plasmaFieldStatic: PatternGenerator = {
  name: 'plasma-field-static',
  schemeMode: 'cyclic',
  displayName: 'Plasma Field',
  description: 'Smooth sine-sum demoscene plasma in flowing organic color bands',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const harmonics = getParam(options, paramDefs, 'harmonics');
    const phase = getParam(options, paramDefs, 'phase');
    const cell = getParam(options, paramDefs, 'cell');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Per-harmonic random direction/offset — consumed unconditionally up to the
    // max harmonic count so the PRNG stream stays stable as `harmonics` changes.
    const MAX_HARMONICS = 8;
    const dirs: number[] = [];
    for (let i = 0; i < MAX_HARMONICS; i++) dirs.push(rand() * Math.PI * 2);

    const ramp = fgColors.map((c) => hexToRgb(c));
    const rampLen = ramp.length;

    const minDim = Math.min(width, height);
    const baseFreq = (6.0 * granularity) / minDim;
    const cx = width / 2;
    const cy = height / 2;

    const cols = Math.ceil(width / cell) + 1;
    const rows = Math.ceil(height / cell) + 1;

    for (let row = 0; row < rows; row++) {
      const py = row * cell;
      for (let col = 0; col < cols; col++) {
        const px = col * cell;
        let v = 0;
        for (let h = 0; h < harmonics; h++) {
          const a = dirs[h];
          const fx = Math.cos(a);
          const fy = Math.sin(a);
          const f = baseFreq * (1 + h * 0.6);
          v += Math.sin((px * fx + py * fy) * f + phase + h);
        }
        const dx = px - cx;
        const dy = py - cy;
        v += Math.sin(Math.sqrt(dx * dx + dy * dy) * baseFreq + phase);

        // Map field value (roughly -harmonics-1 .. harmonics+1) to [0,1).
        const t = (v / (harmonics + 1) + 1) / 2;
        const ft = (((t % 1) + 1) % 1) * rampLen;
        const i0 = Math.floor(ft) % rampLen;
        const i1 = (i0 + 1) % rampLen;
        const f = ft - Math.floor(ft);
        const a = ramp[i0];
        const b = ramp[i1];
        ctx.fillStyle = rgbToHex(
          a[0] + (b[0] - a[0]) * f,
          a[1] + (b[1] - a[1]) * f,
          a[2] + (b[2] - a[2]) * f,
        );
        ctx.fillRect(px, py, cell + 1, cell + 1);
      }
    }
  },
};
