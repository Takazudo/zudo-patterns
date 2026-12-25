/**
 * orbit-drift-satellites.ts — satellite dots orbiting on concentric rings (animated GLSL pattern)
 *
 * Basics Wave 1 — circles-rings batch basic-149 (epic pgen#2934).
 *
 * Concentric orbit rings about the canvas center, each carrying a fixed number
 * of evenly-spaced satellite dots. A host-resolved phase param (`driftPhase`,
 * default 0) rotates the dots around their rings; alternating rings drift in
 * opposite directions so the field reads as a clockwork of counter-orbiting
 * satellites. A pixel is lit when it falls close (in radius AND angle) to a
 * satellite slot — a hard floor()/threshold test keeps the static branch
 * byte-stable. NO time math — `driftPhase` is host-resolved per frame.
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

const PATTERN_NAME = 'orbit-drift-satellites';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Orbital drift phase in turns. Host pre-resolves per frame. NO time math in
  // the shader. Default MUST be 0 (neutral = static output).
  {
    type: 'slider',
    key: 'driftPhase',
    label: 'Drift Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, 0 PRNG draws, not modulatable) ──
  // Number of concentric orbit rings across the short half-edge. Default 5.
  {
    type: 'slider',
    key: 'orbitCount',
    label: 'Orbit Count',
    min: 2,
    max: 16,
    step: 1,
    defaultValue: 5,
  },
  // Number of satellite dots per orbit ring. Default 8.
  {
    type: 'slider',
    key: 'satelliteCount',
    label: 'Satellite Count',
    min: 2,
    max: 24,
    step: 1,
    defaultValue: 8,
  },
  // Angular radius of each satellite dot, as a fraction of its angular slot. Default 0.4.
  {
    type: 'slider',
    key: 'dotSize',
    label: 'Dot Size',
    min: 0.05,
    max: 0.95,
    step: 0.01,
    defaultValue: 0.4,
  },
  // ── B-type granularity ──────────────────────────────────────────────────────
  granularityParam(),
];

/**
 * Sawtooth LFO at rate=1 advances driftPhase by exactly one full turn per 4s
 * loop, so every satellite returns to its start slot at loop end. Integer rate
 * guarantees a seamless loop.
 */
const defaultModulations: Record<string, ParamModulation> = {
  driftPhase: {
    paramKey: 'driftPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1],
  },
};

// scheme-mode: indexed — orbit rings cycle through palette[0..7]
export const orbitDriftSatellites: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Orbit Drift Satellites',
  description: 'Satellite dots counter-orbiting on concentric rings — minimal GPU cost',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one length() + atan + a couple of floor/abs ops per pixel.
  perfScore: {
    reference: { isolated_p75_ms: 0.6, composite_4_p75_ms: 1.0 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./orbit-drift-satellites.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const driftPhase = getParam(options, paramDefs, 'driftPhase');
      const orbitCount = getParam(options, paramDefs, 'orbitCount');
      const satelliteCount = getParam(options, paramDefs, 'satelliteCount');
      const dotSize = getParam(options, paramDefs, 'dotSize');

      // orbitScale = orbitCount * granularity. Same fold order as generate() so
      // the static (u_modActive==0.0) branch byte-matches.
      return {
        u_orbitScale: Math.fround(orbitCount * granularity),
        u_driftPhase: driftPhase,
        u_satelliteCount: satelliteCount,
        u_dotSize: dotSize,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const orbitCount = getParam(options, paramDefs, 'orbitCount');
    const orbitScale = Math.fround(orbitCount * granularity);
    const driftPhase = getParam(options, paramDefs, 'driftPhase');
    const satelliteCount = getParam(options, paramDefs, 'satelliteCount');
    const dotSize = getParam(options, paramDefs, 'dotSize');

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);
    const halfEdge = shortEdge / 2;

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = y - height / 2;
      for (let x = 0; x < width; x++) {
        const px = x - width / 2;

        const r = Math.sqrt(px * px + py * py) / halfEdge;
        const angle = Math.atan2(py, px);

        // Which orbit ring this pixel belongs to (hard floor — byte-stable).
        const ringRaw = Math.floor(r * orbitScale);
        const bucket = ((ringRaw % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;

        // Alternate rings counter-orbit: even +drift, odd −drift.
        const dir = ringRaw % 2 === 0 ? 1 : -1;

        // Angular slot position within this ring, rotated by the drift phase.
        const slot01Raw = angle / TWO_PI + 0.5 - dir * driftPhase;
        const slotPos = slot01Raw * satelliteCount;
        const slotFrac = slotPos - Math.floor(slotPos);

        // Distance from the satellite center (slot center at 0.5) → dot test.
        const distToDot = Math.abs(slotFrac - 0.5) * 2;
        const lit = distToDot < dotSize;

        const [cr, cg, cb] = lit ? colors[bucket] : colors[0];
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
