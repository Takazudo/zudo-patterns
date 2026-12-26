import { creative50r12B01 } from '../registry/creative50r12-b01.js';
import { creative50r12B02 } from '../registry/creative50r12-b02.js';
import { creative50r12B03 } from '../registry/creative50r12-b03.js';
import { creative50r12B04 } from '../registry/creative50r12-b04.js';
import { creative50r12B05 } from '../registry/creative50r12-b05.js';
import { creative50r12B06 } from '../registry/creative50r12-b06.js';
import { creative50r12B07 } from '../registry/creative50r12-b07.js';
import { creative50r12B08 } from '../registry/creative50r12-b08.js';
import { creative50r12B09 } from '../registry/creative50r12-b09.js';
import { creative50r12B10 } from '../registry/creative50r12-b10.js';
import { describeStaticBatches } from './_static-batches-acceptance.js';

describeStaticBatches('Creative patterns, set 12', {
  batches: [
    {
      patterns: creative50r12B01,
      slugs: ['nudibranch-garden-parade', 'hippo-yawn-dentists', 'bear-hug-heap', 'starfish-yoga-class', 'dragonfly-pond-patrol'],
    },
    {
      patterns: creative50r12B02,
      slugs: ['silkworm-cocoon-looms', 'frog-wrestling-ring', 'electric-eel-lamps', 'animal-shaped-islands', 'interlace-heron-marsh'],
    },
    {
      patterns: creative50r12B03,
      slugs: ['insect-hotel-lodgers', 'barber-shop-mirrors', 'drystone-wall-sheep', 'packed-suitcase-puzzle', 'roundabout-merry-traffic'],
    },
    {
      patterns: creative50r12B04,
      slugs: ['wind-tower-rooftops', 'longhouse-feast-night', 'witch-broom-parking', 'camel-library-caravan', 'cutlery-drawer-dances'],
    },
    {
      patterns: creative50r12B05,
      slugs: ['conductor-baton-swirls', 'amphitheatre-comedy-steps', 'porthole-ocean-views', 'black-hole-odd-socks', 'dazzle-ship-harbour'],
    },
    {
      patterns: creative50r12B06,
      slugs: ['submarine-cutaway-crew', 'mountain-echo-balloons', 'long-hair-rivers', 'lightning-harvest-night', 'sledge-hill-tracks'],
    },
    {
      patterns: creative50r12B07,
      slugs: ['cats-cradle-hands', 'sugar-cube-architects', 'pencil-shaving-skirts', 'invented-banknote-animals', 'herbal-drawer-cabinet'],
    },
    {
      patterns: creative50r12B08,
      slugs: ['copy-machine-cats', 'hourglass-tiny-deserts', 'pointillist-riverbank', 'termite-tower-cities', 'shape-orchestra-pit'],
    },
    {
      patterns: creative50r12B09,
      slugs: ['tea-hill-pickers', 'lever-net-lagoon', 'wax-print-dress-shop', 'crossword-cat-naps', 'family-tree-portraits'],
    },
    {
      patterns: creative50r12B10,
      slugs: ['still-life-table-mischief', 'mole-tunnel-express', 'chandelier-mice-balls', 'seal-and-penguin-tiles', 'scribble-monster-parade'],
    },
  ],
  families: {
    'african-tribal': [
      'termite-tower-cities', 'wax-print-dress-shop',
    ],
    'art-movements-retro': [
      'still-life-table-mischief',
    ],
    'bricks-tiles-mosaic': [
      'drystone-wall-sheep',
    ],
    'cells-voronoi-packing': [
      'bear-hug-heap', 'packed-suitcase-puzzle',
    ],
    'celtic-nordic': [
      'longhouse-feast-night',
    ],
    'checks-plaids': [
      'crossword-cat-naps',
    ],
    'circles-rings': [
      'roundabout-merry-traffic', 'porthole-ocean-views',
    ],
    'circuits-networks': [
      'electric-eel-lamps',
    ],
    'classical-heritage': [
      'amphitheatre-comedy-steps',
    ],
    'crosses-stars-icons': [
      'starfish-yoga-class', 'dragonfly-pond-patrol',
    ],
    'curves-spirographs': [
      'conductor-baton-swirls',
    ],
    'dots-spots': [
      'pointillist-riverbank',
    ],
    foundations: [
      'shape-orchestra-pit',
    ],
    'fractals-lsystems': [
      'lightning-harvest-night', 'family-tree-portraits',
    ],
    fukidashi: [
      'mountain-echo-balloons',
    ],
    'glow-liquid-cosmic': [
      'black-hole-odd-socks',
    ],
    'grids-lattices': [
      'insect-hotel-lodgers', 'herbal-drawer-cabinet',
    ],
    'hand-drawn-collage': [
      'scribble-monster-parade',
    ],
    'illustrated-everyday': [
      'cutlery-drawer-dances',
    ],
    'indian-sea': [
      'tea-hill-pickers', 'lever-net-lagoon',
    ],
    'islamic-arabesque': [
      'wind-tower-rooftops',
    ],
    'japanese-manga': [
      'frog-wrestling-ring',
    ],
    'knots-interlace': [
      'interlace-heron-marsh', 'cats-cradle-hands',
    ],
    'maps-terrain': [
      'animal-shaped-islands',
    ],
    'mazes-truchet-paths': [
      'mole-tunnel-express',
    ],
    'nature-animal': [
      'nudibranch-garden-parade', 'hippo-yawn-dentists',
    ],
    'noise-flow-marble': [
      'long-hair-rivers',
    ],
    'optical-illusions': [
      'dazzle-ship-harbour',
    ],
    'print-halftone-dither': [
      'invented-banknote-animals', 'copy-machine-cats',
    ],
    'science-diagrams': [
      'submarine-cutaway-crew',
    ],
    'stone-crystal-glass': [
      'chandelier-mice-balls',
    ],
    'stripes-lines': [
      'barber-shop-mirrors', 'witch-broom-parking',
    ],
    tessellations: [
      'seal-and-penguin-tiles',
    ],
    'textiles-weaves': [
      'silkworm-cocoon-looms',
    ],
    'three-d-dimensional': [
      'sugar-cube-architects',
    ],
    'triangles-diamonds': [
      'camel-library-caravan', 'hourglass-tiny-deserts',
    ],
    'waves-scallops': [
      'pencil-shaving-skirts',
    ],
    'zigzag-chevron': [
      'sledge-hill-tracks',
    ],
  },
  lowestGranularity: {
    0.7: [
      'electric-eel-lamps', 'tea-hill-pickers', 'crossword-cat-naps', 'seal-and-penguin-tiles',
      'scribble-monster-parade',
    ],
    0.75: [
      'bear-hug-heap', 'starfish-yoga-class', 'dragonfly-pond-patrol', 'silkworm-cocoon-looms',
      'frog-wrestling-ring', 'animal-shaped-islands', 'interlace-heron-marsh', 'drystone-wall-sheep',
      'packed-suitcase-puzzle', 'roundabout-merry-traffic', 'wind-tower-rooftops', 'longhouse-feast-night',
      'witch-broom-parking', 'camel-library-caravan', 'cutlery-drawer-dances', 'black-hole-odd-socks',
      'lever-net-lagoon', 'wax-print-dress-shop', 'family-tree-portraits', 'still-life-table-mischief',
      'mole-tunnel-express', 'chandelier-mice-balls',
    ],
    0.8: [
      'nudibranch-garden-parade', 'hippo-yawn-dentists', 'insect-hotel-lodgers', 'barber-shop-mirrors',
      'conductor-baton-swirls', 'amphitheatre-comedy-steps', 'porthole-ocean-views', 'dazzle-ship-harbour',
      'submarine-cutaway-crew', 'mountain-echo-balloons', 'long-hair-rivers', 'lightning-harvest-night',
      'sledge-hill-tracks', 'cats-cradle-hands', 'sugar-cube-architects', 'pencil-shaving-skirts',
      'invented-banknote-animals', 'herbal-drawer-cabinet', 'copy-machine-cats', 'hourglass-tiny-deserts',
      'pointillist-riverbank', 'termite-tower-cities', 'shape-orchestra-pit',
    ],
  },
});
