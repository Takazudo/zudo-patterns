/**
 * sierpinski-spin-cascade.ts — rotating Sierpinski depth field (animated GLSL).
 *
 * Fractals & L-Systems +8 animated (epic pgen#2957, sub pgen#2973), batch basic-162.
 *
 * Maps each pixel into Sierpinski-gasket coordinates and accumulates a
 * "depth-in-hole" count across subdivision levels, bucketing it into the
 * palette. A host-resolved `spinPhase` rotation slowly turns the whole gasket,
 * cascading the depth bands around. The shader contains NO time math.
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

const PATTERN_NAME = 'sierpinski-spin-cascade';
const PALETTE_SIZE = 8;
const TRI_BASE = 2.0;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'spinPhase',
    label: 'Spin Phase',
    min: -6.2832,
    max: 6.2832,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'levels',
    label: 'Subdivision Levels',
    min: 2,
    max: 9,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'depthGain',
    label: 'Depth Gain',
    min: 0.5,
    max: 4,
    step: 0.1,
    defaultValue: 1.5,
  },
  granularityParam(),
];

/** Sine LFO at rate=1 → one full rotation cycle per 4s loop (seamless). */
const defaultModulations: Record<string, ParamModulation> = {
  spinPhase: {
    paramKey: 'spinPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [Math.PI],
  },
};

const fr = Math.fround;
/** GLSL fract — x - floor(x), float32. */
function fract32(x: number): number {
  return fr(x - Math.floor(x));
}

// scheme-mode: indexed — gasket depth bands cycle through palette[0..7]
export const sierpinskiSpinCascade: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Sierpinski Spin Cascade',
  description: 'A rotating Sierpinski gasket whose recursion-depth bands cascade around — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 1.1, composite_4_p75_ms: 1.9 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./sierpinski-spin-cascade.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const spinPhase = getParam(options, paramDefs, 'spinPhase');
      const levels = getParam(options, paramDefs, 'levels');
      const depthGain = getParam(options, paramDefs, 'depthGain');
      return {
        u_spinPhase: spinPhase,
        u_triScale: fr(TRI_BASE * granularity),
        u_levels: levels,
        u_depthGain: depthGain,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const triScale = fr(TRI_BASE * granularity);
    const spinPhase = getParam(options, paramDefs, 'spinPhase');
    const levels = Math.round(getParam(options, paramDefs, 'levels'));
    const depthGain = getParam(options, paramDefs, 'depthGain');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const cs = fr(Math.cos(spinPhase));
    const sn = fr(Math.sin(spinPhase));

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = fr(fr(y - fr(height / 2)) / shortEdge);
      for (let x = 0; x < width; x++) {
        const px = fr(fr(x - fr(width / 2)) / shortEdge);

        const rx0 = fr(fr(px * cs) - fr(py * sn));
        const ry0 = fr(fr(px * sn) + fr(py * cs));
        const rx = fr(fr(rx0 * triScale) + 0.5);
        const ry = fr(fr(ry0 * triScale) + 0.5);

        let qx = rx;
        let qy = ry;
        let depth = 0;
        for (let i = 0; i < levels; i++) {
          qx = fract32(qx);
          qy = fract32(qy);
          const inHole = fr(qx + qy) >= 1 ? 1 : 0;
          depth = fr(depth + inHole);
          qx = fr(qx * 2);
          qy = fr(qy * 2);
        }

        const rlen = fr(Math.sqrt(fr(fr(rx * rx) + fr(ry * ry))));
        const band = fr(fr(depth * depthGain) + fr(rlen * 0.5));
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
