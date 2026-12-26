import { creative50r18B01 } from '../registry/creative50r18-b01.js';
import { creative50r18B02 } from '../registry/creative50r18-b02.js';
import { creative50r18B03 } from '../registry/creative50r18-b03.js';
import { creative50r18B04 } from '../registry/creative50r18-b04.js';
import { creative50r18B05 } from '../registry/creative50r18-b05.js';
import { creative50r18B06 } from '../registry/creative50r18-b06.js';
import { creative50r18B07 } from '../registry/creative50r18-b07.js';
import { creative50r18B08 } from '../registry/creative50r18-b08.js';
import { creative50r18B09 } from '../registry/creative50r18-b09.js';
import { creative50r18B10 } from '../registry/creative50r18-b10.js';
import { describeStaticBatches } from './_static-batches-acceptance.js';

describeStaticBatches('Creative patterns, set 18', {
  batches: [
    {
      patterns: creative50r18B01,
      slugs: ['windup-toy-insides', 'hamster-wheel-power', 'paper-cup-pyramids', 'rooftop-sport-courts', 'swing-boat-fair'],
    },
    {
      patterns: creative50r18B02,
      slugs: ['sandal-maker-soles', 'necktie-knot-shop', 'candy-stick-makers', 'shell-shop-scallops', 'market-scale-weighings'],
    },
    {
      patterns: creative50r18B03,
      slugs: ['blueberry-bucket-bears', 'lasagne-bed-layers', 'pizza-slice-sails', 'fishbone-cat-dreams', 'rabbit-and-carrot-tiles'],
    },
    {
      patterns: creative50r18B04,
      slugs: ['bubble-bath-crowd', 'bathroom-shelf-skyline', 'towel-fold-animals', 'baby-babble-balloons', 'phone-chat-stacks'],
    },
    {
      patterns: creative50r18B05,
      slugs: ['snow-angel-field', 'cherry-picnic-sheets', 'autumn-leaf-river', 'beach-hut-holidays', 'coconut-palm-climbers'],
    },
    {
      patterns: creative50r18B06,
      slugs: ['picket-fence-dogs', 'paving-weed-gardens', 'beaver-canal-maze', 'elephant-trunk-knots', 'fern-leaf-railways'],
    },
    {
      patterns: creative50r18B07,
      slugs: ['sun-catcher-windows', 'bottle-wall-houses', 'water-glass-bends', 'candle-smoke-spirits', 'paper-door-silhouettes'],
    },
    {
      patterns: creative50r18B08,
      slugs: ['odd-evolution-lines', 'magnet-mishaps-lab', 'misprint-monster-comics', 'folding-square-creatures', 'constructivist-circus-cats'],
    },
    {
      patterns: creative50r18B09,
      slugs: ['pyramid-builder-picnic', 'dungeon-cleaning-day', 'seabed-wreck-chart', 'chess-piece-holidays', 'open-birdcage-doors'],
    },
    {
      patterns: creative50r18B10,
      slugs: ['carpet-loom-dreams', 'tent-panel-stitchers', 'friendship-bracelet-loom', 'watercolour-picnic-blots', 'isometric-market-stalls'],
    },
  ],
  families: {
    'african-tribal': [
      'sandal-maker-soles',
    ],
    'art-movements-retro': [
      'constructivist-circus-cats',
    ],
    'bricks-tiles-mosaic': [
      'paving-weed-gardens',
    ],
    'cells-voronoi-packing': [
      'bubble-bath-crowd',
    ],
    'checks-plaids': [
      'chess-piece-holidays',
    ],
    'circles-rings': [
      'hamster-wheel-power',
    ],
    'circuits-networks': [
      'windup-toy-insides',
    ],
    'crosses-stars-icons': [
      'snow-angel-field',
    ],
    'curves-spirographs': [
      'swing-boat-fair',
    ],
    'dots-spots': [
      'blueberry-bucket-bears',
    ],
    foundations: [
      'folding-square-creatures',
    ],
    'fractals-lsystems': [
      'fern-leaf-railways',
    ],
    fukidashi: [
      'baby-babble-balloons', 'phone-chat-stacks',
    ],
    'glow-liquid-cosmic': [
      'sun-catcher-windows',
    ],
    'grids-lattices': [
      'rooftop-sport-courts', 'open-birdcage-doors',
    ],
    'hand-drawn-collage': [
      'watercolour-picnic-blots',
    ],
    'illustrated-everyday': [
      'market-scale-weighings', 'bathroom-shelf-skyline',
    ],
    'indian-sea': [
      'coconut-palm-climbers',
    ],
    'islamic-arabesque': [
      'carpet-loom-dreams', 'tent-panel-stitchers',
    ],
    'japanese-manga': [
      'cherry-picnic-sheets', 'paper-door-silhouettes',
    ],
    'knots-interlace': [
      'necktie-knot-shop', 'elephant-trunk-knots',
    ],
    'maps-terrain': [
      'seabed-wreck-chart',
    ],
    'mazes-truchet-paths': [
      'beaver-canal-maze', 'dungeon-cleaning-day',
    ],
    'noise-flow-marble': [
      'autumn-leaf-river', 'candle-smoke-spirits',
    ],
    'optical-illusions': [
      'water-glass-bends',
    ],
    'print-halftone-dither': [
      'misprint-monster-comics',
    ],
    'science-diagrams': [
      'odd-evolution-lines', 'magnet-mishaps-lab',
    ],
    'stone-crystal-glass': [
      'bottle-wall-houses',
    ],
    'stripes-lines': [
      'candy-stick-makers', 'beach-hut-holidays',
    ],
    tessellations: [
      'rabbit-and-carrot-tiles',
    ],
    'textiles-weaves': [
      'towel-fold-animals', 'friendship-bracelet-loom',
    ],
    'three-d-dimensional': [
      'paper-cup-pyramids', 'isometric-market-stalls',
    ],
    'triangles-diamonds': [
      'pizza-slice-sails', 'pyramid-builder-picnic',
    ],
    'waves-scallops': [
      'shell-shop-scallops', 'lasagne-bed-layers',
    ],
    'zigzag-chevron': [
      'fishbone-cat-dreams', 'picket-fence-dogs',
    ],
  },
  lowestGranularity: {
    0.7: [
      'rabbit-and-carrot-tiles',
    ],
    0.75: [
      'baby-babble-balloons', 'snow-angel-field', 'cherry-picnic-sheets', 'autumn-leaf-river',
      'beach-hut-holidays', 'coconut-palm-climbers', 'picket-fence-dogs', 'paving-weed-gardens',
      'beaver-canal-maze', 'elephant-trunk-knots', 'fern-leaf-railways', 'sun-catcher-windows',
      'bottle-wall-houses', 'water-glass-bends', 'candle-smoke-spirits', 'paper-door-silhouettes',
      'odd-evolution-lines', 'magnet-mishaps-lab', 'misprint-monster-comics', 'folding-square-creatures',
      'constructivist-circus-cats', 'pyramid-builder-picnic', 'dungeon-cleaning-day', 'seabed-wreck-chart',
      'chess-piece-holidays', 'open-birdcage-doors', 'carpet-loom-dreams', 'tent-panel-stitchers',
      'friendship-bracelet-loom', 'watercolour-picnic-blots', 'isometric-market-stalls',
    ],
    0.8: [
      'windup-toy-insides', 'hamster-wheel-power', 'paper-cup-pyramids', 'rooftop-sport-courts',
      'swing-boat-fair', 'sandal-maker-soles', 'necktie-knot-shop', 'candy-stick-makers',
      'shell-shop-scallops', 'market-scale-weighings', 'blueberry-bucket-bears', 'lasagne-bed-layers',
      'pizza-slice-sails', 'fishbone-cat-dreams', 'bubble-bath-crowd', 'bathroom-shelf-skyline',
      'towel-fold-animals', 'phone-chat-stacks',
    ],
  },
});
