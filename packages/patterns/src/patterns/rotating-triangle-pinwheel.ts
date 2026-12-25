/**
 * rotating-triangle-pinwheel.ts — rotating angular pinwheel of triangle sectors
 * (animated GLSL pattern)
 *
 * Basics Wave 1 epic pgen#2934, batch-146 (triangles-diamonds family).
 *
 * The plane around the canvas center is split into angular sectors (triangular
 * wedges). Each wedge gets a palette band from floor(angle*sectors + radius
 * bucket). `spinPhase` rotates the wedge assignment so the pinwheel spins.
 * Integer floor-bucket math (no sin-hash) keeps CPU↔GPU byte parity robust.
 * NO time math — `spinPhase` is host-resolved.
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

const PATTERN_NAME = 'rotating-triangle-pinwheel';
const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'spinPhase',
    label: 'Spin Phase',
    min: -8,
    max: 8,
    step: 0.01,
    defaultValue: 0,
  },
  // Number of angular triangle wedges.
  {
    type: 'slider',
    key: 'sectors',
    label: 'Sectors',
    min: 3,
    max: 24,
    step: 1,
    defaultValue: 9,
  },
  // Concentric radius bands across the short edge (folded with granularity).
  {
    type: 'slider',
    key: 'radiusBands',
    label: 'Radius Bands',
    min: 1,
    max: 16,
    step: 1,
    defaultValue: 5,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  spinPhase: {
    paramKey: 'spinPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [PALETTE_SIZE],
  },
};

// scheme-mode: indexed — pinwheel wedges cycle through palette[0..7]
export const rotatingTrianglePinwheel: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Rotating Triangle Pinwheel',
  description: 'Angular pinwheel of triangular wedges spinning about the center',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.5, composite_4_p75_ms: 0.8 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./rotating-triangle-pinwheel.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const spinPhase = getParam(options, paramDefs, 'spinPhase');
      const sectors = getParam(options, paramDefs, 'sectors');
      const radiusBands = getParam(options, paramDefs, 'radiusBands');
      return {
        u_sectors: sectors,
        u_radiusScale: Math.fround(radiusBands / granularity),
        u_spinPhase: spinPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const spinPhase = getParam(options, paramDefs, 'spinPhase');
    const sectors = getParam(options, paramDefs, 'sectors');
    const radiusBands = getParam(options, paramDefs, 'radiusBands');

    const radiusScale = Math.fround(radiusBands / granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const cx = width / 2;
    const cy = height / 2;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const ny = (y - cy) / shortEdge;
      for (let x = 0; x < width; x++) {
        const nx = (x - cx) / shortEdge;

        const ang01 = Math.atan2(ny, nx) / TWO_PI + 0.5;
        const radius = Math.sqrt(nx * nx + ny * ny);

        const wedge = Math.floor(ang01 * sectors);
        const ring = Math.floor(radius * radiusScale);

        const band = wedge + ring + spinPhase;
        const bucketRaw = Math.floor(band);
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
