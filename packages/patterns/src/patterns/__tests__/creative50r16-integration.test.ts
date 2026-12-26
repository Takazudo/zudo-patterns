import { creative50r16B01 } from '../registry/creative50r16-b01.js';
import { creative50r16B02 } from '../registry/creative50r16-b02.js';
import { creative50r16B03 } from '../registry/creative50r16-b03.js';
import { creative50r16B04 } from '../registry/creative50r16-b04.js';
import { creative50r16B05 } from '../registry/creative50r16-b05.js';
import { creative50r16B06 } from '../registry/creative50r16-b06.js';
import { creative50r16B07 } from '../registry/creative50r16-b07.js';
import { creative50r16B08 } from '../registry/creative50r16-b08.js';
import { creative50r16B09 } from '../registry/creative50r16-b09.js';
import { creative50r16B10 } from '../registry/creative50r16-b10.js';
import { describeStaticBatches } from './_static-batches-acceptance.js';

describeStaticBatches('Creative patterns, set 16', {
  batches: [
    {
      patterns: creative50r16B01,
      slugs: ['koala-eucalyptus-naps', 'stick-insect-disguise', 'armadillo-ball-rollers', 'leopard-spot-tailors', 'fern-curl-nursery'],
    },
    {
      patterns: creative50r16B02,
      slugs: ['ink-in-water-dancers', 'manta-ray-gliders', 'snow-drift-foxes', 'fir-tree-nursery', 'bird-and-leaf-tiles'],
    },
    {
      patterns: creative50r16B03,
      slugs: ['archery-target-day', 'bowling-alley-lanes', 'harp-string-rain', 'record-groove-ants', 'pedalboard-cable-band'],
    },
    {
      patterns: creative50r16B04,
      slugs: ['ship-rigging-climbers', 'shoelace-knot-academy', 'checkerboard-frog-leaps', 'shark-fin-pool-party', 'retro-diner-counters'],
    },
    {
      patterns: creative50r16B05,
      slugs: ['oasis-well-gardens', 'songbird-cage-arches', 'lute-rosette-workshop', 'sundial-garden-hours', 'fresco-garden-birds'],
    },
    {
      patterns: creative50r16B06,
      slugs: ['reindeer-lichen-herds', 'turf-roof-goats', 'thumb-piano-porch', 'hornbill-fruit-feast', 'tiger-grass-stripes'],
    },
    {
      patterns: creative50r16B07,
      slugs: ['linocut-kitchen-garden', 'etched-beetle-cabinet', 'charcoal-dance-studies', 'tissue-paper-fish', 'travel-poster-peaks'],
    },
    {
      patterns: creative50r16B08,
      slugs: ['positive-negative-birds', 'horizon-line-commuters', 'triangle-gasket-theatre', 'river-branch-harbours', 'magnifying-glass-insects'],
    },
    {
      patterns: creative50r16B09,
      slugs: ['sleeping-bag-campers', 'dotted-pyjama-sleepover', 'sleep-talk-dormitory', 'night-light-bedrooms', 'hotel-corridor-suitcases'],
    },
    {
      patterns: creative50r16B10,
      slugs: ['carpet-roll-bazaar', 'turned-wood-skittles', 'haystack-roll-fields', 'sea-glass-finds', 'folded-map-hikers'],
    },
  ],
  families: {
    'african-tribal': [
      'thumb-piano-porch', 'hornbill-fruit-feast',
    ],
    'art-movements-retro': [
      'retro-diner-counters', 'travel-poster-peaks',
    ],
    'cells-voronoi-packing': [
      'sleeping-bag-campers',
    ],
    'celtic-nordic': [
      'reindeer-lichen-herds', 'turf-roof-goats',
    ],
    'checks-plaids': [
      'checkerboard-frog-leaps',
    ],
    'circles-rings': [
      'armadillo-ball-rollers', 'archery-target-day', 'record-groove-ants',
    ],
    'circuits-networks': [
      'pedalboard-cable-band',
    ],
    'classical-heritage': [
      'sundial-garden-hours', 'fresco-garden-birds',
    ],
    'curves-spirographs': [
      'fern-curl-nursery',
    ],
    'dots-spots': [
      'leopard-spot-tailors', 'dotted-pyjama-sleepover',
    ],
    foundations: [
      'positive-negative-birds', 'horizon-line-commuters',
    ],
    'fractals-lsystems': [
      'triangle-gasket-theatre', 'river-branch-harbours',
    ],
    fukidashi: [
      'sleep-talk-dormitory',
    ],
    'glow-liquid-cosmic': [
      'night-light-bedrooms',
    ],
    'hand-drawn-collage': [
      'charcoal-dance-studies', 'tissue-paper-fish',
    ],
    'indian-sea': [
      'tiger-grass-stripes',
    ],
    'islamic-arabesque': [
      'songbird-cage-arches', 'lute-rosette-workshop',
    ],
    'knots-interlace': [
      'ship-rigging-climbers', 'shoelace-knot-academy',
    ],
    'maps-terrain': [
      'oasis-well-gardens',
    ],
    'mazes-truchet-paths': [
      'hotel-corridor-suitcases',
    ],
    'nature-animal': [
      'koala-eucalyptus-naps', 'stick-insect-disguise',
    ],
    'noise-flow-marble': [
      'ink-in-water-dancers',
    ],
    'optical-illusions': [
      'magnifying-glass-insects',
    ],
    'print-halftone-dither': [
      'linocut-kitchen-garden', 'etched-beetle-cabinet',
    ],
    'stone-crystal-glass': [
      'sea-glass-finds',
    ],
    'stripes-lines': [
      'bowling-alley-lanes', 'harp-string-rain',
    ],
    tessellations: [
      'bird-and-leaf-tiles',
    ],
    'textiles-weaves': [
      'carpet-roll-bazaar',
    ],
    'three-d-dimensional': [
      'turned-wood-skittles', 'haystack-roll-fields',
    ],
    'triangles-diamonds': [
      'fir-tree-nursery', 'shark-fin-pool-party',
    ],
    'waves-scallops': [
      'manta-ray-gliders', 'snow-drift-foxes',
    ],
    'zigzag-chevron': [
      'folded-map-hikers',
    ],
  },
  lowestGranularity: {
    0.7: [
      'archery-target-day', 'bowling-alley-lanes', 'harp-string-rain', 'record-groove-ants',
      'pedalboard-cable-band', 'ship-rigging-climbers', 'shoelace-knot-academy', 'checkerboard-frog-leaps',
      'shark-fin-pool-party', 'retro-diner-counters', 'oasis-well-gardens', 'songbird-cage-arches',
      'lute-rosette-workshop', 'sundial-garden-hours', 'fresco-garden-birds', 'reindeer-lichen-herds',
      'turf-roof-goats', 'thumb-piano-porch', 'hornbill-fruit-feast', 'tiger-grass-stripes',
    ],
    0.75: [
      'koala-eucalyptus-naps', 'stick-insect-disguise', 'armadillo-ball-rollers', 'leopard-spot-tailors',
      'fern-curl-nursery', 'ink-in-water-dancers', 'manta-ray-gliders', 'snow-drift-foxes', 'fir-tree-nursery',
      'bird-and-leaf-tiles', 'linocut-kitchen-garden', 'etched-beetle-cabinet', 'charcoal-dance-studies',
      'tissue-paper-fish', 'travel-poster-peaks', 'positive-negative-birds', 'horizon-line-commuters',
      'triangle-gasket-theatre', 'river-branch-harbours', 'magnifying-glass-insects',
    ],
    0.8: [
      'sleeping-bag-campers', 'dotted-pyjama-sleepover', 'sleep-talk-dormitory', 'night-light-bedrooms',
      'hotel-corridor-suitcases', 'carpet-roll-bazaar', 'turned-wood-skittles', 'haystack-roll-fields',
      'sea-glass-finds', 'folded-map-hikers',
    ],
  },
});
