import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  getParam,
  randomizeDefaults,
  getStaticParamKeys,
  withAlpha,
  lighten,
  darken,
  hexToRgb,
} from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Background-galaxy density (sources per ~10k px², scaled by granularity²).
  {
    type: 'slider',
    key: 'density',
    label: 'Galaxy Density',
    min: 0.3,
    max: 4,
    step: 0.1,
    defaultValue: 1.6,
  },
  // Einstein radius as a fraction of min(W,H) — the ring the arcs straddle.
  {
    type: 'slider',
    key: 'einsteinRadius',
    label: 'Einstein Radius',
    min: 0.14,
    max: 0.32,
    step: 0.01,
    defaultValue: 0.23,
  },
  // How lumpy the lensing mass is: 0 = a sterile circular ring, high = arcs
  // bow unevenly as sub-clumps pull the ring off-round.
  {
    type: 'slider',
    key: 'clumpiness',
    label: 'Mass Clumpiness',
    min: 0,
    max: 0.5,
    step: 0.02,
    defaultValue: 0.22,
  },
  // Concentration of sources toward the lens: low = sky-uniform (few arcs),
  // high = crowds the ring so long arcs and the ring itself read.
  {
    type: 'slider',
    key: 'arcRichness',
    label: 'Arc Richness',
    min: 0.35,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.62,
  },
  // Base angular size of a source (radial thickness of each arc), in px.
  {
    type: 'slider',
    key: 'sourceSize',
    label: 'Source Size',
    min: 2,
    max: 7,
    step: 0.5,
    defaultValue: 3.5,
  },
  // Fat central cluster galaxies doing the bending.
  {
    type: 'slider',
    key: 'lensGalaxies',
    label: 'Cluster Galaxies',
    min: 2,
    max: 7,
    step: 1,
    defaultValue: 4,
  },
  granularityParam(),
];

/**
 * Gravitational Lens Arcs (static) — a deep-field starscape lensed by an unseen
 * foreground cluster.
 *
 * Each background galaxy is placed in the SOURCE plane at angular offset beta
 * from the lens; the SIS lens equation maps it in closed form to images at
 * theta = beta + thetaE (outside the Einstein ring) and, when beta < thetaE, a
 * parity-flipped counter-image at thetaE - beta (inside). Magnification is
 * purely tangential (theta/beta), so each image is drawn as an ANNULAR SECTOR
 * bowing around the center: far sources stay as points, near ones smear into
 * long mirrored arcs that pile onto the ring. Sub-clumps modulate thetaE with
 * angle so the ring bows unevenly like a real cluster. Arcs-vs-points is a
 * geometric distinction (arc length ~ 1/beta), so the lensing reads on any
 * palette, including a two-colour scheme.
 */
