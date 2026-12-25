import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getRole, getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'numRays',
    label: 'Ray Count',
    type: 'slider',
    min: 30,
    max: 100,
    step: 1,
    defaultValue: 50,
    // pgen#2190 flow-a: ray COUNT that re-seeds the radial layout, but the key
    // 'numRays' carries no STRUCTURAL_KEY_SUBSTRINGS needle, so the pgen#2187
    // heuristic would mis-classify it 'stepped'. Pin 'structural' explicitly.
    modulationProfile: 'structural',
  },
  {
    key: 'innerRadius',
    label: 'Inner Radius',
    type: 'slider',
    min: 5,
    max: 30,
    step: 1,
    defaultValue: 10,
  },
  {
    key: 'taperDistance',
    label: 'Taper Distance',
    type: 'slider',
    min: 50,
    max: 150,
    step: 5,
    defaultValue: 110,
  },
  {
    key: 'rayWidthVariance',
    label: 'Width Variance',
    type: 'slider',
    min: 0,
    max: 50,
    step: 1,
    defaultValue: 20,
  },
  {
    key: 'style',
    label: 'Style',
    type: 'select',
    options: [
      { value: 0, label: 'Standard' },
      { value: 1, label: 'Inverted' },
      { value: 2, label: 'Uni-flash' },
    ],
    defaultValue: 0,
  },
  // Pattern Granularity Refactor (pgen#2099): former global zoom, now per-pattern.
  // default 1 = zoom=1 identity; not seed-randomized (granularity: true).
  // pgen#2190 flow-a: deliberately NOT modulatable — granularity modulation forces
  // a full CPU regen every frame (no GPU fast-path); left static per the
  // conservative reading of the pgen#2188 carve-out (modulation is permitted but
  // not required, and this pattern does not opt in).
  granularityParam(),
  {
    // Global rotation of the whole ray fan as a fraction of one ray-sector (0..1).
    // rng-scalar: was rand() * baseAnglePerRay; exposed as fraction so it's
    // independent of numRays. 0 = no rotation, 1 = one full sector (wraps).
    key: 'rotationFraction',
    label: 'Rotation',
    type: 'slider',
    min: 0,
    max: 1,
    step: 0.01,
    defaultValue: 0,
    advanced: true,
  },
  {
    // Uni-flash spike base width factor (fraction of half-sector, clamped 0.1..0.9).
    // hardcoded-const: was 0.55; default keeps today's look.
    key: 'spikeBaseWidth',
    label: 'Spike Base Width',
    type: 'slider',
    min: 0.1,
    max: 0.9,
    step: 0.05,
    defaultValue: 0.55,
    advanced: true,
  },
];

/**
 * Beta Flash (ベタフラッシュ) — manga-style dramatic flash with radiating rays.
 *
 * Standard: light wedge-shaped rays on a dark background, widening outward so
 * neighboring wedges merge at the outer edge, leaving only dark spike-gaps near center.
 *
 * Inverted: dark wedges on a light background.
 *
 * Uni-flash (ウニフラッシュ): sea-urchin style — spiky triangular rays that taper
 * to a point at the outer tip, with visible dark gaps between spikes throughout.
 */
