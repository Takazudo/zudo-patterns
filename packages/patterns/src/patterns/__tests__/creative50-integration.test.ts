import { creative50B01 } from '../registry/creative50-b01.js';
import { creative50B02 } from '../registry/creative50-b02.js';
import { creative50B03 } from '../registry/creative50-b03.js';
import { creative50B04 } from '../registry/creative50-b04.js';
import { creative50B05 } from '../registry/creative50-b05.js';
import { creative50B06 } from '../registry/creative50-b06.js';
import { creative50B07 } from '../registry/creative50-b07.js';
import { creative50B08 } from '../registry/creative50-b08.js';
import { creative50B09 } from '../registry/creative50-b09.js';
import { creative50B10 } from '../registry/creative50-b10.js';
import { describeStaticBatches } from './_static-batches-acceptance.js';

describeStaticBatches('Creative Patterns 50 integration (#6885)', {
  batches: [
    {
      patterns: creative50B01,
      slugs: ['palette-knife-impasto', 'paint-drip-curtain', 'scratch-art-reveal', 'wax-resist-wash', 'spray-stencil-layers'],
    },
    {
      patterns: creative50B02,
      slugs: ['paper-quilling-coils', 'papel-picado-banners', 'suminagashi-ink-rings', 'kirigami-slit-lattice', 'miura-fold-sheet'],
    },
    {
      patterns: creative50B03,
      slugs: ['octopus-tentacle-weave', 'dachshund-tangle', 'flamingo-neck-curves', 'birds-on-wires', 'chameleon-camouflage'],
    },
    {
      patterns: creative50B04,
      slugs: ['jewel-beetle-parade', 'ant-farm-tunnels', 'constellation-creatures', 'snow-track-crossings', 'yokai-night-parade'],
    },
    {
      patterns: creative50B05,
      slugs: ['pivot-irrigation-fields', 'salt-evaporation-ponds', 'coral-atoll-islands', 'city-lights-aerial', 'treasure-map-isles'],
    },
    {
      patterns: creative50B06,
      slugs: ['sports-court-lines', 'pool-lane-swimmers', 'beach-day-overhead', 'parking-lot-overhead', 'cutaway-house-rooms'],
    },
    {
      patterns: creative50B07,
      slugs: ['bookshelf-spines', 'laundry-line-breeze', 'domino-chain-topple', 'marble-run-ramps', 'tangram-figures'],
    },
    {
      patterns: creative50B08,
      slugs: ['roller-coaster-loops', 'balance-mobile-shapes', 'xray-luggage-scan', 'retro-desktop-windows', 'flowing-music-staves'],
    },
    {
      patterns: creative50B09,
      slugs: ['granny-square-blanket', 'flip-sequin-swipe', 'lace-doily-overlap', 'temari-thread-balls', 'mizuhiki-cord-knots'],
    },
    {
      patterns: creative50B10,
      slugs: ['supergraphic-stripe-bends', 'flower-power-daisies', 'nouveau-whiplash-lilies', 'psychedelic-poster-swirls', 'geometric-face-tiles'],
    },
  ],
  families: {
    'art-movements-retro': [
      'retro-desktop-windows', 'supergraphic-stripe-bends', 'flower-power-daisies', 'nouveau-whiplash-lilies',
      'psychedelic-poster-swirls', 'geometric-face-tiles',
    ],
    'glow-liquid-cosmic': [
      'constellation-creatures',
    ],
    'hand-drawn-collage': [
      'palette-knife-impasto', 'paint-drip-curtain', 'scratch-art-reveal', 'wax-resist-wash',
      'spray-stencil-layers', 'paper-quilling-coils', 'papel-picado-banners',
    ],
    'illustrated-everyday': [
      'sports-court-lines', 'pool-lane-swimmers', 'beach-day-overhead', 'parking-lot-overhead',
      'cutaway-house-rooms', 'bookshelf-spines', 'laundry-line-breeze', 'domino-chain-topple',
      'marble-run-ramps', 'tangram-figures', 'roller-coaster-loops', 'balance-mobile-shapes',
      'xray-luggage-scan', 'flowing-music-staves',
    ],
    'japanese-manga': [
      'suminagashi-ink-rings', 'yokai-night-parade', 'temari-thread-balls', 'mizuhiki-cord-knots',
    ],
    'maps-terrain': [
      'pivot-irrigation-fields', 'salt-evaporation-ponds', 'coral-atoll-islands', 'city-lights-aerial',
      'treasure-map-isles',
    ],
    'nature-animal': [
      'octopus-tentacle-weave', 'dachshund-tangle', 'flamingo-neck-curves', 'birds-on-wires',
      'chameleon-camouflage', 'jewel-beetle-parade', 'ant-farm-tunnels', 'snow-track-crossings',
    ],
    'textiles-weaves': [
      'granny-square-blanket', 'flip-sequin-swipe', 'lace-doily-overlap',
    ],
    'three-d-dimensional': [
      'kirigami-slit-lattice', 'miura-fold-sheet',
    ],
  },
  lowestGranularity: {
    0.6: [
      'kirigami-slit-lattice', 'miura-fold-sheet',
    ],
    0.7: [
      'palette-knife-impasto', 'paint-drip-curtain', 'scratch-art-reveal', 'wax-resist-wash',
      'spray-stencil-layers', 'paper-quilling-coils', 'papel-picado-banners', 'suminagashi-ink-rings',
      'octopus-tentacle-weave', 'dachshund-tangle', 'flamingo-neck-curves', 'birds-on-wires',
      'chameleon-camouflage', 'jewel-beetle-parade', 'ant-farm-tunnels', 'constellation-creatures',
      'snow-track-crossings', 'yokai-night-parade', 'pivot-irrigation-fields', 'salt-evaporation-ponds',
      'coral-atoll-islands', 'city-lights-aerial', 'treasure-map-isles', 'sports-court-lines',
      'pool-lane-swimmers', 'beach-day-overhead', 'parking-lot-overhead', 'bookshelf-spines',
      'laundry-line-breeze', 'domino-chain-topple', 'marble-run-ramps', 'tangram-figures',
      'roller-coaster-loops', 'retro-desktop-windows', 'flowing-music-staves', 'granny-square-blanket',
      'lace-doily-overlap', 'geometric-face-tiles',
    ],
    0.75: [
      'temari-thread-balls', 'mizuhiki-cord-knots', 'flower-power-daisies', 'psychedelic-poster-swirls',
    ],
    0.8: [
      'cutaway-house-rooms', 'balance-mobile-shapes', 'xray-luggage-scan', 'supergraphic-stripe-bends',
      'nouveau-whiplash-lilies',
    ],
    0.9: [
      'flip-sequin-swipe',
    ],
  },
});
