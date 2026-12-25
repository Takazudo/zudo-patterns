import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb, darken, lighten } from '@takazudo/zudo-patterns-sdk';
import { getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors, granularityParam, centeredCoord } from '@takazudo/zudo-patterns-sdk/setup';

/**
 * Refractive index of the soap solution (essentially water). Fixes the optical
 * path length 2*n*d that sets which wavelengths cancel — not a free knob.
 */
const FILM_INDEX = 1.33;

/**
 * Sample wavelengths in nanometres for the R/G/B chromatic channels. Standard
 * red/green/blue monitor primaries — the three points at which the continuous
 * interference spectrum is sampled.
 */
const LAMBDA_R = 650;
const LAMBDA_G = 550;
const LAMBDA_B = 450;

/**
 * Stretch applied to the raw fbm before it is read as a 0..1 thickness fraction.
 * An octave sum never reaches its nominal +/-1 bounds — over a canvas it spans
 * roughly +/-0.65 — so the unstretched field would never thin below ~100nm and
 * the black film could never appear. This maps the field's actual working range
 * onto the full 0..1 (clamping the tails into flat plateaus), which is what
 * gives broad black patches at one end and thick crowded fringes at the other.
 * A normalization constant, not a visual knob.
 */
const FIELD_CONTRAST = 1.55;

/**
 * Two-beam near-normal thin-film reflectance for one wavelength.
 *
 *   R = 0.5 * (1 - cos(4*PI*n*d/lambda))
 *
 * The single air->film reflection already carries the hard-reflection PI phase
 * flip, so this form (with NO extra +PI term) gives R(0) = 0 — a soap film is
 * BLACK as it thins to nothing, the classic black film seen just before it pops.
 * Adding +PI would make R(0) = 1, i.e. maximally bright at zero thickness, which
 * is both physically and visually backwards.
 *
 * @param d       film thickness in nanometres
 * @param lambda  wavelength in nanometres
 */
