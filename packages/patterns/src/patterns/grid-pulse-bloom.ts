/**
 * grid-pulse-bloom.ts — square grid whose cells pulse outward from center (animated)
 *
 * GLSL Animated Patterns epic pgen#2934, batch-144 grids-lattices.
 *
 * A regular square grid is bucketed into Chebyshev rings about the center cell.
 * A host-resolved `pulsePhase` shifts the ring coordinate so a colour bloom
 * radiates outward in a seamless loop. The shader contains NO time math —
 * `pulsePhase` is resolved per frame host-side. Integer floor-bucket math only,
 * so the static (neutral phase) output is byte-stable CPU↔GPU.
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

const PATTERN_NAME = 'grid-pulse-bloom';

const PALETTE_SIZE = 8;
const BASE_CELLS = 14;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Radial pulse phase added to the ring coordinate. Host runs
  // resolveModulatedParams BEFORE buildUniforms / generate(). Default MUST be 0.
  {
    type: 'slider',
    key: 'pulsePhase',
    label: 'Pulse Phase',
    min: -16,
    max: 16,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural slider ─────────────────────────────────────────────────────────
  // Ring band width (in cell rings). seedRandomize:false — structural, no motion.
  {
    type: 'slider',
    key: 'ringWidth',
    label: 'Ring Width',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 2,
  },
  // ── B-type granularity ────────────────────────────────────────────────────────
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  pulsePhase: {
    paramKey: 'pulsePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [8], // one PALETTE_SIZE-ring cycle per loop → seamless bloom
  },
};

// scheme-mode: indexed — ring bands cycle through palette[0..7]
export const gridPulseBloom: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Grid Pulse Bloom',
  description: 'Square grid whose rings bloom outward from center — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': a couple of floor()/abs ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.5, composite_4_p75_ms: 0.9 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./grid-pulse-bloom.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const pulsePhase = getParam(options, paramDefs, 'pulsePhase');
      const ringWidth = getParam(options, paramDefs, 'ringWidth');

      // Math.fround in the same order the .frag consumes the uniforms.
      const u_cellCount = Math.fround(BASE_CELLS * granularity);
      const u_pulsePhase = Math.fround(pulsePhase);
      const u_ringWidth = Math.fround(ringWidth);

      return {
        u_cellCount,
        u_pulsePhase,
        u_ringWidth,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const pulsePhase = getParam(options, paramDefs, 'pulsePhase');
    const ringWidth = getParam(options, paramDefs, 'ringWidth');

    const cellCount = Math.fround(BASE_CELLS * granularity);
    const phase = Math.fround(pulsePhase);
    const rw = Math.fround(ringWidth);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const cell = shortEdge / Math.max(cellCount, 1);
    const cx = Math.floor((width / 2) / cell);
    const cy = Math.floor((height / 2) / cell);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const giy = Math.floor(y / cell);
      const dy = Math.abs(giy - cy);
      for (let x = 0; x < width; x++) {
        const gix = Math.floor(x / cell);
        const dx = Math.abs(gix - cx);
        const ring = Math.max(dx, dy);

        const band = Math.floor((ring + phase) / Math.max(rw, 1));
        const bucket = ((band % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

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
