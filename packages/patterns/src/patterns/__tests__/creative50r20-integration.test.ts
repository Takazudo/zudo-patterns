import { creative50r20B01 } from '../registry/creative50r20-b01.js';
import { creative50r20B02 } from '../registry/creative50r20-b02.js';
import { creative50r20B03 } from '../registry/creative50r20-b03.js';
import { creative50r20B04 } from '../registry/creative50r20-b04.js';
import { creative50r20B05 } from '../registry/creative50r20-b05.js';
import { creative50r20B06 } from '../registry/creative50r20-b06.js';
import { creative50r20B07 } from '../registry/creative50r20-b07.js';
import { creative50r20B08 } from '../registry/creative50r20-b08.js';
import { creative50r20B09 } from '../registry/creative50r20-b09.js';
import { creative50r20B10 } from '../registry/creative50r20-b10.js';
import { describeStaticBatches } from './_static-batches-acceptance.js';

describeStaticBatches('Creative patterns, set 20', {
  batches: [
    {
      patterns: creative50r20B01,
      slugs: ['dapper-sunday-strollers', 'nouveau-lamp-garden', 'patio-tile-painters', 'cracked-mud-frogs', 'wool-spinning-ravens'],
    },
    {
      patterns: creative50r20B02,
      slugs: ['kitchen-floor-mouse-ball', 'pumpkin-patch-squeeze', 'plumbing-band-leaks', 'statue-beauty-salon', 'star-lamp-lighters'],
    },
    {
      patterns: creative50r20B03,
      slugs: ['french-horn-tangle', 'pea-pod-canteen', 'balanced-stone-shapes', 'snowmen-of-snowmen', 'instrument-arguments'],
    },
    {
      patterns: creative50r20B04,
      slugs: ['disco-ball-menagerie', 'advent-door-houses', 'sticky-note-office', 'garden-table-breakfast', 'rooftop-kite-battles'],
    },
    {
      patterns: creative50r20B05,
      slugs: ['astronomer-tower-stars', 'giant-daikon-delivery', 'basket-snake-lodgers', 'skating-lake-from-above', 'canal-town-gondolas'],
    },
    {
      patterns: creative50r20B06,
      slugs: ['anteater-vacuum-day', 'honey-river-bears', 'tourist-perspective-tricks', 'stencil-wall-animals', 'food-chain-dinner-table'],
    },
    {
      patterns: creative50r20B07,
      slugs: ['pebble-tower-balance', 'barcode-savanna', 'swan-and-cloud-tiles', 'sock-drawer-society', 'soap-bar-carvings'],
    },
    {
      patterns: creative50r20B08,
      slugs: ['bunting-mouse-walk', 'jelly-wobble-band', 'accordion-street-players', 'beadwork-lizard-walls', 'sixties-scooter-outings'],
    },
    {
      patterns: creative50r20B09,
      slugs: ['cobblestone-tortoise-crossing', 'owl-tree-knotwork', 'tea-towel-yacht-race', 'clock-face-gardeners', 'telegraph-office-frogs'],
    },
    {
      patterns: creative50r20B10,
      slugs: ['olive-harvest-columns', 'snowflake-postal-service', 'vine-swing-monkeys', 'raindrop-umbrella-dots', 'three-colours-meet'],
    },
  ],
  families: {
    'african-tribal': [
      'dapper-sunday-strollers', 'beadwork-lizard-walls',
    ],
    'art-movements-retro': [
      'nouveau-lamp-garden', 'sixties-scooter-outings',
    ],
    'bricks-tiles-mosaic': [
      'patio-tile-painters', 'cobblestone-tortoise-crossing',
    ],
    'cells-voronoi-packing': [
      'cracked-mud-frogs', 'pumpkin-patch-squeeze',
    ],
    'celtic-nordic': [
      'wool-spinning-ravens', 'owl-tree-knotwork',
    ],
    'checks-plaids': [
      'kitchen-floor-mouse-ball', 'tea-towel-yacht-race',
    ],
    'circles-rings': [
      'clock-face-gardeners',
    ],
    'circuits-networks': [
      'plumbing-band-leaks', 'telegraph-office-frogs',
    ],
    'classical-heritage': [
      'statue-beauty-salon', 'olive-harvest-columns',
    ],
    'crosses-stars-icons': [
      'star-lamp-lighters', 'snowflake-postal-service',
    ],
    'curves-spirographs': [
      'french-horn-tangle', 'vine-swing-monkeys',
    ],
    'dots-spots': [
      'pea-pod-canteen', 'raindrop-umbrella-dots',
    ],
    foundations: [
      'balanced-stone-shapes', 'three-colours-meet',
    ],
    'fractals-lsystems': [
      'snowmen-of-snowmen',
    ],
    fukidashi: [
      'instrument-arguments',
    ],
    'glow-liquid-cosmic': [
      'disco-ball-menagerie',
    ],
    'grids-lattices': [
      'advent-door-houses',
    ],
    'hand-drawn-collage': [
      'sticky-note-office',
    ],
    'illustrated-everyday': [
      'garden-table-breakfast',
    ],
    'indian-sea': [
      'rooftop-kite-battles',
    ],
    'islamic-arabesque': [
      'astronomer-tower-stars',
    ],
    'japanese-manga': [
      'giant-daikon-delivery',
    ],
    'knots-interlace': [
      'basket-snake-lodgers',
    ],
    'maps-terrain': [
      'skating-lake-from-above',
    ],
    'mazes-truchet-paths': [
      'canal-town-gondolas',
    ],
    'nature-animal': [
      'anteater-vacuum-day',
    ],
    'noise-flow-marble': [
      'honey-river-bears',
    ],
    'optical-illusions': [
      'tourist-perspective-tricks',
    ],
    'print-halftone-dither': [
      'stencil-wall-animals',
    ],
    'science-diagrams': [
      'food-chain-dinner-table',
    ],
    'stone-crystal-glass': [
      'pebble-tower-balance',
    ],
    'stripes-lines': [
      'barcode-savanna',
    ],
    tessellations: [
      'swan-and-cloud-tiles',
    ],
    'textiles-weaves': [
      'sock-drawer-society',
    ],
    'three-d-dimensional': [
      'soap-bar-carvings',
    ],
    'triangles-diamonds': [
      'bunting-mouse-walk',
    ],
    'waves-scallops': [
      'jelly-wobble-band',
    ],
    'zigzag-chevron': [
      'accordion-street-players',
    ],
  },
  lowestGranularity: {
    0.7: [
      'astronomer-tower-stars', 'giant-daikon-delivery', 'basket-snake-lodgers', 'skating-lake-from-above',
      'canal-town-gondolas', 'anteater-vacuum-day', 'honey-river-bears', 'tourist-perspective-tricks',
      'stencil-wall-animals', 'food-chain-dinner-table',
    ],
    0.75: [
      'french-horn-tangle', 'pea-pod-canteen', 'balanced-stone-shapes', 'snowmen-of-snowmen',
      'instrument-arguments', 'disco-ball-menagerie', 'advent-door-houses', 'sticky-note-office',
      'garden-table-breakfast', 'rooftop-kite-battles', 'cobblestone-tortoise-crossing', 'owl-tree-knotwork',
      'tea-towel-yacht-race', 'clock-face-gardeners', 'telegraph-office-frogs', 'olive-harvest-columns',
      'snowflake-postal-service', 'vine-swing-monkeys', 'raindrop-umbrella-dots', 'three-colours-meet',
    ],
    0.8: [
      'dapper-sunday-strollers', 'nouveau-lamp-garden', 'patio-tile-painters', 'cracked-mud-frogs',
      'wool-spinning-ravens', 'kitchen-floor-mouse-ball', 'pumpkin-patch-squeeze', 'plumbing-band-leaks',
      'statue-beauty-salon', 'star-lamp-lighters', 'pebble-tower-balance', 'barcode-savanna',
      'swan-and-cloud-tiles', 'sock-drawer-society', 'soap-bar-carvings', 'bunting-mouse-walk',
      'jelly-wobble-band', 'accordion-street-players', 'beadwork-lizard-walls', 'sixties-scooter-outings',
    ],
  },
});
