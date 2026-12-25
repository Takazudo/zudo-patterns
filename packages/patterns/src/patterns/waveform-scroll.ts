/**
 * waveform-scroll.ts — stacked audio-waveform lanes that scroll horizontally
 * (animated GLSL pattern).
 *
 * Science & Diagrams family, batch basic-192 (epic pgen#2960).
 *
 * Splits the canvas into horizontal lanes. Each lane draws a sinusoidal
 * waveform trace; the whole field scrolls horizontally as the modulatable
 * `scrollPhase` carrier advances, like a running oscilloscope/audio readout.
 * The shader contains NO time math — `scrollPhase` is host-resolved per frame.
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

const PATTERN_NAME = 'waveform-scroll';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // Motion carrier — host-resolved horizontal scroll. Default 0 = static.
  {
    type: 'slider',
    key: 'scrollPhase',
    label: 'Scroll Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // Number of stacked waveform lanes.
  {
    type: 'slider',
    key: 'lanes',
    label: 'Lanes',
    min: 2,
    max: 12,
    step: 1,
    defaultValue: 6,
  },
  // Wave frequency (cycles across the canvas width).
  {
    type: 'slider',
    key: 'waves',
    label: 'Waves',
    min: 1,
    max: 10,
    step: 0.5,
    defaultValue: 4,
  },
  // Trace thickness (fraction of a lane half-height).
  {
    type: 'slider',
    key: 'traceWidth',
    label: 'Trace Width',
    min: 0.04,
    max: 0.5,
    step: 0.01,
    defaultValue: 0.16,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  scrollPhase: {
    paramKey: 'scrollPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one full wave cycle per loop → seamless horizontal scroll
  },
};

// scheme-mode: indexed — lanes + traces cycle through palette[0..7]
export const waveformScroll: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Waveform Scroll',
  description: 'Stacked audio-waveform lanes scrolling horizontally',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one sin() + an abs() compare per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./waveform-scroll.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const scrollPhase = getParam(options, paramDefs, 'scrollPhase');
      const lanes = getParam(options, paramDefs, 'lanes');
      const waves = getParam(options, paramDefs, 'waves');
      const traceWidth = getParam(options, paramDefs, 'traceWidth');
      return {
        u_lanes: Math.fround(lanes * granularity),
        u_scrollPhase: scrollPhase,
        u_waves: waves,
        u_traceWidth: traceWidth,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const scrollPhase = getParam(options, paramDefs, 'scrollPhase');
    const waves = getParam(options, paramDefs, 'waves');
    const traceWidth = getParam(options, paramDefs, 'traceWidth');
    const lanes = Math.fround(getParam(options, paramDefs, 'lanes') * granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      // Lane coordinate: vertical position scaled to lane index space.
      const ly = Math.fround((y / height) * lanes);
      const laneIdx = Math.floor(ly);
      // Local vertical within lane, centered: [-0.5, 0.5].
      const laneLocal = Math.fround(Math.fround(ly - laneIdx) - 0.5);
      for (let x = 0; x < width; x++) {
        const ux = Math.fround(x / width);

        // Waveform value for this lane: sin of x scrolled by scrollPhase.
        // Each lane gets a small base offset (laneIdx) for variety.
        const phase = Math.fround(
          Math.fround(ux + scrollPhase) * Math.fround(waves * TWO_PI) +
            Math.fround(laneIdx * 0.7),
        );
        const wave = Math.fround(Math.sin(phase) * 0.4);

        // Trace present where the lane-local y is near the waveform value.
        const dist = Math.fround(Math.abs(Math.fround(laneLocal - wave)));
        const onTrace = dist < traceWidth ? 1 : 0;

        // Bucket: trace color cycles per lane (palette[2..7]); else background.
        let bucket = 0;
        if (onTrace) {
          bucket = (((laneIdx % 6) + 6) % 6) + 2;
        }
        const cr = colors[bucket][0];
        const cg = colors[bucket][1];
        const cb = colors[bucket][2];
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
