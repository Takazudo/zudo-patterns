import { creative50r8B01 } from '../registry/creative50r8-b01.js';
import { creative50r8B02 } from '../registry/creative50r8-b02.js';
import { creative50r8B03 } from '../registry/creative50r8-b03.js';
import { creative50r8B04 } from '../registry/creative50r8-b04.js';
import { creative50r8B05 } from '../registry/creative50r8-b05.js';
import { creative50r8B06 } from '../registry/creative50r8-b06.js';
import { creative50r8B07 } from '../registry/creative50r8-b07.js';
import { creative50r8B08 } from '../registry/creative50r8-b08.js';
import { creative50r8B09 } from '../registry/creative50r8-b09.js';
import { creative50r8B10 } from '../registry/creative50r8-b10.js';
import { describeStaticBatches } from './_static-batches-acceptance.js';

describeStaticBatches('Creative Patterns 50, round 8 integration (#7013)', {
  batches: [
    {
      patterns: creative50r8B01,
      slugs: ['tornado-farm-spirals', 'ice-fishing-aurora', 'braided-river-delta', 'tulip-field-windmills', 'sandflat-tide-ripples'],
    },
    {
      patterns: creative50r8B02,
      slugs: ['hoodoo-rock-towers', 'glacier-crevasse-ropes', 'giant-lily-pad-pond', 'glowing-bay-kayaks', 'solar-farm-sheep'],
    },
    {
      patterns: creative50r8B03,
      slugs: ['pipe-organ-fronts', 'accordion-bellows-band', 'bell-tower-ringers', 'ship-in-bottle-shelf', 'jacquard-punch-cards'],
    },
    {
      patterns: creative50r8B04,
      slugs: ['pottery-wheel-studio', 'radio-mast-waves', 'spark-coil-laboratory', 'film-strip-stories', 'type-case-ornaments'],
    },
    {
      patterns: creative50r8B05,
      slugs: ['sea-otter-rafts', 'goose-chevron-journey', 'beaver-dam-lodge', 'cow-patch-atlas', 'interlocking-cat-tiles'],
    },
    {
      patterns: creative50r8B06,
      slugs: ['sardine-tin-beds', 'seahorse-seagrass-curls', 'cricket-orchestra-meadow', 'snake-knot-garden', 'tanuki-moon-party'],
    },
    {
      patterns: creative50r8B07,
      slugs: ['sushi-belt-loops', 'steamer-basket-towers', 'chilli-garland-walls', 'soda-fountain-fizz', 'scored-bread-loaves'],
    },
    {
      patterns: creative50r8B08,
      slugs: ['sari-drying-river', 'paper-boat-gutters', 'flower-market-buckets', 'circus-tent-tops', 'soapbox-race-checkers'],
    },
    {
      patterns: creative50r8B09,
      slugs: ['castle-wall-secrets', 'stave-church-roofs', 'engraved-coffee-trays', 'adobe-granary-village', 'museum-statues-at-night'],
    },
    {
      patterns: creative50r8B10,
      slugs: ['woodcut-forest-beasts', 'moire-parasol-crowd', 'waterslide-tower-tangle', 'steam-shape-teapots', 'haunted-house-whispers'],
    },
  ],
  families: {
    'african-tribal': [
      'adobe-granary-village',
    ],
    'art-movements-retro': [
      'film-strip-stories',
    ],
    'bricks-tiles-mosaic': [
      'castle-wall-secrets',
    ],
    'cells-voronoi-packing': [
      'sardine-tin-beds',
    ],
    'celtic-nordic': [
      'stave-church-roofs',
    ],
    'checks-plaids': [
      'soapbox-race-checkers',
    ],
    'circles-rings': [
      'giant-lily-pad-pond', 'pottery-wheel-studio',
    ],
    'circuits-networks': [
      'radio-mast-waves', 'spark-coil-laboratory',
    ],
    'classical-heritage': [
      'bell-tower-ringers', 'museum-statues-at-night',
    ],
    'crosses-stars-icons': [
      'scored-bread-loaves',
    ],
    'curves-spirographs': [
      'tornado-farm-spirals', 'seahorse-seagrass-curls',
    ],
    'dots-spots': [
      'soda-fountain-fizz', 'flower-market-buckets',
    ],
    'fractals-lsystems': [
      'glacier-crevasse-ropes',
    ],
    fukidashi: [
      'haunted-house-whispers',
    ],
    'glow-liquid-cosmic': [
      'ice-fishing-aurora', 'glowing-bay-kayaks',
    ],
    'grids-lattices': [
      'solar-farm-sheep', 'type-case-ornaments',
    ],
    'indian-sea': [
      'sari-drying-river',
    ],
    'islamic-arabesque': [
      'engraved-coffee-trays',
    ],
    'japanese-manga': [
      'tanuki-moon-party',
    ],
    'knots-interlace': [
      'snake-knot-garden',
    ],
    'maps-terrain': [
      'braided-river-delta', 'cow-patch-atlas',
    ],
    'mazes-truchet-paths': [
      'sushi-belt-loops',
    ],
    'nature-animal': [
      'cricket-orchestra-meadow',
    ],
    'noise-flow-marble': [
      'steam-shape-teapots',
    ],
    'optical-illusions': [
      'moire-parasol-crowd',
    ],
    'print-halftone-dither': [
      'woodcut-forest-beasts',
    ],
    'science-diagrams': [
      'beaver-dam-lodge',
    ],
    'stone-crystal-glass': [
      'hoodoo-rock-towers', 'ship-in-bottle-shelf',
    ],
    'stripes-lines': [
      'tulip-field-windmills', 'pipe-organ-fronts',
    ],
    tessellations: [
      'interlocking-cat-tiles',
    ],
    'textiles-weaves': [
      'jacquard-punch-cards', 'steamer-basket-towers',
    ],
    'three-d-dimensional': [
      'waterslide-tower-tangle',
    ],
    'triangles-diamonds': [
      'paper-boat-gutters', 'circus-tent-tops',
    ],
    'waves-scallops': [
      'sandflat-tide-ripples', 'sea-otter-rafts', 'chilli-garland-walls',
    ],
    'zigzag-chevron': [
      'accordion-bellows-band', 'goose-chevron-journey',
    ],
  },
  lowestGranularity: {
    0.7: [
      'tornado-farm-spirals', 'ice-fishing-aurora', 'braided-river-delta', 'tulip-field-windmills',
      'sandflat-tide-ripples', 'hoodoo-rock-towers', 'glacier-crevasse-ropes', 'giant-lily-pad-pond',
      'glowing-bay-kayaks', 'solar-farm-sheep', 'castle-wall-secrets', 'engraved-coffee-trays',
    ],
    0.75: [
      'sea-otter-rafts', 'goose-chevron-journey', 'cow-patch-atlas', 'interlocking-cat-tiles',
      'sardine-tin-beds', 'seahorse-seagrass-curls', 'snake-knot-garden', 'sushi-belt-loops',
      'steamer-basket-towers', 'chilli-garland-walls', 'soda-fountain-fizz', 'scored-bread-loaves',
      'sari-drying-river', 'paper-boat-gutters', 'flower-market-buckets', 'circus-tent-tops',
      'soapbox-race-checkers', 'moire-parasol-crowd', 'waterslide-tower-tangle',
    ],
    0.8: [
      'pipe-organ-fronts', 'accordion-bellows-band', 'bell-tower-ringers', 'ship-in-bottle-shelf',
      'jacquard-punch-cards', 'pottery-wheel-studio', 'radio-mast-waves', 'spark-coil-laboratory',
      'film-strip-stories', 'type-case-ornaments', 'tanuki-moon-party', 'adobe-granary-village',
      'woodcut-forest-beasts',
    ],
    0.9: [
      'stave-church-roofs',
    ],
    1: [
      'beaver-dam-lodge', 'cricket-orchestra-meadow', 'museum-statues-at-night', 'steam-shape-teapots',
      'haunted-house-whispers',
    ],
  },
});
