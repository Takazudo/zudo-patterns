/**
 * frond-sway-breeze.ts — vertical fronds swaying in a breeze (animated GLSL pattern)
 *
 * GLSL Animated Patterns — nature-animal batch basic-170.
 *
 * Columns of fronds rise from the bottom; each column's horizontal bend is a
 * sine of (height + columnPhase), and the whole field is sheared by a
 * modulatable `swayPhase` so the fronds rock side-to-side like grass in wind.
 * A pixel is "frond" when its horizontal distance to the swaying stalk axis is
 * within the blade half-width; palette band is chosen by column index. The
 * shader contains NO time math — `swayPhase` is host-resolved per frame.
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

const PATTERN_NAME = 'frond-sway-breeze';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Side-to-side sway offset (radians) added to each column's bend phase. Host
  // resolves it per frame; shader has NO time math. Default MUST be 0 (neutral).
  {
    type: 'slider',
    key: 'swayPhase',
    label: 'Sway Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──────────────
  // Number of frond columns across the field.
  {
    type: 'slider',
    key: 'columns',
    label: 'Columns',
    min: 4,
    max: 40,
    step: 1,
    defaultValue: 14,
  },
  // Maximum horizontal bend amplitude (fraction of a column width).
  {
    type: 'slider',
    key: 'swayAmp',
    label: 'Sway Amplitude',
    min: 0,
    max: 1.2,
    step: 0.01,
    defaultValue: 0.5,
  },
  // Blade half-width as a fraction of a column width.
  {
    type: 'slider',
    key: 'bladeWidth',
    label: 'Blade Width',
    min: 0.05,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.22,
  },
  // Vertical wave frequency of each frond's bend.
  {
    type: 'slider',
    key: 'waveFreq',
    label: 'Wave Frequency',
    min: 0.5,
    max: 6,
    step: 0.1,
    defaultValue: 2.2,
  },
  // B-type granularity — folds into the column count.
  granularityParam(),
];

/**
 * Sine LFO rocks swayPhase back-and-forth over a 4s loop; the sine returns to
 * its start at loop end so `loopable: true` holds for a seamless side-to-side sway.
 */
const defaultModulations: Record<string, ParamModulation> = {
  swayPhase: {
    paramKey: 'swayPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — frond columns cycle through palette[0..7]
export const frondSwayBreeze: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Frond Sway Breeze',
  description: 'Vertical fronds rocking side-to-side in a breeze — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': a sin + a couple of arith ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./frond-sway-breeze.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const swayPhase = getParam(options, paramDefs, 'swayPhase');
      const columns = getParam(options, paramDefs, 'columns');
      const swayAmp = getParam(options, paramDefs, 'swayAmp');
      const bladeWidth = getParam(options, paramDefs, 'bladeWidth');
      const waveFreq = getParam(options, paramDefs, 'waveFreq');

      return {
        u_columns: Math.fround(columns * granularity), // granularity folded here
        u_swayPhase: swayPhase,
        u_swayAmp: swayAmp,
        u_bladeWidth: bladeWidth,
        u_waveFreq: waveFreq,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const columns = Math.fround(getParam(options, paramDefs, 'columns') * granularity);
    const swayPhase = getParam(options, paramDefs, 'swayPhase');
    const swayAmp = getParam(options, paramDefs, 'swayAmp');
    const bladeWidth = getParam(options, paramDefs, 'bladeWidth');
    const waveFreq = getParam(options, paramDefs, 'waveFreq');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      // v: 0 at bottom (root), 1 at top (tip). Bend grows toward the tip.
      const v = 1 - y / height;
      for (let x = 0; x < width; x++) {
        const u = (x / width) * columns; // column-space coordinate
        const colF = Math.floor(u);
        const frac = u - colF; // 0..1 within the column

        // Each column gets a phase offset so neighbours bend out of sync.
        const colPhase = colF * 0.7;
        // Horizontal bend at this height — sways with swayPhase.
        const bend = Math.sin(v * waveFreq * TWO_PI + colPhase + swayPhase) * swayAmp * v;
        // Stalk axis sits at column center (0.5) plus the bend.
        const axis = 0.5 + bend;
        const dist = Math.abs(frac - axis);

        const bucketRaw = colF;
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        const idx = (y * width + x) * 4;
        if (dist <= bladeWidth) {
          // Taper toward the tip so blades read as fronds, not bars.
          const shade = 0.55 + 0.45 * v;
          const [cr, cg, cb] = colors[bucket];
          data[idx] = cr * shade;
          data[idx + 1] = cg * shade;
          data[idx + 2] = cb * shade;
        } else {
          const [br, bg, bb] = colors[0];
          data[idx] = br;
          data[idx + 1] = bg;
          data[idx + 2] = bb;
        }
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
