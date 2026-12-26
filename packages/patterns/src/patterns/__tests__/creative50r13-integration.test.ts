import { creative50r13B01 } from '../registry/creative50r13-b01.js';
import { creative50r13B02 } from '../registry/creative50r13-b02.js';
import { creative50r13B03 } from '../registry/creative50r13-b03.js';
import { creative50r13B04 } from '../registry/creative50r13-b04.js';
import { creative50r13B05 } from '../registry/creative50r13-b05.js';
import { creative50r13B06 } from '../registry/creative50r13-b06.js';
import { creative50r13B07 } from '../registry/creative50r13-b07.js';
import { creative50r13B08 } from '../registry/creative50r13-b08.js';
import { creative50r13B09 } from '../registry/creative50r13-b09.js';
import { creative50r13B10 } from '../registry/creative50r13-b10.js';
import { describeStaticBatches } from './_static-batches-acceptance.js';

describeStaticBatches('Creative patterns, set 13', {
  batches: [
    {
      patterns: creative50r13B01,
      slugs: ['lazy-river-floaters', 'fly-fishing-loops', 'snow-shovel-mazes', 'mountain-railway-tunnels', 'goat-ledge-zigzags'],
    },
    {
      patterns: creative50r13B02,
      slugs: ['rolling-hill-bus', 'fog-valley-bridges', 'cave-river-explorers', 'signpost-crossroads-lost', 'stable-door-horses'],
    },
    {
      patterns: creative50r13B03,
      slugs: ['kitchen-order-balloons', 'cake-layer-geology', 'toolbox-menagerie', 'wedding-cake-ballrooms', 'log-cabin-bears'],
    },
    {
      patterns: creative50r13B04,
      slugs: ['confetti-sweepers', 'gramophone-flower-garden', 'painted-horse-fair', 'ribbon-shop-rolls', 'lumberjack-shirt-forest'],
    },
    {
      patterns: creative50r13B05,
      slugs: ['planet-ring-racers', 'space-station-gardeners', 'snail-speed-laboratory', 'sponge-cube-hotel', 'fairy-light-tangles'],
    },
    {
      patterns: creative50r13B06,
      slugs: ['glow-worm-cave-boats', 'colour-mixing-pipes', 'steam-bath-domes', 'caryatid-coffee-break', 'star-tile-menagerie'],
    },
    {
      patterns: creative50r13B07,
      slugs: ['ink-blot-creatures', 'cardboard-city-collage', 'aquatint-rain-harbour', 'marbled-paper-fish', 'cubist-cafe-tables'],
    },
    {
      patterns: creative50r13B08,
      slugs: ['block-printer-courtyard', 'strip-loom-weavers', 'kimono-rack-landscapes', 'knotwork-hound-chase', 'frogspawn-nursery'],
    },
    {
      patterns: creative50r13B09,
      slugs: ['skipping-rope-arcs', 'seesaw-balance-pairs', 'lawn-mower-drawings', 'mouse-and-cheese-tiles', 'impossible-box-cats'],
    },
    {
      patterns: creative50r13B10,
      slugs: ['centipede-shoe-shop', 'motorway-interchange-knots', 'silent-library-thoughts', 'knitted-landscape-hills', 'painted-pebble-beach'],
    },
  ],
  families: {
    'african-tribal': [
      'strip-loom-weavers',
    ],
    'art-movements-retro': [
      'gramophone-flower-garden', 'cubist-cafe-tables',
    ],
    'bricks-tiles-mosaic': [
      'log-cabin-bears',
    ],
    'cells-voronoi-packing': [
      'frogspawn-nursery',
    ],
    'celtic-nordic': [
      'painted-horse-fair', 'knotwork-hound-chase',
    ],
    'checks-plaids': [
      'lumberjack-shirt-forest',
    ],
    'circles-rings': [
      'planet-ring-racers',
    ],
    'circuits-networks': [
      'space-station-gardeners', 'fairy-light-tangles',
    ],
    'classical-heritage': [
      'caryatid-coffee-break',
    ],
    'crosses-stars-icons': [
      'signpost-crossroads-lost',
    ],
    'curves-spirographs': [
      'fly-fishing-loops', 'skipping-rope-arcs',
    ],
    'dots-spots': [
      'confetti-sweepers',
    ],
    foundations: [
      'colour-mixing-pipes',
    ],
    'fractals-lsystems': [
      'sponge-cube-hotel',
    ],
    fukidashi: [
      'kitchen-order-balloons', 'silent-library-thoughts',
    ],
    'glow-liquid-cosmic': [
      'glow-worm-cave-boats',
    ],
    'grids-lattices': [
      'stable-door-horses',
    ],
    'hand-drawn-collage': [
      'ink-blot-creatures', 'cardboard-city-collage',
    ],
    'illustrated-everyday': [
      'toolbox-menagerie',
    ],
    'indian-sea': [
      'block-printer-courtyard',
    ],
    'islamic-arabesque': [
      'steam-bath-domes', 'star-tile-menagerie',
    ],
    'japanese-manga': [
      'kimono-rack-landscapes',
    ],
    'knots-interlace': [
      'motorway-interchange-knots',
    ],
    'maps-terrain': [
      'mountain-railway-tunnels', 'cave-river-explorers',
    ],
    'mazes-truchet-paths': [
      'snow-shovel-mazes',
    ],
    'nature-animal': [
      'centipede-shoe-shop',
    ],
    'noise-flow-marble': [
      'fog-valley-bridges', 'marbled-paper-fish',
    ],
    'optical-illusions': [
      'impossible-box-cats',
    ],
    'print-halftone-dither': [
      'aquatint-rain-harbour',
    ],
    'science-diagrams': [
      'cake-layer-geology', 'snail-speed-laboratory',
    ],
    'stone-crystal-glass': [
      'painted-pebble-beach',
    ],
    'stripes-lines': [
      'lawn-mower-drawings',
    ],
    tessellations: [
      'mouse-and-cheese-tiles',
    ],
    'textiles-weaves': [
      'ribbon-shop-rolls', 'knitted-landscape-hills',
    ],
    'three-d-dimensional': [
      'wedding-cake-ballrooms',
    ],
    'triangles-diamonds': [
      'seesaw-balance-pairs',
    ],
    'waves-scallops': [
      'lazy-river-floaters', 'rolling-hill-bus',
    ],
    'zigzag-chevron': [
      'goat-ledge-zigzags',
    ],
  },
  lowestGranularity: {
    0.65: [
      'painted-pebble-beach',
    ],
    0.7: [
      'planet-ring-racers', 'space-station-gardeners', 'snail-speed-laboratory', 'sponge-cube-hotel',
      'fairy-light-tangles', 'glow-worm-cave-boats', 'colour-mixing-pipes', 'steam-bath-domes',
      'caryatid-coffee-break', 'star-tile-menagerie', 'ink-blot-creatures', 'cardboard-city-collage',
      'marbled-paper-fish', 'cubist-cafe-tables', 'block-printer-courtyard', 'strip-loom-weavers',
      'kimono-rack-landscapes', 'knotwork-hound-chase', 'frogspawn-nursery', 'mouse-and-cheese-tiles',
      'impossible-box-cats', 'silent-library-thoughts', 'knitted-landscape-hills',
    ],
    0.75: [
      'lazy-river-floaters', 'fly-fishing-loops', 'snow-shovel-mazes', 'mountain-railway-tunnels',
      'goat-ledge-zigzags', 'rolling-hill-bus', 'fog-valley-bridges', 'cave-river-explorers',
      'signpost-crossroads-lost', 'stable-door-horses', 'skipping-rope-arcs', 'seesaw-balance-pairs',
      'lawn-mower-drawings', 'centipede-shoe-shop', 'motorway-interchange-knots',
    ],
    0.8: [
      'kitchen-order-balloons', 'cake-layer-geology', 'toolbox-menagerie', 'wedding-cake-ballrooms',
      'log-cabin-bears', 'confetti-sweepers', 'gramophone-flower-garden', 'painted-horse-fair',
      'ribbon-shop-rolls', 'lumberjack-shirt-forest', 'aquatint-rain-harbour',
    ],
  },
});
