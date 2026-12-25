/**
 * orbit-cube-swarm.ts — a swarm of cubes orbiting the canvas center on nested
 * rings (animated GLSL pattern).
 *
 * 3D & Dimensional family, batch basic-174 (animated CPU↔GPU twin).
 *
 * Each pixel maps to polar coords about the canvas center. The radius selects an
 * orbit ring; the angle within that ring is quantised into orbiting cube slots
 * that rotate at a ring-dependent rate driven by a modulatable `orbitPhase`
 * (inner rings sweep faster, so the swarm reads as a parallaxing 3D orbit). Slot
 * index picks a palette band; a radial shade gives depth. The shader contains NO
 * time math — orbitPhase is host-resolved per frame.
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

const PATTERN_NAME = 'orbit-cube-swarm';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier (default 0 = static) ──────────────────────────────────────
  {
    type: 'slider',
    key: 'orbitPhase',
    label: 'Orbit Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ────────────────
  // Number of concentric orbit rings. Folded with granularity.
  {
    type: 'slider',
    key: 'ringCount',
    label: 'Ring Count',
    min: 2,
    max: 16,
    step: 1,
    defaultValue: 6,
  },
  // Cube slots per ring (angular subdivisions).
  {
    type: 'slider',
    key: 'slots',
    label: 'Slots',
    min: 3,
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  // Parallax — how much faster inner rings sweep than outer rings.
  {
    type: 'slider',
    key: 'parallax',
    label: 'Parallax',
    min: 0,
    max: 3,
    step: 0.05,
    defaultValue: 1.2,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  orbitPhase: {
    paramKey: 'orbitPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [TWO_PI], // one full revolution per loop → seamless orbit
  },
};

// scheme-mode: indexed — cube slots cycle through palette[0..7]
export const orbitCubeSwarm: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Orbit Cube Swarm',
  description: 'A swarm of cubes orbiting the center on nested parallaxing rings',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one atan + sqrt + a few arith ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./orbit-cube-swarm.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const orbitPhase = getParam(options, paramDefs, 'orbitPhase');
      const ringCount = getParam(options, paramDefs, 'ringCount');
      const slots = getParam(options, paramDefs, 'slots');
      const parallax = getParam(options, paramDefs, 'parallax');

      return {
        u_orbitPhase: orbitPhase,
        u_ringCount: ringCount * granularity, // ringCount + granularity folded
        u_slots: slots,
        u_parallax: parallax,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const orbitPhase = getParam(options, paramDefs, 'orbitPhase');
    const ringCount = getParam(options, paramDefs, 'ringCount') * granularity;
    const slots = getParam(options, paramDefs, 'slots');
    const parallax = getParam(options, paramDefs, 'parallax');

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

        const radius = Math.sqrt(px * px + py * py);
        const angle = Math.atan2(py, px);

        // Ring index (inner = small radius).
        const ringF = radius * ringCount;
        const ring = Math.floor(ringF);

        // Inner rings sweep faster: phase scaled by (parallax / (ring+1)).
        const sweep = orbitPhase * (1 + parallax / (ring + 1));
        const ang01 = angle / TWO_PI + 0.5;
        const slotF = ang01 * slots + sweep;
        const slot = Math.floor(slotF);

        const band = ring + slot;
        const bucketRaw = Math.floor(band);
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        // Radial depth shade — distant (large radius) cubes darker.
        const dark = 1 / (1 + radius * 1.2);

        const [cr, cg, cb] = colors[bucket];
        const idx = (y * width + x) * 4;
        data[idx] = cr * dark;
        data[idx + 1] = cg * dark;
        data[idx + 2] = cb * dark;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