// scheme-mode: minimal-2 — manga "blast" effect is intentionally light-vs-dark only
export const betaFlash: PatternGenerator = {
  name: 'beta-flash',
  displayName: 'Beta Flash',
  description:
    'Manga dramatic flash — radiating wedge rays from a center void. Includes uni-flash (ウニフラッシュ) spike variant.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const numRays = getParam(options, paramDefs, 'numRays');
    const innerRadiusPct = getParam(options, paramDefs, 'innerRadius');
    const taperDistancePct = getParam(options, paramDefs, 'taperDistance');
    const rayWidthVariance = getParam(options, paramDefs, 'rayWidthVariance');
    const styleValue = getParam(options, paramDefs, 'style');
    // Pattern Granularity Refactor (pgen#2099): per-pattern granularity (was options.zoom).
    const granularity = getParam(options, paramDefs, 'granularity');

    const cx = width / 2;
    const cy = height / 2;
    const halfDiag = Math.sqrt(width * width + height * height) / 2;
    const halfMin = Math.min(width, height) / 2;

    // Inner void radius — divided by granularity so higher granularity shrinks the void,
    // revealing more ray detail near the center.
    const innerR = (innerRadiusPct / 100) * halfMin / granularity;

    // Outer ray extent — how far rays reach from center.
    const outerR = (taperDistancePct / 100) * halfDiag / granularity;

    const isUniFlash = styleValue === 2;
    const isInverted = styleValue === 1;

    const lightColor = getRole(colorScheme, 'bg');
    const darkColor = getRole(colorScheme, 'fg');

    // Standard/uni-flash: dark background, light rays.
    // Inverted: light background, dark rays.
    const bgColor = isInverted ? lightColor : darkColor;
    const rayColor = isInverted ? darkColor : lightColor;

    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, width, height);

    const baseAnglePerRay = (2 * Math.PI) / numRays;
    const halfSector = baseAnglePerRay / 2;
    const spikeBaseWidth = getParam(options, paramDefs, 'spikeBaseWidth');

    // Seed-based global rotation — rng-scalar param as fraction of one ray-sector.
    const rotationFraction = getParam(options, paramDefs, 'rotationFraction');
    const globalRotation = rotationFraction * baseAnglePerRay;

    ctx.fillStyle = rayColor;

    for (let i = 0; i < numRays; i++) {
      const centerAngle = globalRotation + i * baseAnglePerRay;

      // Per-ray width variance — one rand() call regardless of style for PRNG stability.
      const widthVar = 1.0 + (rand() - 0.5) * (rayWidthVariance / 50);

      if (isUniFlash) {
        // Uni-flash: wide base at inner radius tapering to a sharp tip at outerR.
        // Looks like sea-urchin spines — isolated spikes with visible gaps between them.
        const alphaInner = halfSector * Math.max(0.1, Math.min(0.9, spikeBaseWidth * widthVar));

        const innerAngle1 = centerAngle - alphaInner;
        const innerAngle2 = centerAngle + alphaInner;
        const tipX = cx + outerR * Math.cos(centerAngle);
        const tipY = cy + outerR * Math.sin(centerAngle);

        ctx.beginPath();
        // Arc at inner radius forms the base of each spike.
        ctx.moveTo(cx + innerR * Math.cos(innerAngle1), cy + innerR * Math.sin(innerAngle1));
        ctx.arc(cx, cy, innerR, innerAngle1, innerAngle2);
        // Lines converge to the outer tip.
        ctx.lineTo(tipX, tipY);
        ctx.closePath();
        ctx.fill();
      } else {
        // Standard/inverted: trapezoidal wedge that widens from inner to outer.
        // At outerR the wedge spans a full sector (halfSector on each side),
        // so neighboring wedges touch — "merging at the edges."
        const alphaInner = halfSector * Math.max(0.1, Math.min(0.95, 0.5 * widthVar));
        const alphaOuter = halfSector; // full sector at outer → merges with neighbors

        const innerAngle1 = centerAngle - alphaInner;
        const innerAngle2 = centerAngle + alphaInner;
        const outerAngle1 = centerAngle - alphaOuter;
        const outerAngle2 = centerAngle + alphaOuter;

        ctx.beginPath();
        // Inner-left → outer-left (left side, widens outward)
        ctx.moveTo(cx + innerR * Math.cos(innerAngle1), cy + innerR * Math.sin(innerAngle1));
        ctx.lineTo(cx + outerR * Math.cos(outerAngle1), cy + outerR * Math.sin(outerAngle1));
        // Outer arc from left to right
        ctx.arc(cx, cy, outerR, outerAngle1, outerAngle2);
        // Outer-right → inner-right (right side, narrows inward)
        ctx.lineTo(cx + innerR * Math.cos(innerAngle2), cy + innerR * Math.sin(innerAngle2));
        // Inner arc back from right to left (counter-clockwise)
        ctx.arc(cx, cy, innerR, innerAngle2, innerAngle1, true);
        ctx.closePath();
        ctx.fill();
      }
    }

    // Inner void circle — same color as the rays, covering the wedge bases near center.
    ctx.beginPath();
    ctx.arc(cx, cy, innerR, 0, 2 * Math.PI);
    ctx.fillStyle = rayColor;
    ctx.fill();
  },
};
