import { creative50r10B01 } from '../registry/creative50r10-b01.js';
import { creative50r10B02 } from '../registry/creative50r10-b02.js';
import { creative50r10B03 } from '../registry/creative50r10-b03.js';
import { creative50r10B04 } from '../registry/creative50r10-b04.js';
import { creative50r10B05 } from '../registry/creative50r10-b05.js';
import { creative50r10B06 } from '../registry/creative50r10-b06.js';
import { creative50r10B07 } from '../registry/creative50r10-b07.js';
import { creative50r10B08 } from '../registry/creative50r10-b08.js';
import { creative50r10B09 } from '../registry/creative50r10-b09.js';
import { creative50r10B10 } from '../registry/creative50r10-b10.js';
import { describeStaticBatches } from './_static-batches-acceptance.js';

describeStaticBatches('Creative patterns, set 10', {
  batches: [
    {
      patterns: creative50r10B01,
      slugs: ['water-clock-automata', 'elevator-tower-shafts', 'fire-escape-neighbours', 'tightrope-town-lines', 'parachute-drop-canopies'],
    },
    {
      patterns: creative50r10B02,
      slugs: ['canal-lock-staircase', 'troll-bridge-tolls', 'aqueduct-arch-traffic', 'bricklayer-bond-walls', 'baobab-tree-markets'],
    },
    {
      patterns: creative50r10B03,
      slugs: ['switchboard-operators', 'moustache-curl-contest', 'queue-rope-mazes', 'photo-booth-strips', 'garden-hose-tangles'],
    },
    {
      patterns: creative50r10B04,
      slugs: ['pancake-flip-kitchens', 'tartan-piper-parade', 'lost-property-shelves', 'yarn-bombed-street', 'powdered-wig-salon'],
    },
    {
      patterns: creative50r10B05,
      slugs: ['ostrich-race-day', 'kangaroo-pouch-post', 'llama-blanket-caravan', 'pelican-bill-cargo', 'walrus-beach-lounge'],
    },
    {
      patterns: creative50r10B06,
      slugs: ['antler-forest-crowns', 'hare-tortoise-tiles', 'gecko-ceiling-chases', 'rhino-mud-spa', 'parrot-echo-balloons'],
    },
    {
      patterns: creative50r10B07,
      slugs: ['wooden-block-cities', 'trampoline-net-jumpers', 'giant-cat-town', 'ribbon-gymnast-loops', 'cheese-hill-chase'],
    },
    {
      patterns: creative50r10B08,
      slugs: ['wishing-well-lights', 'scarecrow-tea-parties', 'dragon-scale-roofs', 'mango-orchard-ladders', 'star-cookie-bakers'],
    },
    {
      patterns: creative50r10B09,
      slugs: ['hand-shadow-zoo', 'fingerprint-creatures', 'body-works-cutaways', 'ice-sculptor-gardens', 'teacup-sea-storms'],
    },
    {
      patterns: creative50r10B10,
      slugs: ['pencil-eraser-duel', 'drive-in-screen-nights', 'doors-to-elsewhere', 'sock-puppet-choir', 'jelly-mould-banquet'],
    },
  ],
  families: {
    'african-tribal': [
      'baobab-tree-markets',
    ],
    'art-movements-retro': [
      'powdered-wig-salon', 'drive-in-screen-nights',
    ],
    'bricks-tiles-mosaic': [
      'bricklayer-bond-walls',
    ],
    'cells-voronoi-packing': [
      'walrus-beach-lounge',
    ],
    'celtic-nordic': [
      'troll-bridge-tolls',
    ],
    'checks-plaids': [
      'tartan-piper-parade',
    ],
    'circles-rings': [
      'parachute-drop-canopies', 'pancake-flip-kitchens',
    ],
    'circuits-networks': [
      'switchboard-operators',
    ],
    'classical-heritage': [
      'aqueduct-arch-traffic',
    ],
    'crosses-stars-icons': [
      'scarecrow-tea-parties', 'star-cookie-bakers',
    ],
    'curves-spirographs': [
      'moustache-curl-contest', 'kangaroo-pouch-post', 'ribbon-gymnast-loops',
    ],
    'dots-spots': [
      'gecko-ceiling-chases', 'cheese-hill-chase',
    ],
    foundations: [
      'wooden-block-cities',
    ],
    'fractals-lsystems': [
      'antler-forest-crowns',
    ],
    fukidashi: [
      'parrot-echo-balloons',
    ],
    'glow-liquid-cosmic': [
      'wishing-well-lights', 'jelly-mould-banquet',
    ],
    'grids-lattices': [
      'lost-property-shelves', 'trampoline-net-jumpers',
    ],
    'hand-drawn-collage': [
      'fingerprint-creatures', 'pencil-eraser-duel',
    ],
    'indian-sea': [
      'mango-orchard-ladders',
    ],
    'islamic-arabesque': [
      'water-clock-automata',
    ],
    'japanese-manga': [
      'giant-cat-town',
    ],
    'knots-interlace': [
      'garden-hose-tangles',
    ],
    'maps-terrain': [
      'canal-lock-staircase',
    ],
    'mazes-truchet-paths': [
      'queue-rope-mazes',
    ],
    'nature-animal': [
      'ostrich-race-day',
    ],
    'noise-flow-marble': [
      'rhino-mud-spa', 'teacup-sea-storms',
    ],
    'optical-illusions': [
      'hand-shadow-zoo', 'doors-to-elsewhere',
    ],
    'print-halftone-dither': [
      'photo-booth-strips',
    ],
    'science-diagrams': [
      'body-works-cutaways',
    ],
    'stone-crystal-glass': [
      'ice-sculptor-gardens',
    ],
    'stripes-lines': [
      'tightrope-town-lines', 'sock-puppet-choir',
    ],
    tessellations: [
      'hare-tortoise-tiles',
    ],
    'textiles-weaves': [
      'yarn-bombed-street',
    ],
    'three-d-dimensional': [
      'elevator-tower-shafts',
    ],
    'triangles-diamonds': [
      'llama-blanket-caravan',
    ],
    'waves-scallops': [
      'pelican-bill-cargo', 'dragon-scale-roofs',
    ],
    'zigzag-chevron': [
      'fire-escape-neighbours',
    ],
  },
  lowestGranularity: {
    0.7: [
      'ostrich-race-day', 'kangaroo-pouch-post', 'llama-blanket-caravan', 'pelican-bill-cargo',
      'walrus-beach-lounge', 'antler-forest-crowns', 'hare-tortoise-tiles', 'gecko-ceiling-chases',
      'rhino-mud-spa', 'parrot-echo-balloons', 'trampoline-net-jumpers', 'giant-cat-town',
      'ribbon-gymnast-loops', 'cheese-hill-chase', 'wishing-well-lights', 'scarecrow-tea-parties',
      'dragon-scale-roofs', 'mango-orchard-ladders', 'star-cookie-bakers', 'fingerprint-creatures',
    ],
    0.75: [
      'queue-rope-mazes', 'photo-booth-strips', 'lost-property-shelves', 'wooden-block-cities',
      'hand-shadow-zoo', 'body-works-cutaways', 'ice-sculptor-gardens', 'teacup-sea-storms',
      'pencil-eraser-duel', 'drive-in-screen-nights', 'doors-to-elsewhere', 'sock-puppet-choir',
      'jelly-mould-banquet',
    ],
    0.8: [
      'water-clock-automata', 'elevator-tower-shafts', 'fire-escape-neighbours', 'tightrope-town-lines',
      'parachute-drop-canopies', 'canal-lock-staircase', 'troll-bridge-tolls', 'aqueduct-arch-traffic',
      'bricklayer-bond-walls', 'baobab-tree-markets', 'switchboard-operators', 'moustache-curl-contest',
      'garden-hose-tangles', 'pancake-flip-kitchens', 'tartan-piper-parade', 'yarn-bombed-street',
      'powdered-wig-salon',
    ],
  },
});
