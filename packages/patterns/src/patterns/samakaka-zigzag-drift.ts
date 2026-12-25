/**
 * samakaka-zigzag-drift.ts — Angolan samakaka zigzag bands that drift (animated).
 *
 * Cultural Patterns +20 epic pgen#2959, Wave 5 sub pgen#2995 (African & Tribal).
 *
 * Models the Angolan samakaka (samacaca) cloth: nested zigzag bands in bold
 * earth tones. A triangle-wave fold of the vertical coordinate by a sawtooth of
 * the horizontal coordinate produces the chevron seam; the band index buckets
 * the palette. The host-resolved `driftScroll` param drifts the zigzag laterally.
 * The shader contains NO time math — `driftScroll` is host-resolved per frame.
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

const PATTERN_NAME = 'samakaka-zigzag-drift';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Lateral zigzag offset added to the horizontal coordinate. Host-resolved
  // before buildUniforms / generate(). NO time math in the shader. Default 0.
  {
    type: 'slider',
    key: 'driftScroll',
    label: 'Zigzag Drift',
    min: -20,
    max: 20,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ───────────────
  // Number of zigzag bands across the shorter axis.
  {
    type: 'slider',
    key: 'bands',
    label: 'Zigzag Bands',
    min: 2,
    max: 24,
    step: 1,
    defaultValue: 8,
  },
  // Zigzag amplitude — how far the chevron seam folds (in band units).
  {
    type: 'slider',
    key: 'amplitude',
    label: 'Zigzag Amplitude',
    min: 0,
    max: 4,
    step: 0.05,
    defaultValue: 1.5,
  },
  // Lateral frequency — number of zigzag teeth across the width.
  {
    type: 'slider',
    key: 'teeth',
    label: 'Teeth',
    min: 1,
    max: 16,
    step: 1,
    defaultValue: 4,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 drifts the zigzag exactly one tooth period per 4s loop.
 * Depth = 1 = one lateral tooth, so the chevron returns to its start at the loop
 * boundary (loopable:true holds). Integer rate guarantees seamless wrap.
 */
const defaultModulations: Record<string, ParamModulation> = {
  driftScroll: {
    paramKey: 'driftScroll',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — zigzag bands cycle through palette[0..7]
export const samakakaZigzagDrift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Samakaka Zigzag Drift',
  description: 'Angolan samakaka chevron bands drifting laterally across the cloth',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': a couple of floor()/abs()/fract() ops per pixel, no loops/noise.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./samakaka-zigzag-drift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const driftScroll = getParam(options, paramDefs, 'driftScroll');
      const bands = getParam(options, paramDefs, 'bands');
      const amplitude = getParam(options, paramDefs, 'amplitude');
      const teeth = getParam(options, paramDefs, 'teeth');

      return {
        u_bands: bands * granularity, // granularity folded here
        u_driftScroll: driftScroll,
        u_amplitude: amplitude,
        u_teeth: teeth,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const bands = getParam(options, paramDefs, 'bands') * granularity;
    const driftScroll = getParam(options, paramDefs, 'driftScroll');
    const amplitude = getParam(options, paramDefs, 'amplitude');
    const teeth = getParam(options, paramDefs, 'teeth');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const uy = (y - height / 2) / shortEdge + 0.5;
      for (let x = 0; x < width; x++) {
        const ux = (x - width / 2) / shortEdge + 0.5;

        // Triangle-wave fold: |fract(u*teeth + drift) - 0.5| ∈ [0, 0.5] gives the
        // chevron sawtooth; scale by amplitude and add to the band coordinate.
        const phase = ux * teeth + driftScroll;
        const tri = Math.abs(phase - Math.floor(phase) - 0.5) * 2;
        const bandRaw = Math.floor(uy * bands + tri * amplitude);
        const bucket = ((bandRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        const [cr, cg, cb] = colors[bucket];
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
