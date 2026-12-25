import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, getStaticParamKeys, hexToRgb, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'moire-spin';
const TWO_PI = Math.PI * 2;

/**
 * Animated GLSL pattern: two line gratings whose directions differ by the
 * motion `phase`. Their product, thresholded, yields a beating moiré that
 * appears to spin. Same authoring template as plasma.ts.
 *
 *   - `granularity` zoom knob (seed-randomizes like any slider, pgen#3474),
 *   - look sliders shaping the gratings,
 *   - exactly one modulatable MOTION param (`phase`, neutral 0) driven by a
 *     default sawtooth LFO,
 *   - a `gpu` module whose `buildUniforms` mirrors the CPU `generate` math.
 */
const paramDefs: ParamDef[] = [
  // Grating spatial frequency. Seed-randomized for per-seed variety on the CPU
  // path (the GPU reads its default — documented delta in moire-spin.frag).
  { type: 'slider', key: 'frequency', label: 'Frequency', min: 1, max: 8, step: 0.1, defaultValue: 4 },
  // Moiré line thickness / threshold.
  { type: 'slider', key: 'thickness', label: 'Thickness', min: 0, max: 1, step: 0.05, defaultValue: 0.5 },
  // Base orientation of the first grating.
  { type: 'slider', key: 'baseAngle', label: 'Base Angle', min: 0, max: 1, step: 0.01, defaultValue: 0, advanced: true },
  // MOTION param — neutral 0; driven by the default sawtooth LFO below.
  { type: 'slider', key: 'phase', label: 'Phase', min: -6.2832, max: 6.2832, step: 0.001, defaultValue: 0 },
  // Granularity (zoom) knob. Seed-randomizes like any slider (pgen#3474); the
  // granularity:true flag now marks only the zoom-knob identity (render-path
  // oversample compensation), not a randomization exclusion.
  granularityParam(),
];

// One full sawtooth sweep of phase across [0, 2π) per loop = seamless spin.
const defaultModulations: Record<string, ParamModulation> = {
  phase: {
    paramKey: 'phase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// scheme-mode: cyclic
export const moireSpin: PatternGenerator = {
  name: PATTERN_NAME,
  schemeMode: 'cyclic',
  displayName: 'Moiré Spin',
  description: 'Two sets of fine lines slowly rotating over each other, blooming into a swirling moiré shimmer',
  paramDefs,
  defaultModulations,
  animatable: { defaultDurationMs: 6000, defaultFps: 30, loopable: true },
  perfScore: {
    reference: { isolated_p75_ms: 0.3, composite_4_p75_ms: 0.5 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./moire-spin.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      return {
        u_freq: getParam(options, paramDefs, 'frequency'),
        u_thickness: getParam(options, paramDefs, 'thickness'),
        u_baseAngle: getParam(options, paramDefs, 'baseAngle'),
        u_phase: getParam(options, paramDefs, 'phase'),
        u_granularity: granularity,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    // Seed-randomize every static (non-motion-offset) key. `phase` is
    // excluded automatically (symmetric motion-offset slider, default 0).
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternColors(options);
    const bgRgb = hexToRgb(bg) as [number, number, number];
    const fg = fgColors.slice(0, 7).map((hex) => hexToRgb(hex) as [number, number, number]);
    while (fg.length < 7) fg.push(fg[fg.length % Math.max(1, fg.length)] ?? [128, 128, 128]);

    const granularity = getParam(options, paramDefs, 'granularity');
    const freq = getParam(options, paramDefs, 'frequency');
    const thickness = getParam(options, paramDefs, 'thickness');
    const baseAngle = getParam(options, paramDefs, 'baseAngle');
    const phase = getParam(options, paramDefs, 'phase');
    const seedAngle = rand() * TWO_PI; // per-seed offset (GPU mirror: u_seed * 2π)

    const k = (freq * 0.05) / granularity;
    const cx = width / 2;
    const cy = height / 2;

    // Grating 1 fixed direction, grating 2 rotated by phase.
    const a1 = baseAngle * TWO_PI + seedAngle;
    const d1x = Math.cos(a1);
    const d1y = Math.sin(a1);
    const a2 = a1 + phase;
    const d2x = Math.cos(a2);
    const d2y = Math.sin(a2);
    const t = 0.5 + 0.5 * thickness;

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    // Adaptive step: bigger canvases use bigger blocks to stay cheap on the CPU.
    const step = Math.max(1, Math.round(Math.min(width, height) / 600));

    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        const px = x - cx;
        const py = y - cy;
        const g1 = Math.sin((px * d1x + py * d1y) * k);
        const g2 = Math.sin((px * d2x + py * d2y) * k);
        const m = g1 * g2;
        const ink = Math.abs(m) >= t ? 1 : 0;

        let r: number, g: number, b: number;
        if (ink) {
          // Sign of m selects fg slot 1 or 4 (mirror of GPU int(step()*3)).
          const c = fg[m >= 0 ? 3 : 0];
          r = c[0]; g = c[1]; b = c[2];
        } else {
          r = bgRgb[0]; g = bgRgb[1]; b = bgRgb[2];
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