// scheme-mode: semantic — arc/galaxy glow colors from fg pool over deep space
export const gravitationalLensArcs: PatternGenerator = {
  name: 'gravitational-lens-arcs',
  displayName: 'Gravitational Lens Arcs',
  description:
    'Background galaxies smeared into tangential arcs and mirrored image pairs around an Einstein ring by an unseen cluster lens',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);

    // The bloom (additive 'lighter') needs a dark field to build on. Keep a
    // scheme's own dark bg (preserving its identity), but darken a light one to
    // a deep-space tone so the arcs and ring never wash out on a light palette.
    const [br, bgg, bb] = hexToRgb(bg);
    const bgLuma = 0.299 * br + 0.587 * bgg + 0.114 * bb;
    if (bgLuma > 96) {
      ctx.fillStyle = darken(bg, 0.14);
      ctx.fillRect(0, 0, width, height);
    }

    const density = getParam(options, paramDefs, 'density');
    const einsteinRadius = getParam(options, paramDefs, 'einsteinRadius');
    const clumpiness = getParam(options, paramDefs, 'clumpiness');
    const arcRichness = getParam(options, paramDefs, 'arcRichness');
    const sourceSize = getParam(options, paramDefs, 'sourceSize');
    const lensGalaxies = Math.round(getParam(options, paramDefs, 'lensGalaxies'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const S = Math.min(width, height);
    const cx = (0.38 + rand() * 0.24) * width;
    const cy = (0.38 + rand() * 0.24) * height;
    const thetaE = S * einsteinRadius;
    // Sources fill a radius comfortably past the far corner so arcs never stop
    // short of an edge.
    const betaMax = Math.hypot(width, height) * 0.62;

    // Angular lumpiness of the mass: two low harmonics with seeded phases turn
    // the circular ring into a gently bowed, off-round one (closed-form).
    const psi1 = rand() * Math.PI * 2;
    const psi2 = rand() * Math.PI * 2;
    const amp1 = clumpiness * (0.6 + rand() * 0.4);
    const amp2 = clumpiness * (0.4 + rand() * 0.4);
    const thetaEat = (phi: number): number =>
      thetaE * (1 + amp1 * Math.cos(phi - psi1) + amp2 * Math.cos(2 * (phi - psi2)));

    const area = width * height;
    const rawCount = Math.floor((area / 3000) * density * granularity * granularity);
    // Floor the count so a low-granularity / low-density roll can never starve
    // the ring of arcs; cap at 600 to keep the closed-form draw bounded.
    const count = Math.max(60, Math.min(rawCount, 600));

    // Bias beta toward the lens center so images crowd the Einstein ring and
    // stretch into long arcs. exponent > 1 concentrates near 0; a small tail of
    // large-beta sources stays undistorted as far-field sky.
    const betaExp = 1 + arcRichness * 3;

    const halfThick = sourceSize / 2;

    // Draw one image as a bloomed annular sector: a wide low-alpha halo pass and
    // a thin bright core pass, added under 'lighter' so crossing arcs build up.
    const drawArc = (
      radius: number,
      phi: number,
      dPhi: number,
      color: string,
      bright: number,
    ): void => {
      if (radius <= halfThick) return;
      const a0 = phi - dPhi / 2;
      const a1 = phi + dPhi / 2;
      // Halo
      ctx.strokeStyle = withAlpha(color, Math.min(0.5, bright * 0.35));
      ctx.lineWidth = sourceSize * 2.1;
      ctx.beginPath();
      ctx.arc(cx, cy, radius, a0, a1);
      ctx.stroke();
      // Core
      ctx.strokeStyle = withAlpha(color, Math.min(1, bright));
      ctx.lineWidth = sourceSize;
      ctx.beginPath();
      ctx.arc(cx, cy, radius, a0, a1);
      ctx.stroke();
    };

    ctx.lineCap = 'round';
    ctx.globalCompositeOperation = 'lighter';

    // ── Background sources through the lens ──────────────────────────────────
    for (let i = 0; i < count; i++) {
      // Source-plane position in polar about the lens. arcRichness biases beta
      // toward the center so the ring and long arcs are populated.
      const u = rand();
      const phi = rand() * Math.PI * 2;
      const beta = betaMax * Math.pow(u, betaExp);
      const sz = sourceSize * (0.6 + rand() * 0.8);
      const bright = 0.35 + rand() * 0.6;
      const color = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

      const tE = thetaEat(phi);
      // Angular width of the image sector = sourceSize / beta (both images share
      // it). Capped so even the smallest-beta sources render as a long tangential
      // ARC at their own angle, not a full ring — the Einstein ring then emerges
      // as the ENSEMBLE of many overlapping arclets, with real gaps and mirrored
      // pairs, rather than a stack of sterile concentric circles.
      const dPhi = Math.min(1.05, sz / Math.max(beta, 1e-3));

      // Outer image: always present, same side, radius beta + thetaE.
      const thetaPlus = beta + tE;
      const magPlus = Math.min(6, thetaPlus / Math.max(beta, 1e-3));
      drawArc(thetaPlus, phi, dPhi, color, bright * Math.min(1, 0.4 + magPlus * 0.12));

      // Counter-image: only when the source sits inside the Einstein radius.
      // Parity-flipped to the opposite side, radius thetaE - beta.
      if (beta < tE) {
        const thetaMinus = tE - beta;
        const magMinus = Math.min(6, thetaMinus / Math.max(beta, 1e-3));
        drawArc(thetaMinus, phi + Math.PI, dPhi, color, bright * Math.min(1, 0.35 + magMinus * 0.12));
      }
    }

    // ── Fat cluster galaxies bending the light ───────────────────────────────
    for (let g = 0; g < lensGalaxies; g++) {
      const gx = cx + (rand() - 0.5) * thetaE * 0.9;
      const gy = cy + (rand() - 0.5) * thetaE * 0.9;
      const gr = thetaE * (0.12 + rand() * 0.16);
      const color = lighten(fgColors[Math.floor(rand() * fgColors.length) % fgColors.length], 0.2);
      const grad = ctx.createRadialGradient(gx, gy, 0, gx, gy, gr);
      grad.addColorStop(0, withAlpha(color, 0.7));
      grad.addColorStop(0.4, withAlpha(color, 0.28));
      grad.addColorStop(1, withAlpha(color, 0));
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(gx, gy, gr, 0, Math.PI * 2);
      ctx.fill();
    }

    // ── Faint unlensed foreground stars so the far field reads as sky ─────────
    const stars = Math.min(200, Math.floor(count * 0.25));
    for (let s = 0; s < stars; s++) {
      const x = rand() * width;
      const y = rand() * height;
      const r = sourceSize * (0.2 + rand() * 0.4);
      const color = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
      ctx.fillStyle = withAlpha(color, 0.25 + rand() * 0.35);
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.globalCompositeOperation = 'source-over';
  },
};