function reflectance(d: number, lambda: number): number {
  return 0.5 * (1 - Math.cos((4 * Math.PI * FILM_INDEX * d) / lambda));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/** Deterministic per-pixel hash in [0,1) — film grain without a rand() draw per pixel. */
function hash2(x: number, y: number, seed: number): number {
  const k = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ seed;
  let h = Math.imul(k ^ (k >>> 13), 1274126177);
  h = (h ^ (h >>> 16)) >>> 0;
  return h / 4294967296;
}

// Every slider seed-randomizes across its FULL range (pgen#3468/pgen#3474), so each
// range below is bounded to the region where the concept still holds. The
// binding one is `thicknessSpan`: one interference order spans roughly 200nm of
// thickness, so a span under ~700nm exposes a single order and the pattern
// collapses into a monotone domain-warped wash — i.e. into marbled-ink-
// foundation. The floor keeps every seed cycling through several orders.
const paramDefs: ParamDef[] = [
  {
    key: 'thicknessSpan',
    label: 'Thickness Span (nm)',
    type: 'slider',
    min: 700,
    max: 1800,
    step: 10,
    defaultValue: 1000,
  },
  {
    key: 'baseThickness',
    label: 'Base Thickness (nm)',
    type: 'slider',
    min: 0,
    max: 200,
    step: 5,
    defaultValue: 20,
  },
  {
    key: 'thinningCurve',
    label: 'Thinning Curve',
    type: 'slider',
    min: 0.8,
    max: 2,
    step: 0.05,
    defaultValue: 1.3,
  },
  {
    key: 'drift',
    label: 'Drift Warp',
    type: 'slider',
    min: 0,
    max: 1.6,
    step: 0.05,
    defaultValue: 0.7,
  },
  {
    key: 'drainage',
    label: 'Gravity Drainage',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.02,
    defaultValue: 0.4,
  },
  {
    key: 'chroma',
    label: 'Interference Chroma',
    type: 'slider',
    min: 1.6,
    max: 4,
    step: 0.1,
    defaultValue: 2.5,
  },
  {
    key: 'filmStrength',
    label: 'Film Strength',
    type: 'slider',
    min: 0.55,
    max: 1,
    step: 0.02,
    defaultValue: 0.9,
  },
  {
    key: 'vignette',
    label: 'Film Falloff',
    type: 'slider',
    min: 0,
    max: 0.7,
    step: 0.02,
    defaultValue: 0.3,
  },
  {
    key: 'detail',
    label: 'Film Detail',
    type: 'slider',
    min: 3,
    max: 6,
    step: 1,
    defaultValue: 5,
    advanced: true,
  },
  {
    key: 'grain',
    label: 'Grain',
    type: 'slider',
    min: 0,
    max: 0.05,
    step: 0.002,
    defaultValue: 0.02,
    advanced: true,
  },
  // Granularity scales the thickness-field noise frequency about canvas center:
  // higher granularity = a busier film with more interference orders per screen.
  granularityParam({ label: 'Fringe Granularity' }),
];

/**
 * Soap Film Iridescence — the oil-slick / soap-bubble sheen as a base wash.
 *
 * Hue is not a gradient ramp: it comes from thin-film interference, so a scalar
 * thickness field decides which wavelengths cancel. Because reflectance is
 * PERIODIC in thickness, the same colour recurs at every interference order —
 * the palette cycles through repeating rainbow orders along the thickness
 * contours instead of sweeping one-way, and fringes automatically crowd and
 * desaturate as the film thickens. Where the film thins to nothing all three
 * channels cancel together and it falls back to the bare background: the
 * signature black patch.
 *
 * Thickness d(x,y) = base + span * shaped(fbm), optionally domain-warped once so
 * the fringes swirl like a drifting film, and optionally multiplied by a vertical
 * drainage profile (a film draining under gravity gives horizontal bands and a
 * black top). Per pixel the reflectance triple at 650/550/450nm is used only as
 * chromatic mixing weights over three palette accents — the physical RGB is never
 * shipped raw, so the scheme is respected. Peak reflectance drives the blend
 * toward the film, keeping the wash usable as a background.
 *
 * Single ImageData pass; no offscreen canvas, no shader.
 */
// scheme-mode: semantic — bg shows through the thin/black film; interference orders cycle three fg accents
export const soapFilmIridescence: PatternGenerator = {
  name: 'soap-film-iridescence',
  displayName: 'Soap Film Iridescence',
  description:
    'Thin-film interference wash: a noise thickness field cycles the palette through repeating rainbow orders along its contours, crowding into fine fringes where the film thickens and falling to bare background where it thins to a black film.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternColors(options);

    const span = getParam(options, paramDefs, 'thicknessSpan');
    const base = getParam(options, paramDefs, 'baseThickness');
    const curve = getParam(options, paramDefs, 'thinningCurve');
    const drift = getParam(options, paramDefs, 'drift');
    const drainage = getParam(options, paramDefs, 'drainage');
    const chroma = getParam(options, paramDefs, 'chroma');
    const strength = getParam(options, paramDefs, 'filmStrength');
    const vignette = getParam(options, paramDefs, 'vignette');
    const detail = Math.max(3, Math.round(getParam(options, paramDefs, 'detail')));
    const grain = getParam(options, paramDefs, 'grain');
    const granularity = getParam(options, paramDefs, 'granularity');

    const noise = createNoise2D(rand);

    // Which palette accent stands in for which wavelength band — seeded, and
    // always three DISTINCT entries (rot / rot+s / rot+2s over a 7-slot pool).
    // Draws happen unconditionally even in the duotone fallback below so the
    // PRNG stream is identical regardless of palette length.
    const rot = Math.floor(rand() * fgColors.length);
    const spread = 1 + Math.floor(rand() * 2);
    const cR = hexToRgb(fgColors[rot % fgColors.length]);
    const cG = hexToRgb(fgColors[(rot + spread) % fgColors.length]);
    const cB = hexToRgb(fgColors[(rot + 2 * spread) % fgColors.length]);

    // Hue can only carry the interference orders when the palette offers at
    // least three distinct accents. Under a 2-colour scheme (the two-color-render
    // safety sweep, palette ['#000000','#ffffff'] -> a single fg) the chromatic
    // mix collapses to one colour and the spectrum vanishes. Fall back to VALUE:
    // a single channel's reflectance is periodic in thickness, i.e. real
    // equal-thickness fringes — the honest monochrome view of a soap film — so
    // the film still reads as interference fringes rather than a flat wash.
    const hasChroma = fgColors.length >= 3;
    const fringeLo = hexToRgb(darken(fgColors[0], 0.7));
    const fringeHi = hexToRgb(lighten(fgColors[0], 0.15));

    // Independent offsets into the noise field for the two warp components.
    const warpOx = rand() * 40;
    const warpOy = rand() * 40;
    const grainSeed = Math.floor(rand() * 0x7fffffff);

    const [bgR, bgG, bgB] = hexToRgb(bg);

    const minDim = Math.min(width, height);
    const cx = width / 2;
    const cy = height / 2;
    const halfDiag = Math.hypot(width, height) / 2;
    // Base noise scale in short-edge units, before granularity folds in.
    const baseScale = 1.7;

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      // Gravity drainage: the film thins toward the top as it drains downward.
      // drainage=0 leaves the field untouched; drainage=1 pins d=0 at the top
      // edge, producing horizontal fringes under a black crown.
      const drain = 1 - drainage + drainage * (y / Math.max(1, height - 1));

      for (let x = 0; x < width; x++) {
        // Center-rooted lattice coord so raising granularity grows the fringe
        // field symmetrically about the middle rather than out of the corner.
        const { wx, wy } = centeredCoord(x, y, width, height, minDim, baseScale, granularity);

        // One domain warp so the fringes swirl like a film drifting in air.
        const sx = wx + drift * fbm(noise, wx * 0.7 + warpOx, wy * 0.7 + 4.1, 2);
        const sy = wy + drift * fbm(noise, wx * 0.7 + 9.3, wy * 0.7 + warpOy, 2);

        // Thickness field, in nanometres. The curve exponent biases the field
        // toward thin: >1 opens up broad near-zero (black film) plateaus with
        // the coloured orders ramping out of them.
        const n01 = Math.min(1, Math.max(0, 0.5 + 0.5 * FIELD_CONTRAST * fbm(noise, sx, sy, detail)));
        const d = (base + span * Math.pow(n01, curve)) * drain;

        // Two-beam interference at the three sample wavelengths. R(0) = 0 for
        // all three, so a vanishing film reads as bare background.
        const rR = reflectance(d, LAMBDA_R);
        const rG = reflectance(d, LAMBDA_G);
        const rB = reflectance(d, LAMBDA_B);

        // Peak spectral reflectance = how strongly the film shows at all. Zero
        // only when every channel cancels together, i.e. the black film.
        const peak = Math.max(rR, rG, rB);

        let filmR: number;
        let filmG: number;
        let filmB: number;
        if (hasChroma) {
          // Sharpen before normalizing so a channel that dominates wins the mix
          // outright — otherwise every order washes to the palette's average.
          const sR = Math.pow(rR, chroma);
          const sG = Math.pow(rG, chroma);
          const sB = Math.pow(rB, chroma);
          const sum = sR + sG + sB;
          const inv = sum > 1e-6 ? 1 / sum : 0;
          const wR = sR * inv;
          const wG = sG * inv;
          const wB = sB * inv;

          filmR = wR * cR[0] + wG * cG[0] + wB * cB[0];
          filmG = wR * cR[1] + wG * cG[1] + wB * cB[1];
          filmB = wR * cR[2] + wG * cG[2] + wB * cB[2];
        } else {
          // Duotone fallback: green-channel reflectance is a full-swing periodic
          // function of thickness, so lerping the single accent between a shaded
          // and lit tone paints equal-thickness fringes. `peak` below still gates
          // the black film to bg, so a thinning film reads black either way.
          const f = rG;
          filmR = fringeLo[0] + (fringeHi[0] - fringeLo[0]) * f;
          filmG = fringeLo[1] + (fringeHi[1] - fringeLo[1]) * f;
          filmB = fringeLo[2] + (fringeHi[2] - fringeLo[2]) * f;
        }

        // Broad radial falloff so the sheen concentrates and fades into the
        // base — keeps the wash usable behind foreground content.
        const mr = Math.hypot(x - cx, y - cy) / halfDiag;
        const mask = 1 - vignette * smoothstep(0.25, 1, mr);

        const t = Math.min(1, Math.max(0, peak * strength * mask));
        const g = grain > 0 ? (hash2(x, y, grainSeed) - 0.5) * 2 * grain * 255 : 0;

        const idx = (y * width + x) * 4;
        data[idx] = bgR + (filmR - bgR) * t + g;
        data[idx + 1] = bgG + (filmG - bgG) * t + g;
        data[idx + 2] = bgB + (filmB - bgB) * t + g;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
