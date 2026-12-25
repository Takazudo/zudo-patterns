/**
 * adinkra-ring-pulse.ts — concentric Adinkra rings that pulse outward (animated).
 *
 * Cultural Patterns +20 epic pgen#2959, Wave 5 sub pgen#2995 (African & Tribal).
 *
 * Models the radial symmetry of stamped Adinkra medallions: concentric palette
 * rings crossed by angular spokes (the radiating arms common to symbols like
 * Dwennimmen / Nsoromma). Each pixel buckets the palette from (radial ring +
 * angular spoke). The host-resolved `ringPulse` param scrolls the ring radius so
 * the medallion appears to pulse outward. The shader contains NO time math —
 * `ringPulse` is host-resolved per frame.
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

const PATTERN_NAME = 'adinkra-ring-pulse';
const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Radial ring offset added to the ring coordinate. Host-resolved before
  // buildUniforms / generate(). NO time math in the shader. Default 0.
  {
    type: 'slider',
    key: 'ringPulse',
    label: 'Ring Pulse',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ───────────────
  // Concentric ring density (rings per unit radius).
  {
    type: 'slider',
    key: 'ringDensity',
    label: 'Ring Density',
    min: 1,
    max: 20,
    step: 0.5,
    defaultValue: 7,
  },
  // Number of angular spokes radiating from the medallion center.
  {
    type: 'slider',
    key: 'spokes',
    label: 'Spokes',
    min: 2,
    max: 24,
    step: 1,
    defaultValue: 8,
  },
  // Spoke contrast — darkening of the spoke gaps.
  {
    type: 'slider',
    key: 'spokeContrast',
    label: 'Spoke Contrast',
    min: 0,
    max: 0.9,
    step: 0.02,
    defaultValue: 0.3,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 pulses the rings outward exactly one ring per 4s loop.
 * Depth = 1 = one ring, so the medallion returns to its start at the loop
 * boundary (loopable:true holds). Integer rate guarantees seamless wrap.
 */
const defaultModulations: Record<string, ParamModulation> = {
  ringPulse: {
    paramKey: 'ringPulse',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — Adinkra rings cycle through palette[0..7]
export const adinkraRingPulse: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Adinkra Ring Pulse',
  description: 'Concentric Adinkra medallion rings pulsing outward with angular spokes',
  paramDefs,
  defaultModulations,

  // Tier 'low': one sqrt + atan + a couple of floor()/mod() ops per pixel.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  gpu: {
    loadFragSource: () => import('./adinkra-ring-pulse.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const ringPulse = getParam(options, paramDefs, 'ringPulse');
      const ringDensity = getParam(options, paramDefs, 'ringDensity');
      const spokes = getParam(options, paramDefs, 'spokes');
      const spokeContrast = getParam(options, paramDefs, 'spokeContrast');

      return {
        u_ringDensity: ringDensity * granularity, // granularity folded here
        u_ringPulse: ringPulse,
        u_spokes: spokes,
        u_spokeContrast: spokeContrast,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const ringDensity = getParam(options, paramDefs, 'ringDensity') * granularity;
    const ringPulse = getParam(options, paramDefs, 'ringPulse');
    const spokes = getParam(options, paramDefs, 'spokes');
    const spokeContrast = getParam(options, paramDefs, 'spokeContrast');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = (y - height / 2) / shortEdge;
      for (let x = 0; x < width; x++) {
        const px = (x - width / 2) / shortEdge;

        const rm = Math.sqrt(px * px + py * py);
        const angle = Math.atan2(py, px);
        const ang01 = angle / TWO_PI + 0.5;

        // Ring coordinate scrolled outward by the pulse, plus an angular spoke.
        const ring = Math.floor(rm * ringDensity + ringPulse);
        const spoke = Math.floor(ang01 * spokes);
        const bandRaw = ring + spoke;
        const bucket = ((bandRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        // Spoke gaps recede (odd-parity spoke index darkens).
        const spokeParity = ((spoke % 2) + 2) % 2;
        const shade = spokeParity === 0 ? 1 : 1 - spokeContrast;

        const [cr, cg, cb] = colors[bucket];
        const idx = (y * width + x) * 4;
        data[idx] = Math.min(255, cr * shade);
        data[idx + 1] = Math.min(255, cg * shade);
        data[idx + 2] = Math.min(255, cb * shade);
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
