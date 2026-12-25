import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, getStaticParamKeys, hexToRgb, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'scanline-glitch';
const TWO_PI = Math.PI * 2;

/**
 * Animated GLSL pattern: horizontal scanlines with hash-based per-row
 * displacement, gated by a band that sweeps down the canvas as the motion
 * `phase` advances. The gate uses sin(row + phase) so it loops seamlessly.
 * Same authoring template as plasma.ts.
 */
const paramDefs: ParamDef[] = [
  // Scanline density. Seed-randomized for per-seed variety on the CPU path
  // (the GPU reads its default — documented delta in scanline-glitch.frag).
  { type: 'slider', key: 'rowScale', label: 'Density', min: 30, max: 160, step: 1, defaultValue: 80 },
  // Max horizontal displacement amount.
  { type: 'slider', key: 'amount', label: 'Glitch Amount', min: 0, max: 1, step: 0.02, defaultValue: 0.3 },
  // Gate threshold: higher = narrower, sparser glitch bands.
  { type: 'slider', key: 'threshold', label: 'Threshold', min: -1, max: 1, step: 0.02, defaultValue: 0.3, advanced: true },
  // MOTION param — neutral 0; driven by the default sawtooth LFO below.
  { type: 'slider', key: 'phase', label: 'Phase', min: -6.2832, max: 6.2832, step: 0.001, defaultValue: 0 },
  // Granularity (zoom) knob. Seed-randomizes like any slider (pgen#3474); the
  // granularity:true flag now marks only the zoom-knob identity (render-path
  // oversample compensation), not a randomization exclusion.
  granularityParam(),
];

// One full sawtooth sweep of phase across [0, 2π) per loop = seamless sweep.
const defaultModulations: Record<string, ParamModulation> = {
  phase: {
    paramKey: 'phase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

/** Deterministic [0,1) row hash mirroring the GPU hash21(row, seed). The CPU
 *  and GPU hashes differ in algorithm (allowed parity delta) but both give a
 *  stable per-row pseudo-random displacement. */
function rowHash(row: number, seed: number): number {
  const s = Math.sin(row * 12.9898 + seed * 78.233) * 43758.5453;
  return s - Math.floor(s);
}

// scheme-mode: cyclic
export const scanlineGlitch: PatternGenerator = {
  name: PATTERN_NAME,
  schemeMode: 'cyclic',
  displayName: 'Scanline Glitch',
  description: 'CRT scanlines with sweeping hash-displaced glitch bands over the foreground palette',
  paramDefs,
  defaultModulations,
  animatable: { defaultDurationMs: 6000, defaultFps: 30, loopable: true },
  perfScore: {
    reference: { isolated_p75_ms: 0.3, composite_4_p75_ms: 0.5 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./scanline-glitch.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const rowScale = getParam(options, paramDefs, 'rowScale');
      const density = rowScale / granularity;
      const rowHeight = Math.max(1, options.height / density);
      // Compute center-root phase offset — mirrors centeredGridOrigin in generate().
      const { oy } = centeredGridOrigin(options.width, options.height, rowHeight);
      return {
        u_rowScale: rowScale,
        u_amount: getParam(options, paramDefs, 'amount'),
        u_threshold: getParam(options, paramDefs, 'threshold'),
        u_phase: getParam(options, paramDefs, 'phase'),
        u_granularity: granularity,
        u_oy: oy,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    // Seed-randomize every static (non-motion-offset) key. `phase` is
    // excluded automatically (symmetric motion-offset slider, default 0).
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternColors(options);
    // `bg` is the getRole-resolved hex from setupPatternColors, not palette[0]
    // directly — the cyclic GPU resolver binds slot 0 from getRole too (pgen#4404
    // review fix).
    const bgRgb = hexToRgb(bg) as [number, number, number];
    const fg = fgColors.slice(0, 7).map((hex) => hexToRgb(hex) as [number, number, number]);
    while (fg.length < 7) fg.push(fg[fg.length % Math.max(1, fg.length)] ?? [128, 128, 128]);

    const granularity = getParam(options, paramDefs, 'granularity');
    const rowScale = getParam(options, paramDefs, 'rowScale');
    const amount = getParam(options, paramDefs, 'amount');
    const threshold = getParam(options, paramDefs, 'threshold');
    const phase = getParam(options, paramDefs, 'phase');
    const seed = rand(); // per-seed offset (GPU mirror: u_seed)

    const density = rowScale / granularity;
    const rowHeight = Math.max(1, height / density);

    // Anchor the scanline grid about the canvas CENTER — see pattern-spec §"Granularity Root Point".
    const { oy } = centeredGridOrigin(width, height, rowHeight);

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    // Adaptive step: bigger canvases use bigger blocks to stay cheap on the CPU.
    const step = Math.max(1, Math.round(Math.min(width, height) / 600));

    for (let y = 0; y < height; y += step) {
      const rowF = Math.floor((y - oy) / rowHeight);
      // Glitch gate: a band sweeping down as phase advances; sin keeps it seamless.
      const gate = Math.sin(rowF * 0.6 + phase) >= threshold ? 1 : 0;
      const disp = (rowHash(rowF, seed) * 2 - 1) * amount * gate;
      const withinRow = (y - oy) / rowHeight - rowF; // [0,1) position inside the row
      const gap = withinRow >= 0.85 ? 1 : 0;

      for (let x = 0; x < width; x += step) {
        let xShift = x / width + disp;
        xShift = ((xShift % 1) + 1) % 1; // wrap onto canvas
        const blockF = Math.floor(xShift * 8);
        const slot = ((blockF + rowF) % 7 + 7) % 7;
        const block = fg[slot];

        let r: number, g: number, b: number;
        if (gap) {
          r = Math.round(bgRgb[0] * 0.4);
          g = Math.round(bgRgb[1] * 0.4);
          b = Math.round(bgRgb[2] * 0.4);
        } else {
          r = block[0]; g = block[1]; b = block[2];
        }

        for (let sy = 0; sy < step && y + sy < height; sy++) {
          for (let sx = 0; sx < step && x + sx < width; sx++) {
            const idx = ((y + sy) * width + (x + sx)) * 4;
            data[idx] = r;
            data[idx + 1] = g;
            data[idx + 2] = b;
            data[idx + 3] = 255;
          }
        }
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
