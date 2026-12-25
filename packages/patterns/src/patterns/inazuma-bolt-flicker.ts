/**
 * inazuma-bolt-flicker.ts — Japanese lightning (inazuma) zigzag key-fret bands
 * with a travelling flicker (animated GLSL pattern).
 *
 * Cultural Patterns +20, Wave 5 — japanese-manga batch-178 (pgen#2991).
 *
 * Inazuma (稲妻) is the angular lightning-bolt motif — a stepped zigzag. The
 * zigzag bands cycle palette colors; a host-resolved `flicker` phase scrolls the
 * bolt and modulates a brightness flash. The shader contains NO time math —
 * `flicker` is host-resolved per frame; default 0 = static.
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

const PATTERN_NAME = 'inazuma-bolt-flicker';
const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ── default 0 (neutral = static). NO time math in shader.
  {
    type: 'slider',
    key: 'flicker',
    label: 'Flicker',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Bolt Scale',
    min: 24,
    max: 200,
    step: 1,
    defaultValue: 72,
  },
  {
    type: 'slider',
    key: 'flashAmp',
    label: 'Flash',
    min: 0,
    max: 0.8,
    step: 0.01,
    defaultValue: 0.4,
  },
  {
    type: 'slider',
    key: 'steps',
    label: 'Zigzag Steps',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps `flicker` across one full zigzag period per 4s
 * loop, scrolling the bolt and pulsing the flash. Integer rate → seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  flicker: {
    paramKey: 'flicker',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

/** Triangle (zigzag) wave with unit period. Must match the .frag. */
function zigzag(t: number): number {
  return Math.abs(t - Math.floor(t) - 0.5) * 2;
}

// scheme-mode: indexed — zigzag bands cycle through palette[0..7]
export const inazumaBoltFlicker: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Inazuma Bolt Flicker',
  description: 'Angular lightning zigzag bands scrolling with a brightness flash',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': a couple of floor()/sin() ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./inazuma-bolt-flicker.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0. Use getParam().
      const granularity = getParam(options, paramDefs, 'granularity');
      const flicker = getParam(options, paramDefs, 'flicker');
      const cellSize = getParam(options, paramDefs, 'cellSize');
      const flashAmp = getParam(options, paramDefs, 'flashAmp');
      const steps = getParam(options, paramDefs, 'steps');
      return {
        u_flicker: flicker,
        u_boltScale: cellSize / granularity,
        u_flashAmp: flashAmp,
        u_steps: steps,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize');
    const boltScale = cellSize / granularity;
    const flicker = getParam(options, paramDefs, 'flicker');
    const flashAmp = getParam(options, paramDefs, 'flashAmp');
    const steps = getParam(options, paramDefs, 'steps');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const bs = Math.max(boltScale, 1);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const v = y / bs;
      for (let x = 0; x < width; x++) {
        const u = x / bs;
        // Stepped zigzag: shift horizontal coord by a quantized vertical zigzag.
        const zz = zigzag(v * steps);
        const band = u + zz + flicker;
        const bucketRaw = Math.floor(band);
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        // Travelling brightness flash along the bolt.
        const flash = 0.5 + 0.5 * Math.sin((u + v - flicker) * TWO_PI);
        const bright = 1 - flashAmp + flashAmp * flash;

        const [cr, cg, cb] = colors[bucket];
        const idx = (y * width + x) * 4;
        data[idx] = cr * bright;
        data[idx + 1] = cg * bright;
        data[idx + 2] = cb * bright;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
