import { creative50r9B01 } from '../registry/creative50r9-b01.js';
import { creative50r9B02 } from '../registry/creative50r9-b02.js';
import { creative50r9B03 } from '../registry/creative50r9-b03.js';
import { creative50r9B04 } from '../registry/creative50r9-b04.js';
import { creative50r9B05 } from '../registry/creative50r9-b05.js';
import { creative50r9B06 } from '../registry/creative50r9-b06.js';
import { creative50r9B07 } from '../registry/creative50r9-b07.js';
import { creative50r9B08 } from '../registry/creative50r9-b08.js';
import { creative50r9B09 } from '../registry/creative50r9-b09.js';
import { creative50r9B10 } from '../registry/creative50r9-b10.js';
import { describeStaticBatches } from './_static-batches-acceptance.js';

describeStaticBatches('Creative patterns, set 9', {
  batches: [
    {
      patterns: creative50r9B01,
      slugs: ['stone-circle-gatherings', 'savanna-waterhole-dusk', 'monsoon-umbrella-street', 'fjord-village-ferries', 'ice-rink-loops'],
    },
    {
      patterns: creative50r9B02,
      slugs: ['snow-folk-gathering', 'cloud-factory-chimneys', 'star-fishing-boats', 'astronaut-radio-balloons', 'yurt-lattice-camp'],
    },
    {
      patterns: creative50r9B03,
      slugs: ['violin-maker-bench', 'perfume-bottle-counter', 'tattoo-flash-wall', 'whale-skeleton-hall', 'tile-setter-courtyards'],
    },
    {
      patterns: creative50r9B04,
      slugs: ['teddy-hospital-wards', 'net-mender-harbour', 'crosshatched-city-canyons', 'weather-vane-rooftops', 'light-bulb-gardens'],
    },
    {
      patterns: creative50r9B05,
      slugs: ['raccoon-bin-raid', 'lemur-tail-queues', 'weaver-bird-villages', 'caterpillar-leaf-cafe', 'hummingbird-trumpet-vines'],
    },
    {
      patterns: creative50r9B06,
      slugs: ['puffer-fish-pop', 'squirrel-winter-larder', 'topiary-animal-park', 'fox-and-goose-tiles', 'elephant-bath-splash'],
    },
    {
      patterns: creative50r9B07,
      slugs: ['slide-and-ladder-boards', 'popcorn-burst-pans', 'pinata-fringe-party', 'mirror-ball-dance-floor', 'bumper-car-bash'],
    },
    {
      patterns: creative50r9B08,
      slugs: ['pillow-fort-builders', 'polite-giant-monsters', 'talking-drum-circle', 'bubble-gum-blowers', 'flying-carpet-traffic'],
    },
    {
      patterns: creative50r9B09,
      slugs: ['geometric-stage-puppets', 'bent-wire-figures', 'pencil-rubbing-finds', 'gossiping-door-knockers', 'sliding-puzzle-pictures'],
    },
    {
      patterns: creative50r9B10,
      slugs: ['mirror-maze-visitors', 'card-house-builders', 'circle-becomes-everything', 'dot-to-dot-adventures', 'unravelling-tapestry-mice'],
    },
  ],
  families: {
    'african-tribal': [
      'savanna-waterhole-dusk', 'talking-drum-circle',
    ],
    'art-movements-retro': [
      'tattoo-flash-wall', 'bumper-car-bash', 'geometric-stage-puppets',
    ],
    'bricks-tiles-mosaic': [
      'tile-setter-courtyards',
    ],
    'cells-voronoi-packing': [
      'squirrel-winter-larder',
    ],
    'celtic-nordic': [
      'stone-circle-gatherings',
    ],
    'checks-plaids': [
      'teddy-hospital-wards', 'pillow-fort-builders',
    ],
    'circles-rings': [
      'snow-folk-gathering', 'bubble-gum-blowers',
    ],
    'circuits-networks': [
      'light-bulb-gardens',
    ],
    'classical-heritage': [
      'topiary-animal-park', 'gossiping-door-knockers',
    ],
    'crosses-stars-icons': [
      'weather-vane-rooftops',
    ],
    'curves-spirographs': [
      'ice-rink-loops', 'violin-maker-bench', 'bent-wire-figures',
    ],
    'dots-spots': [
      'caterpillar-leaf-cafe', 'popcorn-burst-pans',
    ],
    foundations: [
      'circle-becomes-everything',
    ],
    'fractals-lsystems': [
      'hummingbird-trumpet-vines',
    ],
    fukidashi: [
      'astronaut-radio-balloons',
    ],
    'glow-liquid-cosmic': [
      'star-fishing-boats', 'mirror-ball-dance-floor',
    ],
    'grids-lattices': [
      'sliding-puzzle-pictures',
    ],
    'hand-drawn-collage': [
      'pencil-rubbing-finds', 'dot-to-dot-adventures',
    ],
    'indian-sea': [
      'monsoon-umbrella-street',
    ],
    'islamic-arabesque': [
      'flying-carpet-traffic',
    ],
    'japanese-manga': [
      'polite-giant-monsters',
    ],
    'knots-interlace': [
      'net-mender-harbour',
    ],
    'maps-terrain': [
      'fjord-village-ferries',
    ],
    'mazes-truchet-paths': [
      'slide-and-ladder-boards',
    ],
    'nature-animal': [
      'raccoon-bin-raid',
    ],
    'noise-flow-marble': [
      'cloud-factory-chimneys',
    ],
    'optical-illusions': [
      'mirror-maze-visitors',
    ],
    'print-halftone-dither': [
      'crosshatched-city-canyons',
    ],
    'science-diagrams': [
      'whale-skeleton-hall',
    ],
    'stone-crystal-glass': [
      'perfume-bottle-counter',
    ],
    'stripes-lines': [
      'lemur-tail-queues',
    ],
    tessellations: [
      'fox-and-goose-tiles',
    ],
    'textiles-weaves': [
      'weaver-bird-villages', 'unravelling-tapestry-mice',
    ],
    'three-d-dimensional': [
      'puffer-fish-pop',
    ],
    'triangles-diamonds': [
      'yurt-lattice-camp', 'card-house-builders',
    ],
    'waves-scallops': [
      'elephant-bath-splash',
    ],
    'zigzag-chevron': [
      'pinata-fringe-party',
    ],
  },
  lowestGranularity: {
    0.7: [
      'stone-circle-gatherings', 'savanna-waterhole-dusk', 'monsoon-umbrella-street', 'fjord-village-ferries',
      'snow-folk-gathering', 'cloud-factory-chimneys', 'star-fishing-boats', 'astronaut-radio-balloons',
      'yurt-lattice-camp', 'lemur-tail-queues', 'weaver-bird-villages', 'caterpillar-leaf-cafe',
      'hummingbird-trumpet-vines', 'puffer-fish-pop', 'fox-and-goose-tiles', 'elephant-bath-splash',
      'circle-becomes-everything',
    ],
    0.75: [
      'ice-rink-loops', 'slide-and-ladder-boards', 'popcorn-burst-pans', 'pinata-fringe-party',
      'mirror-ball-dance-floor', 'bumper-car-bash', 'pillow-fort-builders', 'polite-giant-monsters',
      'talking-drum-circle', 'bubble-gum-blowers', 'flying-carpet-traffic',
    ],
    0.8: [
      'violin-maker-bench', 'perfume-bottle-counter', 'tattoo-flash-wall', 'whale-skeleton-hall',
      'tile-setter-courtyards', 'teddy-hospital-wards', 'net-mender-harbour', 'crosshatched-city-canyons',
      'weather-vane-rooftops', 'light-bulb-gardens', 'raccoon-bin-raid', 'squirrel-winter-larder',
      'topiary-animal-park', 'geometric-stage-puppets', 'bent-wire-figures', 'pencil-rubbing-finds',
      'gossiping-door-knockers', 'sliding-puzzle-pictures', 'mirror-maze-visitors', 'card-house-builders',
      'dot-to-dot-adventures', 'unravelling-tapestry-mice',
    ],
  },
});
