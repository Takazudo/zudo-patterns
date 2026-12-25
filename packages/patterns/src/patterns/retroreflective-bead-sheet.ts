import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  darken,
  getParam,
  getStaticParamKeys,
  lighten,
  paletteAt,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const SQRT_THREE_OVER_TWO = Math.sqrt(3) * 0.5;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'beadScale',
    label: 'Bead Scale',
    min: 0.35,
    max: 1,
    step: 0.05,
    defaultValue: 0.65,
  },
  {
    type: 'slider',
    key: 'hotspotOffset',
    label: 'Hotspot Offset',
    min: 0,
    max: 0.65,
    step: 0.05,
    defaultValue: 0.35,
  },
  {
    type: 'slider',
    key: 'packingJitter',
    label: 'Packing Jitter',
    min: 0,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.2,
  },
  {
    type: 'slider',
    key: 'rimWidth',
    label: 'Glass Rim Width',
    min: 0.06,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.16,
  },
  granularityParam({ label: 'Bead Granularity' }),
];

function positiveModulo(value: number, divisor: number): number {
  return ((value % divisor) + divisor) % divisor;
}

/** A stable integer-cell hash; it consumes no extra PRNG draws per bead. */
function cellHash(column: number, row: number, seed: number): number {
  let value = Math.imul(column ^ seed, 0x45d9f3b) ^ Math.imul(row, 0x27d4eb2d);
  value = Math.imul(value ^ (value >>> 16), 0x45d9f3b);
  value ^= value >>> 16;
  return (value >>> 0) / 4294967296;
}

/**
 * Retroreflective Bead Sheet — a close hexagonal packing of glass spheres.
 * Every bead shares one light vector: its bright focus is displaced toward
 * that vector, its contact shadow falls opposite, and its Fresnel rim catches
 * the same illuminated arc. The common vector is the cue that separates the
 * sheet from a dot field or an unlit bubble packing.
 */
// scheme-mode: indexed — bead accents walk the declared palette slots without shuffling
export const retroreflectiveBeadSheet: PatternGenerator = {
  name: 'retroreflective-bead-sheet',
  schemeMode: 'indexed',
  displayName: 'Retroreflective Bead Sheet',
  description:
    'Hex-packed glass microspheres with coherent displaced hotspots, opposing contact shadows, and Fresnel rims all governed by one light vector.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));

    const beadScale = getParam(options, paramDefs, 'beadScale');
    const hotspotOffset = getParam(options, paramDefs, 'hotspotOffset');
    const packingJitter = getParam(options, paramDefs, 'packingJitter');
    const rimWidth = getParam(options, paramDefs, 'rimWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const scheme = options.colorScheme;
    const bg = paletteAt(scheme, 0);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    // Canvas-relative pitch is rooted at the center. At the default scale the
    // short edge holds about 18 tightly packed microspheres.
    const minDim = Math.max(1, Math.min(width, height));
    const pitch = Math.max(2.5, (minDim / 18) * (beadScale / 0.65) / granularity);
    const rowHeight = pitch * SQRT_THREE_OVER_TWO;
    const radius = pitch * 0.465;
    const cx = width * 0.5;
    const cy = height * 0.5;
    // The grid is centered, so each loop needs only half the canvas span in
    // either direction. Four guard cells cover row offset, jitter, and radius.
    const halfColumns = Math.ceil(width / (pitch * 2)) + 4;
    const halfRows = Math.ceil(height / (rowHeight * 2)) + 4;

    // One seeded incident-light vector, shared verbatim by every sphere.
    const lightAngle = -1.05 + rand() * 0.42;
    const lightX = Math.cos(lightAngle);
    const lightY = Math.sin(lightAngle);
    const jitterSeed = Math.floor(rand() * 0x7fffffff);

    for (let row = -halfRows; row <= halfRows; row++) {
      const rowOffset = positiveModulo(row, 2) * pitch * 0.5;
      for (let column = -halfColumns; column <= halfColumns; column++) {
        // Keep the centers in a recognizable close packing while giving the
        // full control range enough travel to read at native output scale.
        const jitterAmount = pitch * packingJitter * 0.5;
        const jitterX = (cellHash(column, row, jitterSeed) - 0.5) * 2 * jitterAmount;
        const jitterY = (cellHash(column + 7919, row - 1049, jitterSeed) - 0.5) * 2 * jitterAmount;
        const x = cx + column * pitch + rowOffset + jitterX;
        const y = cy + row * rowHeight + jitterY;
        if (x + radius < 0 || x - radius > width || y + radius < 0 || y - radius > height) continue;

        const slot = 1 + positiveModulo(column + row * 2, 7);
        const base = paletteAt(scheme, slot);
        // The slider describes the apparent caustic displacement. Glass-ball
        // refraction magnifies that displacement while keeping the focus
        // inside the sphere even at the maximum control value.
        const apparentHotspotOffset = hotspotOffset * 1.35;
        const hotX = x + lightX * radius * apparentHotspotOffset;
        const hotY = y + lightY * radius * apparentHotspotOffset;

        // Contact occlusion sits opposite the incident vector, tying every
        // sphere to the same substrate rather than floating as a polka dot.
        ctx.beginPath();
        ctx.arc(x - lightX * radius * 0.1, y - lightY * radius * 0.1, radius * 1.025, 0, Math.PI * 2);
        ctx.fillStyle = darken(bg, 0.28);
        ctx.fill();

        // An off-center radial gradient behaves like a glass-ball focus. The
        // dark outer stop remains visible even when the palette has one fg.
        const glass = ctx.createRadialGradient(
          hotX,
          hotY,
          Math.max(0.1, radius * 0.025),
          x,
          y,
          radius,
        );
        glass.addColorStop(0, lighten(base, 0.82));
        glass.addColorStop(0.16, lighten(base, 0.42));
        glass.addColorStop(0.58, base);
        glass.addColorStop(1, darken(base, 0.62));
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fillStyle = glass;
        ctx.fill();

        // Full Fresnel boundary plus the incident-facing bright arc. Their
        // widths share the frozen rimWidth control.
        ctx.lineWidth = Math.max(0.35, radius * rimWidth);
        ctx.strokeStyle = darken(base, 0.58);
        ctx.beginPath();
        ctx.arc(x, y, radius - ctx.lineWidth * 0.5, 0, Math.PI * 2);
        ctx.stroke();

        ctx.lineWidth = Math.max(0.25, radius * rimWidth * 0.58);
        ctx.strokeStyle = lighten(base, 0.72);
        ctx.beginPath();
        ctx.arc(
          x,
          y,
          radius - ctx.lineWidth * 0.55,
          lightAngle - Math.PI * 0.68,
          lightAngle + Math.PI * 0.18,
        );
        ctx.stroke();

        // A compact caustic core pins the hotspot displacement at small sizes.
        ctx.beginPath();
        ctx.arc(hotX, hotY, Math.max(0.28, radius * (0.055 + rimWidth * 0.12)), 0, Math.PI * 2);
        ctx.fillStyle = lighten(base, 0.9);
        ctx.fill();
      }
    }
  },
};
