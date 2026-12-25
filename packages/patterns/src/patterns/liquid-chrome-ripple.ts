/**
 * liquid-chrome-ripple.ts — rippling liquid-metal sheet (animated GLSL pattern)
 *
 * GLSL Animated Patterns — batch basic-176 (glow-liquid-cosmic, epic pgen#2958).
 *
 * Concentric + interference sine-sum field run through a high-contrast
 * triangle-wave remap so the palette bands read as polished chrome reflections
 * rippling outward. A modulatable `ripplePhase` pushes the ripples and cycles
 * the bands. Hard floor() bucketing keeps the static CPU/GPU outputs identical.
 * The shader contains NO time math — `ripplePhase` is host-resolved per frame.
 *
 * Contract: docs/animated-glsl-pattern-authoring.md
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'liquid-chrome-ripple';
const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;
const BASE_FREQ = 7.0;

const paramDefs: ParamDef[] = [
  // Reflection contrast — sharpness of the chrome bands.
  {
    type: 'slider',
    key: 'contrast',
    label: 'Contrast',
    min: 1,
    max: 6,
    step: 0.1,
    defaultValue: 3,
  },
  // Interference — weight of the off-center secondary ripple source.
  {
    type: 'slider',
    key: 'interference',
    label: 'Interference',
    min: 0,
    max: 1.5,
    step: 0.05,
    defaultValue: 0.8,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────
  {
    type: 'slider',
    key: 'ripplePhase',
    label: 'Ripple Phase',
    min: -6.2832,
    max: 6.2832,
    step: 0.001,
    defaultValue: 0,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  ripplePhase: {
    paramKey: 'ripplePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

/** Triangle wave on [0,1] → [0,1] for crisp metallic bands. */
function tri(x: number): number {
  return Math.abs(((x % 1) + 1) % 1 - 0.5) * 2;
}

/** Chrome ripple field. Mirrors liquid-chrome-ripple.frag. */
function chromeField(
  nx: number,
  ny: number,
  freq: number,
  contrast: number,
  interference: number,
  phase: number,
): number {
  const r1 = Math.sqrt(nx * nx + ny * ny);
  const dx = nx - 0.35;
  const dy = ny + 0.25;
  const r2 = Math.sqrt(dx * dx + dy * dy);
  let v = Math.sin(r1 * freq - phase);
  v += Math.sin(r2 * freq * 1.2 - phase * 0.8) * interference;
  // Normalize to [0,1] then triangle-remap with contrast for chrome banding.
  const n = (v + 1 + interference) / (2 + 2 * interference);
  return tri(n * contrast);
}

// scheme-mode: indexed — the chrome field cycles through palette[0..7]
export const liquidChromeRipple: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Liquid Chrome Ripple',
  description: 'Polished liquid-metal sheet rippling with chrome reflections',
  paramDefs,
  defaultModulations,
  animatable: { defaultDurationMs: 4000, defaultFps: 30, loopable: true },
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.4 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./liquid-chrome-ripple.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const contrast = getParam(options, paramDefs, 'contrast');
      const interference = getParam(options, paramDefs, 'interference');
      const ripplePhase = getParam(options, paramDefs, 'ripplePhase');
      return {
        u_freq: BASE_FREQ * granularity,
        u_contrast: contrast,
        u_interference: interference,
        u_ripplePhase: ripplePhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const contrast = getParam(options, paramDefs, 'contrast');
    const interference = getParam(options, paramDefs, 'interference');
    const freq = BASE_FREQ * granularity;
    const ripplePhase = getParam(options, paramDefs, 'ripplePhase');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const ny = (y - height / 2) / shortEdge;
      for (let x = 0; x < width; x++) {
        const nx = (x - width / 2) / shortEdge;
        const field = chromeField(nx, ny, freq, contrast, interference, ripplePhase);
        const cycled = field + ripplePhase / TWO_PI;
        const bucketRaw = Math.floor(cycled * PALETTE_SIZE);
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
        const [r, g, b] = colors[bucket];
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
