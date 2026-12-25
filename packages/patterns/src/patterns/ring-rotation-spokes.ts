/**
 * ring-rotation-spokes.ts — radial spokes/sectors rotating about the center (animated GLSL pattern)
 *
 * Basics Wave 1 — circles-rings batch basic-149 (epic pgen#2934).
 *
 * Divides the disc into angular sectors (spokes) about the canvas center,
 * buckets each sector into a palette color with a hard floor(), and rotates
 * the whole wheel by a host-resolved phase param (`spinPhase`, default 0). A
 * radial ring count further subdivides each spoke into concentric arc tiles
 * so the wheel reads as a rotating pinwheel of arcs. NO time math — `spinPhase`
 * is host-resolved per frame.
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

const PATTERN_NAME = 'ring-rotation-spokes';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Rotation phase in turns added to the angular coordinate. Host-resolved.
  {
    type: 'slider',
    key: 'spinPhase',
    label: 'Spin Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders ──────────────────────────────────────────────────────
  // Number of angular spokes around the wheel. Default 12.
  {
    type: 'slider',
    key: 'spokeCount',
    label: 'Spoke Count',
    min: 3,
    max: 36,
    step: 1,
    defaultValue: 12,
  },
  // Number of concentric arc rings across the short half-edge. Default 4.
  {
    type: 'slider',
    key: 'ringCount',
    label: 'Ring Count',
    min: 1,
    max: 16,
    step: 1,
    defaultValue: 4,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 advances spinPhase by exactly one full turn per 4s
 * loop, so the wheel spins seamlessly. Integer rate guarantees the LFO returns
 * to its start value at loop end.
 */
const defaultModulations: Record<string, ParamModulation> = {
  spinPhase: {
    paramKey: 'spinPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — spoke arc tiles cycle through palette[0..7]
export const ringRotationSpokes: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Ring Rotation Spokes',
  description: 'Radial spokes and arc rings spinning about the center — minimal GPU cost',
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
    loadFragSource: () => import('./ring-rotation-spokes.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const spinPhase = getParam(options, paramDefs, 'spinPhase');
      const spokeCount = getParam(options, paramDefs, 'spokeCount');
      const ringCount = getParam(options, paramDefs, 'ringCount');

      return {
        u_spokeCount: spokeCount,
        u_spinPhase: spinPhase,
        u_ringScale: Math.fround(ringCount * granularity),
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const spokeCount = getParam(options, paramDefs, 'spokeCount');
    const ringCount = getParam(options, paramDefs, 'ringCount');
    const ringScale = Math.fround(ringCount * granularity);
    const spinPhase = getParam(options, paramDefs, 'spinPhase');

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

        const r = Math.sqrt(px * px + py * py) / halfEdge;
        const angle = Math.atan2(py, px);

        // Angular sector, rotated by spinPhase (in turns).
        const ang01 = angle / TWO_PI + 0.5 - spinPhase;
        const spokeIdx = Math.floor(ang01 * spokeCount);
        const ringIdx = Math.floor(r * ringScale);

        // Checker the spoke against the ring so adjacent arc tiles differ.
        const bucketRaw = spokeIdx + ringIdx;
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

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
