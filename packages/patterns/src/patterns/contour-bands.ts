import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, createNoise2D, fbm, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

// Modulatable Params audit (pgen#2190, flow-a): all three sliders modulatable.
//   - noiseScale → 'smooth'     (float step; A-type granularity-via-relabel, no
//     `granularity:true` flag, so NOT the 'granularity' profile)
//   - levels     → 'structural' (explicit; see note — judgment call)
//   - octaves    → 'stepped'    (int step; fBm detail-octave count, popping a
//     detail layer in/out reads acceptably as discrete steps)
const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'noiseScale', label: 'Noise Scale (Granularity)', min: 0.002, max: 0.02, step: 0.001, defaultValue: 0.006 },
  // levels quantizes the height field into N flat terraces. Key 'levels' has no
  // STRUCTURAL_KEY_SUBSTRINGS needle (heuristic → 'stepped'), but changing it
  // re-buckets the whole relief map, so pin 'structural' for coarse treatment.
  { type: 'slider', key: 'levels', label: 'Terrace Levels', min: 3, max: 12, step: 1, defaultValue: 6, modulationProfile: 'structural' },
  { type: 'slider', key: 'octaves', label: 'Octaves', min: 2, max: 7, step: 1, defaultValue: 4 },
  // Noise field pan offsets — rng-scalar, drawn once per seed. Exposed so users
  // can scroll through the infinite noise field.
  { type: 'slider', key: 'offsetX', label: 'Noise Offset X', min: 0, max: 1000, step: 1, defaultValue: 500, advanced: true },
  { type: 'slider', key: 'offsetY', label: 'Noise Offset Y', min: 0, max: 1000, step: 1, defaultValue: 500, advanced: true },
  // Color rotation — rng-choice: seed-randomized start index into the shuffled fg pool.
  colorOffsetParam({ key: 'colorOffset', label: 'Color Rotation' }),
  // fbm lacunarity and gain control terrain roughness — hardcoded-const (lacunarity 2,
  // gain 0.5). Defaults preserve the current look.
  { type: 'slider', key: 'lacunarity', label: 'Lacunarity', min: 1.5, max: 3.0, step: 0.1, defaultValue: 2.0, advanced: true },
  { type: 'slider', key: 'gain', label: 'Gain', min: 0.3, max: 0.7, step: 0.05, defaultValue: 0.5, advanced: true },
];

/**
 * Contour bands — a multi-octave fbm height field quantized into N discrete
 * levels, each painted as a flat solid color TERRACE (filled region), giving
 * a stepped relief-map / cartographic-shading look. Distinct from
 * `topographic`, which draws only the thin contour LINES at level boundaries;
 * here the whole interior of each band is filled.
 */
// scheme-mode: semantic — bg + one flat fg pool color per quantized terrace level
export const contourBands: PatternGenerator = {
  name: 'contour-bands',
  displayName: 'Contour Bands',
  description: 'Smooth rolling shapes sliced into flat stepped color bands, like the stacked elevation lines of a topographic map or a terraced hillside',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const noise = createNoise2D(rand);
    const { bg, fgColors } = setupPatternColors(options);

    // noiseScale is the granularity control (pgen#2114): larger scale = finer/coarser bands.
    const noiseScale = getParam(options, paramDefs, 'noiseScale');
    // Granularity Root Point (A-type `noiseScale`): anchor the noise sample scale
    // about the canvas center instead of the top-left. baseNoiseScale is the
    // slider's default; the recenter is a no-op when noiseScale == default.
    const BASE_NOISE_SCALE = 0.006;
    const gcx = width / 2;
    const gcy = height / 2;
    const levels = Math.max(2, Math.round(getParam(options, paramDefs, 'levels')));
    const octaves = Math.max(1, Math.round(getParam(options, paramDefs, 'octaves')));

    // Noise pan offsets — now exposed sliders (seedRandomize: true), read via getParam.
    const offsetX = getParam(options, paramDefs, 'offsetX');
    const offsetY = getParam(options, paramDefs, 'offsetY');
    // Color rotation — seed-randomized select: start index into the shuffled fg pool.
    const colorRotation = Math.floor(getParam(options, paramDefs, 'colorOffset')) % fgColors.length;
    // fbm terrain roughness controls — hardcoded-const now exposed.
    const lacunarity = getParam(options, paramDefs, 'lacunarity');
    const gain = getParam(options, paramDefs, 'gain');

    const rotatedFg = [...fgColors.slice(colorRotation), ...fgColors.slice(0, colorRotation)];
    const levelColors: [number, number, number][] = [];
    for (let l = 0; l < levels; l++) {
      // Sample the fg pool across the level range so adjacent terraces differ.
      const idx = Math.floor((l / levels) * rotatedFg.length) % rotatedFg.length;
      levelColors.push(hexToRgb(rotatedFg[idx]));
    }

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const v = fbm(
          noise,
          (x - gcx + offsetX) * noiseScale + gcx * BASE_NOISE_SCALE,
          (y - gcy + offsetY) * noiseScale + gcy * BASE_NOISE_SCALE,
          octaves,
          lacunarity,
          gain,
        );
        // fbm range ~[-1,1] -> [0,1) -> level bucket.
        const norm = Math.min(0.999999, Math.max(0, (v + 1) / 2));
        const level = Math.min(levels - 1, Math.floor(norm * levels));
        const [r, g, b] = levelColors[level];
        const idx = (y * width + x) * 4;
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
