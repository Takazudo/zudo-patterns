/**
 * ripple-ring-pulse-relay.ts — concentric ripple rings relaying outward (animated GLSL pattern)
 *
 * Basics Wave 1 — circles-rings batch basic-149 (epic pgen#2934).
 *
 * Maps each pixel to its radius about the canvas center, divides radius into
 * evenly-spaced ring bands and buckets each band into a palette color with a
 * hard floor(). A host-resolved phase param (`ripplePhase`, default 0) shifts
 * the band coordinate so rings appear to relay outward from the center. The
 * shader contains NO time math — `ripplePhase` is host-resolved per frame.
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

const PATTERN_NAME = 'ripple-ring-pulse-relay';

const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Outward ripple phase added to the ring-band coordinate. Host pre-resolves
  // it per frame (resolveModulatedParams runs BEFORE buildUniforms/generate).
  // NO time math in the shader. Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'ripplePhase',
    label: 'Ripple Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, 0 PRNG draws, not modulatable) ──
  // Number of ring bands across the short half-edge. Default 7.
  {
    type: 'slider',
    key: 'ringCount',
    label: 'Ring Count',
    min: 2,
    max: 24,
    step: 1,
    defaultValue: 7,
  },
  // Ring edge softness / line weight as a fraction of band width. Default 0.5.
  {
    type: 'slider',
    key: 'ringWeight',
    label: 'Ring Weight',
    min: 0.1,
    max: 0.9,
    step: 0.01,
    defaultValue: 0.5,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps ripplePhase across exactly one ring band per
 * 4s loop, so each ring relays seamlessly into its neighbour's slot. Integer
 * rate guarantees the LFO returns to its start value at loop end.
 */
const defaultModulations: Record<string, ParamModulation> = {
  ripplePhase: {
    paramKey: 'ripplePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — ring bands cycle through palette[0..7]
export const rippleRingPulseRelay: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Ripple Ring Pulse Relay',
  description: 'Concentric ripple rings relaying outward from the center — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one length() + a couple of arith/floor ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.5, composite_4_p75_ms: 0.9 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./ripple-ring-pulse-relay.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const ripplePhase = getParam(options, paramDefs, 'ripplePhase');
      const ringCount = getParam(options, paramDefs, 'ringCount');
      const ringWeight = getParam(options, paramDefs, 'ringWeight');

      // ringScale = ringCount * granularity (more rings when busier). Same fold
      // order as generate() so the static (u_modActive==0.0) branch byte-matches.
      return {
        u_ringScale: Math.fround(ringCount * granularity),
        u_ripplePhase: ripplePhase,
        u_ringWeight: ringWeight,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const ringCount = getParam(options, paramDefs, 'ringCount');
    const ringScale = Math.fround(ringCount * granularity);
    const ripplePhase = getParam(options, paramDefs, 'ripplePhase');
    const ringWeight = getParam(options, paramDefs, 'ringWeight');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const halfEdge = shortEdge / 2;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = y - height / 2;
      for (let x = 0; x < width; x++) {
        const px = x - width / 2;

        // Radius normalized so the short half-edge = 1 unit.
        const r = Math.sqrt(px * px + py * py) / halfEdge;

        // Ring-band coordinate: relayed outward by ripplePhase.
        const band = r * ringScale - ripplePhase;
        const bucketRaw = Math.floor(band);
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        // Within-band fractional position → ring vs gap via ringWeight.
        const frac = band - bucketRaw;
        const lit = frac < ringWeight;

        const [cr, cg, cb] = lit ? colors[bucket] : colors[0];
        const idx = (y * width + x) * 4;
        data[idx] = cr;
        data[idx + 1] = cg;
        data[idx + 2] = cb;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
