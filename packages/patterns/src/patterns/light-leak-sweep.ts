/**
 * light-leak-sweep.ts — drifting light-leak streak (animated GLSL pattern)
 *
 * Foundations Basics Wave 1, batch basic-141 (epic pgen#2934).
 *
 * Lays a gentle two-tone palette base, then adds a soft angled bright streak
 * (the "light leak") whose position sweeps across the canvas as a host-resolved
 * phase (`sweepPhase`) ramps. The leak brightens the palette where it lands.
 * Default 0 ⇒ static. The shader contains NO time math.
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

const PATTERN_NAME = 'light-leak-sweep';
const PALETTE_SIZE = 8;
const TWO_PI = Math.fround(Math.PI * 2);

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'sweepPhase',
    label: 'Sweep Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // Leak streak width.
  {
    type: 'slider',
    key: 'leakWidth',
    label: 'Leak Width',
    min: 0.05,
    max: 0.6,
    step: 0.01,
    defaultValue: 0.25,
  },
  // Leak streak tilt, in turns.
  {
    type: 'slider',
    key: 'leakTilt',
    label: 'Leak Tilt',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0.15,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  sweepPhase: {
    paramKey: 'sweepPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — base gradient + leak highlight from palette[0..7]
export const lightLeakSweep: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Light Leak Sweep',
  description: 'A soft bright light-leak streak sweeping across a palette base — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one dot product + an exp falloff per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.5, composite_4_p75_ms: 0.9 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./light-leak-sweep.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const sweepPhase = getParam(options, paramDefs, 'sweepPhase');
      const leakWidth = getParam(options, paramDefs, 'leakWidth');
      const leakTilt = getParam(options, paramDefs, 'leakTilt');
      return {
        u_sweepPhase: sweepPhase,
        u_leakWidth: leakWidth,
        u_leakTilt: leakTilt,
        u_granularity: granularity,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const sweepPhase = getParam(options, paramDefs, 'sweepPhase');
    const leakWidth = getParam(options, paramDefs, 'leakWidth');
    const leakTilt = getParam(options, paramDefs, 'leakTilt');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const ang = Math.fround(leakTilt * TWO_PI);
    const ca = Math.fround(Math.cos(ang));
    const sa = Math.fround(Math.sin(ang));
    // Leak center sweeps across [-0.7, 0.7] as the phase ramps.
    const center = Math.fround(Math.fround(0.7) * Math.sin(Math.fround(sweepPhase * TWO_PI)));

    // Base gradient endpoints: palette[1] → palette[2].
    const [r0, g0, b0] = colors[1];
    const [r1, g1, b1] = colors[2];
    // Leak highlight color: palette[4].
    const [lr, lg, lb] = colors[4];

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = Math.fround(Math.fround(y - Math.fround(height * 0.5)) / shortEdge);
      for (let x = 0; x < width; x++) {
        const px = Math.fround(Math.fround(x - Math.fround(width * 0.5)) / shortEdge);

        // Vertical-ish base gradient, granularity folded into its scale.
        const grad = Math.fround(
          Math.fround(0.5) +
            Math.fround(Math.fround(0.5) * Math.fround(Math.fround(py * granularity))),
        );
        const gc = Math.fround(Math.max(0, Math.min(1, grad)));

        // Distance to the tilted leak axis.
        const proj = Math.fround(Math.fround(px * ca) + Math.fround(py * sa));
        const dist = Math.fround(proj - center);
        // Gaussian-ish falloff streak.
        const n = Math.fround(dist / leakWidth);
        const leak = Math.fround(Math.fround(1.0) / Math.fround(1.0 + Math.fround(n * n)));

        const baseR = Math.fround(r0 + Math.fround(Math.fround(r1 - r0) * gc));
        const baseG = Math.fround(g0 + Math.fround(Math.fround(g1 - g0) * gc));
        const baseB = Math.fround(b0 + Math.fround(Math.fround(b1 - b0) * gc));

        const idx = (y * width + x) * 4;
        data[idx] = Math.fround(baseR + Math.fround(Math.fround(lr - baseR) * leak));
        data[idx + 1] = Math.fround(baseG + Math.fround(Math.fround(lg - baseG) * leak));
        data[idx + 2] = Math.fround(baseB + Math.fround(Math.fround(lb - baseB) * leak));
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
