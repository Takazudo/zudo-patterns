import { creative50r15B01 } from '../registry/creative50r15-b01.js';
import { creative50r15B02 } from '../registry/creative50r15-b02.js';
import { creative50r15B03 } from '../registry/creative50r15-b03.js';
import { creative50r15B04 } from '../registry/creative50r15-b04.js';
import { creative50r15B05 } from '../registry/creative50r15-b05.js';
import { creative50r15B06 } from '../registry/creative50r15-b06.js';
import { creative50r15B07 } from '../registry/creative50r15-b07.js';
import { creative50r15B08 } from '../registry/creative50r15-b08.js';
import { creative50r15B09 } from '../registry/creative50r15-b09.js';
import { creative50r15B10 } from '../registry/creative50r15-b10.js';
import { describeStaticBatches } from './_static-batches-acceptance.js';

describeStaticBatches('Creative patterns, set 15', {
  batches: [
    {
      patterns: creative50r15B01,
      slugs: ['toucan-bill-stripes', 'narwhal-ice-fencers', 'crowded-nest-chicks', 'guinea-fowl-yard', 'boomerang-beach-throws'],
    },
    {
      patterns: creative50r15B02,
      slugs: ['ball-pit-divers', 'propeller-seed-pilots', 'chameleon-tongue-arcs', 'igloo-block-builders', 'wolf-moon-choir'],
    },
    {
      patterns: creative50r15B03,
      slugs: ['antenna-roof-birds', 'city-tram-wires', 'gingham-jam-lids', 'window-box-balconies', 'market-haggle-balloons'],
    },
    {
      patterns: creative50r15B04,
      slugs: ['moving-day-lorries', 'roof-slate-swallows', 'night-shift-windows', 'letter-sorting-racks', 'commuter-train-doze'],
    },
    {
      patterns: creative50r15B05,
      slugs: ['viking-ship-builders', 'interlaced-otter-rings', 'dragon-egg-clutch', 'chariot-race-snails', 'colossus-foot-picnics'],
    },
    {
      patterns: creative50r15B06,
      slugs: ['snowflake-coast-castles', 'carved-stone-mountains', 'compass-rose-winds', 'stone-skipping-ponds', 'robot-suit-hangar'],
    },
    {
      patterns: creative50r15B07,
      slugs: ['brushstroke-cat-studies', 'potato-print-farm', 'halftone-ocean-dives', 'primary-shape-zoo', 'paper-chain-dancers'],
    },
    {
      patterns: creative50r15B08,
      slugs: ['peephole-door-lenses', 'tilted-house-street', 'impossible-plant-plates', 'pleated-paper-theatre', 'pulley-lever-circus'],
    },
    {
      patterns: creative50r15B09,
      slugs: ['brick-oven-bakehouse', 'sweet-shop-pyramids', 'marigold-garland-makers', 'painted-water-jars', 'allotment-patch-rows'],
    },
    {
      patterns: creative50r15B10,
      slugs: ['lantern-walk-evening', 'lava-oven-bakers', 'pocket-creature-patches', 'archive-corridor-clerks', 'clothes-peg-acrobats'],
    },
  ],
  families: {
    'african-tribal': [
      'painted-water-jars',
    ],
    'bricks-tiles-mosaic': [
      'igloo-block-builders', 'roof-slate-swallows', 'brick-oven-bakehouse',
    ],
    'cells-voronoi-packing': [
      'crowded-nest-chicks', 'dragon-egg-clutch',
    ],
    'celtic-nordic': [
      'viking-ship-builders', 'interlaced-otter-rings',
    ],
    'checks-plaids': [
      'gingham-jam-lids', 'night-shift-windows',
    ],
    'circles-rings': [
      'stone-skipping-ponds',
    ],
    'circuits-networks': [
      'antenna-roof-birds', 'city-tram-wires',
    ],
    'classical-heritage': [
      'chariot-race-snails', 'colossus-foot-picnics',
    ],
    'crosses-stars-icons': [
      'propeller-seed-pilots', 'compass-rose-winds',
    ],
    'curves-spirographs': [
      'boomerang-beach-throws', 'chameleon-tongue-arcs',
    ],
    'dots-spots': [
      'guinea-fowl-yard', 'ball-pit-divers',
    ],
    foundations: [
      'primary-shape-zoo',
    ],
    'fractals-lsystems': [
      'snowflake-coast-castles',
    ],
    fukidashi: [
      'market-haggle-balloons',
    ],
    'glow-liquid-cosmic': [
      'lantern-walk-evening', 'lava-oven-bakers',
    ],
    'grids-lattices': [
      'window-box-balconies', 'letter-sorting-racks',
    ],
    'hand-drawn-collage': [
      'brushstroke-cat-studies', 'potato-print-farm',
    ],
    'illustrated-everyday': [
      'moving-day-lorries',
    ],
    'indian-sea': [
      'sweet-shop-pyramids', 'marigold-garland-makers',
    ],
    'japanese-manga': [
      'commuter-train-doze', 'robot-suit-hangar',
    ],
    'maps-terrain': [
      'allotment-patch-rows',
    ],
    'mazes-truchet-paths': [
      'archive-corridor-clerks',
    ],
    'nature-animal': [
      'toucan-bill-stripes', 'narwhal-ice-fencers',
    ],
    'noise-flow-marble': [
      'wolf-moon-choir',
    ],
    'optical-illusions': [
      'peephole-door-lenses', 'tilted-house-street',
    ],
    'print-halftone-dither': [
      'halftone-ocean-dives',
    ],
    'science-diagrams': [
      'impossible-plant-plates', 'pulley-lever-circus',
    ],
    'stone-crystal-glass': [
      'carved-stone-mountains',
    ],
    'stripes-lines': [
      'clothes-peg-acrobats',
    ],
    tessellations: [
      'paper-chain-dancers',
    ],
    'textiles-weaves': [
      'pocket-creature-patches',
    ],
    'zigzag-chevron': [
      'pleated-paper-theatre',
    ],
  },
  lowestGranularity: {
    0.7: [
      'toucan-bill-stripes', 'narwhal-ice-fencers', 'crowded-nest-chicks', 'guinea-fowl-yard',
      'boomerang-beach-throws', 'ball-pit-divers', 'propeller-seed-pilots', 'chameleon-tongue-arcs',
      'igloo-block-builders', 'wolf-moon-choir',
    ],
    0.75: [
      'gingham-jam-lids', 'commuter-train-doze',
    ],
    0.8: [
      'antenna-roof-birds', 'city-tram-wires', 'window-box-balconies', 'market-haggle-balloons',
      'moving-day-lorries', 'roof-slate-swallows', 'night-shift-windows', 'letter-sorting-racks',
      'viking-ship-builders', 'interlaced-otter-rings', 'dragon-egg-clutch', 'chariot-race-snails',
      'colossus-foot-picnics', 'snowflake-coast-castles', 'carved-stone-mountains', 'compass-rose-winds',
      'stone-skipping-ponds', 'robot-suit-hangar', 'brushstroke-cat-studies', 'potato-print-farm',
      'halftone-ocean-dives', 'primary-shape-zoo', 'paper-chain-dancers', 'peephole-door-lenses',
      'tilted-house-street', 'impossible-plant-plates', 'pleated-paper-theatre', 'pulley-lever-circus',
      'brick-oven-bakehouse', 'sweet-shop-pyramids', 'marigold-garland-makers', 'painted-water-jars',
      'allotment-patch-rows', 'lantern-walk-evening', 'lava-oven-bakers', 'pocket-creature-patches',
      'archive-corridor-clerks', 'clothes-peg-acrobats',
    ],
  },
});
