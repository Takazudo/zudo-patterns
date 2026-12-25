/**
 * tube-weave-flow.ts — an over/under woven lattice of tubes with flowing
 * highlights (animated GLSL pattern).
 *
 * 3D & Dimensional family, batch basic-174 (animated CPU↔GPU twin).
 *
 * Two sets of sinusoidal tube ridges (one per axis) interleave in a basket
 * weave: at each cell a checkerboard parity decides whether the horizontal or
 * vertical tube passes over. The over-tube's rounded cross-section is shaded with
 * a specular highlight that flows along the tube, driven by a modulatable
 * `flowPhase`. The shader contains NO time math — flowPhase is host-resolved.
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

const PATTERN_NAME = 'tube-weave-flow';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier (default 0 = static) ──────────────────────────────────────
  {
    type: 'slider',
    key: 'flowPhase',
    label: 'Flow Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ────────────────
  // Weave cell count across the canvas. Folded with granularity.
  {
    type: 'slider',
    key: 'weaveCount',
    label: 'Weave Count',
    min: 2,
    max: 24,
    step: 1,
    defaultValue: 8,
  },
  // Tube thickness (fraction of a cell occupied by the tube).
  {
    type: 'slider',
    key: 'tubeWidth',
    label: 'Tube Width',
    min: 0.2,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.7,
  },
  // Highlight strength flowing along the over-tube.
  {
    type: 'slider',
    key: 'highlight',
    label: 'Highlight',
    min: 0,
    max: 0.8,
    step: 0.05,
    defaultValue: 0.45,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  flowPhase: {
    paramKey: 'flowPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [TWO_PI], // one full highlight period per loop → seamless flow
  },
};

// scheme-mode: indexed — tube cells cycle through palette[0..7]
export const tubeWeaveFlow: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Tube Weave Flow',
  description: 'An over/under woven lattice of tubes with flowing highlights',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': a few floor()/abs()/sin() ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.8, composite_4_p75_ms: 1.4 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./tube-weave-flow.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const flowPhase = getParam(options, paramDefs, 'flowPhase');
      const weaveCount = getParam(options, paramDefs, 'weaveCount');
      const tubeWidth = getParam(options, paramDefs, 'tubeWidth');
      const highlight = getParam(options, paramDefs, 'highlight');

      return {
        u_flowPhase: flowPhase,
        u_weaveCount: weaveCount * granularity, // weaveCount + granularity folded
        u_tubeWidth: tubeWidth,
        u_highlight: highlight,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const flowPhase = getParam(options, paramDefs, 'flowPhase');
    const weaveCount = getParam(options, paramDefs, 'weaveCount') * granularity;
    const tubeWidth = getParam(options, paramDefs, 'tubeWidth');
    const highlight = getParam(options, paramDefs, 'highlight');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const maxDim = Math.max(width, height);
    const cell = maxDim / Math.max(2, weaveCount);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const gy = y / cell;
      const cyi = Math.floor(gy);
      const fy = gy - cyi; // 0..1 within cell
      for (let x = 0; x < width; x++) {
        const gx = x / cell;
        const cxi = Math.floor(gx);
        const fx = gx - cxi;

        // Basket weave parity: even cells → horizontal tube over, odd → vertical.
        const parity = ((cxi + cyi) % 2 + 2) % 2;
        const halfW = tubeWidth / 2;

        // Distance from each tube's centerline (0.5 within the cell).
        const dH = Math.abs(fy - 0.5); // horizontal tube runs along x
        const dV = Math.abs(fx - 0.5); // vertical tube runs along y

        let bucketRaw: number;
        let dark = 1;
        const onH = dH <= halfW;
        const onV = dV <= halfW;

        if (parity === 0 && onH) {
          // Horizontal tube on top.
          bucketRaw = cyi;
          const flow = 0.5 + 0.5 * Math.sin((gx - flowPhase) * TWO_PI);
          const round = 1 - (dH / halfW) * (dH / halfW);
          dark = 1 - highlight * (1 - flow * round);
        } else if (parity === 1 && onV) {
          // Vertical tube on top.
          bucketRaw = cxi;
          const flow = 0.5 + 0.5 * Math.sin((gy - flowPhase) * TWO_PI);
          const round = 1 - (dV / halfW) * (dV / halfW);
          dark = 1 - highlight * (1 - flow * round);
        } else if (onH) {
          // Horizontal tube underneath, shaded darker.
          bucketRaw = cyi;
          dark = 0.55;
        } else if (onV) {
          // Vertical tube underneath, shaded darker.
          bucketRaw = cxi;
          dark = 0.55;
        } else {
          // Gap between tubes → background.
          bucketRaw = 0;
          dark = 0.35;
        }

        const bucket = ((Math.floor(bucketRaw) % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
        const [cr, cg, cb] = colors[bucket];
        const idx = (y * width + x) * 4;
        data[idx] = cr * dark;
        data[idx + 1] = cg * dark;
        data[idx + 2] = cb * dark;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
