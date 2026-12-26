import { creative50r30B01 } from '../registry/creative50r30-b01.js';
import { creative50r30B02 } from '../registry/creative50r30-b02.js';
import { creative50r30B03 } from '../registry/creative50r30-b03.js';
import { creative50r30B04 } from '../registry/creative50r30-b04.js';
import { creative50r30B05 } from '../registry/creative50r30-b05.js';
import { creative50r30B06 } from '../registry/creative50r30-b06.js';
import { creative50r30B07 } from '../registry/creative50r30-b07.js';
import { creative50r30B08 } from '../registry/creative50r30-b08.js';
import { creative50r30B09 } from '../registry/creative50r30-b09.js';
import { creative50r30B10 } from '../registry/creative50r30-b10.js';
import { describeStaticBatches } from './_static-batches-acceptance.js';

describeStaticBatches('Creative patterns, set 30', {
  batches: [
    {
      patterns: creative50r30B01,
      slugs: ['wire-bicycle-riders', 'column-drum-pushers', 'bingo-hall-grandmas', 'snail-mail-atlas', 'stone-troll-garden'],
    },
    {
      patterns: creative50r30B02,
      slugs: ['squiggle-shape-poolside', 'music-note-gardeners', 'keyboard-key-dwellers', 'giant-footprint-lakes', 'liquorice-rope-walkers'],
    },
    {
      patterns: creative50r30B03,
      slugs: ['mosaic-floor-sweepers', 'paper-streamer-cats', 'ink-brush-wrestlers', 'ski-lift-labyrinth', 'cat-and-fish-tiles'],
    },
    {
      patterns: creative50r30B04,
      slugs: ['beach-towel-squeeze', 'eel-river-curls', 'umbrella-stand-secrets', 'lobster-moving-day', 'tassel-curtain-mice'],
    },
    {
      patterns: creative50r30B05,
      slugs: ['laundry-drum-socks', 'freckle-counting-class', 'pet-shop-morning', 'paint-river-rafters', 'loom-harp-players'],
    },
    {
      patterns: creative50r30B06,
      slugs: ['puffin-ferry-crossing', 'shadow-shape-walkers', 'batik-wax-workshop', 'leaf-storm-sweepers', 'toy-crane-harbour'],
    },
    {
      patterns: creative50r30B07,
      slugs: ['plaid-scarf-otters', 'cauliflower-sheep-hills', 'glass-lamp-blowers', 'giant-tiny-chairs', 'ice-cone-mountaineers'],
    },
    {
      patterns: creative50r30B08,
      slugs: ['bubble-wand-giants', 'box-in-box-delivery', 'kokeshi-doll-bus', 'halftone-boxing-hares', 'feather-cape-parade'],
    },
    {
      patterns: creative50r30B09,
      slugs: ['tambourine-street-band', 'laundry-line-gossip', 'paper-crane-airmail', 'robot-anatomy-class', 'crocodile-zip-coats'],
    },
    {
      patterns: creative50r30B10,
      slugs: ['robot-vacuum-rally', 'potion-shop-spills', 'parcel-string-puzzle', 'glass-slipper-fitting', 'accordion-bus-riders'],
    },
  ],
  families: {
    'african-tribal': [
      'wire-bicycle-riders',
    ],
    'art-movements-retro': [
      'squiggle-shape-poolside',
    ],
    'bricks-tiles-mosaic': [
      'mosaic-floor-sweepers',
    ],
    'cells-voronoi-packing': [
      'beach-towel-squeeze', 'laundry-drum-socks',
    ],
    'celtic-nordic': [
      'puffin-ferry-crossing',
    ],
    'checks-plaids': [
      'plaid-scarf-otters',
    ],
    'circles-rings': [
      'bubble-wand-giants', 'tambourine-street-band',
    ],
    'circuits-networks': [
      'robot-vacuum-rally',
    ],
    'classical-heritage': [
      'column-drum-pushers',
    ],
    'crosses-stars-icons': [
      'music-note-gardeners',
    ],
    'curves-spirographs': [
      'paper-streamer-cats', 'eel-river-curls',
    ],
    'dots-spots': [
      'freckle-counting-class',
    ],
    foundations: [
      'shadow-shape-walkers',
    ],
    'fractals-lsystems': [
      'cauliflower-sheep-hills', 'box-in-box-delivery',
    ],
    fukidashi: [
      'laundry-line-gossip',
    ],
    'glow-liquid-cosmic': [
      'potion-shop-spills',
    ],
    'grids-lattices': [
      'bingo-hall-grandmas', 'keyboard-key-dwellers',
    ],
    'hand-drawn-collage': [
      'ink-brush-wrestlers',
    ],
    'illustrated-everyday': [
      'umbrella-stand-secrets', 'pet-shop-morning',
    ],
    'indian-sea': [
      'batik-wax-workshop',
    ],
    'islamic-arabesque': [
      'glass-lamp-blowers',
    ],
    'japanese-manga': [
      'kokeshi-doll-bus', 'paper-crane-airmail',
    ],
    'knots-interlace': [
      'parcel-string-puzzle',
    ],
    'maps-terrain': [
      'snail-mail-atlas', 'giant-footprint-lakes',
    ],
    'mazes-truchet-paths': [
      'ski-lift-labyrinth',
    ],
    'nature-animal': [
      'lobster-moving-day',
    ],
    'noise-flow-marble': [
      'paint-river-rafters', 'leaf-storm-sweepers',
    ],
    'optical-illusions': [
      'giant-tiny-chairs',
    ],
    'print-halftone-dither': [
      'halftone-boxing-hares',
    ],
    'science-diagrams': [
      'robot-anatomy-class',
    ],
    'stone-crystal-glass': [
      'stone-troll-garden', 'glass-slipper-fitting',
    ],
    'stripes-lines': [
      'liquorice-rope-walkers',
    ],
    tessellations: [
      'cat-and-fish-tiles',
    ],
    'textiles-weaves': [
      'tassel-curtain-mice', 'loom-harp-players',
    ],
    'three-d-dimensional': [
      'toy-crane-harbour',
    ],
    'triangles-diamonds': [
      'ice-cone-mountaineers',
    ],
    'waves-scallops': [
      'feather-cape-parade',
    ],
    'zigzag-chevron': [
      'crocodile-zip-coats', 'accordion-bus-riders',
    ],
  },
  lowestGranularity: {
    0.75: [
      'cat-and-fish-tiles', 'beach-towel-squeeze', 'laundry-drum-socks', 'freckle-counting-class',
      'pet-shop-morning', 'paint-river-rafters', 'loom-harp-players', 'puffin-ferry-crossing',
      'shadow-shape-walkers', 'batik-wax-workshop', 'leaf-storm-sweepers', 'toy-crane-harbour',
      'plaid-scarf-otters', 'cauliflower-sheep-hills', 'glass-lamp-blowers', 'giant-tiny-chairs',
      'ice-cone-mountaineers', 'bubble-wand-giants', 'box-in-box-delivery', 'kokeshi-doll-bus',
      'halftone-boxing-hares', 'feather-cape-parade',
    ],
    0.8: [
      'wire-bicycle-riders', 'column-drum-pushers', 'bingo-hall-grandmas', 'snail-mail-atlas',
      'stone-troll-garden', 'squiggle-shape-poolside', 'music-note-gardeners', 'keyboard-key-dwellers',
      'giant-footprint-lakes', 'liquorice-rope-walkers', 'mosaic-floor-sweepers', 'paper-streamer-cats',
      'ink-brush-wrestlers', 'ski-lift-labyrinth', 'eel-river-curls', 'umbrella-stand-secrets',
      'lobster-moving-day', 'tassel-curtain-mice', 'tambourine-street-band', 'laundry-line-gossip',
      'paper-crane-airmail', 'robot-anatomy-class', 'crocodile-zip-coats', 'robot-vacuum-rally',
      'potion-shop-spills', 'parcel-string-puzzle', 'glass-slipper-fitting', 'accordion-bus-riders',
    ],
  },
});
