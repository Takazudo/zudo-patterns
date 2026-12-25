/**
 * dash-relay-marquee.ts — animated GLSL pattern: travelling dash relay
 *
 * Stripes & Lines family, animated. Stacked dashed rows whose dashes travel
 * horizontally, with each row offset so the dashes hand off like a relay /
 * marquee chase. Motion comes from a host-resolved `travelPhase`; NO time math
 * in the shader.
 *
 * Contract: docs/animated-glsl-pattern-authoring.md
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, hexToRgb, paletteAt } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'dash-relay-marquee';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // Number of dashed rows down the canvas (before granularity).
  {
    type: 'slider',
    key: 'rowCount',
    label: 'Row Count',
    min: 3,
    max: 24,
    step: 1,
    defaultValue: 10,
  },
  // Dash periods across the canvas width per row.
  {
    type: 'slider',
    key: 'dashPeriods',
    label: 'Dash Periods',
    min: 4,
    max: 36,
    step: 1,
    defaultValue: 14,
  },
  // Ink fraction of each dash period (rest is gap → bg colour).
  {
    type: 'slider',
    key: 'dashDuty',
    label: 'Dash Duty',
    min: 0.2,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.5,
  },
  // Per-row phase offset (in dash periods) creating the relay hand-off stagger.
  {
    type: 'slider',
    key: 'rowStagger',
    label: 'Row Stagger',
    min: 0,
    max: 1,
    step: 0.02,
    defaultValue: 0.25,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Dash travel offset (in dash periods). Host pre-resolves modulation; NO time
  // math in the shader. Default MUST be 0.
  {
    type: 'slider',
    key: 'travelPhase',
    label: 'Travel Phase',
    min: -4,
    max: 4,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1, depth=1 advances travelPhase by exactly one dash
 * period per 4s loop. Integer rate + one-period depth → the dashes travel
 * endlessly and land back on the t=0 positions at loop end (loopable:true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  travelPhase: {
    paramKey: 'travelPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — each row's dashes pick palette[1..7], gaps use palette[0]
export const dashRelayMarquee: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Dash Relay Marquee',
  description: 'Stacked dashed rows whose dashes travel and hand off like a relay marquee chase',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': a row band + a dash duty test per pixel, no loops or noise.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./dash-relay-marquee.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const rowCount = getParam(options, paramDefs, 'rowCount');
      const dashPeriods = getParam(options, paramDefs, 'dashPeriods');
      const dashDuty = getParam(options, paramDefs, 'dashDuty');
      const rowStagger = getParam(options, paramDefs, 'rowStagger');
      const travelPhase = getParam(options, paramDefs, 'travelPhase');

      return {
        u_rowCount: rowCount * granularity, // granularity folded into row density
        u_dashPeriods: dashPeriods,
        u_dashDuty: dashDuty,
        u_rowStagger: rowStagger,
        u_travelPhase: travelPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const rowCount = getParam(options, paramDefs, 'rowCount') * granularity;
    const dashPeriods = getParam(options, paramDefs, 'dashPeriods');
    const dashDuty = getParam(options, paramDefs, 'dashDuty');
    const rowStagger = getParam(options, paramDefs, 'rowStagger');
    const travelPhase = getParam(options, paramDefs, 'travelPhase');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const bg = colors[0];

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const v = y / Math.max(1, height - 1);
      const rowCoord = v * rowCount;
      const rowIndex = Math.floor(rowCoord);
      // Per-row offset gives the relay hand-off stagger.
      const rowOffset = rowIndex * rowStagger;
      const fgIdx = (rowIndex % (PALETTE_SIZE - 1)) + 1;
      const fg = colors[fgIdx];

      for (let x = 0; x < width; x++) {
        const u = x / Math.max(1, width - 1);
        const dashCoord = u * dashPeriods + travelPhase + rowOffset;
        const dashFrac = dashCoord - Math.floor(dashCoord);
        const onDash = dashFrac < dashDuty;

        const c = onDash ? fg : bg;
        const idx = (y * width + x) * 4;
        data[idx] = c[0];
        data[idx + 1] = c[1];
        data[idx + 2] = c[2];
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
