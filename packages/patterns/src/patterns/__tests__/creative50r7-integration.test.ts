import { creative50r7B01 } from '../registry/creative50r7-b01.js';
import { creative50r7B02 } from '../registry/creative50r7-b02.js';
import { creative50r7B03 } from '../registry/creative50r7-b03.js';
import { creative50r7B04 } from '../registry/creative50r7-b04.js';
import { creative50r7B05 } from '../registry/creative50r7-b05.js';
import { creative50r7B06 } from '../registry/creative50r7-b06.js';
import { creative50r7B07 } from '../registry/creative50r7-b07.js';
import { creative50r7B08 } from '../registry/creative50r7-b08.js';
import { creative50r7B09 } from '../registry/creative50r7-b09.js';
import { creative50r7B10 } from '../registry/creative50r7-b10.js';
import { describeStaticBatches } from './_static-batches-acceptance.js';

describeStaticBatches('Creative Patterns 50, round 7 integration (#6992)', {
  batches: [
    {
      patterns: creative50r7B01,
      slugs: ['library-ladder-halls', 'lamp-shop-glow', 'laundromat-drum-rows', 'aquarium-tunnel-visitors', 'capsule-hotel-pods'],
    },
    {
      patterns: creative50r7B02,
      slugs: ['rice-terrace-mirrors', 'bamboo-grove-paths', 'mangrove-root-tangle', 'mineral-spring-pools', 'seabird-cliff-colonies'],
    },
    {
      patterns: creative50r7B03,
      slugs: ['fortune-teller-folds', 'kaleidoscope-bead-chambers', 'music-box-discs', 'folding-screen-cranes', 'key-and-lock-cabinet'],
    },
    {
      patterns: creative50r7B04,
      slugs: ['fruit-in-ice-cubes', 'melted-candle-clusters', 'paint-box-pans', 'amber-insect-drops', 'gargoyle-copper-roofs'],
    },
    {
      patterns: creative50r7B05,
      slugs: ['pangolin-scale-balls', 'moth-lamp-orbits', 'giraffe-neck-weave', 'crocodile-river-logs', 'frog-pond-lifecycle'],
    },
    {
      patterns: creative50r7B06,
      slugs: ['bonsai-tree-shelves', 'dandelion-seed-travellers', 'overgrown-column-ruins', 'pitcher-plant-jungle', 'seed-pod-catalogue'],
    },
    {
      patterns: creative50r7B07,
      slugs: ['synchro-swimmer-rosettes', 'dance-step-footprints', 'braided-hair-patterns', 'crowd-hats-overhead', 'window-cleaner-tower'],
    },
    {
      patterns: creative50r7B08,
      slugs: ['balloon-creature-talk', 'telephone-line-gossip', 'signal-flag-ships', 'samurai-armour-lacing', 'tuk-tuk-traffic-jam'],
    },
    {
      patterns: creative50r7B09,
      slugs: ['hidden-figure-stripes', 'hidden-animal-dot-plates', 'crochet-coral-reef', 'one-path-garden', 'cobblestone-fan-plaza'],
    },
    {
      patterns: creative50r7B10,
      slugs: ['riso-overprint-fruit', 'mosque-lamp-garlands', 'embroidered-saga-cloth', 'stacked-chair-towers', 'pneumatic-tube-post'],
    },
  ],
  families: {
    'african-tribal': [
      'braided-hair-patterns',
    ],
    'art-movements-retro': [
      'dance-step-footprints',
    ],
    'bricks-tiles-mosaic': [
      'gargoyle-copper-roofs', 'cobblestone-fan-plaza',
    ],
    'cells-voronoi-packing': [
      'capsule-hotel-pods', 'amber-insect-drops', 'seed-pod-catalogue',
    ],
    'celtic-nordic': [
      'embroidered-saga-cloth',
    ],
    'checks-plaids': [
      'paint-box-pans', 'signal-flag-ships',
    ],
    'circles-rings': [
      'laundromat-drum-rows', 'synchro-swimmer-rosettes',
    ],
    'circuits-networks': [
      'pneumatic-tube-post',
    ],
    'classical-heritage': [
      'overgrown-column-ruins',
    ],
    'crosses-stars-icons': [
      'key-and-lock-cabinet', 'dandelion-seed-travellers',
    ],
    'curves-spirographs': [
      'moth-lamp-orbits',
    ],
    'dots-spots': [
      'music-box-discs', 'crowd-hats-overhead', 'hidden-animal-dot-plates',
    ],
    'fractals-lsystems': [
      'bonsai-tree-shelves', 'crochet-coral-reef',
    ],
    fukidashi: [
      'balloon-creature-talk', 'telephone-line-gossip',
    ],
    'glow-liquid-cosmic': [
      'lamp-shop-glow', 'melted-candle-clusters',
    ],
    'grids-lattices': [
      'library-ladder-halls', 'window-cleaner-tower',
    ],
    'indian-sea': [
      'tuk-tuk-traffic-jam',
    ],
    'islamic-arabesque': [
      'mosque-lamp-garlands',
    ],
    'japanese-manga': [
      'folding-screen-cranes', 'samurai-armour-lacing',
    ],
    'knots-interlace': [
      'mangrove-root-tangle',
    ],
    'maps-terrain': [
      'rice-terrace-mirrors',
    ],
    'mazes-truchet-paths': [
      'one-path-garden',
    ],
    'nature-animal': [
      'seabird-cliff-colonies', 'pitcher-plant-jungle',
    ],
    'noise-flow-marble': [
      'mineral-spring-pools',
    ],
    'optical-illusions': [
      'hidden-figure-stripes',
    ],
    'print-halftone-dither': [
      'riso-overprint-fruit',
    ],
    'science-diagrams': [
      'frog-pond-lifecycle',
    ],
    'stone-crystal-glass': [
      'fruit-in-ice-cubes',
    ],
    'stripes-lines': [
      'bamboo-grove-paths',
    ],
    tessellations: [
      'kaleidoscope-bead-chambers',
    ],
    'textiles-weaves': [
      'giraffe-neck-weave',
    ],
    'three-d-dimensional': [
      'stacked-chair-towers',
    ],
    'triangles-diamonds': [
      'fortune-teller-folds',
    ],
    'waves-scallops': [
      'aquarium-tunnel-visitors', 'pangolin-scale-balls',
    ],
    'zigzag-chevron': [
      'crocodile-river-logs',
    ],
  },
  lowestGranularity: {
    0.7: [
      'library-ladder-halls', 'lamp-shop-glow', 'laundromat-drum-rows', 'aquarium-tunnel-visitors',
      'capsule-hotel-pods', 'rice-terrace-mirrors', 'bamboo-grove-paths', 'mangrove-root-tangle',
      'mineral-spring-pools', 'seabird-cliff-colonies', 'fortune-teller-folds', 'kaleidoscope-bead-chambers',
      'music-box-discs', 'folding-screen-cranes', 'key-and-lock-cabinet', 'fruit-in-ice-cubes',
      'melted-candle-clusters', 'paint-box-pans', 'amber-insect-drops', 'gargoyle-copper-roofs',
      'pangolin-scale-balls', 'moth-lamp-orbits', 'giraffe-neck-weave', 'crocodile-river-logs',
      'cobblestone-fan-plaza', 'riso-overprint-fruit', 'embroidered-saga-cloth', 'stacked-chair-towers',
      'pneumatic-tube-post',
    ],
    0.75: [
      'bonsai-tree-shelves', 'dandelion-seed-travellers', 'pitcher-plant-jungle', 'seed-pod-catalogue',
      'synchro-swimmer-rosettes', 'braided-hair-patterns', 'crowd-hats-overhead', 'balloon-creature-talk',
      'crochet-coral-reef', 'one-path-garden', 'mosque-lamp-garlands',
    ],
    0.8: [
      'frog-pond-lifecycle', 'overgrown-column-ruins', 'dance-step-footprints', 'window-cleaner-tower',
      'telephone-line-gossip', 'signal-flag-ships', 'samurai-armour-lacing', 'tuk-tuk-traffic-jam',
      'hidden-figure-stripes', 'hidden-animal-dot-plates',
    ],
  },
});
