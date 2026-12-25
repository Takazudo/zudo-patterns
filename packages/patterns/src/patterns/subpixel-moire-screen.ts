import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  getParam,
  getStaticParamKeys,
  hexToRgb,
  paletteAt,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

type Rgb = [number, number, number];

const TWO_PI = Math.PI * 2;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'tripletPitch',
    label: 'Triplet Pitch',
    min: 4,
    max: 24,
    step: 1,
    defaultValue: 9,
  },
  {
    type: 'slider',
    key: 'apertureAngle',
    label: 'Aperture Angle',
    min: -45,
    max: 45,
    step: 1,
    defaultValue: 17,
  },
  {
    type: 'slider',
    key: 'apertureWidth',
    label: 'Aperture Width',
    min: 0.15,
    max: 0.8,
    step: 0.01,
    defaultValue: 0.45,
  },
  {
    type: 'slider',
    key: 'fringeStrength',
    label: 'Color Fringe Strength',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.85,
  },
  granularityParam({ label: 'Screen Granularity' }),
];

function fract(value: number): number {
  return value - Math.floor(value);
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function smoothstep(edge0: number, edge1: number, value: number): number {
  if (edge0 === edge1) return value < edge0 ? 0 : 1;
  const t = clamp01((value - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function mixRgb(a: Rgb, b: Rgb, amount: number): Rgb {
  const t = clamp01(amount);
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

function roundedBoxDistance(
  x: number,
  y: number,
  halfWidth: number,
  halfHeight: number,
  radius: number,
): number {
  const qx = Math.abs(x) - (halfWidth - radius);
  const qy = Math.abs(y) - (halfHeight - radius);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0))
    + Math.min(Math.max(qx, qy), 0)
    - radius;
}

/**
 * Subpixel Moire Screen — bounded RGB apertures form a physical display-cell
 * lattice. A slightly tighter, rotated grille then exposes those apertures in
 * discrete windows. The two-axis phase difference between the display and
 * grille produces a much larger color-fringe beat without turning either
 * lattice into an unbounded stripe field.
 */
// scheme-mode: indexed — paper/mask and the three subpixels use stable palette slots
export const subpixelMoireScreen: PatternGenerator = {
  name: 'subpixel-moire-screen',
  schemeMode: 'indexed',
  displayName: 'Subpixel Moire Screen',
  description:
    'Palette triplet bars shimmer into broad color-fringe moire where a rotated aperture grille repeatedly exposes and masks the display lattice.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));

    const tripletPitch = getParam(options, paramDefs, 'tripletPitch');
    const apertureAngle = getParam(options, paramDefs, 'apertureAngle');
    const apertureWidth = getParam(options, paramDefs, 'apertureWidth');
    const fringeStrength = getParam(options, paramDefs, 'fringeStrength');
    const granularity = getParam(options, paramDefs, 'granularity');

    const shortEdge = Math.max(1, Math.min(width, height));
    // Descriptor pitch is a canvas-relative triplet count. Multiplying its
    // frequency by granularity is the canonical higher-is-denser direction.
    const pitch = shortEdge / Math.max(0.001, tripletPitch * granularity);
    const rowPitch = pitch * 0.78;
    const angle = (apertureAngle * Math.PI) / 180;
    const angleCos = Math.cos(angle);
    const angleSin = Math.sin(angle);
    const aperturePitch = pitch * 0.94;
    const apertureRowPitch = rowPitch * 0.94;
    const apertureHalfWidth = 0.16 + apertureWidth * 0.36;
    const apertureHalfHeight = 0.2 + apertureWidth * 0.3;
    const apertureRadius = Math.min(apertureHalfWidth, apertureHalfHeight) * 0.34;
    const displayFeather = Math.min(0.11, 0.75 / Math.max(pitch / 3, 0.75));
    const apertureFeather = Math.min(0.09, 0.8 / Math.max(pitch, 0.8));

    const paper = hexToRgb(paletteAt(colorScheme, 0)) as Rgb;
    const triplet = [1, 2, 3].map((slot) => hexToRgb(paletteAt(colorScheme, slot)) as Rgb);
    const mask = hexToRgb(paletteAt(colorScheme, 4)) as Rgb;
    const image = ctx.createImageData(width, height);
    const data = image.data;

    for (let y = 0; y < height; y++) {
      const py = y + 0.5 - height * 0.5;
      for (let x = 0; x < width; x++) {
        const px = x + 0.5 - width * 0.5;

        // The underlying display is a two-dimensional matrix of literal RGB
        // triplets. Vertical gutters bound every aperture, preventing the
        // generic floor-to-ceiling RGB stripe reading.
        const tripletCoordinateX = px / pitch;
        const displayCoordinateY = py / rowPitch;
        const tripletLocalX = fract(tripletCoordinateX + 0.5);
        const displayLocalY = fract(displayCoordinateY + 0.5) - 0.5;
        const subpixelCoordinate = tripletLocalX * 3;
        const subpixelIndex = Math.min(2, Math.floor(subpixelCoordinate));
        const subpixelLocalX = fract(subpixelCoordinate) - 0.5;
        const displayDistance = roundedBoxDistance(
          subpixelLocalX,
          displayLocalY,
          0.34,
          0.35,
          0.12,
        );
        const displayOpening = 1 - smoothstep(0, displayFeather, displayDistance);

        // The grille is a separate two-dimensional physical lattice. Its 6%
        // pitch mismatch and rotation make its rounded windows drift through
        // all three display apertures rather than slicing them into slats.
        const apertureCoordinateX = (px * angleCos + py * angleSin) / aperturePitch;
        const apertureCoordinateY = (-px * angleSin + py * angleCos) / apertureRowPitch;
        const apertureLocalX = fract(apertureCoordinateX + 0.5) - 0.5;
        const apertureLocalY = fract(apertureCoordinateY + 0.5) - 0.5;
        const apertureDistance = roundedBoxDistance(
          apertureLocalX,
          apertureLocalY,
          apertureHalfWidth,
          apertureHalfHeight,
          apertureRadius,
        );
        const grilleOpening = 1 - smoothstep(0, apertureFeather, apertureDistance);

        // Both lattice axes contribute to a broad optical beat. This envelope
        // only modulates already aperture-gated color, so its macro patches do
        // not replace the legible subpixel and grille structures.
        const beatCoordinateX = (tripletCoordinateX - apertureCoordinateX) * TWO_PI;
        const beatCoordinateY = (displayCoordinateY - apertureCoordinateY) * TWO_PI;
        const structuralBeat = 0.5
          + 0.25 * Math.cos(beatCoordinateX)
          + 0.25 * Math.cos(beatCoordinateY);
        const beatPhase = subpixelIndex * TWO_PI / 3;
        const colorBeat = 0.5
          + 0.25 * Math.cos(beatCoordinateX + beatPhase)
          + 0.25 * Math.cos(beatCoordinateY - beatPhase);
        const fringeEnvelope = 1 - fringeStrength + fringeStrength * colorBeat;

        const covered = mixRgb(paper, mask, 0.38 + structuralBeat * 0.5);
        const exposure = displayOpening
          * grilleOpening
          * (0.22 + structuralBeat * 0.78)
          * (0.64 + fringeEnvelope * 0.36)
          * (0.48 + fringeStrength * 0.52);
        const color = mixRgb(covered, triplet[subpixelIndex], exposure);

        const index = (y * width + x) * 4;
        data[index] = clampByte(color[0]);
        data[index + 1] = clampByte(color[1]);
        data[index + 2] = clampByte(color[2]);
        data[index + 3] = 255;
      }
    }

    ctx.putImageData(image, 0, 0);
  },
};
