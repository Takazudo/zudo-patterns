/**
 * ink-balloon-throb — double-outline balloons throbbing (animated GLSL pattern)
 *
 * Fukidashi family, animated batch #6 (pgen#3232) — epic pgen#3226.
 *
 * A grid of bold DOUBLE-outlined oval balloons (an inner contour nested inside
 * an outer one) with OPEN (background) interiors so a photo or caption shows
 * through. Both contours throb together on a host-resolved phase param
 * (`throbPhase`): r *= 1 + amp*sin(phase). The shader contains NO time math
 * (default 0 ⇒ static output matching the CPU u_modActive==0.0 branch).
 *
 * Byte-parity: the field is seed-INDEPENDENT and all CPU arithmetic runs through
 * Math.fround in the SAME order the .frag evaluates it, so the static fallback
 * agrees with the GPU static branch.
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

const PATTERN_NAME = 'ink-balloon-throb';
const PALETTE_SIZE = 8;
const TWO_PI = 6.28318530717958647692;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellSize',
    label: 'Balloon Spacing',
    min: 90,
    max: 360,
    step: 4,
    defaultValue: 190,
  },
  // Outer oval radius as a fraction of the half-cell.
  {
    type: 'slider',
    key: 'radius',
    label: 'Balloon Size',
    min: 0.4,
    max: 0.95,
    step: 0.01,
    defaultValue: 0.74,
  },
  // Inner contour gap as a fraction of the outer radius.
  {
    type: 'slider',
    key: 'gap',
    label: 'Double-Line Gap',
    min: 0.06,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.14,
  },
  // Outline thickness in normalized ellipse-field units.
  {
    type: 'slider',
    key: 'stroke',
    label: 'Outline Weight',
    min: 0.02,
    max: 0.12,
    step: 0.005,
    defaultValue: 0.05,
  },
  // Throb amplitude (fraction of radius swing).
  {
    type: 'slider',
    key: 'amp',
    label: 'Throb Amount',
    min: 0.02,
    max: 0.2,
    step: 0.005,
    defaultValue: 0.09,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────
  // Throb phase in radians. Host pre-resolves modulation here. Default MUST be 0.
  {
    type: 'slider',
    key: 'throbPhase',
    label: 'Throb Phase',
    min: -6.28318530717958647692,
    max: 6.28318530717958647692,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1 sweeps throbPhase over one full 2π cycle per 4s loop. The
 * integer rate returns the LFO to its start value at the loop boundary so the
 * throb is seamless (loopable:true).
 */
const defaultModulations: Record<string, ParamModulation> = {
  throbPhase: {
    paramKey: 'throbPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// scheme-mode: semantic — palette[0] is the open interior/background, 1..7 ink.
export const inkBalloonThrob: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Ink Balloon Throb',
  description:
    'A grid of bold double-outlined oval balloons with open interiors, throbbing in and out like a heartbeat.',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': two ellipse-field sqrts + a hard threshold per pixel.
  perfScore: {
    reference: { isolated_p75_ms: 1.0, composite_4_p75_ms: 1.8 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./ink-balloon-throb.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const cellSize = getParam(options, paramDefs, 'cellSize');
      const radius = getParam(options, paramDefs, 'radius');
      const gap = getParam(options, paramDefs, 'gap');
      const stroke = getParam(options, paramDefs, 'stroke');
      const amp = getParam(options, paramDefs, 'amp');
      const throbPhase = getParam(options, paramDefs, 'throbPhase');

      // Same fold order as generate(): cell shrinks as granularity grows.
      const cell = Math.fround(cellSize / granularity);

      // Uniform list — same order as 'uniform float …' in the .frag.
      return {
        u_cell: cell,
        u_radius: radius,
        u_gap: gap,
        u_stroke: stroke,
        u_amp: amp,
        u_throbPhase: throbPhase,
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
    const gap = getParam(options, paramDefs, 'gap');
    const stroke = getParam(options, paramDefs, 'stroke');
    const amp = getParam(options, paramDefs, 'amp');
    const throbPhase = getParam(options, paramDefs, 'throbPhase');

    const cell = fr(cellSize / granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [bgR, bgG, bgB] = colors[0];

    const half = fr(cell * 0.5);
    const throb = fr(1.0 + fr(amp * fr(Math.sin(throbPhase))));
    const rx = fr(fr(fr(radius * half) * 1.02) * throb);
    const ry = fr(fr(fr(radius * half) * 0.82) * throb);
    const inv = fr(1.0 - gap);
    const rxi = fr(rx * inv);
    const ryi = fr(ry * inv);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const fyc = fr(y);
      for (let x = 0; x < width; x++) {
        const fxc = fr(x);

        const cellIdX = Math.floor(fr(fxc / cell));
        const cellIdY = Math.floor(fr(fyc / cell));
        const inX = fr(fxc - fr(cellIdX * cell));
        const inY = fr(fyc - fr(cellIdY * cell));

        const px = fr(inX - half);
        const py = fr(inY - half);

        // Outer field: sqrt((px/rx)^2 + (py/ry)^2).
        const oxr = fr(px / rx);
        const oyr = fr(py / ry);
        const outer = fr(Math.sqrt(fr(fr(oxr * oxr) + fr(oyr * oyr))));

        // Inner field at gap-scaled radii.
        const ixr = fr(px / rxi);
        const iyr = fr(py / ryi);
        const inner = fr(Math.sqrt(fr(fr(ixr * ixr) + fr(iyr * iyr))));

        // Per-cell ink color (seed-free, mirrors the shader bucketing).
        const h = fr(Math.abs(fr(fr(cellIdX * 0.47) + fr(cellIdY * 0.31))));
        let idx = (Math.floor(fr(h * 7)) % 7) + 1;
        if (idx < 1) idx = 1;
        if (idx > PALETTE_SIZE - 1) idx = PALETTE_SIZE - 1;
        const [inkR, inkG, inkB] = colors[idx];

        const ringDist = Math.min(
          Math.abs(fr(outer - 1.0)),
          Math.abs(fr(inner - 1.0)),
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
