/**
 * data-packet-travel.ts — discrete data packets travelling along bus lanes
 * (animated GLSL pattern). Batch 196 — circuits-networks (epic pgen#2960, Wave 6).
 *
 * Horizontal lanes (rows of cells). Within a thin lane strip, packets are
 * spaced periodically along x and slide with `travelPhase`. Each packet is a
 * hard-edged block colored by its index bucket, so the lane reads as a train of
 * coloured packets streaming sideways. Motion comes entirely from the
 * host-resolved `travelPhase` param — the shader contains NO time math.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const PATTERN_NAME = 'data-packet-travel';

const PALETTE_SIZE = 8;
const BASE_LANE = 56; // lane height px at granularity=1

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'travelPhase',
    label: 'Travel Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // Packet length as a fraction of the lane-period (structural).
  {
    type: 'slider',
    key: 'packetFill',
    label: 'Packet Fill',
    min: 0.1,
    max: 0.9,
    step: 0.01,
    defaultValue: 0.55,
  },
  // Lane strip height as a fraction of the lane (structural).
  {
    type: 'slider',
    key: 'laneFill',
    label: 'Lane Fill',
    min: 0.2,
    max: 1,
    step: 0.01,
    defaultValue: 0.7,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  travelPhase: {
    paramKey: 'travelPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one packet-period per loop → seamless travel
  },
};

// scheme-mode: indexed — packets cycle through palette[1..7]; gaps = palette[0]
export const dataPacketTravel: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Data Packet Travel',
  description: 'Discrete data packets streaming along horizontal bus lanes',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.1 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./data-packet-travel.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const travelPhase = getParam(options, paramDefs, 'travelPhase');
      const packetFill = getParam(options, paramDefs, 'packetFill');
      const laneFill = getParam(options, paramDefs, 'laneFill');
      const lane = Math.fround(BASE_LANE / granularity);
      return {
        u_lane: lane,
        u_travelPhase: travelPhase,
        u_packetFill: packetFill,
        u_laneFill: laneFill,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const travelPhase = getParam(options, paramDefs, 'travelPhase');
    const packetFill = getParam(options, paramDefs, 'packetFill');
    const laneFill = getParam(options, paramDefs, 'laneFill');
    const lane = Math.fround(BASE_LANE / granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const bg = colors[0];

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const laneIdx = Math.floor(y / lane);
      const fy = y / lane - laneIdx; // [0,1) within lane
      // Center the lane strip vertically inside the lane.
      const inLane = Math.abs(fy - 0.5) < laneFill * 0.5;

      for (let x = 0; x < width; x++) {
        let r = bg[0];
        let g = bg[1];
        let b = bg[2];

        if (inLane) {
          // Packet position along x; one packet per lane-period (= lane width).
          // Even lanes travel +phase, odd lanes -phase (counter-flowing bus).
          const dir = laneIdx % 2 === 0 ? 1 : -1;
          const px = x / lane - dir * travelPhase;
          const cell = Math.floor(px);
          const fpx = px - cell; // [0,1) within packet-period
          if (fpx < packetFill) {
            const bucket = ((cell % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
            const c = colors[(bucket % 7) + 1];
            r = c[0];
            g = c[1];
            b = c[2];
          }
        }

        const idx = (y * width + x) * 4;
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
