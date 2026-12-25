/**
 * kente-shuttle-march.ts — woven kente strip with a marching weft (animated GLSL).
 *
 * Cultural Patterns +20 epic pgen#2959, Wave 5 sub pgen#2995 (African & Tribal).
 *
 * Models Asante/Ewe kente: a warp of vertical strips overlaid with a weft of
 * horizontal picks. Each cell's palette band is chosen from a checker of the
 * (strip column) and (pick row) indices, so the field reads as an interlaced
 * weave. The host-resolved `shuttleScroll` param marches the weft longitudinally
 * (the loom shuttle passing back and forth). The shader contains NO time math —
 * `shuttleScroll` is resolved per frame by the host BEFORE buildUniforms.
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

const PATTERN_NAME = 'kente-shuttle-march';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Longitudinal weft offset added to the pick-row coordinate. Host resolves
  // modulation into this value before buildUniforms / generate(). NO time math
  // in the shader. Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'shuttleScroll',
    label: 'Shuttle March',
    min: -20,
    max: 20,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ───────────────
  // Number of vertical warp strips across the shorter axis.
  {
    type: 'slider',
    key: 'warpStrips',
    label: 'Warp Strips',
    min: 2,
    max: 24,
    step: 1,
    defaultValue: 8,
  },
  // Number of horizontal weft picks across the shorter axis.
  {
    type: 'slider',
    key: 'weftPicks',
    label: 'Weft Picks',
    min: 2,
    max: 24,
    step: 1,
    defaultValue: 8,
  },
  // Strength of the alternating warp/weft shading (interlace contrast).
  {
    type: 'slider',
    key: 'interlace',
    label: 'Interlace',
    min: 0,
    max: 0.8,
    step: 0.02,
    defaultValue: 0.35,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 marches the weft exactly one pick per 4s loop. Depth =
 * 1 = one weft band, so the shuttle returns to its start at the loop boundary
 * (loopable:true holds). Integer rate guarantees seamless wrap.
 */
const defaultModulations: Record<string, ParamModulation> = {
  shuttleScroll: {
    paramKey: 'shuttleScroll',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — weave cells cycle through palette[0..7]
export const kenteShuttleMarch: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Kente Shuttle March',
  description: 'Interlaced kente strip-weave with a weft that marches across the loom',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': a couple of floor()/mod() ops per pixel, no loops/noise.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./kente-shuttle-march.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const shuttleScroll = getParam(options, paramDefs, 'shuttleScroll');
      const warpStrips = getParam(options, paramDefs, 'warpStrips');
      const weftPicks = getParam(options, paramDefs, 'weftPicks');
      const interlace = getParam(options, paramDefs, 'interlace');

      return {
        u_warpStrips: warpStrips * granularity, // granularity folded here
        u_weftPicks: weftPicks * granularity,
        u_shuttleScroll: shuttleScroll,
        u_interlace: interlace,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const warpStrips = getParam(options, paramDefs, 'warpStrips') * granularity;
    const weftPicks = getParam(options, paramDefs, 'weftPicks') * granularity;
    const shuttleScroll = getParam(options, paramDefs, 'shuttleScroll');
    const interlace = getParam(options, paramDefs, 'interlace');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const uy = (y - height / 2) / shortEdge + 0.5;
      for (let x = 0; x < width; x++) {
        const ux = (x - width / 2) / shortEdge + 0.5;

        const col = Math.floor(ux * warpStrips);
        const row = Math.floor(uy * weftPicks + shuttleScroll);

        // Interlace checker: warp on top for even cells, weft on top for odd.
        const overUnder = (((col + row) % 2) + 2) % 2;
        const bandRaw = col + row;
        const bucket = ((bandRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        // Warp-over cells sit slightly proud (brighter); weft-over recede.
        const shade = overUnder === 0 ? 1 + interlace * 0.5 : 1 - interlace;

        const [cr, cg, cb] = colors[bucket];
        const idx = (y * width + x) * 4;
        data[idx] = Math.min(255, cr * shade);
        data[idx + 1] = Math.min(255, cg * shade);
        data[idx + 2] = Math.min(255, cb * shade);
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
