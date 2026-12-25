/**
 * tama-glow.ts — Japanese linked-jewels (玉 / tama) rows of beads/orbs with a
 * glow pulse (animated GLSL pattern).
 *
 * Batch E: Weaves, Knots & Lattice — japanese-manga (pgen#3032).
 *
 * Tama (玉) are jewels/beads — here rendered as a lattice of concentric-ringed
 * orbs. Each orb's radial distance is bucketed into glow rings cycling palette
 * colors; a host-resolved `glow` phase shifts the ring offset so the beads pulse
 * with light from the core outward. The shader contains NO time math — `glow` is
 * host-resolved per frame; default 0 = static.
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

const PATTERN_NAME = 'tama-glow';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ── default 0 (neutral = static). NO time math in shader.
  {
    type: 'slider',
    key: 'glow',
    label: 'Glow Pulse',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──
  {
    type: 'slider',
    key: 'bead',
    label: 'Bead Spacing',
    min: 24,
    max: 160,
    step: 1,
    defaultValue: 64,
  },
  {
    type: 'slider',
    key: 'rings',
    label: 'Glow Rings',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 5,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps `glow` through one full ring offset per 4s loop,
 * pushing the glow outward from each bead core. Integer rate → seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  glow: {
    paramKey: 'glow',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — glow rings cycle through palette[0..7]
export const tamaGlow: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Tama Glow',
  description: 'Lattice of linked jewels pulsing concentric glow rings',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': per-pixel cell-local radial distance, no loops, no fbm.
  perfScore: {
    reference: { isolated_p75_ms: 1.0, composite_4_p75_ms: 1.8 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./tama-glow.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — dispatcher passes rand:()=>0. Use getParam().
      const granularity = getParam(options, paramDefs, 'granularity');
      const glow = getParam(options, paramDefs, 'glow');
      const bead = getParam(options, paramDefs, 'bead');
      const rings = getParam(options, paramDefs, 'rings');
      return {
        u_glow: glow,
        u_bead: bead / granularity,
        u_rings: rings,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const bead = getParam(options, paramDefs, 'bead') / granularity;
    const glow = getParam(options, paramDefs, 'glow');
    const rings = getParam(options, paramDefs, 'rings');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const bs = Math.max(bead, 1);
    const radius = 0.46; // bead radius in cell units

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Cell-local coords; bead centered in cell.
        const gx = x / bs;
        const gy = y / bs;
        const lx = gx - Math.floor(gx) - 0.5;
        const ly = gy - Math.floor(gy) - 0.5;
        const dist = Math.sqrt(lx * lx + ly * ly);

        let bucket: number;
        if (dist > radius) {
          bucket = 0; // ground between beads
        } else {
          // Map radial distance to a glow ring; glow pushes rings outward.
          const ringF = Math.floor((dist / radius) * rings - glow);
          bucket = ((ringF % (PALETTE_SIZE - 1)) + (PALETTE_SIZE - 1)) % (PALETTE_SIZE - 1) + 1;
        }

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
