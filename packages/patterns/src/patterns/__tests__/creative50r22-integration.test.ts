import { creative50r22B01 } from '../registry/creative50r22-b01.js';
import { creative50r22B02 } from '../registry/creative50r22-b02.js';
import { creative50r22B03 } from '../registry/creative50r22-b03.js';
import { creative50r22B04 } from '../registry/creative50r22-b04.js';
import { creative50r22B05 } from '../registry/creative50r22-b05.js';
import { creative50r22B06 } from '../registry/creative50r22-b06.js';
import { creative50r22B07 } from '../registry/creative50r22-b07.js';
import { creative50r22B08 } from '../registry/creative50r22-b08.js';
import { creative50r22B09 } from '../registry/creative50r22-b09.js';
import { creative50r22B10 } from '../registry/creative50r22-b10.js';
import { describeStaticBatches } from './_static-batches-acceptance.js';

describeStaticBatches('Creative patterns, set 22', {
  batches: [
    {
      patterns: creative50r22B01,
      slugs: ['fan-chant-stands', 'candle-boat-river', 'stacked-crate-cats', 'newspaper-hat-navy', 'laundry-basket-avalanche'],
    },
    {
      patterns: creative50r22B02,
      slugs: ['peacock-rain-dance', 'rosewater-distillers', 'morning-radio-exercises', 'pretzel-gymnasts', 'sunday-park-from-above'],
    },
    {
      patterns: creative50r22B03,
      slugs: ['supermarket-aisle-hunt', 'woodpecker-drum-band', 'sea-foam-horses', 'peacock-eye-watchers', 'woodblock-rain-walk'],
    },
    {
      patterns: creative50r22B04,
      slugs: ['dinosaur-museum-night', 'lighthouse-lens-keepers', 'venetian-blind-peek', 'horse-and-rider-tiles', 'silk-scarf-horses'],
    },
    {
      patterns: creative50r22B05,
      slugs: ['suitcase-tower-travellers', 'mountain-goat-peaks', 'corrugated-tin-town', 'stair-sofa-movers', 'fir-cone-hotels'],
    },
    {
      patterns: creative50r22B06,
      slugs: ['snail-in-snail-parade', 'big-and-small-friends', 'flower-shop-confessions', 'neon-fish-market', 'picture-lotto-cards'],
    },
    {
      patterns: creative50r22B07,
      slugs: ['ballpoint-boredom-doodles', 'flat-pack-furniture-fights', 'coral-island-post-boats', 'camel-saddle-weavers', 'umbrella-spirit-parade'],
    },
    {
      patterns: creative50r22B08,
      slugs: ['sailor-beard-knots', 'hedgehog-night-routes', 'badger-burrow-party', 'penguin-pebble-gifts', 'steam-bath-dragons'],
    },
    {
      patterns: creative50r22B09,
      slugs: ['impossible-shelf-librarians', 'newspaper-photo-heroes', 'gravity-apple-tests', 'hand-and-glove-tiles', 'knitting-needle-fencers'],
    },
    {
      patterns: creative50r22B10,
      slugs: ['clay-pot-faces', 'chip-thief-gulls', 'crocodile-teeth-cleaners', 'treasure-cross-diggers', 'steamroller-lullaby-streets'],
    },
  ],
  families: {
    'crosses-stars-icons': [
      'treasure-cross-diggers',
    ],
    foundations: [
      'big-and-small-friends',
    ],
    'fractals-lsystems': [
      'fir-cone-hotels', 'snail-in-snail-parade',
    ],
    fukidashi: [
      'fan-chant-stands', 'flower-shop-confessions',
    ],
    'glow-liquid-cosmic': [
      'candle-boat-river', 'neon-fish-market',
    ],
    'grids-lattices': [
      'stacked-crate-cats', 'picture-lotto-cards',
    ],
    'hand-drawn-collage': [
      'newspaper-hat-navy', 'ballpoint-boredom-doodles',
    ],
    'illustrated-everyday': [
      'laundry-basket-avalanche', 'flat-pack-furniture-fights', 'steamroller-lullaby-streets',
    ],
    'indian-sea': [
      'peacock-rain-dance', 'coral-island-post-boats',
    ],
    'islamic-arabesque': [
      'rosewater-distillers', 'camel-saddle-weavers',
    ],
    'japanese-manga': [
      'morning-radio-exercises', 'umbrella-spirit-parade',
    ],
    'knots-interlace': [
      'pretzel-gymnasts', 'sailor-beard-knots',
    ],
    'maps-terrain': [
      'sunday-park-from-above', 'hedgehog-night-routes',
    ],
    'mazes-truchet-paths': [
      'supermarket-aisle-hunt', 'badger-burrow-party',
    ],
    'nature-animal': [
      'woodpecker-drum-band', 'penguin-pebble-gifts',
    ],
    'noise-flow-marble': [
      'sea-foam-horses', 'steam-bath-dragons',
    ],
    'optical-illusions': [
      'peacock-eye-watchers', 'impossible-shelf-librarians',
    ],
    'print-halftone-dither': [
      'woodblock-rain-walk', 'newspaper-photo-heroes',
    ],
    'science-diagrams': [
      'dinosaur-museum-night', 'gravity-apple-tests',
    ],
    'stone-crystal-glass': [
      'lighthouse-lens-keepers',
    ],
    'stripes-lines': [
      'venetian-blind-peek',
    ],
    tessellations: [
      'horse-and-rider-tiles', 'hand-and-glove-tiles',
    ],
    'textiles-weaves': [
      'silk-scarf-horses', 'knitting-needle-fencers',
    ],
    'three-d-dimensional': [
      'suitcase-tower-travellers', 'clay-pot-faces',
    ],
    'triangles-diamonds': [
      'mountain-goat-peaks',
    ],
    'waves-scallops': [
      'corrugated-tin-town', 'chip-thief-gulls',
    ],
    'zigzag-chevron': [
      'stair-sofa-movers', 'crocodile-teeth-cleaners',
    ],
  },
  lowestGranularity: {
    0.7: [
      'suitcase-tower-travellers', 'mountain-goat-peaks', 'corrugated-tin-town', 'stair-sofa-movers',
      'fir-cone-hotels', 'snail-in-snail-parade', 'big-and-small-friends', 'flower-shop-confessions',
      'neon-fish-market', 'picture-lotto-cards',
    ],
    0.75: [
      'supermarket-aisle-hunt', 'woodpecker-drum-band', 'sea-foam-horses', 'peacock-eye-watchers',
      'woodblock-rain-walk', 'dinosaur-museum-night', 'lighthouse-lens-keepers', 'venetian-blind-peek',
      'horse-and-rider-tiles', 'silk-scarf-horses', 'impossible-shelf-librarians', 'newspaper-photo-heroes',
      'gravity-apple-tests', 'hand-and-glove-tiles', 'knitting-needle-fencers', 'clay-pot-faces',
      'chip-thief-gulls', 'crocodile-teeth-cleaners', 'treasure-cross-diggers', 'steamroller-lullaby-streets',
    ],
    0.8: [
      'fan-chant-stands', 'candle-boat-river', 'stacked-crate-cats', 'newspaper-hat-navy',
      'laundry-basket-avalanche', 'peacock-rain-dance', 'rosewater-distillers', 'morning-radio-exercises',
      'pretzel-gymnasts', 'sunday-park-from-above', 'ballpoint-boredom-doodles', 'flat-pack-furniture-fights',
      'coral-island-post-boats', 'camel-saddle-weavers', 'umbrella-spirit-parade', 'sailor-beard-knots',
      'hedgehog-night-routes', 'badger-burrow-party', 'penguin-pebble-gifts', 'steam-bath-dragons',
    ],
  },
});
