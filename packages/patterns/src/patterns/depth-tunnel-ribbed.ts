/**
 * depth-tunnel-ribbed.ts — pseudo-3D tunnel with raised circular ribs rushing
 * into the screen (animated GLSL pattern).
 *
 * 3D & Dimensional family, batch basic-174 (animated CPU↔GPU twin).
 *
 * Maps each pixel to polar coords about the canvas center, derives a depth
 * coordinate as k / radius, and adds a high-frequency cosine "rib" modulation
 * along the depth axis so the tunnel reads as a ribbed/corrugated pipe. A
 * modulatable `depthScroll` slides the depth coordinate longitudinally for a
 * forward rush. The shader contains NO time math — depthScroll is host-resolved.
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

const PATTERN_NAME = 'depth-tunnel-ribbed';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;
// Divide-by-zero guard at the tunnel center (radius→0). Technical epsilon.
const RADIUS_FLOOR = 0.0025;

const paramDefs: ParamDef[] = [
  // ── Motion carrier (default 0 = static) ──────────────────────────────────────
  {
    type: 'slider',
    key: 'depthScroll',
    label: 'Depth Scroll',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ────────────────
  // Depth band density. Folded with granularity into the depth scale.
  {
    type: 'slider',
    key: 'depthFactor',
    label: 'Depth Factor',
    min: 0.1,
    max: 1.5,
    step: 0.01,
    defaultValue: 0.35,
  },
  // Rib frequency — number of corrugation ridges per depth band.
  {
    type: 'slider',
    key: 'ribFreq',
    label: 'Rib Frequency',
    min: 1,
    max: 16,
    step: 1,
    defaultValue: 6,
  },
  // Rib depth — how strongly ribs darken the walls.
  {
    type: 'slider',
    key: 'ribDepth',
    label: 'Rib Depth',
    min: 0,
    max: 0.8,
    step: 0.05,
    defaultValue: 0.4,
  },
  // Wall-darkening rate toward large radius.
  {
    type: 'slider',
    key: 'wallDarken',
    label: 'Wall Darken',
    min: 0,
    max: 6,
    step: 0.1,
    defaultValue: 2.2,
  },
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  depthScroll: {
    paramKey: 'depthScroll',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one full longitudinal band per loop → seamless forward rush
  },
};

// scheme-mode: indexed — tunnel walls cycle through palette[0..7]
export const depthTunnelRibbed: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Depth Tunnel (Ribbed)',
  description: 'Pseudo-3D ribbed pipe tunnel rushing into the screen',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one sqrt + atan + cos + a few arith ops per pixel, no loops/fbm.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./depth-tunnel-ribbed.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const depthScroll = getParam(options, paramDefs, 'depthScroll');
      const depthFactor = getParam(options, paramDefs, 'depthFactor');
      const ribFreq = getParam(options, paramDefs, 'ribFreq');
      const ribDepth = getParam(options, paramDefs, 'ribDepth');
      const wallDarken = getParam(options, paramDefs, 'wallDarken');

      return {
        u_depthK: depthFactor * granularity, // depthFactor + granularity folded
        u_depthScroll: depthScroll,
        u_ribFreq: ribFreq,
        u_ribDepth: ribDepth,
        u_wallDarken: wallDarken,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const depthFactor = getParam(options, paramDefs, 'depthFactor');
    const depthK = depthFactor * granularity;
    const depthScroll = getParam(options, paramDefs, 'depthScroll');
    const ribFreq = getParam(options, paramDefs, 'ribFreq');
    const ribDepth = getParam(options, paramDefs, 'ribDepth');
    const wallDarken = getParam(options, paramDefs, 'wallDarken');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = (y - height / 2) / shortEdge;
      for (let x = 0; x < width; x++) {
        const px = (x - width / 2) / shortEdge;

        const rm = Math.max(Math.sqrt(px * px + py * py), RADIUS_FLOOR);
        const angle = Math.atan2(py, px);

        const depth = depthK / rm + depthScroll;
        const ang01 = angle / TWO_PI + 0.5;

        const band = depth + Math.floor(ang01 * 4);
        const bucketRaw = Math.floor(band);
        const bucket = ((bucketRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        // Rib corrugation along the depth axis.
        const rib = 0.5 + 0.5 * Math.cos(depth * ribFreq * TWO_PI);
        const ribDark = 1 - ribDepth * rib;
        const wallDark = 1 / (1 + rm * wallDarken);
        const dark = ribDark * wallDark;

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
