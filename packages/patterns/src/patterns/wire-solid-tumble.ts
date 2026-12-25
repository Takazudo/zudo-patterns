/**
 * wire-solid-tumble.ts — rotating wireframe solid rendered as tumbling angular
 * wedges (animated GLSL pattern).
 *
 * 3D & Dimensional family, batch basic-174 (animated CPU↔GPU twin).
 *
 * Each pixel maps to polar coords about the canvas center. The angle is split
 * into `facets` wedges that tumble with a modulatable `tumblePhase`, and the
 * radius is split into concentric latitude rings. Wedge×ring cells select a
 * palette band, and thin cell borders are darkened so the field reads as the
 * edges of a rotating wireframe polyhedron. The shader contains NO time math —
 * tumblePhase is host-resolved per frame.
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

const PATTERN_NAME = 'wire-solid-tumble';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier (default 0 = static) ──────────────────────────────────────
  {
    type: 'slider',
    key: 'tumblePhase',
    label: 'Tumble Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ────────────────
  // Number of angular wedges (the solid's longitude facets).
  {
    type: 'slider',
    key: 'facets',
    label: 'Facets',
    min: 3,
    max: 24,
    step: 1,
    defaultValue: 7,
  },
  // Concentric latitude rings. Folded with granularity.
  {
    type: 'slider',
    key: 'rings',
    label: 'Rings',
    min: 2,
    max: 16,
    step: 1,
    defaultValue: 6,
  },
  // Wireframe edge darkening (0 = solid faces, higher = stronger wire edges).
  {
    type: 'slider',
    key: 'edgeDarken',
    label: 'Edge Darken',
    min: 0,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.55,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  tumblePhase: {
    paramKey: 'tumblePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [TWO_PI], // one full revolution per 4s loop → seamless tumble
  },
};

// scheme-mode: indexed — wedge×ring cells cycle through palette[0..7]
export const wireSolidTumble: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Wire Solid Tumble',
  description: 'A rotating wireframe solid rendered as tumbling angular wedges',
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
    loadFragSource: () => import('./wire-solid-tumble.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const tumblePhase = getParam(options, paramDefs, 'tumblePhase');
      const facets = getParam(options, paramDefs, 'facets');
      const rings = getParam(options, paramDefs, 'rings');
      const edgeDarken = getParam(options, paramDefs, 'edgeDarken');

      return {
        u_tumblePhase: tumblePhase,
        u_facets: facets,
        u_rings: rings * granularity, // rings + granularity folded
        u_edgeDarken: edgeDarken,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const tumblePhase = getParam(options, paramDefs, 'tumblePhase');
    const facets = getParam(options, paramDefs, 'facets');
    const rings = getParam(options, paramDefs, 'rings') * granularity;
    const edgeDarken = getParam(options, paramDefs, 'edgeDarken');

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

        // Wedge index (longitude) tumbles with the phase.
        const ang01 = angle / TWO_PI + 0.5;
        const wedgeF = ang01 * facets + tumblePhase;
        const wedge = Math.floor(wedgeF);

        // Ring index (latitude).
        const ringF = radius * rings;
        const ring = Math.floor(ringF);

        const band = wedge + ring;
        const bucketRaw = Math.floor(band);
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        // Wireframe edges: darken near wedge / ring cell boundaries.
        const wEdge = Math.abs(wedgeF - wedge - 0.5) * 2; // 0 at center, 1 at edge
        const rEdge = Math.abs(ringF - ring - 0.5) * 2;
        const edgeNear = Math.max(wEdge, rEdge);
        const wire = edgeNear > 0.8 ? edgeDarken : 0;
        const dark = 1 - wire;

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
