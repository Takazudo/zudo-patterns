import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  getOversampleScale,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  paletteAt,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

type Rgb = [number, number, number];

const TWO_PI = Math.PI * 2;
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'fringeSpacing',
    label: 'Fringe Spacing',
    min: 6,
    max: 32,
    step: 1,
    defaultValue: 16,
  },
  {
    type: 'slider',
    key: 'inclusionCount',
    label: 'Optical Inclusions',
    min: 1,
    max: 10,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'shearStrength',
    label: 'Path Shear Strength',
    min: 0,
    max: 1.6,
    step: 0.05,
    defaultValue: 0.9,
  },
  {
    type: 'slider',
    key: 'forkWidth',
    label: 'Fringe Fork Width',
    min: 0.05,
    max: 0.45,
    step: 0.01,
    defaultValue: 0.2,
  },
  granularityParam({ label: 'Fringe Granularity' }),
];

interface Inclusion {
  readonly x: number;
  readonly y: number;
  readonly radius: number;
  readonly charge: number;
  readonly lean: number;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

/**
 * Interferometer Fringe Shear — a nearly parallel optical carrier sampled
 * through seeded path-length defects. Each inclusion contributes a localized
 * signed phase singularity: fringes bow on approach, split at its core, and
 * reunite after it. The fork is phase topology, not a second overlaid grating,
 * so the result stays distinct from ordinary sine stripes and moire beats.
 */
// scheme-mode: indexed — optical intensity buckets address palette slots directly
export const interferometerFringeShear: PatternGenerator = {
  name: 'interferometer-fringe-shear',
  schemeMode: 'indexed',
  displayName: 'Interferometer Fringe Shear',
  description:
    'Near-parallel interferometer fringes bend and split around seeded optical inclusions, revealing signed path shear through forked phase defects.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));

    const fringeSpacing = getParam(options, paramDefs, 'fringeSpacing');
    const inclusionCount = Math.max(1, Math.round(getParam(options, paramDefs, 'inclusionCount')));
    const shearStrength = getParam(options, paramDefs, 'shearStrength');
    const forkWidth = getParam(options, paramDefs, 'forkWidth');
    const oversampleScale = getOversampleScale(options);
    const logicalWidth = width / oversampleScale;
    const logicalHeight = height / oversampleScale;
    const offsetX = (width - logicalWidth) * 0.5;
    const offsetY = (height - logicalHeight) * 0.5;
    const granularity = getParam(options, paramDefs, 'granularity') / oversampleScale;
    const minDim = Math.max(1, Math.min(logicalWidth, logicalHeight));
    const pitch = Math.max(1, minDim / (fringeSpacing * granularity));

    const inclusions: Inclusion[] = [];
    for (let index = 0; index < inclusionCount; index++) {
      // Stratify along x so the default five defects all remain visible, then
      // seed-jitter both axes and alternate their topological charge.
      const lane = (index + 0.5) / inclusionCount;
      inclusions.push({
        x: offsetX + logicalWidth * (0.12 + lane * 0.76 + (rand() - 0.5) * 0.08),
        y: offsetY + logicalHeight * (0.18 + rand() * 0.64),
        radius: minDim * (0.075 + rand() * 0.07),
        charge: index % 2 === 0 ? 1 : -1,
        lean: (rand() - 0.5) * 0.7,
      });
    }

    const colors = Array.from(
      { length: PALETTE_SIZE },
      (_, index) => hexToRgb(paletteAt(colorScheme, index)) as Rgb,
    );
    const seedPhase = rand() * TWO_PI;
    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // A small fixed tilt keeps the carrier near-parallel while avoiding a
        // screen-axis proxy. Granularity raises fringe density by reducing the
        // canvas-relative pitch.
        const logicalX = x - offsetX;
        const logicalY = y - offsetY;
        let phase = TWO_PI * ((
          logicalX - logicalWidth * 0.5
            + (logicalY - logicalHeight * 0.5) * 0.055
        ) / pitch)
          + seedPhase;
        let nearestCore = Number.POSITIVE_INFINITY;

        for (const inclusion of inclusions) {
          const dx = (x + 0.5 - inclusion.x) / inclusion.radius;
          const dy = (y + 0.5 - inclusion.y) / inclusion.radius;
          const radiusSquared = dx * dx + dy * dy;
          const radius = Math.sqrt(radiusSquared);
          nearestCore = Math.min(nearestCore, radius);

          // atan2 supplies the phase dislocation responsible for a real fork.
          // The rational shear bows neighbouring fringes without introducing
          // another carrier frequency (and therefore without creating moire).
          const envelope = Math.exp(-radiusSquared * (0.42 + forkWidth * 1.7));
          const softenedX = dx + inclusion.charge * forkWidth * 0.42;
          const dislocation = Math.atan2(dy + inclusion.lean * dx * 0.2, softenedX);
          const pathShear = (dy + inclusion.lean * dx)
            / (radiusSquared + forkWidth * forkWidth + 0.035);
          phase += inclusion.charge
            * shearStrength
            * envelope
            * (dislocation + pathShear * forkWidth * 1.45);
        }

        const intensity = clamp01(0.5 + 0.5 * Math.cos(phase));
        let bucket = Math.min(PALETTE_SIZE - 1, Math.floor(intensity * PALETTE_SIZE));
        // A narrow inclusion core exposes where the extra fringe terminates;
        // its width is tied to the frozen forkWidth control.
        if (nearestCore < forkWidth * 0.32) bucket = 0;

        const [r, g, b] = colors[bucket];
        const index = (y * width + x) * 4;
        data[index] = r;
        data[index + 1] = g;
        data[index + 2] = b;
        data[index + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
