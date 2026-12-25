/**
 * pythagoras-canopy-breathe.ts — nested Pythagoras-square depth (animated GLSL).
 *
 * Fractals & L-Systems +8 animated (epic pgen#2957, sub pgen#2973), batch basic-162.
 *
 * Each pixel is run through the Pythagoras-tree generator (abs fold + 45°
 * rotate + √2 scale + shift) several times, accumulating a depth metric that is
 * bucketed into the palette. A host-resolved `breathePhase` scrolls the bands
 * so the canopy appears to breathe in and out. The shader contains NO time math.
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

const PATTERN_NAME = 'pythagoras-canopy-breathe';
const PALETTE_SIZE = 8;
const CANOPY_BASE = 1.5;
const COS45 = 0.70710678118654752440;
const SQRT2 = 1.41421356237309504880;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'breathePhase',
    label: 'Breathe Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  {
    type: 'slider',
    key: 'branches',
    label: 'Branch Depth',
    min: 3,
    max: 11,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'canopyGain',
    label: 'Canopy Gain',
    min: 0.5,
    max: 5,
    step: 0.1,
    defaultValue: 2.2,
  },
  granularityParam(),
];

/** Sine LFO at rate=1 → one breathe cycle per 4s loop (seamless). */
const defaultModulations: Record<string, ParamModulation> = {
  breathePhase: {
    paramKey: 'breathePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [1],
  },
};

const fr = Math.fround;
/** GLSL smoothstep(e0,e1,x) in float32. */
function smoothstep32(e0: number, e1: number, x: number): number {
  let t = fr(fr(x - e0) / fr(e1 - e0));
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  return fr(fr(t * t) * fr(3 - fr(2 * t)));
}

// scheme-mode: indexed — canopy depth bands cycle through palette[0..7]
export const pythagorasCanopyBreathe: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Pythagoras Canopy Breathe',
  description: 'A nested Pythagoras-square canopy whose depth bands breathe in and out — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 1.3, composite_4_p75_ms: 2.2 },
    tier: 'medium',
  },

  gpu: {
    loadFragSource: () => import('./pythagoras-canopy-breathe.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const breathePhase = getParam(options, paramDefs, 'breathePhase');
      const branches = getParam(options, paramDefs, 'branches');
      const canopyGain = getParam(options, paramDefs, 'canopyGain');
      return {
        u_breathePhase: breathePhase,
        u_canopyScale: fr(CANOPY_BASE * granularity),
        u_branches: branches,
        u_canopyGain: canopyGain,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const canopyScale = fr(CANOPY_BASE * granularity);
    const breathePhase = getParam(options, paramDefs, 'breathePhase');
    const branches = Math.round(getParam(options, paramDefs, 'branches'));
    const canopyGain = getParam(options, paramDefs, 'canopyGain');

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

        let qx = fr(fr(px0 * canopyScale) + 0.5);
        let qy = fr(py0 * canopyScale);
        let depth = 0;
        for (let i = 0; i < branches; i++) {
          qx = Math.abs(qx);
          let rx = fr(fr(qx * COS45) - fr(qy * COS45));
          let ry = fr(fr(qx * COS45) + fr(qy * COS45));
          rx = fr(rx * SQRT2);
          ry = fr(fr(ry * SQRT2) - 0.5);
          qx = rx;
          qy = ry;
          const len = fr(Math.sqrt(fr(fr(qx * qx) + fr(qy * qy))));
          depth = fr(depth + smoothstep32(0, 1, len));
        }

        const band = fr(fr(depth * canopyGain) + breathePhase);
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
