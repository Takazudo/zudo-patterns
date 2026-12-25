/**
 * orbital-electron-spin.ts — Bohr-model electron shells with spinning electrons
 * (animated GLSL pattern).
 *
 * Science & Diagrams family, batch basic-192 (epic pgen#2960).
 *
 * Maps each pixel to polar coords about the canvas center. Concentric orbital
 * shells are drawn as thin rings; electrons ride each shell as bright dots whose
 * angular position advances with the modulatable `spinPhase` carrier. The shader
 * contains NO time math — `spinPhase` is host-resolved per frame.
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

const PATTERN_NAME = 'orbital-electron-spin';

const PALETTE_SIZE = 8;
const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  // ── Motion carrier ────────────────────────────────────────────────────────
  // Angular spin of the electrons. Host pre-resolves per frame. Default 0
  // (neutral = static output, Convention 2). NO time math in shader.
  {
    type: 'slider',
    key: 'spinPhase',
    label: 'Spin Phase',
    min: -10,
    max: 10,
    step: 0.01,
    defaultValue: 0,
  },
  // ── Structural sliders (seedRandomize:false, not modulatable) ──────────────
  // Number of orbital shells.
  {
    type: 'slider',
    key: 'shells',
    label: 'Shells',
    min: 2,
    max: 10,
    step: 1,
    defaultValue: 5,
  },
  // Electrons per shell.
  {
    type: 'slider',
    key: 'electrons',
    label: 'Electrons',
    min: 1,
    max: 8,
    step: 1,
    defaultValue: 3,
  },
  // Electron dot size (fraction of shell spacing).
  {
    type: 'slider',
    key: 'dotSize',
    label: 'Dot Size',
    min: 0.05,
    max: 0.6,
    step: 0.01,
    defaultValue: 0.28,
  },
  // ── B-type granularity ────────────────────────────────────────────────────
  // Folds into shell spacing (higher granularity = tighter shells).
  granularityParam(),
];

const defaultModulations: Record<string, ParamModulation> = {
  spinPhase: {
    paramKey: 'spinPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
    depths: [1], // one full revolution per loop → seamless spin
  },
};

// scheme-mode: indexed — shells + electrons cycle through palette[0..7]
export const orbitalElectronSpin: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Orbital Electron Spin',
  description: 'Bohr-model shells with electrons spinning around the nucleus',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Tier 'low': one sqrt + atan + a small loop over electrons per pixel.
  perfScore: {
    reference: { isolated_p75_ms: 0.7, composite_4_p75_ms: 1.2 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./orbital-electron-spin.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const spinPhase = getParam(options, paramDefs, 'spinPhase');
      const shells = getParam(options, paramDefs, 'shells');
      const electrons = getParam(options, paramDefs, 'electrons');
      const dotSize = getParam(options, paramDefs, 'dotSize');
      return {
        u_shellCount: Math.fround(shells * granularity),
        u_spinPhase: spinPhase,
        u_electrons: electrons,
        u_dotSize: dotSize,
      };
    },
  },

  // ── CPU generate() ─────────────────────────────────────────────────────────
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;

    const granularity = getParam(options, paramDefs, 'granularity');
    const spinPhase = getParam(options, paramDefs, 'spinPhase');
    const electrons = getParam(options, paramDefs, 'electrons');
    const dotSize = getParam(options, paramDefs, 'dotSize');
    const shellCount = Math.fround(getParam(options, paramDefs, 'shells') * granularity);

    const colors: [number, number, number][] = [];
    for (let i = 0; i < PALETTE_SIZE; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }

    const shortEdge = Math.min(width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = Math.fround((y - height / 2) / shortEdge);
      for (let x = 0; x < width; x++) {
        const px = Math.fround((x - width / 2) / shortEdge);

        const r = Math.fround(Math.sqrt(Math.fround(px * px) + Math.fround(py * py)));
        const angle = Math.atan2(py, px);

        // r * shellCount maps radius to shell index space; shell ring lives at
        // each integer crossing of the fractional part.
        const rScaled = Math.fround(r * shellCount);
        const shellIdx = Math.floor(rScaled);
        const shellFrac = Math.fround(rScaled - shellIdx);

        // Ring stroke: bright when near a shell boundary.
        const ringDist = Math.fround(Math.abs(Math.fround(shellFrac - 0.5)));
        const onRing = ringDist > 0.42 ? 1 : 0;

        // Electron dot: angular position advances by spinPhase. Each shell spins
        // at a slightly different base offset (shellIdx) for variety.
        const ang01 = Math.fround(angle / TWO_PI + 0.5);
        const spun = Math.fround(ang01 + spinPhase + Math.fround(shellIdx * 0.13));
        const slot = Math.fround(spun * electrons);
        const slotFrac = Math.fround(slot - Math.floor(slot));
        const angDist = Math.fround(Math.abs(Math.fround(slotFrac - 0.5)));
        // dot present near slot center, and near the shell ring radius.
        const onElectron =
          angDist > Math.fround(0.5 - dotSize) && ringDist > 0.25 ? 1 : 0;

        // Color bucket selection — mirrors the .frag. bucket 0 = background.
        let bucket = 0;
        if (onElectron) {
          bucket = ((shellIdx + 2) % PALETTE_SIZE + PALETTE_SIZE) % PALETTE_SIZE;
        } else if (onRing) {
          bucket = ((shellIdx + 1) % PALETTE_SIZE + PALETTE_SIZE) % PALETTE_SIZE;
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
