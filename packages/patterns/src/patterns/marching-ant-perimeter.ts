/**
 * marching-ant-perimeter.ts — animated GLSL pattern: marching-ant dashed rows
 *
 * Stripes & Lines family, animated. A field of horizontal dashed lines (the
 * classic "marching ants" selection rule) whose dash phase scrolls along each
 * line, so the dashes appear to crawl sideways. Motion comes from a host-resolved
 * `crawlPhase`; NO time math in the shader.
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

const PATTERN_NAME = 'marching-ant-perimeter';
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  // Number of dashed rows down the canvas (before granularity).
  {
    type: 'slider',
    key: 'rowCount',
    label: 'Row Count',
    min: 4,
    max: 30,
    step: 1,
    defaultValue: 14,
  },
  // Dash periods across the canvas width — how many dash+gap cells per row.
  {
    type: 'slider',
    key: 'dashPeriods',
    label: 'Dash Periods',
    min: 4,
    max: 40,
    step: 1,
    defaultValue: 18,
  },
  // Fraction of each dash period that is ink (rest is gap → bg colour).
  {
    type: 'slider',
    key: 'dashDuty',
    label: 'Dash Duty',
    min: 0.2,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.55,
  },
  // Line thickness as a fraction of the row height.
  {
    type: 'slider',
    key: 'lineThickness',
    label: 'Line Thickness',
    min: 0.1,
    max: 0.8,
    step: 0.05,
    defaultValue: 0.4,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────────
  // Dash crawl offset (in dash periods) along each row. Host pre-resolves
  // modulation; NO time math in the shader. Default MUST be 0.
  {
    type: 'slider',
    key: 'crawlPhase',
    label: 'Crawl Phase',
    min: -4,
    max: 4,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1, depth=1 advances crawlPhase by exactly one dash period
 * per 4s loop. Integer rate + one-period depth → the ants crawl endlessly yet
 * land back on the t=0 dash positions at loop end (loopable:true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  crawlPhase: {
    paramKey: 'crawlPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — dashes pick palette[1..7] per row, gaps use palette[0]
export const marchingAntPerimeter: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Marching Ant Perimeter',
  description: 'Rows of crawling dashed lines like a marching-ant selection marquee',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': a dash duty test + row band per pixel, no loops or noise.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./marching-ant-perimeter.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const rowCount = getParam(options, paramDefs, 'rowCount');
      const dashPeriods = getParam(options, paramDefs, 'dashPeriods');
      const dashDuty = getParam(options, paramDefs, 'dashDuty');
      const lineThickness = getParam(options, paramDefs, 'lineThickness');
      const crawlPhase = getParam(options, paramDefs, 'crawlPhase');

      return {
        u_rowCount: rowCount * granularity, // granularity folded into row density
        u_dashPeriods: dashPeriods,
        u_dashDuty: dashDuty,
        u_lineThickness: lineThickness,
        u_crawlPhase: crawlPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const rowCount = getParam(options, paramDefs, 'rowCount') * granularity;
    const dashPeriods = getParam(options, paramDefs, 'dashPeriods');
    const dashDuty = getParam(options, paramDefs, 'dashDuty');
    const lineThickness = getParam(options, paramDefs, 'lineThickness');
    const crawlPhase = getParam(options, paramDefs, 'crawlPhase');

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
      const within = rowCoord - rowIndex; // 0..1 within the row band

      // Each row carries one of the 7 fg colours, cycling down the canvas.
      const fgIdx = (rowIndex % (PALETTE_SIZE - 1)) + 1;
      const fg = colors[fgIdx];

      // Centred line: ink only within the central lineThickness fraction.
      const onLine = Math.abs(within - 0.5) < lineThickness * 0.5;

      for (let x = 0; x < width; x++) {
        const u = x / Math.max(1, width - 1);
        // Dash phase along the row, crawling by crawlPhase.
        const dashCoord = u * dashPeriods + crawlPhase;
        const dashFrac = dashCoord - Math.floor(dashCoord);
        const onDash = dashFrac < dashDuty;

        const c = onLine && onDash ? fg : bg;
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
