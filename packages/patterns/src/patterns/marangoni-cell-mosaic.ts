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
const PALETTE_SIZE = 8;

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'cellScale',
    label: 'Cell Scale',
    min: 4,
    max: 18,
    step: 1,
    defaultValue: 10,
  },
  {
    type: 'slider',
    key: 'centerHeat',
    label: 'Center Heat Contrast',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.8,
  },
  {
    type: 'slider',
    key: 'rimStrength',
    label: 'Directional Rim Strength',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.65,
  },
  {
    type: 'slider',
    key: 'circulation',
    label: 'Surface Circulation',
    min: 0,
    max: 1.25,
    step: 0.05,
    defaultValue: 0.75,
  },
  granularityParam({ label: 'Cell Granularity' }),
];

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function smoothstep(edge0: number, edge1: number, value: number): number {
  const t = clamp01((value - edge0) / Math.max(1e-9, edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/** A deterministic cell hash; the seed salts translate its phase, not topology. */
function hash01(x: number, y: number, salt: number): number {
  const value = Math.sin(x * 103.739 + y * 269.153 + salt * 74.37) * 35731.491829;
  return value - Math.floor(value);
}

interface Site {
  readonly cellX: number;
  readonly cellY: number;
  readonly x: number;
  readonly y: number;
  readonly distanceSquared: number;
}

function makeSite(
  cellX: number,
  cellY: number,
  px: number,
  py: number,
  seedSalt: number,
): Site {
  // Keep sites away from cell corners. This yields irregular packed cells
  // without allowing an isolated point to swallow several neighbours.
  const x = cellX + 0.14 + hash01(cellX, cellY, seedSalt) * 0.72;
  const y = cellY + 0.14 + hash01(cellX + 19.3, cellY - 7.1, seedSalt) * 0.72;
  const dx = px - x;
  const dy = py - y;
  return { cellX, cellY, x, y, distanceSquared: dx * dx + dy * dy };
}

/**
 * Marangoni Cell Mosaic — a surface-tension field rather than a flat Voronoi
 * fill. Each packed cell has a seeded hot/cool center, spiral-like tangential
 * circulation bands, and a boundary rim split into a lit and shaded side by a
 * fixed upper-left light. The nearest/second-nearest gap supplies only the
 * physical film rim; the cell interior remains a continuous thermal surface.
 */
// scheme-mode: indexed — thermal levels and rim sides address palette slots directly
export const marangoniCellMosaic: PatternGenerator = {
  name: 'marangoni-cell-mosaic',
  schemeMode: 'indexed',
  displayName: 'Marangoni Cell Mosaic',
  description:
    'Packed surface-tension cells alternate hot and cool centers, with tangential circulation bands and directional highlights running along their raised liquid rims.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));

    const cellScale = getParam(options, paramDefs, 'cellScale');
    const centerHeat = getParam(options, paramDefs, 'centerHeat');
    const rimStrength = getParam(options, paramDefs, 'rimStrength');
    const circulation = getParam(options, paramDefs, 'circulation');
    const granularity = getParam(options, paramDefs, 'granularity');

    const density = Math.max(0.2, cellScale * granularity);
    const minDim = Math.max(1, Math.min(width, height));
    const seedX = rand() * 31.7;
    const seedY = rand() * 47.3;
    const seedSalt = rand() * 17.9 + 0.5;
    const colors = Array.from(
      { length: PALETTE_SIZE },
      (_, index) => hexToRgb(paletteAt(colorScheme, index)) as Rgb,
    );

    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;

    for (let y = 0; y < height; y++) {
      const py = ((y + 0.5 - height * 0.5) / minDim) * density + seedY;
      for (let x = 0; x < width; x++) {
        const px = ((x + 0.5 - width * 0.5) / minDim) * density + seedX;
        const baseX = Math.floor(px);
        const baseY = Math.floor(py);

        let nearest: Site | undefined;
        let second: Site | undefined;
        for (let oy = -1; oy <= 1; oy++) {
          for (let ox = -1; ox <= 1; ox++) {
            const site = makeSite(baseX + ox, baseY + oy, px, py, seedSalt);
            if (!nearest || site.distanceSquared < nearest.distanceSquared) {
              second = nearest;
              nearest = site;
            } else if (!second || site.distanceSquared < second.distanceSquared) {
              second = site;
            }
          }
        }

        // A 3x3 neighbourhood always produces at least two sites.
        const cell = nearest!;
        const neighbour = second!;
        const radialDistance = Math.sqrt(cell.distanceSquared);
        const radius = clamp01(radialDistance / 0.72);
        const boundaryGap = Math.sqrt(neighbour.distanceSquared) - radialDistance;
        const cellClass = hash01(cell.cellX + 41.2, cell.cellY - 13.7, seedSalt);
        const hotDirection = cellClass >= 0.5 ? 1 : -1;

        // Center heat produces genuinely hot and cool cell centers. A weak
        // radial shoulder remains at zero so the field never collapses into a
        // one-color polygon fill.
        const centerEnvelope = (1 - radius) * (1 - radius);
        let thermal = 0.5
          + hotDirection * centerHeat * centerEnvelope * 0.39
          + (0.5 - radius) * 0.1;

        // Marangoni flow follows tangents around the center. Two curved lanes
        // turn through the radial coordinate, so this cue cannot be mistaken
        // for a flat cell-id color or a straight hatch overlay.
        const angle = Math.atan2(py - cell.y, px - cell.x);
        const circulationPhase = hash01(cell.cellX - 5.4, cell.cellY + 23.8, seedSalt) * TWO_PI;
        const circulationLane = Math.sin(
          angle * 2 * hotDirection + radius * TWO_PI * 1.35 + circulationPhase,
        );
        const flowEnvelope = (1 - smoothstep(0.12, 1, radius))
          * smoothstep(0.02, 0.22, radius);
        thermal += circulation * circulationLane * flowEnvelope * 0.16;

        let bucket = 1 + Math.min(5, Math.floor(clamp01(thermal) * 6));

        // The nearest/second-nearest distance gap locates the liquid film.
        // Its light side is bright and its opposite side is shaded, exposing a
        // raised, directional rim rather than a generic Voronoi outline.
        const rimWidth = 0.008 + rimStrength * 0.115;
        const rim = 1 - smoothstep(rimWidth * 0.22, rimWidth, boundaryGap);
        if (rimStrength > 0 && rim > 0.38) {
          const nx = neighbour.x - cell.x;
          const ny = neighbour.y - cell.y;
          const length = Math.sqrt(nx * nx + ny * ny) || 1;
          const rimLight = 0.5 + 0.5 * ((nx / length) * -0.72 + (ny / length) * -0.69);
          const litThreshold = 0.76 - rimStrength * 0.28;
          bucket = rimLight >= litThreshold ? 7 : 0;
        }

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
