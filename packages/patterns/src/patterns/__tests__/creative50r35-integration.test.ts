import { creative50r35B01 } from '../registry/creative50r35-b01.js';
import { creative50r35B02 } from '../registry/creative50r35-b02.js';
import { creative50r35B03 } from '../registry/creative50r35-b03.js';
import { creative50r35B04 } from '../registry/creative50r35-b04.js';
import { creative50r35B05 } from '../registry/creative50r35-b05.js';
import { creative50r35B06 } from '../registry/creative50r35-b06.js';
import { creative50r35B07 } from '../registry/creative50r35-b07.js';
import { creative50r35B08 } from '../registry/creative50r35-b08.js';
import { creative50r35B09 } from '../registry/creative50r35-b09.js';
import { creative50r35B10 } from '../registry/creative50r35-b10.js';
import { describeStaticBatches } from './_static-batches-acceptance.js';

describeStaticBatches('Creative patterns, set 35', {
  batches: [
    {
      patterns: creative50r35B01,
      slugs: ['drum-maker-forest', 'water-pipe-orchestra', 'electric-jelly-toast', 'picnic-island-chart', 'icicle-dentist-dragon'],
    },
    {
      patterns: creative50r35B02,
      slugs: ['gazelle-hurdle-race', 'trojan-rocking-horse', 'postcard-rack-travellers', 'ant-hill-relief', 'trombone-slide-swimmers'],
    },
    {
      patterns: creative50r35B03,
      slugs: ['aerobics-video-class', 'plaster-robot-hospital', 'stitched-paper-birds', 'drain-pipe-frogs', 'duck-and-umbrella-tiles'],
    },
    {
      patterns: creative50r35B04,
      slugs: ['brick-train-builders', 'elephant-trunk-writing', 'umbrella-taxi-rank', 'seal-ball-academy', 'penguin-and-fish-tiles'],
    },
    {
      patterns: creative50r35B05,
      slugs: ['fruit-crate-commuters', 'giraffe-spot-exchange', 'painted-elephant-studio', 'custard-lake-swimmers', 'sock-puppet-weavers'],
    },
    {
      patterns: creative50r35B06,
      slugs: ['seed-packet-dreamers', 'measles-circus-day', 'block-print-tigers', 'lava-cheese-fondue', 'diamond-kite-postmen'],
    },
    {
      patterns: creative50r35B07,
      slugs: ['moose-knitwear-shop', 'shape-sorter-prisoners', 'lantern-maker-moths', 'window-in-window-spies', 'mermaid-hair-dryers'],
    },
    {
      patterns: creative50r35B08,
      slugs: ['checked-floor-billiards', 'staircase-of-staircases', 'summer-cicada-orchestra', 'offset-ink-flamingos', 'harbour-wave-dogs'],
    },
    {
      patterns: creative50r35B09,
      slugs: ['target-hoop-dolphins', 'yawning-lion-balloons', 'bullet-train-lunchboxes', 'cloud-cross-section', 'shark-tooth-bunting'],
    },
    {
      patterns: creative50r35B10,
      slugs: ['drum-machine-mice', 'translator-parrot-summit', 'licorice-knot-sailors', 'plant-growth-elevator', 'corrugated-dinosaur-builders'],
    },
  ],
  families: {
    'african-tribal': [
      'drum-maker-forest', 'gazelle-hurdle-race',
    ],
    'art-movements-retro': [
      'aerobics-video-class',
    ],
    'bricks-tiles-mosaic': [
      'brick-train-builders',
    ],
    'cells-voronoi-packing': [
      'fruit-crate-commuters', 'seed-packet-dreamers',
    ],
    'celtic-nordic': [
      'moose-knitwear-shop',
    ],
    'checks-plaids': [
      'checked-floor-billiards',
    ],
    'circles-rings': [
      'target-hoop-dolphins',
    ],
    'circuits-networks': [
      'water-pipe-orchestra', 'drum-machine-mice',
    ],
    'classical-heritage': [
      'trojan-rocking-horse',
    ],
    'crosses-stars-icons': [
      'plaster-robot-hospital',
    ],
    'curves-spirographs': [
      'elephant-trunk-writing',
    ],
    'dots-spots': [
      'giraffe-spot-exchange', 'measles-circus-day',
    ],
    foundations: [
      'shape-sorter-prisoners',
    ],
    'fractals-lsystems': [
      'staircase-of-staircases',
    ],
    fukidashi: [
      'yawning-lion-balloons', 'translator-parrot-summit',
    ],
    'glow-liquid-cosmic': [
      'electric-jelly-toast',
    ],
    'grids-lattices': [
      'postcard-rack-travellers',
    ],
    'hand-drawn-collage': [
      'stitched-paper-birds',
    ],
    'illustrated-everyday': [
      'umbrella-taxi-rank',
    ],
    'indian-sea': [
      'painted-elephant-studio', 'block-print-tigers',
    ],
    'islamic-arabesque': [
      'lantern-maker-moths',
    ],
    'japanese-manga': [
      'summer-cicada-orchestra', 'bullet-train-lunchboxes',
    ],
    'knots-interlace': [
      'licorice-knot-sailors',
    ],
    'maps-terrain': [
      'picnic-island-chart', 'ant-hill-relief',
    ],
    'mazes-truchet-paths': [
      'drain-pipe-frogs',
    ],
    'nature-animal': [
      'seal-ball-academy',
    ],
    'noise-flow-marble': [
      'custard-lake-swimmers', 'lava-cheese-fondue',
    ],
    'optical-illusions': [
      'window-in-window-spies',
    ],
    'print-halftone-dither': [
      'offset-ink-flamingos',
    ],
    'science-diagrams': [
      'cloud-cross-section', 'plant-growth-elevator',
    ],
    'stone-crystal-glass': [
      'icicle-dentist-dragon',
    ],
    'stripes-lines': [
      'trombone-slide-swimmers',
    ],
    tessellations: [
      'duck-and-umbrella-tiles', 'penguin-and-fish-tiles',
    ],
    'textiles-weaves': [
      'sock-puppet-weavers',
    ],
    'three-d-dimensional': [
      'corrugated-dinosaur-builders',
    ],
    'triangles-diamonds': [
      'diamond-kite-postmen',
    ],
    'waves-scallops': [
      'mermaid-hair-dryers', 'harbour-wave-dogs',
    ],
    'zigzag-chevron': [
      'shark-tooth-bunting',
    ],
  },
  lowestGranularity: {
    0.75: [
      'duck-and-umbrella-tiles', 'seal-ball-academy', 'penguin-and-fish-tiles',
    ],
    0.8: [
      'drum-maker-forest', 'water-pipe-orchestra', 'electric-jelly-toast', 'picnic-island-chart',
      'icicle-dentist-dragon', 'gazelle-hurdle-race', 'trojan-rocking-horse', 'postcard-rack-travellers',
      'ant-hill-relief', 'trombone-slide-swimmers', 'aerobics-video-class', 'plaster-robot-hospital',
      'stitched-paper-birds', 'drain-pipe-frogs', 'brick-train-builders', 'elephant-trunk-writing',
      'umbrella-taxi-rank', 'fruit-crate-commuters', 'giraffe-spot-exchange', 'painted-elephant-studio',
      'custard-lake-swimmers', 'sock-puppet-weavers', 'seed-packet-dreamers', 'measles-circus-day',
      'block-print-tigers', 'lava-cheese-fondue', 'diamond-kite-postmen', 'moose-knitwear-shop',
      'shape-sorter-prisoners', 'lantern-maker-moths', 'window-in-window-spies', 'mermaid-hair-dryers',
      'checked-floor-billiards', 'staircase-of-staircases', 'summer-cicada-orchestra', 'offset-ink-flamingos',
      'harbour-wave-dogs', 'target-hoop-dolphins', 'yawning-lion-balloons', 'bullet-train-lunchboxes',
      'cloud-cross-section', 'shark-tooth-bunting', 'drum-machine-mice', 'translator-parrot-summit',
      'licorice-knot-sailors', 'plant-growth-elevator', 'corrugated-dinosaur-builders',
    ],
  },
});
