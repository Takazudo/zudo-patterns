/**
 * h-tree-radial-throb.ts — recursive H-tree grid field (animated GLSL).
 *
 * Fractals & L-Systems +8 animated (epic pgen#2957, sub pgen#2973), batch basic-162.
 *
 * Models the nearest H-tree limb as a min of axis-aligned bar distances across
 * shrinking, 90°-alternating nested grids, then bands the distance (plus a
 * radial term) into the palette. A host-resolved `throbPhase` scrolls the
 * radial bands so the H-tree throbs outward. The shader contains NO time math.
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

const PATTERN_NAME = 'h-tree-radial-throb';
const PALETTE_SIZE = 8;
const TREE_BASE = 2.0;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'throbPhase',
    label: 'Throb Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'orders',
    label: 'H-Tree Orders',
    min: 2,
    max: 9,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'throbGain',
    label: 'Throb Gain',
    min: 0.5,
    max: 4,
    step: 0.1,
    defaultValue: 1.5,
  },
  granularityParam(),
];

/** Sine LFO at rate=1 → one throb cycle per 4s loop (seamless). */
const defaultModulations: Record<string, ParamModulation> = {
  throbPhase: {
    paramKey: 'throbPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [1],
  },
};

const fr = Math.fround;
/** GLSL fract — x - floor(x), float32. */
function fract32(x: number): number {
  return fr(x - Math.floor(x));
}

// scheme-mode: indexed — H-tree limb bands cycle through palette[0..7]
export const hTreeRadialThrob: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'H-Tree Radial Throb',
  description: 'A recursive H-tree whose nested limbs throb outward in radial bands — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 1.0, composite_4_p75_ms: 1.8 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./h-tree-radial-throb.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const throbPhase = getParam(options, paramDefs, 'throbPhase');
      const orders = getParam(options, paramDefs, 'orders');
      const throbGain = getParam(options, paramDefs, 'throbGain');
      return {
        u_throbPhase: throbPhase,
        u_treeScale: fr(TREE_BASE * granularity),
        u_orders: orders,
        u_throbGain: throbGain,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const treeScale = fr(TREE_BASE * granularity);
    const throbPhase = getParam(options, paramDefs, 'throbPhase');
    const orders = Math.round(getParam(options, paramDefs, 'orders'));
    const throbGain = getParam(options, paramDefs, 'throbGain');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = fr(fr(y - fr(height / 2)) / shortEdge);
      for (let x = 0; x < width; x++) {
        const px = fr(fr(x - fr(width / 2)) / shortEdge);

        const gx = fr(px * treeScale);
        const gy = fr(py * treeScale);

        let dist = 1e9;
        let step = 1.0;
        for (let i = 0; i < orders; i++) {
          const cellX = fr(Math.abs(fr(fract32(fr(gx / step)) - 0.5)) * step);
          const cellY = fr(Math.abs(fr(fract32(fr(gy / step)) - 0.5)) * step);
          const bar = i % 2 < 1 ? cellY : cellX;
          if (bar < dist) dist = bar;
          step = fr(step * 0.5);
        }

        const radial = fr(Math.sqrt(fr(fr(px * px) + fr(py * py))));
        const band = fr(
          fr(fr(fr(dist * throbGain) * 8) + fr(radial * 4)) + throbPhase,
        );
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
