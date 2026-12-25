/**
 * chatter-bounce — chained dialogue balloons bouncing.
 *
 * Fukidashi family, animated pop/bounce batch #7 / pgen#3233 (epic pgen#3226).
 *
 * Rows of round outlined dialogue balloons, chained left-to-right. Each balloon
 * bounces vertically; the bounce phase increments along the column index, so a
 * Mexican-wave of bounces ripples across each row. Interiors are OPEN (only the
 * outline ring is painted) so a photo / caption sits behind.
 *
 * Motion comes entirely from the host-resolved `bouncePhase` param — the shader
 * and generate() contain NO time math. At bouncePhase=0 (neutral) the CPU
 * generate() output matches the GPU u_modActive==0.0 branch. Every CPU
 * intermediate is run through Math.fround in the shader's evaluation order, and
 * hash21 comes from the shared _gpu-parity-hash module, so the static fallback
 * byte-matches the GPU static branch.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';
import { hash21 } from '@takazudo/zudo-patterns-sdk/gpu-parity';

const PATTERN_NAME = 'chatter-bounce';
const TWO_PI = 6.28318530717958647692;

const paramDefs: ParamDef[] = [
  // Base balloon cell size in pixels (before granularity fold).
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Balloon Size',
    min: 60,
    max: 240,
    step: 10,
    defaultValue: 120,
  },
  // Balloon radius as a fraction of the cell half-size.
  {
    type: 'slider',
    key: 'radius',
    label: 'Balloon Radius',
    min: 0.2,
    max: 0.6,
    step: 0.01,
    defaultValue: 0.38,
  },
  // Outline ring half-thickness as a fraction of the radius.
  {
    type: 'slider',
    key: 'outline',
    label: 'Outline Width',
    min: 0.05,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.22,
  },
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Bounce phase in radians. Host pre-resolves modulation into this value. The
  // shader contains NO time math. Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'bouncePhase',
    label: 'Bounce Phase',
    min: -6.28318530717958647692,
    max: 6.28318530717958647692,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1 sweeps bouncePhase over one full 2π cycle per 4s loop. The
 * integer rate guarantees a seamless loop; depth 2π = one complete bounce cycle
 * per loop for every balloon.
 */
const defaultModulations: Record<string, ParamModulation> = {
  bouncePhase: {
    paramKey: 'bouncePhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// scheme-mode: semantic — palette[0] is the open background, palette[1..7] ink.
export const chatterBounce: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Chatter Bounce',
  description:
    'A chain of round outlined dialogue balloons that bounce up and down in a left-to-right wave, like a lively back-and-forth conversation — empty interiors leave room for text or a photo.',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': per-pixel arithmetic, one hash call, no loops / fbm.
  perfScore: {
    reference: { isolated_p75_ms: 1.0, composite_4_p75_ms: 2.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./chatter-bounce.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      // Do NOT call randomizeDefaults() — the dispatcher passes rand:()=>0.
      // Higher granularity → smaller cells (more balloons).
      const granularity = getParam(options, paramDefs, 'granularity');
      const cellSize = getParam(options, paramDefs, 'cellSize');
      const radius = getParam(options, paramDefs, 'radius');
      const outline = getParam(options, paramDefs, 'outline');
      const bouncePhase = getParam(options, paramDefs, 'bouncePhase');

      // Uniform list — same order as 'uniform float …' in the .frag.
      return {
        u_cell: cellSize / granularity, // granularity folded here
        u_radius: radius,
        u_outline: outline,
        u_bouncePhase: bouncePhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;
    const fr = Math.fround;

    // Granularity — lint scans this body for 'granularity'.
    const granularity = getParam(options, paramDefs, 'granularity');
    const cell = fr(getParam(options, paramDefs, 'cellSize') / granularity);
    const radius = fr(getParam(options, paramDefs, 'radius'));
    const outline = fr(getParam(options, paramDefs, 'outline'));

    // Motion param: read straight from params (default 0). At bouncePhase=0 this
    // is the static frame matching the GPU u_modActive==0.0 branch.
    const bouncePhase = fr(getParam(options, paramDefs, 'bouncePhase'));

    const paletteSize = 8;
    const colors: [number, number, number][] = [];
    for (let i = 0; i < paletteSize; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [br0, bg0, bb0] = colors[0];

    const inner = fr(1.0 - outline);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const gx = fr(x / cell);
        const gy = fr(y / cell);
        const cellIdX = Math.floor(gx);
        const cellIdY = Math.floor(gy);
        const localX = fr(fr(fr(gx - Math.floor(gx)) * 2.0) - 1.0);
        const localY = fr(fr(fr(gy - Math.floor(gy)) * 2.0) - 1.0);

        // Chained bounce offset (same formula as the shader).
        const chain = fr(fr(cellIdX * 0.9) + fr(cellIdY * 0.45));
        const bounce = fr(Math.sin(fr(bouncePhase + chain)));
        const offsetY = fr(bounce * 0.55);

        // Circular balloon SDF with the vertical bounce offset applied.
        const py = fr(localY - offsetY);
        const len = fr(Math.sqrt(fr(fr(localX * localX) + fr(py * py))));
        const radial = fr(len / radius);

        const cellHash = hash21(cellIdX, cellIdY);
        let colIdx = Math.floor(fr(cellHash * 7)) + 1;
        if (colIdx < 1) colIdx = 1;
        if (colIdx > paletteSize - 1) colIdx = paletteSize - 1;
        const [ir, ig, ib] = colors[colIdx];

        const onRing = radial <= 1.0 && radial >= inner;

        const idx = (y * width + x) * 4;
        if (onRing) {
          data[idx] = ir;
          data[idx + 1] = ig;
          data[idx + 2] = ib;
        } else {
          data[idx] = br0;
          data[idx + 1] = bg0;
          data[idx + 2] = bb0;
        }
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
