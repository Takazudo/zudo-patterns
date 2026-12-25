/**
 * bogolan-mud-wash.ts — Malian bogolan (mudcloth) wash bands that scroll (animated).
 *
 * Cultural Patterns +20 epic pgen#2959, Wave 5 sub pgen#2995 (African & Tribal).
 *
 * Models bogolanfini "mud cloth": horizontal earth-dyed bands separated by thin
 * resist lines, each band textured with a coarse dot-dash hatch. Each pixel's
 * palette band is chosen from its vertical position; a hatch term keys a darker
 * sub-shade so the band reads as hand-stamped mud. The host-resolved `washScroll`
 * param scrolls the bands longitudinally (cloth pulled across the dye trough).
 * The shader contains NO time math — `washScroll` is host-resolved per frame.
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

const PATTERN_NAME = 'bogolan-mud-wash';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Longitudinal band offset added to the vertical coordinate. Host-resolved
  // before buildUniforms / generate(). NO time math in the shader. Default 0.
  {
    type: 'slider',
    key: 'washScroll',
    label: 'Wash Scroll',
    min: -20,
    max: 20,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ───────────────
  // Number of horizontal mud bands across the shorter axis.
  {
    type: 'slider',
    key: 'bands',
    label: 'Mud Bands',
    min: 2,
    max: 24,
    step: 1,
    defaultValue: 9,
  },
  // Hatch frequency across the band (dot-dash stamp density).
  {
    type: 'slider',
    key: 'hatch',
    label: 'Hatch Density',
    min: 2,
    max: 40,
    step: 1,
    defaultValue: 16,
  },
  // Hatch contrast — how dark the stamped sub-shade reads.
  {
    type: 'slider',
    key: 'mudDepth',
    label: 'Mud Depth',
    min: 0,
    max: 0.8,
    step: 0.02,
    defaultValue: 0.35,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 scrolls the wash exactly one band per 4s loop. Depth =
 * 1 = one band, so the cloth returns to its start at the loop boundary
 * (loopable:true holds). Integer rate guarantees seamless wrap.
 */
const defaultModulations: Record<string, ParamModulation> = {
  washScroll: {
    paramKey: 'washScroll',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — mud bands cycle through palette[0..7]
export const bogolanMudWash: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Bogolan Mud Wash',
  description: 'Hand-stamped bogolan mudcloth bands washing across the cloth',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': a couple of floor()/mod()/sin() ops per pixel, no loops/noise.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./bogolan-mud-wash.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const washScroll = getParam(options, paramDefs, 'washScroll');
      const bands = getParam(options, paramDefs, 'bands');
      const hatch = getParam(options, paramDefs, 'hatch');
      const mudDepth = getParam(options, paramDefs, 'mudDepth');

      return {
        u_bands: bands * granularity, // granularity folded here
        u_washScroll: washScroll,
        u_hatch: hatch,
        u_mudDepth: mudDepth,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const bands = getParam(options, paramDefs, 'bands') * granularity;
    const washScroll = getParam(options, paramDefs, 'washScroll');
    const hatch = getParam(options, paramDefs, 'hatch');
    const mudDepth = getParam(options, paramDefs, 'mudDepth');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const uy = (y - height / 2) / shortEdge + 0.5;
      const bandRaw = Math.floor(uy * bands + washScroll);
      const bucket = ((bandRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
      for (let x = 0; x < width; x++) {
        const ux = (x - width / 2) / shortEdge + 0.5;

        // Coarse dot-dash hatch keyed off the horizontal coordinate. The hard
        // step() matches the GPU static branch byte-for-byte.
        const hatchWave = Math.sin(ux * hatch * Math.PI * 2);
        const stamp = hatchWave > 0 ? 1 : 1 - mudDepth;

        const [cr, cg, cb] = colors[bucket];
        const idx = (y * width + x) * 4;
        data[idx] = Math.min(255, cr * stamp);
        data[idx + 1] = Math.min(255, cg * stamp);
        data[idx + 2] = Math.min(255, cb * stamp);
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
