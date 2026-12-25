/**
 * valknut-orbit-cycle.ts — grid of valknut motifs (three interlocking triangles)
 * whose three triangle colours orbit through the palette (animated GLSL pattern).
 *
 * Cultural Patterns +20 epic pgen#2959, Wave 5 sub pgen#2999 (celtic-nordic, basic-186).
 *
 * Each cell hosts a valknut: a pixel's local polar angle is folded into three
 * 120°-rotated triangle sectors. A host-resolved `orbitPhase` advances which
 * palette band each triangle sector takes, so the three colours appear to orbit
 * around the knot. The shader contains NO time math — `orbitPhase` is
 * host-resolved per frame.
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

const PATTERN_NAME = 'valknut-orbit-cycle';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Palette orbit offset (in bands). Host pre-resolves; NO time math in shader.
  // Default 0 = static (Convention 2).
  {
    type: 'slider',
    key: 'orbitPhase',
    label: 'Orbit Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, 0 PRNG draws, not modulatable) ─
  // Valknut cells across the short edge.
  {
    type: 'slider',
    key: 'cellCount',
    label: 'Cell Count',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 5,
  },
  // Triangle sector count (3 = classic valknut).
  {
    type: 'slider',
    key: 'sectorCount',
    label: 'Sector Count',
    min: 2,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 ramps orbitPhase by one full palette band per 4s loop,
 * so the three triangle colours orbit one step and wrap seamlessly
 * (loopable:true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  orbitPhase: {
    paramKey: 'orbitPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — triangle sectors + ground cycle through palette[0..7]
export const valknutOrbitCycle: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Valknut Orbit Cycle',
  description: 'Interlocking valknut triangles whose three colours orbit the palette',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./valknut-orbit-cycle.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const orbitPhase = getParam(options, paramDefs, 'orbitPhase');
      const cellCount = getParam(options, paramDefs, 'cellCount');
      const sectorCount = getParam(options, paramDefs, 'sectorCount');
      return {
        u_cells: cellCount * granularity,
        u_orbitPhase: orbitPhase,
        u_sectorCount: sectorCount,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const cellCount = getParam(options, paramDefs, 'cellCount');
    const cells = cellCount * granularity;
    const orbitPhase = getParam(options, paramDefs, 'orbitPhase');
    const sectorCount = getParam(options, paramDefs, 'sectorCount');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const v = (y / shortEdge) * cells;
      for (let x = 0; x < width; x++) {
        const u = (x / shortEdge) * cells;

        const colF = Math.floor(u);
        const rowF = Math.floor(v);
        const lx = u - colF - 0.5;
        const ly = v - rowF - 0.5;

        const r = Math.sqrt(lx * lx + ly * ly);
        const ang = Math.atan2(ly, lx) / TWO_PI + 0.5; // [0,1)

        // Which triangle sector this pixel belongs to.
        const sector = Math.floor(ang * sectorCount);
        // Triangle band — a triangular ring forms the interlock illusion.
        const ring = Math.floor(r * cells * 2);

        let bucket: number;
        if (r < 0.45) {
          const bandRaw = sector + ring + Math.floor(orbitPhase);
          bucket = ((bandRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
        } else {
          bucket = PALETTE_SIZE - 1; // ground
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
