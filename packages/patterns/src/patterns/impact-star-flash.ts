/**
 * impact-star-flash — outlined impact stars flashing in scale (emanata burst).
 *
 * Fukidashi family, animated batch #10 / pgen#3236 (epic pgen#3226).
 *
 * A lattice of cells, each hosting an outlined N-pointed impact star (the
 * "shock" / "bang" burst of manga emanata). Each star flashes by pulsing its
 * radius on its own phase — popping bigger then snapping back — so the field
 * reads as scattered impact bursts framing the OPEN center. The modulatable
 * `flashPhase` param drives the scale flash of every star.
 *
 * Motion comes entirely from the host-resolved `flashPhase` param — the shader
 * and generate() contain NO time math. At flashPhase=0 (neutral) the CPU
 * generate() output matches the GPU u_modActive==0.0 branch.
 *
 * Seed-INDEPENDENT field (shader omits u_seed too) so the static output is
 * byte-matchable; hash21/hash22 mirror lib/hash.glsl exactly.
 */
import type {
  ParamDef,
  ParamModulation,
  PatternGenerator,
  PatternOptions,
} from '@takazudo/zudo-patterns-sdk';
import { getParam, paletteAt, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { granularityParam, centeredCoord } from '@takazudo/zudo-patterns-sdk/setup';
import { hash21, hash22 } from '@takazudo/zudo-patterns-sdk/gpu-parity';

const PATTERN_NAME = 'impact-star-flash';
const TWO_PI = 6.28318530717958647692;

const paramDefs: ParamDef[] = [
  // Star lattice density — stars across the shorter screen axis.
  {
    type: 'slider',
    key: 'starScale',
    label: 'Star Density',
    min: 2,
    max: 9,
    step: 0.5,
    defaultValue: 4.5,
  },
  // Number of star points (spikes).
  {
    type: 'slider',
    key: 'points',
    label: 'Star Points',
    min: 4,
    max: 12,
    step: 1,
    defaultValue: 8,
  },
  // Outline thickness as a fraction of the star radius.
  {
    type: 'slider',
    key: 'outline',
    label: 'Outline',
    min: 0.05,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.18,
  },
  // ── Motion carrier ──────────────────────────────────────────────────────
  // Flash phase in radians. Host pre-resolves modulation into this value before
  // calling buildUniforms / generate(). Default MUST be 0.
  {
    type: 'slider',
    key: 'flashPhase',
    label: 'Flash Phase',
    min: -6.28318530717958647692,
    max: 6.28318530717958647692,
    step: 0.01,
    defaultValue: 0,
  },
  granularityParam(),
];

/**
 * Sine LFO at rate=1 sweeps flashPhase over one full 2π cycle per 4s loop.
 * Integer rate keeps the loop seamless. Each star flashes (scale-pulses) once
 * per loop, phase-offset by its cell hash so they pop out of sync.
 */
const defaultModulations: Record<string, ParamModulation> = {
  flashPhase: {
    paramKey: 'flashPhase',
    enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [TWO_PI],
  },
};

// scheme-mode: semantic — palette[0] is the base, palette[1..7] are star outlines.
export const impactStarFlash: PatternGenerator = {
  name: PATTERN_NAME,
  displayName: 'Impact Star Flash',
  description:
    'Outlined impact-burst stars scattered around the canvas, each flashing larger then snapping back — manga shock emanata framing an open center for photo and text.',
  paramDefs,
  defaultModulations,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  // Tier 'low': polar star metric + one atan per pixel, no fbm / voronoi loop.
  perfScore: {
    reference: { isolated_p75_ms: 2.4, composite_4_p75_ms: 4.8 },
    tier: 'low',
  },

  gpu: {
    loadFragSource: () => import('./impact-star-flash.frag?raw').then((m) => m.default),
    programName: PATTERN_NAME,
    buildUniforms(options: PatternOptions): Record<string, number | number[]> {
      const granularity = getParam(options, paramDefs, 'granularity');
      const starScale = getParam(options, paramDefs, 'starScale');
      const points = getParam(options, paramDefs, 'points');
      const outline = getParam(options, paramDefs, 'outline');
      const flashPhase = getParam(options, paramDefs, 'flashPhase');

      return {
        u_starScale: starScale * granularity, // granularity folded here
        u_baseStarScale: starScale, // pre-granularity, for center anchor
        u_points: points,
        u_outline: outline,
        u_flashPhase: flashPhase,
      };
    },
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, colorScheme } = options;
    const fr = Math.fround;

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseStarScale = getParam(options, paramDefs, 'starScale');
    const points = getParam(options, paramDefs, 'points');
    const outline = getParam(options, paramDefs, 'outline');
    const flashPhase = getParam(options, paramDefs, 'flashPhase');

    const paletteSize = 8;
    const colors: [number, number, number][] = [];
    for (let i = 0; i < paletteSize; i++) {
      colors.push(hexToRgb(paletteAt(colorScheme, i)));
    }
    const [br0, bg0, bb0] = colors[0];

    const minDim = Math.min(width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    // Base star radius as a fraction of the cell (centered glyph).
    const baseRadius = fr(0.3);

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const { wx, wy } = centeredCoord(
          x,
          y,
          width,
          height,
          minDim,
          baseStarScale,
          granularity,
        );

        const cellX = Math.floor(wx);
        const cellY = Math.floor(wy);
        // Local offset from the cell CENTER (0.5,0.5) → star sits centered.
        const lx = fr(fr(wx - cellX) - 0.5);
        const ly = fr(fr(wy - cellY) - 0.5);

        const [jrot] = hash22(cellX, cellY);
        const cellHash = hash21(cellX, cellY);

        // Scale flash: radius pulses on phase, offset per cell. [0.6 .. 1.0].
        const flashArg = fr(flashPhase + fr(cellHash * TWO_PI));
        const flash = fr(0.8 + 0.2 * fr(Math.sin(flashArg)));
        const rStar = fr(baseRadius * flash);

        // Polar coords. Star edge radius varies with angle to make N spikes.
        const ang = fr(Math.atan2(ly, lx));
        const rad = fr(Math.sqrt(fr(fr(lx * lx) + fr(ly * ly))));
        const rot = fr(jrot * TWO_PI); // per-cell rotation
        const spikes = fr(
          0.65 + 0.35 * fr(Math.cos(fr(points * fr(ang + rot)))),
        );
        const edge = fr(rStar * spikes);

        // Outlined: bright only in a band just inside the star edge.
        const band = fr(outline * rStar);
        const distToEdge = fr(Math.abs(fr(rad - edge)));
        // coverage 1 at the edge, 0 at band away.
        const covRaw = fr(1.0 - fr(distToEdge / band));
        // gate out anything well outside the star body
        const inside = rad < fr(edge + band) ? 1.0 : 0.0;
        const cov = fr(Math.max(covRaw, 0.0) * inside);

        let brightIdx = Math.floor(fr(cellHash * 7)) + 1;
        if (brightIdx < 1) brightIdx = 1;
        if (brightIdx > paletteSize - 1) brightIdx = paletteSize - 1;
        const [brR, brG, brB] = colors[brightIdx];

        // Hard floor() step bucketing so the GPU static branch byte-matches.
        const steps = 4.0;
        const litLevel = fr(Math.floor(fr(cov * steps)) / steps);

        const r = Math.round(br0 + (brR - br0) * litLevel);
        const g = Math.round(bg0 + (brG - bg0) * litLevel);
        const b = Math.round(bb0 + (brB - bb0) * litLevel);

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
