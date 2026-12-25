import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, shuffleArray, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';

// Modulation audit (pgen#2185/pgen#2190): all sliders modulatable (expose-all).
// waves → explicit 'structural': it is the wave-SOURCE count (the semantic twin of
// `sourceCount` in wave-interference, which auto-resolves structural via the "count"
// needle) and re-seeds the interference field, but the key "waves" carries no
// STRUCTURAL_KEY_SUBSTRINGS needle, so the heuristic would mis-classify it as 'stepped'.
// frequency → stepped (int; A-type granularity LABEL but no `granularity` flag, so
// NOT 'granularity'). bands → stepped (int; palette-band detail count, heuristic-default).
const paramDefs: ParamDef[] = [
  {
    key: 'waves',
    label: 'Wave Count',
    type: 'slider',
    min: 3,
    max: 9,
    step: 1,
    defaultValue: 5,
    modulationProfile: 'structural',
  },
  {
    // A-type granularity (Pattern Granularity Refactor pgen#2110): this existing
    // seed-randomized slider IS the granularity control (was the former global
    // `zoom` divisor on `freq`). No granularity flag — A-type keeps randomization.
    key: 'frequency',
    label: 'Frequency (Granularity)',
    type: 'slider',
    min: 2,
    max: 18,
    step: 1,
    defaultValue: 7,
  },
  {
    key: 'bands',
    label: 'Palette Bands',
    type: 'slider',
    min: 2,
    max: 7,
    step: 1,
    defaultValue: 5,
  },
  // [rng-scalar] Global wave-fan rotation (0..2π), replaces once-per-render rand() draw (pgen#2460).
  { type: 'slider', key: 'baseAngle', label: 'Fan Rotation', min: 0, max: 6.28, step: 0.05, defaultValue: 0, advanced: true },
];

/**
 * Quasicrystal interference: sum K plane-wave cosines at evenly-spaced angles
 * over the pixel grid, then quantize the summed amplitude into discrete
 * palette bands. With an odd K (5, 7, …) and no rotational symmetry from a
 * single grid, this produces aperiodic quasicrystalline interference —
 * distinct from moire (two grids) and op-art (single grid distortion).
 */
// scheme-mode: semantic — bg base; summed cosine amplitude quantized to fg bands
export const quasicrystalInterference: PatternGenerator = {
  name: 'quasicrystal-interference',
  displayName: 'Quasicrystal Interference',
  description: 'Overlapping ripple waves from several directions interfere into a glowing, never-repeating quasicrystal lattice of banded petals and stars',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternColors(options);

    const waveCount = Math.max(3, Math.round(getParam(options, paramDefs, 'waves')));
    const freqParam = getParam(options, paramDefs, 'frequency');
    const bandCount = Math.max(2, Math.round(getParam(options, paramDefs, 'bands')));

    // Frequency IS the granularity control: spatial frequency in cycles across
    // the canvas (higher → finer interference).
    const freq = freqParam * (Math.PI * 2);
    // Granularity Root Point (A-type `frequency`): anchor the plane-wave phase
    // origin about the canvas center (normalized 0.5, 0.5) instead of the top-left,
    // so increasing frequency tightens the interference symmetrically about center.
    // baseFreq is freq at the slider's default (7); the recenter is a no-op there.
    const baseFreq = 7 * (Math.PI * 2);

    // Global wave-fan rotation (pgen#2460: exposed as slider with seedRandomize:true).
    const baseAngle = getParam(options, paramDefs, 'baseAngle');
    const phases: number[] = [];
    const cosA: number[] = [];
    const sinA: number[] = [];
    for (let k = 0; k < waveCount; k++) {
      phases.push(rand() * Math.PI * 2);
      const angle = baseAngle + (Math.PI * k) / waveCount;
      cosA.push(Math.cos(angle));
      sinA.push(Math.sin(angle));
    }

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const bandRgb: [number, number, number][] = [];
    for (let i = 0; i < bandCount; i++) {
      const idx = Math.floor((i / bandCount) * palette.length) % palette.length;
      bandRgb.push(hexToRgb(palette[idx]));
    }

    const img = ctx.createImageData(width, height);
    const data = img.data;

    // Normalize coordinates to [0, 1] so frequency reads as cycles/canvas.
    const invW = 1 / width;
    const invH = 1 / height;

    for (let y = 0; y < height; y++) {
      const ny = y * invH;
      for (let x = 0; x < width; x++) {
        const nx = x * invW;
        let sum = 0;
        for (let k = 0; k < waveCount; k++) {
          // Plane wave: cos(freq * (x·cosθ + y·sinθ) + phase), with the phase
          // origin recentered about the canvas center (0.5, 0.5). projC is the
          // center's projection on this wave's axis. At freq == baseFreq this
          // reduces to cos(freq * proj + phase) exactly.
          const proj = nx * cosA[k] + ny * sinA[k];
          const projC = 0.5 * cosA[k] + 0.5 * sinA[k];
          sum += Math.cos(freq * (proj - projC) + baseFreq * projC + phases[k]);
        }
        // sum ∈ [-waveCount, waveCount] → normalize to [0, 1].
        const norm = (sum / waveCount + 1) / 2;
        const band = Math.min(bandCount - 1, Math.max(0, Math.floor(norm * bandCount)));
        const [r, g, bl] = bandRgb[band];
        const off = (y * width + x) * 4;
        data[off] = r;
        data[off + 1] = g;
        data[off + 2] = bl;
        data[off + 3] = 255;
      }
    }

    ctx.putImageData(img, 0, 0);

    // Stable extra rand() draw.
    shuffleArray(palette, rand);
  },
};
