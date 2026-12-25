/**
 * koch-edge-bloom.ts — Koch-style folded-edge field (animated GLSL pattern)
 *
 * Fractals & L-Systems +8 animated (epic pgen#2957, sub pgen#2973), batch basic-162.
 *
 * Folds each pixel through a stack of 60° triangular reflections (the same
 * self-similar fold that generates the Koch curve), accumulating a distance
 * metric that reads as a blooming fractal edge. The metric is band-bucketed
 * into the palette. A host-resolved `bloomPhase` param scrolls the bands so the
 * edge appears to bloom outward; the shader contains NO time math.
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

const PATTERN_NAME = 'koch-edge-bloom';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // Motion carrier — host pre-resolves per frame; default 0 = static (Convention 2).
  {
    type: 'slider',
    key: 'bloomPhase',
    label: 'Bloom Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // Structural sliders (seedRandomize:false, not modulatable).
  {
    type: 'slider',
    key: 'iterations',
    label: 'Fold Iterations',
    min: 2,
    max: 9,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'edgeGain',
    label: 'Edge Gain',
    min: 0.5,
    max: 6,
    step: 0.1,
    defaultValue: 2.4,
  },
  granularityParam(),
];

const FOLD_BASE = 1.6;

/**
 * Sawtooth LFO at rate=1 ramps bloomPhase across one full band per 4s loop,
 * producing a continuous outward bloom. Integer rate → seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  bloomPhase: {
    paramKey: 'bloomPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

const KEB_C = 0.5; // cos(60°)
const KEB_S = 0.86602540378443864; // sin(60°)

/** One Koch-style triangular fold. Mirrors kochFold() in the .frag. */
function kochFold(px: number, py: number): [number, number] {
  const fr = Math.fround;
  let x = fr(Math.abs(px));
  const y = py;
  const d = fr(fr(x * KEB_C) + fr(y * -KEB_S));
  const m = Math.min(d, 0);
  x = fr(x - fr(fr(2 * m) * KEB_C));
  const ny = fr(y - fr(fr(2 * m) * -KEB_S));
  return [x, ny];
}

// scheme-mode: indexed — fractal edge bands cycle through palette[0..7]
export const kochEdgeBloom: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Koch Edge Bloom',
  description: 'Self-similar triangular folds bloom outward like a Koch edge — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 1.2, composite_4_p75_ms: 2.0 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./koch-edge-bloom.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const bloomPhase = getParam(options, paramDefs, 'bloomPhase');
      const iterations = getParam(options, paramDefs, 'iterations');
      const edgeGain = getParam(options, paramDefs, 'edgeGain');
      return {
        u_bloomPhase: bloomPhase,
        u_foldScale: Math.fround(FOLD_BASE * granularity),
        u_iterations: iterations,
        u_edgeGain: edgeGain,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;
    const fr = Math.fround;

    const granularity = getParam(options, paramDefs, 'granularity');
    const foldScale = fr(FOLD_BASE * granularity);
    const bloomPhase = getParam(options, paramDefs, 'bloomPhase');
    const iterations = Math.round(getParam(options, paramDefs, 'iterations'));
    const edgeGain = getParam(options, paramDefs, 'edgeGain');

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

        let qx = fr(px0 * foldScale);
        let qy = fr(py0 * foldScale);
        let metric = 0;
        for (let i = 0; i < iterations; i++) {
          [qx, qy] = kochFold(qx, qy);
          qx = fr(fr(qx * 1.5) - 0.35);
          qy = fr(qy * 1.5);
          metric = fr(metric + fr(Math.sqrt(fr(fr(qx * qx) + fr(qy * qy)))));
        }

        const band = fr(fr(metric * edgeGain) + bloomPhase);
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
