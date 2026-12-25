import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  darken,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  lerpColor,
  lighten,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';

/**
 * Viking Pattern-Welded Blade — the ground-and-etched face of a twisted
 * laminate sword.
 *
 * Rods of alternating bright/dark laminations are twisted about the blade's long
 * axis (x), forge-welded side by side, then ground flat. The figure is the
 * intersection of the flat grinding plane with the helical laminate — computed
 * analytically per pixel, no noise. For a pixel at (x, y) inside rod r:
 *
 *   v   = y − rodCentre                       (offset across the rod)
 *   θ   = s·ω·x + φ                            (twist angle, accumulates along x)
 *   z0  = a − b·((y − yc)/h)²                  (grinding plane; a shallow fuller
 *                                              lens that opens deeper layers up
 *                                              toward the blade's centre)
 *   v′  = v·cos θ − z0·sin θ                   (un-twist to the laminate frame)
 *   n   = floor((v′ + φ2)/t)                   (which lamination we cut)
 *
 * The layer index n cycles the palette. Because θ grows linearly in x, a layer
 * boundary v′ = const traces a sinusoid in x — the serpentine chevrons — and
 * where the plane grazes a rod axis (v ≈ 0, so v′ ≈ −z0·sin θ) it closes into
 * the eye/star knots. Neighbouring rods carry opposite twist sign s, so their
 * chevrons mirror. A sawtooth added to z0 on chosen rods gives the ladder /
 * wolf's-tooth rungs. Top and bottom bars are plain hard steel.
 */

/** Twist rate multipliers — quantised so bands read as forged, not random. The
 * single 0 is the plain twist-less core rod; the rest carry real twist. */
const TWIST_STEPS = [0, 0.7, 1, 1, 1.3, 1.7];
/** Layer phase offsets, likewise quantised. */
const PHASE_STEPS = [0, 0.5, 1, 1.5];

const paramDefs: ParamDef[] = [
  {
    key: 'rodCount',
    label: 'Rods Across Blade',
    type: 'slider',
    min: 3,
    max: 9,
    step: 1,
    defaultValue: 5,
  },
  {
    // Pixels of blade length per full twist — sets chevron period.
    key: 'twistPitch',
    label: 'Twist Pitch',
    type: 'slider',
    min: 40,
    max: 260,
    step: 5,
    defaultValue: 120,
  },
  {
    key: 'layerThickness',
    label: 'Lamination Thickness',
    type: 'slider',
    min: 3,
    max: 18,
    step: 0.5,
    defaultValue: 8,
  },
  {
    // Grinding depth `a`, in laminations — sets chevron amplitude.
    key: 'cutDepth',
    label: 'Grind Depth',
    type: 'slider',
    min: 0.5,
    max: 6,
    step: 0.1,
    defaultValue: 3,
  },
  {
    // Fuller-lens curvature `b`, in laminations — how much the cut opens toward
    // the blade centre.
    key: 'fullerCurve',
    label: 'Fuller Lens',
    type: 'slider',
    min: 0,
    max: 5,
    step: 0.1,
    defaultValue: 2,
  },
  {
    key: 'ladderAmount',
    label: 'Ladder / Wolf-Tooth',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.3,
  },
  {
    key: 'layerColors',
    label: 'Lamination Colors',
    type: 'slider',
    min: 2,
    max: 7,
    step: 1,
    defaultValue: 3,
  },
  {
    key: 'edgeBar',
    label: 'Edge Bar Width',
    type: 'slider',
    min: 0,
    max: 0.12,
    step: 0.005,
    defaultValue: 0.05,
  },
  {
    key: 'grainStrength',
    label: 'Forge Grain',
    type: 'slider',
    min: 0,
    max: 0.35,
    step: 0.01,
    defaultValue: 0.12,
  },
  granularityParam(),
];

