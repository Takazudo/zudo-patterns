import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  getParam,
  getStaticParamKeys,
  randomizeDefaults,
  createNoise2D,
  fbm,
  hexToRgb,
  darken,
  lighten,
  lerpColor,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'goreCount',
    label: 'Gore Count',
    type: 'slider',
    min: 6,
    max: 12,
    step: 1,
    defaultValue: 8,
  },
  {
    key: 'graticuleStep',
    label: 'Graticule Step (deg)',
    type: 'slider',
    min: 10,
    max: 30,
    step: 1,
    defaultValue: 15,
  },
  {
    key: 'landThreshold',
    label: 'Land Threshold',
    type: 'slider',
    min: 0.32,
    max: 0.72,
    step: 0.01,
    defaultValue: 0.5,
  },
  {
    key: 'tintSteps',
    label: 'Hypsometric Tints',
    type: 'slider',
    min: 2,
    max: 4,
    step: 1,
    defaultValue: 3,
  },
  // B-type granularity: folds into the coastline noise frequency so higher =
  // finer / more-numerous landmasses. Default 1 renders the canonical scale.
  granularityParam(),
];

const TAU = Math.PI * 2;
const HALF_PI = Math.PI / 2;

/** Rec. 601 luminance (0–255) of a hex color — picks a contrasting ink tone. */
function luma(hex: string): number {
  const [r, g, b] = hexToRgb(hex);
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

/**
 * Nudge `hex` away from the background when the palette pairs the sea tone too
 * close to `bg`, so the gore silhouette never washes out into the gutter.
 */
function ensureContrast(hex: string, bg: string, minDelta: number): string {
  if (Math.abs(luma(hex) - luma(bg)) >= minDelta) return hex;
  return luma(bg) > 128 ? darken(hex, 0.5) : lighten(hex, 0.6);
}

/**
 * Globe Gore Strips — the printed almond strips a paper globe is assembled from.
 *
 * A row of pointed-oval gores, each a cosine lens `x = x_c ± halfWidth·cos(φ)`
 * tapering to a sharp point at both poles. Inside a clip to that silhouette we
 * draw straight parallels (shortening poleward), meridians that bow outward and
 * converge on both points, and hypsometric land tints. The land is produced by
 * INVERSE-projecting each screen pixel back to sphere longitude/latitude and
 * sampling fbm there — because the noise lives in (λ, φ) space rather than
 * screen space, adjacent gores' coastlines register exactly across the gutter.
 */
// scheme-mode: semantic — sea from fgColors[0], stepped land tints from the fg pool (ramp-synthesized when hues run out)
export const globeGoreStrips: PatternGenerator = {
  name: 'globe-gore-strips',
  displayName: 'Globe Gore Strips',
  description:
    'A printed row of pointed-oval globe gores tapering to sharp poles, each carrying bowed meridians, straight parallels, and stepped hypsometric land tints truncated by the cosine-pinched edge — coastline noise sampled in sphere coordinates so it registers across every seam.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    options = randomizeDefaults(options, paramDefs, options.rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const { width, height, rand } = options;

    const goreCount = Math.max(2, Math.round(getParam(options, paramDefs, 'goreCount')));
    const stepDeg = Math.max(6, getParam(options, paramDefs, 'graticuleStep'));
    const landThreshold = getParam(options, paramDefs, 'landThreshold');
    const tintSteps = Math.max(2, Math.round(getParam(options, paramDefs, 'tintSteps')));
    const granularity = getParam(options, paramDefs, 'granularity');

    const minDim = Math.min(width, height);

    // --- Colour ramp. sea = darkest tone, land = ascending hypsometric tints.
    // With a rich palette these are real palette hues; when hues run out (e.g.
    // the two-colour render sweep) we synthesize a graded ramp so continents
    // never collapse into the ocean. N = sea + land bands.
    const base = fgColors[0];
    const N = tintSteps + 1;
    const palTone = (i: number): string =>
      fgColors.length >= N
        ? fgColors[i % fgColors.length]
        : lerpColor(darken(base, 0.6), lighten(base, 0.55), N <= 1 ? 0 : i / (N - 1));
    const sea = ensureContrast(palTone(0), bg, 55);
    const landTint = (band: number): string => palTone(1 + Math.min(tintSteps - 1, band));

    // Graticule / outline ink: contrast against the sea it mostly sits on.
    const ink = luma(sea) < 128 ? lighten(sea, 0.5) : darken(sea, 0.5);
    const graticuleColor = withAlpha(ink, 0.5);

    // --- Seeded coastline field, sampled in global sphere coordinates.
    const noise = createNoise2D(rand);
    const offX = rand() * 100;
    const offY = rand() * 100;
    const freq = 0.9 * granularity;

    // --- Gore geometry.
    const marginY = height * 0.045;
    const cy = height / 2;
    const R = (height / 2 - marginY) / HALF_PI; // y = cy + R·φ maps ±90° to the padded top/bottom
    const slotW = width / goreCount;
    const halfWidthMax = (slotW / 2) * 0.86; // leave a gutter between gores
    const dLon = Math.PI / goreCount; // longitude half-width one gore spans
    const lonToPx = halfWidthMax / dLon; // equator scale for meridian bowing

    // Land scan cell — small enough to stay non-empty at 64×64, coarse enough
    // to stay well under budget at 1200×1200.
    const cell = Math.max(2, Math.round(minDim / 220));

    // Graticule counts. Each family draws 2*max+1 lines per gore, so cap the
    // half-extent at 19 to keep line count ≤ 39 per gore (workload cap ≤ 40).
    const stepRad = (stepDeg * Math.PI) / 180;
    const parallelMax = Math.min(19, Math.floor(HALF_PI / stepRad));
    const meridianMax = Math.min(19, Math.floor(dLon / stepRad));

    const wAt = (phi: number): number => halfWidthMax * Math.cos(phi);
    const yAt = (phi: number): number => cy + R * phi;
    const steps = 64;

    // Gore silhouette: right edge pole-to-pole, then left edge back up. Rebuilt
    // (not cached) so the closing outline stroke has the almond as its current
    // path — the interior graticule strokes each call beginPath() in between.
    const buildGorePath = (xC: number): void => {
      ctx.beginPath();
      for (let s = 0; s <= steps; s++) {
        const phi = -HALF_PI + (s / steps) * Math.PI;
        if (s === 0) ctx.moveTo(xC + wAt(phi), yAt(phi));
        else ctx.lineTo(xC + wAt(phi), yAt(phi));
      }
      for (let s = steps; s >= 0; s--) {
        const phi = -HALF_PI + (s / steps) * Math.PI;
        ctx.lineTo(xC - wAt(phi), yAt(phi));
      }
      ctx.closePath();
    };

    for (let g = 0; g < goreCount; g++) {
      const xC = (g + 0.5) * slotW;
      const lonC = -Math.PI + (g + 0.5) * (TAU / goreCount); // this gore's central longitude on the globe

      // Fill the sea, then clip to the almond for everything drawn inside it.
      buildGorePath(xC);
      ctx.fillStyle = sea;
      ctx.fill();

      ctx.save();
      ctx.clip();

      // (c) Land — inverse-project each cell back to (λ, φ) and threshold fbm.
      for (let y = 0; y <= height; y += cell) {
        const phi = (y - cy) / R;
        if (phi < -HALF_PI || phi > HALF_PI) continue;
        const cosPhi = Math.cos(phi);
        const w = halfWidthMax * cosPhi;
        if (w < 0.5) continue;
        const denom = halfWidthMax * cosPhi;
        for (let x = xC - w; x <= xC + w; x += cell) {
          const lon = lonC + ((x - xC) / denom) * dLon;
          const e = (fbm(noise, lon * freq + offX, phi * freq + offY, 4) + 1) / 2;
          if (e < landThreshold) continue; // sea shows through
          const t = (e - landThreshold) / (1 - landThreshold);
          const band = Math.min(tintSteps - 1, Math.floor(t * tintSteps));
          ctx.fillStyle = landTint(band);
          ctx.fillRect(Math.floor(x), Math.floor(y), cell + 1, cell + 1);
        }
      }

      // (a) Parallels — straight horizontals, naturally shortening poleward.
      ctx.strokeStyle = graticuleColor;
      ctx.lineWidth = Math.max(1, minDim / 900);
      for (let k = -parallelMax; k <= parallelMax; k++) {
        const phi = k * stepRad;
        if (phi <= -HALF_PI || phi >= HALF_PI) continue;
        const w = wAt(phi);
        const y = yAt(phi);
        ctx.beginPath();
        ctx.moveTo(xC - w, y);
        ctx.lineTo(xC + w, y);
        ctx.stroke();
      }

      // (b) Meridians — bow outward and converge on both points.
      for (let j = -meridianMax; j <= meridianMax; j++) {
        const lon = lonC + j * stepRad;
        if (lon <= lonC - dLon || lon >= lonC + dLon) continue;
        ctx.beginPath();
        for (let s = 0; s <= steps; s++) {
          const phi = -HALF_PI + (s / steps) * Math.PI;
          const x = xC + (lon - lonC) * Math.cos(phi) * lonToPx;
          if (s === 0) ctx.moveTo(x, yAt(phi));
          else ctx.lineTo(x, yAt(phi));
        }
        ctx.stroke();
      }

      ctx.restore();

      // Stroke the gore silhouette last so its edge stays crisp over the tints.
      buildGorePath(xC);
      ctx.strokeStyle = ink;
      ctx.lineWidth = Math.max(1.2, minDim / 700);
      ctx.stroke();
    }
  },
};
