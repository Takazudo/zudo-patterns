import { creative50r5B01 } from '../registry/creative50r5-b01.js';
import { creative50r5B02 } from '../registry/creative50r5-b02.js';
import { creative50r5B03 } from '../registry/creative50r5-b03.js';
import { creative50r5B04 } from '../registry/creative50r5-b04.js';
import { creative50r5B05 } from '../registry/creative50r5-b05.js';
import { creative50r5B06 } from '../registry/creative50r5-b06.js';
import { creative50r5B07 } from '../registry/creative50r5-b07.js';
import { creative50r5B08 } from '../registry/creative50r5-b08.js';
import { creative50r5B09 } from '../registry/creative50r5-b09.js';
import { creative50r5B10 } from '../registry/creative50r5-b10.js';
import { describeStaticBatches } from './_static-batches-acceptance.js';

describeStaticBatches('Creative Patterns 50, round 5 integration (#6944)', {
  batches: [
    {
      patterns: creative50r5B01,
      slugs: ['carp-streamer-sky', 'wish-paper-bamboo', 'pumpkin-lantern-porch', 'gingerbread-house-street', 'advent-window-houses'],
    },
    {
      patterns: creative50r5B02,
      slugs: ['bauble-mirror-tree', 'painted-egg-baskets', 'rangoli-powder-courtyard', 'maypole-ribbon-dance', 'ice-palace-halls'],
    },
    {
      patterns: creative50r5B03,
      slugs: ['cheese-counter-holes', 'waffle-syrup-pools', 'sandwich-layer-towers', 'spice-market-cones', 'chocolate-box-assortment'],
    },
    {
      patterns: creative50r5B04,
      slugs: ['pizza-table-overhead', 'honey-dipper-drips', 'noodle-bowl-swirls', 'fruit-crate-market', 'cake-piping-rosettes'],
    },
    {
      patterns: creative50r5B05,
      slugs: ['pond-life-microscope', 'butterfly-wing-closeups', 'bird-egg-collection', 'tree-ring-stories', 'feather-study-plates'],
    },
    {
      patterns: creative50r5B06,
      slugs: ['crystal-cave-explorers', 'mountain-trail-map', 'iron-filing-fields', 'snail-garden-spirals', 'beehive-to-meadow-map'],
    },
    {
      patterns: creative50r5B07,
      slugs: ['toy-train-tracks', 'spring-toy-staircase', 'rubber-duck-armada', 'gumball-machine-globes', 'pick-up-sticks-scatter'],
    },
    {
      patterns: creative50r5B08,
      slugs: ['brass-band-horns', 'climbing-wall-holds', 'skatepark-bowl-lines', 'juggling-arc-circus', 'marionette-string-stage'],
    },
    {
      patterns: creative50r5B09,
      slugs: ['sun-through-blinds', 'glass-brick-refraction', 'cellophane-shape-overlaps', 'concrete-stair-shadows', 'lace-curtain-window'],
    },
    {
      patterns: creative50r5B10,
      slugs: ['persian-garden-carpet', 'painted-truck-panels', 'carved-gourd-bands', 'painted-folk-cupboards', 'monster-roar-balloons'],
    },
  ],
  families: {
    'african-tribal': [
      'carved-gourd-bands',
    ],
    'bricks-tiles-mosaic': [
      'chocolate-box-assortment',
    ],
    'cells-voronoi-packing': [
      'pond-life-microscope', 'butterfly-wing-closeups', 'beehive-to-meadow-map', 'climbing-wall-holds',
    ],
    'celtic-nordic': [
      'painted-folk-cupboards',
    ],
    'checks-plaids': [
      'fruit-crate-market',
    ],
    'circles-rings': [
      'bauble-mirror-tree', 'pizza-table-overhead', 'tree-ring-stories',
    ],
    'crosses-stars-icons': [
      'pick-up-sticks-scatter',
    ],
    'curves-spirographs': [
      'noodle-bowl-swirls', 'feather-study-plates', 'spring-toy-staircase', 'brass-band-horns',
    ],
    'dots-spots': [
      'cheese-counter-holes', 'bird-egg-collection', 'gumball-machine-globes',
    ],
    foundations: [
      'cellophane-shape-overlaps',
    ],
    'fractals-lsystems': [
      'snail-garden-spirals',
    ],
    fukidashi: [
      'monster-roar-balloons',
    ],
    'glow-liquid-cosmic': [
      'honey-dipper-drips',
    ],
    'grids-lattices': [
      'advent-window-houses', 'waffle-syrup-pools',
    ],
    'hand-drawn-collage': [
      'gingerbread-house-street', 'marionette-string-stage',
    ],
    'indian-sea': [
      'rangoli-powder-courtyard', 'painted-truck-panels',
    ],
    'islamic-arabesque': [
      'persian-garden-carpet',
    ],
    'japanese-manga': [
      'carp-streamer-sky', 'wish-paper-bamboo',
    ],
    'knots-interlace': [
      'maypole-ribbon-dance',
    ],
    'maps-terrain': [
      'mountain-trail-map',
    ],
    'mazes-truchet-paths': [
      'toy-train-tracks',
    ],
    'nature-animal': [
      'pumpkin-lantern-porch',
    ],
    'noise-flow-marble': [
      'iron-filing-fields',
    ],
    'stone-crystal-glass': [
      'ice-palace-halls', 'crystal-cave-explorers', 'glass-brick-refraction',
    ],
    'stripes-lines': [
      'sandwich-layer-towers', 'juggling-arc-circus', 'sun-through-blinds',
    ],
    'textiles-weaves': [
      'lace-curtain-window',
    ],
    'three-d-dimensional': [
      'concrete-stair-shadows',
    ],
    'triangles-diamonds': [
      'spice-market-cones',
    ],
    'waves-scallops': [
      'cake-piping-rosettes', 'rubber-duck-armada', 'skatepark-bowl-lines',
    ],
    'zigzag-chevron': [
      'painted-egg-baskets',
    ],
  },
  lowestGranularity: {
    0.7: [
      'cheese-counter-holes', 'waffle-syrup-pools', 'spice-market-cones', 'chocolate-box-assortment',
      'pizza-table-overhead', 'honey-dipper-drips', 'noodle-bowl-swirls', 'fruit-crate-market',
      'cake-piping-rosettes', 'pond-life-microscope', 'butterfly-wing-closeups', 'bird-egg-collection',
      'tree-ring-stories', 'feather-study-plates', 'mountain-trail-map', 'iron-filing-fields',
      'snail-garden-spirals', 'beehive-to-meadow-map', 'spring-toy-staircase', 'rubber-duck-armada',
      'gumball-machine-globes', 'pick-up-sticks-scatter', 'brass-band-horns', 'glass-brick-refraction',
      'cellophane-shape-overlaps', 'concrete-stair-shadows', 'carved-gourd-bands', 'monster-roar-balloons',
    ],
    0.75: [
      'wish-paper-bamboo', 'bauble-mirror-tree', 'painted-egg-baskets', 'maypole-ribbon-dance',
      'ice-palace-halls', 'sandwich-layer-towers', 'climbing-wall-holds', 'skatepark-bowl-lines',
    ],
    0.8: [
      'carp-streamer-sky', 'pumpkin-lantern-porch', 'gingerbread-house-street', 'advent-window-houses',
      'rangoli-powder-courtyard', 'crystal-cave-explorers', 'juggling-arc-circus', 'sun-through-blinds',
      'lace-curtain-window', 'persian-garden-carpet', 'painted-truck-panels', 'painted-folk-cupboards',
    ],
    0.85: [
      'toy-train-tracks', 'marionette-string-stage',
    ],
  },
});
