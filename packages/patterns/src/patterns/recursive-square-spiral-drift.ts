/**
 * recursive-square-spiral-drift.ts — recursive square subdivision spiral (animated GLSL pattern)
 *
 * Fractals & L-Systems +8 animated (epic pgen#2957, sub pgen#2973), batch basic-162.
 *
 * Folds each pixel through a stack of rotate+square-fold+scale operations (a
 * self-similar recursive square subdivision arranged into a spiral),
 * accumulating a distance metric that reads as a drifting square spiral. The
 * metric is band-bucketed into the palette. A host-resolved `driftPhase` param
 * scrolls the bands so the spiral appears to drift; the shader contains NO time
 * math.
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

const PATTERN_NAME = 'recursive-square-spiral-drift';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // Motion carrier — host pre-resolves per frame; default 0 = static (Convention 2).
  {
    type: 'slider',
    key: 'driftPhase',
    label: 'Drift Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // Structural sliders (seedRandomize:false, not modulatable).
  {
    type: 'slider',
    key: 'depth',
    label: 'Subdivision Depth',
    min: 2,
    max: 9,
    step: 1,
    defaultValue: 6,
  },
  {
    type: 'slider',
    key: 'driftGain',
    label: 'Drift Gain',
    min: 0.5,
    max: 6,
    step: 0.1,
    defaultValue: 2.5,
  },
  granularityParam(),
];

const SQUARE_BASE = 1.6;

/**
 * Sawtooth LFO at rate=1 ramps driftPhase across one full band per 4s loop,
 * producing a continuous spiral drift. Integer rate → seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  driftPhase: {
    paramKey: 'driftPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

const RSD_C = 0.96592583; // cos(~15°) — spiral drift angle
const RSD_S = 0.25881905; // sin(~15°)

/** One recursive square fold. Mirrors squareFold() in the .frag. */
function squareFold(px: number, py: number): [number, number] {
  const fr = Math.fround;
  const rx = fr(fr(px * RSD_C) - fr(py * RSD_S));
  const ry = fr(fr(px * RSD_S) + fr(py * RSD_C));
  const fx = fr(Math.abs(rx) - 0.5);
  const fy = fr(Math.abs(ry) - 0.5);
  return [fr(fx * 1.8), fr(fy * 1.8)];
}

// scheme-mode: indexed — recursive square bands cycle through palette[0..7]
export const recursiveSquareSpiralDrift: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Recursive Square Spiral Drift',
  description: 'Recursive square subdivisions drift in a spiral as bands scroll — minimal GPU cost',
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
    loadFragSource: () => import('./recursive-square-spiral-drift.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const driftPhase = getParam(options, paramDefs, 'driftPhase');
      const depth = getParam(options, paramDefs, 'depth');
      const driftGain = getParam(options, paramDefs, 'driftGain');
      return {
        u_driftPhase: driftPhase,
        u_squareScale: Math.fround(SQUARE_BASE * granularity),
        u_depth: depth,
        u_driftGain: driftGain,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;
    const fr = Math.fround;

    const granularity = getParam(options, paramDefs, 'granularity');
    const squareScale = fr(SQUARE_BASE * granularity);
    const driftPhase = getParam(options, paramDefs, 'driftPhase');
    const depth = Math.round(getParam(options, paramDefs, 'depth'));
    const driftGain = getParam(options, paramDefs, 'driftGain');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py0 = fr(fr(y - fr(height / 2)) / shortEdge);
      for (let x = 0; x < width; x++) {
        const px0 = fr(fr(x - fr(width / 2)) / shortEdge);

        let qx = fr(px0 * squareScale);
        let qy = fr(py0 * squareScale);
        let metric = 0;
        for (let i = 0; i < depth; i++) {
          [qx, qy] = squareFold(qx, qy);
          metric = fr(metric + fr(Math.sqrt(fr(fr(qx * qx) + fr(qy * qy)))));
        }

        const band = fr(fr(metric * driftGain) + driftPhase);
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