/** Cheap deterministic 0..1 hash of two integers plus a seed offset. */
function hash01(x: number, y: number, seed: number): number {
  let h = (x * 374761393 + y * 668265263 + seed * 2246822519) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Rising sawtooth in [-0.5, 0.5] with unit period. */
function sawtooth(u: number): number {
  const f = u - Math.floor(u);
  return f - 0.5;
}

/**
 * Viking Pattern-Welded Blade — serpentine chevrons, ladder rungs and eye knots
 * from the geometry of a grinding plane slicing a twisted forge laminate.
 */
// scheme-mode: indexed — laminations cycle fgColors by cut layer index
export const vikingPatternWeld: PatternGenerator = {
  name: 'viking-pattern-weld',
  displayName: 'Viking Pattern-Welded Blade',
  description:
    'Serpentine chevrons, ladder rungs and eye knots from a grinding plane slicing a twisted iron-and-steel forge laminate, framed by plain edge bars',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));

    const { fgColors } = setupPatternColors(options);

    const rodCount = Math.max(1, Math.round(getParam(options, paramDefs, 'rodCount')));
    const twistPitch = getParam(options, paramDefs, 'twistPitch');
    const cutDepth = getParam(options, paramDefs, 'cutDepth');
    const fullerCurve = getParam(options, paramDefs, 'fullerCurve');
    const ladderAmount = getParam(options, paramDefs, 'ladderAmount');
    const layerColors = Math.max(2, Math.round(getParam(options, paramDefs, 'layerColors')));
    const edgeFrac = getParam(options, paramDefs, 'edgeBar');
    const grainStrength = getParam(options, paramDefs, 'grainStrength');
    const granularity = getParam(options, paramDefs, 'granularity');

    // Granularity zooms the forge texture: thicker laminations, deeper apparent
    // cut and a longer twist pitch (wider chevrons) all scale together.
    const t = getParam(options, paramDefs, 'layerThickness') * granularity;
    const a = cutDepth * t;
    const b = fullerCurve * t;
    const omegaBase = (2 * Math.PI) / (twistPitch * granularity);

    // Laminations must read bright-against-dark like real etched steel even when
    // the palette is low-contrast, so spread the cut colours across the fg pool
    // by luminance. Pattern-welding IS the contrast between two metals, so when
    // the palette cannot supply two distinct tones (e.g. the single-fg 2-colour
    // sweep) synthesize a value ramp from the one available colour — a dark/light
    // laminate still reads unmistakably as pattern-weld. Per-seed variety comes
    // from the structural params, not the colour pick.
    const luma = (c: [number, number, number]) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
    const sortedFg = fgColors.map((c) => hexToRgb(c)).sort((A, B) => luma(A) - luma(B));
    const want = Math.max(2, layerColors);
    const fgRgb: [number, number, number][] = [];
    if (sortedFg.length >= 2) {
      const k = Math.min(want, sortedFg.length);
      for (let i = 0; i < k; i++) {
        fgRgb.push(sortedFg[Math.round((i * (sortedFg.length - 1)) / (k - 1))]);
      }
    } else {
      const base = fgColors[0];
      for (let i = 0; i < want; i++) {
        fgRgb.push(hexToRgb(lerpColor(darken(base, 0.7), lighten(base, 0.55), i / (want - 1))));
      }
    }
    const k = fgRgb.length;
    // Edge bars are plain hard steel — a mid-dark tone, so they frame the figure.
    const steelRgb =
      sortedFg.length >= 2 ? sortedFg[Math.floor(sortedFg.length / 3)] : hexToRgb(darken(fgColors[0], 0.5));

    const grainSeed = Math.floor(rand() * 65536);
    // Raking-light tilt: which way the soft highlight ramps across the width.
    const rakeDir = rand() < 0.5 ? -1 : 1;
    const rakeAmp = 0.12;

    const edgePx = Math.min(Math.floor((height * edgeFrac) | 0), Math.floor(height / 3));
    const usableTop = edgePx;
    const usableBottom = height - edgePx;
    const usableH = Math.max(1, usableBottom - usableTop);
    const rodH = usableH / rodCount;
    const yc = height / 2;
    const h = Math.max(1, height / 2);

    // Per-rod forged properties, drawn once (quantised) so each rod reads as a
    // deliberately laid rod rather than random noise. Every rod consumes the
    // same number of draws, keeping the rand() stream stable.
    const rodSign: number[] = [];
    const rodOmega: number[] = [];
    const rodPhase: number[] = [];
    const rodLayerPhase: number[] = [];
    const rodLadder: number[] = [];
    for (let r = 0; r < rodCount; r++) {
      const twist = TWIST_STEPS[Math.floor(rand() * TWIST_STEPS.length)];
      const phaseStep = PHASE_STEPS[Math.floor(rand() * PHASE_STEPS.length)];
      const ladderRoll = rand();
      const layerPhaseRoll = rand();
      // Alternate twist sign down the stack so neighbouring chevrons mirror.
      rodSign.push(r % 2 === 0 ? 1 : -1);
      rodOmega.push(omegaBase * twist);
      // Twist phase shifts the chevrons of a twisted rod along x. On a straight
      // rod (twist 0) a non-zero constant angle would instead rotate the whole
      // laminate edge-on and blank the rod, so it must stay 0 — the straight rod
      // then reads as plain horizontal laminations. φ2 (rodLayerPhase) still
      // offsets those stripes.
      rodPhase.push(twist > 0 ? phaseStep * Math.PI : 0);
      rodLayerPhase.push(layerPhaseRoll * t);
      // A rod ladders only if it actually twists; amount gates how many do.
      rodLadder.push(twist > 0 && ladderRoll < ladderAmount ? 1 : 0);
    }

    // cos/sin of the twist angle per rod over x — lifts the trig out of the
    // per-pixel loop.
    const cosT: Float32Array[] = [];
    const sinT: Float32Array[] = [];
    const ladderCol: Float32Array[] = [];
    // Ladder rungs sit a few laminations apart along the blade.
    const ladderPitch = Math.max(6, t * 4);
    const ladderAmp = 1.4 * t;
    for (let r = 0; r < rodCount; r++) {
      const c = new Float32Array(width);
      const s = new Float32Array(width);
      const ld = new Float32Array(width);
      const om = rodSign[r] * rodOmega[r];
      const ph = rodPhase[r];
      for (let x = 0; x < width; x++) {
        const theta = om * x + ph;
        c[x] = Math.cos(theta);
        s[x] = Math.sin(theta);
        ld[x] = rodLadder[r] ? ladderAmp * sawtooth(x / ladderPitch) : 0;
      }
      cosT.push(c);
      sinT.push(s);
      ladderCol.push(ld);
    }

    // Fuller lens depth per row (independent of x).
    const z0Row = new Float32Array(height);
    for (let y = 0; y < height; y++) {
      const ny = (y - yc) / h;
      z0Row[y] = a - b * ny * ny;
    }

    const img = ctx.createImageData(width, height);
    const data = img.data;
    let idx = 0;
    for (let y = 0; y < height; y++) {
      const inEdge = y < usableTop || y >= usableBottom;
      // Soft raking highlight across the width.
      const rake = 1 + rakeAmp * rakeDir * ((y / height) - 0.5) * 2;

      let rod = 0;
      let v = 0;
      if (!inEdge) {
        rod = Math.min(rodCount - 1, Math.floor((y - usableTop) / rodH));
        v = y - (usableTop + (rod + 0.5) * rodH);
      }
      const cRow = inEdge ? null : cosT[rod];
      const sRow = inEdge ? null : sinT[rod];
      const ldRow = inEdge ? null : ladderCol[rod];
      const layerPhase = inEdge ? 0 : rodLayerPhase[rod];
      const z0y = z0Row[y];

      for (let x = 0; x < width; x++) {
        let cr: number;
        let cg: number;
        let cb: number;
        if (inEdge) {
          // Plain steel with a subtle vertical gradient toward the very edge.
          const dEdge = y < usableTop ? usableTop - y : y - usableBottom + 1;
          const g = 1 - 0.12 * (edgePx > 0 ? dEdge / edgePx : 0);
          cr = steelRgb[0] * g;
          cg = steelRgb[1] * g;
          cb = steelRgb[2] * g;
        } else {
          const z0 = z0y + (ldRow as Float32Array)[x];
          const vp = v * (cRow as Float32Array)[x] - z0 * (sRow as Float32Array)[x];
          let n = Math.floor((vp + layerPhase) / t) % k;
          if (n < 0) n += k;
          const col = fgRgb[n];
          cr = col[0];
          cg = col[1];
          cb = col[2];
        }

        // Forge-scale grain (fine hashed speckle) times the soft raking ramp,
        // both as pure brightness multipliers.
        const m = rake * (1 + grainStrength * (hash01(x, y, grainSeed) - 0.5));
        data[idx] = Math.max(0, Math.min(255, cr * m));
        data[idx + 1] = Math.max(0, Math.min(255, cg * m));
        data[idx + 2] = Math.max(0, Math.min(255, cb * m));
        data[idx + 3] = 255;
        idx += 4;
      }
    }
    ctx.putImageData(img, 0, 0);
  },
};
