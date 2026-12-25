/**
 * speech-balloon-breathe — oval speech balloons gently swelling/contracting (animated GLSL pattern)
 *
 * Fukidashi family, animated batch #6 (pgen#3232) — epic pgen#3226.
 *
 * A pixel-space grid of outlined oval speech balloons with OPEN (background)
 * interiors so a photo or caption shows through. Each balloon's radius breathes
 * in and out on a host-resolved phase param (`breathePhase`): r *= 1 +
 * amp*sin(phase). The shader contains NO time math — `breathePhase` is resolved
 * per frame host-side (default 0 ⇒ static output matching the CPU
 * u_modActive==0.0 branch).
 *
 * Byte-parity: the field is seed-INDEPENDENT (no u_seed on either path), and all
 * CPU arithmetic is run through Math.fround in the SAME order the .frag evaluates
 * it, so the static fallback agrees with the GPU static branch.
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

const PATTERN_NAME = 'speech-balloon-breathe';
const PALETTE_SIZE = 8;
const TWO_PI = 6.28318530717958647692;

const paramDefs: ParamDef[] = [
  // Cell size in pixels (one balloon per cell) at granularity 1.
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Balloon Spacing',
    min: 80,
    max: 360,
    step: 4,
    defaultValue: 180,
  },
  // Oval radius as a fraction of the half-cell.
  {
    type: 'slider',
    key: 'radius',
    label: 'Balloon Size',
    min: 0.4,
    max: 0.95,
    step: 0.01,
    defaultValue: 0.72,
  },
  // Outline thickness in normalized ellipse-field units.
  {
    type: 'slider',
    key: 'stroke',
    label: 'Outline Weight',
    min: 0.02,
    max: 0.14,
    step: 0.005,
    defaultValue: 0.06,
  },
  // Breathing amplitude (fraction of radius swing).
  {
    type: 'slider',
    key: 'amp',
    label: 'Breathe Amount',
    min: 0.02,
    max: 0.2,
    step: 0.005,
    defaultValue: 0.08,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────
  // Breathing phase in radians. Host pre-resolves modulation into this value
  // before calling buildUniforms / generate(). Default MUST be 0 (neutral =
  // static output, Convention 2). The shader contains NO time math.
  {
    type: 'slider',
    key: 'breathePhase',
    label: 'Breathe Phase',
    min: -6.28318530717958647692,
    max: 6.28318530717958647692,
    step: 0.01,
    defaultValue: 0,
  },
  // ── B-type granularity ────────────────────────────────────────────────────
  granularityParam(),
];

/**
 * Sine LFO at rate=1 sweeps breathePhase over one full 2π cycle per 4s loop. The
 * integer rate returns the LFO to its start value at the loop boundary, so
 * loopable:true holds — every balloon completes exactly one breath per loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  breathePhase: {
    paramKey: 'breathePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// scheme-mode: semantic — palette[0] is the open interior/background, 1..7 ink.
export const speechBalloonBreathe: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Speech Balloon Breathe',
  description:
    'A grid of outlined oval speech balloons with open interiors that gently swell and contract, as if softly breathing.',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': a couple of ellipse-field sqrts + a hard threshold per pixel.
  perfScore: {
    reference: { isolated_p75_ms: 0.8, composite_4_p75_ms: 1.5 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./speech-balloon-breathe.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const cellSize = getParam(options, paramDefs, 'cellSize');
      const radius = getParam(options, paramDefs, 'radius');
      const stroke = getParam(options, paramDefs, 'stroke');
      const amp = getParam(options, paramDefs, 'amp');
      const breathePhase = getParam(options, paramDefs, 'breathePhase');

      // Same fold order as generate(): cell shrinks as granularity grows.
      const cell = Math.fround(cellSize / granularity);

      // Uniform list — same order as 'uniform float …' in the .frag.
      return {
        u_cell: cell,
        u_radius: radius,
        u_stroke: stroke,
        u_amp: amp,
        u_breathePhase: breathePhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;
    const fr = Math.fround;

    // Granularity — lint (zoom-must-be-honoured) scans this body for it.
    const granularity = getParam(options, paramDefs, 'granularity');
    const cellSize = getParam(options, paramDefs, 'cellSize');
    const radius = getParam(options, paramDefs, 'radius');
    const stroke = getParam(options, paramDefs, 'stroke');
    const amp = getParam(options, paramDefs, 'amp');
    // Motion param: default 0 ⇒ static. Host pre-resolves it per frame.
    const breathePhase = getParam(options, paramDefs, 'breathePhase');

    const cell = fr(cellSize / granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [bgR, bgG, bgB] = colors[0];

    // Breathe factor — mirrors the shader float order (sin(0)==0 ⇒ static).
    const breathe = fr(1.0 + fr(amp * fr(Math.sin(breathePhase))));
    const half = fr(cell * 0.5);
    const rx = fr(fr(fr(radius * half) * 1.05) * breathe);
    const ry = fr(fr(fr(radius * half) * 0.78) * breathe);
    const tr = fr(fr(cell * 0.12) * breathe);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const fy = fr(y);
      for (let x = 0; x < width; x++) {
        const fx = fr(x);

        // Integer cell index + in-cell position (float32 order matches .frag).
        const cellIdX = Math.floor(fr(fx / cell));
        const cellIdY = Math.floor(fr(fy / cell));
        const inX = fr(fx - fr(cellIdX * cell));
        const inY = fr(fy - fr(cellIdY * cell));

        // Ellipse field.
        const dx = fr(fr(inX - half) / rx);
        const dy = fr(fr(inY - half) / ry);
        const field = fr(Math.sqrt(fr(fr(dx * dx) + fr(dy * dy))));

        // Tail notch (below-left of the oval).
        const tcx = fr(half - fr(rx * 0.45));
        const tcy = fr(half + fr(ry * 0.95));
        const tdx = fr(fr(inX - tcx) / tr);
        const tdy = fr(fr(inY - tcy) / tr);
        const tailField = fr(Math.sqrt(fr(fr(tdx * tdx) + fr(tdy * tdy))));

        // Per-cell ink color (seed-free, mirrors the shader bucketing).
        const h = fr(Math.abs(fr(fr(cellIdX * 0.5) + fr(cellIdY * 0.37))));
        let idx = (Math.floor(fr(h * 7)) % 7) + 1;
        if (idx < 1) idx = 1;
        if (idx > PALETTE_SIZE - 1) idx = PALETTE_SIZE - 1;
        const [inkR, inkG, inkB] = colors[idx];

        const ringDist = Math.min(
          Math.abs(fr(field - 1.0)),
          Math.abs(fr(tailField - 1.0)),
        );

        let r = bgR;
        let g = bgG;
        let b = bgB;
        if (ringDist < stroke) {
          r = inkR;
          g = inkG;
          b = inkB;
        }

        const o = (y * width + x) * 4;
        data[o] = r;
        data[o + 1] = g;
        data[o + 2] = b;
        data[o + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
