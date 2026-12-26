import { creative50r23B01 } from '../registry/creative50r23-b01.js';
import { creative50r23B02 } from '../registry/creative50r23-b02.js';
import { creative50r23B03 } from '../registry/creative50r23-b03.js';
import { creative50r23B04 } from '../registry/creative50r23-b04.js';
import { creative50r23B05 } from '../registry/creative50r23-b05.js';
import { creative50r23B06 } from '../registry/creative50r23-b06.js';
import { creative50r23B07 } from '../registry/creative50r23-b07.js';
import { creative50r23B08 } from '../registry/creative50r23-b08.js';
import { creative50r23B09 } from '../registry/creative50r23-b09.js';
import { creative50r23B10 } from '../registry/creative50r23-b10.js';
import { describeStaticBatches } from './_static-batches-acceptance.js';

describeStaticBatches('Creative patterns, set 23', {
  batches: [
    {
      patterns: creative50r23B01,
      slugs: ['mud-wall-painters', 'sea-monster-tug', 'windy-hair-parade', 'fishing-basket-river', 'deckchair-wind-chase'],
    },
    {
      patterns: creative50r23B02,
      slugs: ['two-way-stair-parade', 'peephole-moon-ladder', 'pirate-atlas-quarrel', 'smoke-ring-cooks', 'moose-commuter-road'],
    },
    {
      patterns: creative50r23B03,
      slugs: ['art-deco-lift-lobby', 'chequered-cafe-floor', 'crowded-lift-people', 'house-plant-hospital', 'phone-box-secrets'],
    },
    {
      patterns: creative50r23B04,
      slugs: ['pigeonhole-hotel', 'museum-guard-naps', 'darning-mushroom-village', 'zebra-tailor-shop', 'block-city-gardeners'],
    },
    {
      patterns: creative50r23B05,
      slugs: ['kiln-tile-tortoises', 'coral-cable-divers', 'soap-foam-otters', 'asterisk-insects', 'spider-web-tailors'],
    },
    {
      patterns: creative50r23B06,
      slugs: ['concert-hall-crickets', 'wombat-burrow-shops', 'marble-run-snails', 'ladybird-paint-shop', 'saw-tooth-carpenters'],
    },
    {
      patterns: creative50r23B07,
      slugs: ['torn-magazine-cooks', 'lithograph-circus-bears', 'hidden-face-orchard', 'collage-moon-voyage', 'chess-player-doubts'],
    },
    {
      patterns: creative50r23B08,
      slugs: ['cat-and-cushion-tiles', 'starfish-hotel-pool', 'paper-model-village', 'spirograph-pen-crew', 'cinema-seat-audience'],
    },
    {
      patterns: creative50r23B09,
      slugs: ['sento-bath-capybaras', 'brass-lamp-polishers', 'star-milk-dairy', 'stained-window-cleaners', 'pomegranate-courtyard'],
    },
    {
      patterns: creative50r23B10,
      slugs: ['boat-lullaby-harbour', 'kathputli-puppet-street', 'tent-peak-foxes', 'stacked-teacup-tower', 'caravan-star-readers'],
    },
  ],
  families: {
    'african-tribal': [
      'mud-wall-painters', 'fishing-basket-river',
    ],
    'art-movements-retro': [
      'art-deco-lift-lobby', 'collage-moon-voyage',
    ],
    'bricks-tiles-mosaic': [
      'kiln-tile-tortoises',
    ],
    'cells-voronoi-packing': [
      'crowded-lift-people', 'soap-foam-otters',
    ],
    'celtic-nordic': [
      'sea-monster-tug',
    ],
    'checks-plaids': [
      'chequered-cafe-floor',
    ],
    'circuits-networks': [
      'coral-cable-divers',
    ],
    'classical-heritage': [
      'museum-guard-naps',
    ],
    'crosses-stars-icons': [
      'asterisk-insects', 'starfish-hotel-pool',
    ],
    'curves-spirographs': [
      'marble-run-snails', 'spirograph-pen-crew',
    ],
    'dots-spots': [
      'ladybird-paint-shop',
    ],
    foundations: [
      'peephole-moon-ladder',
    ],
    fukidashi: [
      'phone-box-secrets', 'chess-player-doubts',
    ],
    'glow-liquid-cosmic': [
      'star-milk-dairy',
    ],
    'grids-lattices': [
      'pigeonhole-hotel', 'cinema-seat-audience',
    ],
    'hand-drawn-collage': [
      'torn-magazine-cooks',
    ],
    'illustrated-everyday': [
      'house-plant-hospital',
    ],
    'indian-sea': [
      'kathputli-puppet-street',
    ],
    'islamic-arabesque': [
      'brass-lamp-polishers', 'pomegranate-courtyard', 'caravan-star-readers',
    ],
    'japanese-manga': [
      'sento-bath-capybaras',
    ],
    'maps-terrain': [
      'pirate-atlas-quarrel',
    ],
    'nature-animal': [
      'moose-commuter-road', 'wombat-burrow-shops',
    ],
    'noise-flow-marble': [
      'windy-hair-parade', 'smoke-ring-cooks',
    ],
    'optical-illusions': [
      'two-way-stair-parade', 'hidden-face-orchard',
    ],
    'print-halftone-dither': [
      'lithograph-circus-bears',
    ],
    'science-diagrams': [
      'concert-hall-crickets',
    ],
    'stone-crystal-glass': [
      'stained-window-cleaners',
    ],
    'stripes-lines': [
      'deckchair-wind-chase', 'zebra-tailor-shop',
    ],
    tessellations: [
      'cat-and-cushion-tiles',
    ],
    'textiles-weaves': [
      'darning-mushroom-village', 'spider-web-tailors',
    ],
    'three-d-dimensional': [
      'block-city-gardeners', 'paper-model-village', 'stacked-teacup-tower',
    ],
    'triangles-diamonds': [
      'tent-peak-foxes',
    ],
    'waves-scallops': [
      'boat-lullaby-harbour',
    ],
    'zigzag-chevron': [
      'saw-tooth-carpenters',
    ],
  },
  lowestGranularity: {
    0.7: [
      'cat-and-cushion-tiles',
    ],
    0.75: [
      'mud-wall-painters', 'sea-monster-tug', 'fishing-basket-river', 'deckchair-wind-chase',
      'smoke-ring-cooks', 'moose-commuter-road', 'art-deco-lift-lobby', 'chequered-cafe-floor',
      'crowded-lift-people', 'house-plant-hospital', 'phone-box-secrets', 'pigeonhole-hotel',
      'museum-guard-naps', 'darning-mushroom-village', 'zebra-tailor-shop', 'block-city-gardeners',
      'kiln-tile-tortoises', 'coral-cable-divers', 'soap-foam-otters', 'asterisk-insects',
      'spider-web-tailors', 'concert-hall-crickets', 'wombat-burrow-shops', 'marble-run-snails',
      'ladybird-paint-shop', 'saw-tooth-carpenters', 'sento-bath-capybaras', 'brass-lamp-polishers',
      'star-milk-dairy', 'stained-window-cleaners', 'pomegranate-courtyard', 'boat-lullaby-harbour',
      'kathputli-puppet-street', 'tent-peak-foxes', 'stacked-teacup-tower', 'caravan-star-readers',
    ],
    0.8: [
      'windy-hair-parade', 'two-way-stair-parade', 'peephole-moon-ladder', 'pirate-atlas-quarrel',
      'torn-magazine-cooks', 'lithograph-circus-bears', 'hidden-face-orchard', 'collage-moon-voyage',
      'chess-player-doubts', 'starfish-hotel-pool', 'paper-model-village', 'spirograph-pen-crew',
      'cinema-seat-audience',
    ],
  },
});
