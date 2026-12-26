import { creative50r29B01 } from '../registry/creative50r29-b01.js';
import { creative50r29B02 } from '../registry/creative50r29-b02.js';
import { creative50r29B03 } from '../registry/creative50r29-b03.js';
import { creative50r29B04 } from '../registry/creative50r29-b04.js';
import { creative50r29B05 } from '../registry/creative50r29-b05.js';
import { creative50r29B06 } from '../registry/creative50r29-b06.js';
import { creative50r29B07 } from '../registry/creative50r29-b07.js';
import { creative50r29B08 } from '../registry/creative50r29-b08.js';
import { creative50r29B09 } from '../registry/creative50r29-b09.js';
import { creative50r29B10 } from '../registry/creative50r29-b10.js';
import { describeStaticBatches } from './_static-batches-acceptance.js';

describeStaticBatches('Creative patterns, set 29', {
  batches: [
    {
      patterns: creative50r29B01,
      slugs: ['kora-harp-night', 'toga-laundry-day', 'plankton-disco-bay', 'island-ferry-timetable', 'kaleidoscope-bird-cage'],
    },
    {
      patterns: creative50r29B02,
      slugs: ['futurist-tram-rush', 'star-balloon-parade', 'sleeper-train-bunks', 'picnic-map-argument', 'pirate-shirt-washing'],
    },
    {
      patterns: creative50r29B03,
      slugs: ['brick-kiln-dragons', 'heart-key-locksmiths', 'button-string-birds', 'sewer-crocodile-maze', 'bear-and-honey-tiles'],
    },
    {
      patterns: creative50r29B04,
      slugs: ['tile-stove-salamanders', 'treble-clef-tightrope', 'felt-tip-monster-bus', 'polar-bear-laundry', 'patchwork-tent-circus'],
    },
    {
      patterns: creative50r29B05,
      slugs: ['hedgehog-heap-huddle', 'olive-jar-swimmers', 'checkout-belt-race', 'sloth-express-post', 'pin-cushion-hedgehogs'],
    },
    {
      patterns: creative50r29B06,
      slugs: ['lighthouse-herring-nets', 'circle-family-house', 'bamboo-raft-musicians', 'marble-cake-bakers', 'stair-block-penguins'],
    },
    {
      patterns: creative50r29B07,
      slugs: ['gingham-apron-bakers', 'round-door-visitors', 'arabesque-vine-foxes', 'endless-corridor-waiters', 'metronome-music-class'],
    },
    {
      patterns: creative50r29B08,
      slugs: ['carousel-teacup-spin', 'fern-dragon-tails', 'horseshoe-arch-horses', 'ticket-printer-rush', 'jellyfish-skirt-dancers'],
    },
    {
      patterns: creative50r29B09,
      slugs: ['lollipop-wheel-garden', 'robot-translation-mixups', 'mochi-moon-rabbits', 'bird-beak-toolbox', 'oyster-pearl-beds'],
    },
    {
      patterns: creative50r29B10,
      slugs: ['traffic-light-gossip', 'jellyfish-chandelier-hall', 'seaweed-braid-mermaids', 'microscope-dinner-guests', 'lightning-rod-cats'],
    },
  ],
  families: {
    'african-tribal': [
      'kora-harp-night',
    ],
    'art-movements-retro': [
      'futurist-tram-rush',
    ],
    'bricks-tiles-mosaic': [
      'brick-kiln-dragons', 'tile-stove-salamanders',
    ],
    'cells-voronoi-packing': [
      'hedgehog-heap-huddle',
    ],
    'celtic-nordic': [
      'lighthouse-herring-nets',
    ],
    'checks-plaids': [
      'gingham-apron-bakers',
    ],
    'circles-rings': [
      'carousel-teacup-spin', 'lollipop-wheel-garden',
    ],
    'circuits-networks': [
      'traffic-light-gossip',
    ],
    'classical-heritage': [
      'toga-laundry-day',
    ],
    'crosses-stars-icons': [
      'star-balloon-parade', 'heart-key-locksmiths',
    ],
    'curves-spirographs': [
      'treble-clef-tightrope',
    ],
    'dots-spots': [
      'olive-jar-swimmers',
    ],
    foundations: [
      'circle-family-house', 'round-door-visitors',
    ],
    'fractals-lsystems': [
      'fern-dragon-tails',
    ],
    fukidashi: [
      'robot-translation-mixups',
    ],
    'glow-liquid-cosmic': [
      'plankton-disco-bay', 'jellyfish-chandelier-hall',
    ],
    'grids-lattices': [
      'sleeper-train-bunks',
    ],
    'hand-drawn-collage': [
      'button-string-birds', 'felt-tip-monster-bus',
    ],
    'illustrated-everyday': [
      'checkout-belt-race',
    ],
    'indian-sea': [
      'bamboo-raft-musicians',
    ],
    'islamic-arabesque': [
      'arabesque-vine-foxes', 'horseshoe-arch-horses',
    ],
    'japanese-manga': [
      'mochi-moon-rabbits',
    ],
    'knots-interlace': [
      'seaweed-braid-mermaids',
    ],
    'maps-terrain': [
      'island-ferry-timetable', 'picnic-map-argument',
    ],
    'mazes-truchet-paths': [
      'sewer-crocodile-maze',
    ],
    'nature-animal': [
      'polar-bear-laundry', 'sloth-express-post',
    ],
    'noise-flow-marble': [
      'marble-cake-bakers',
    ],
    'optical-illusions': [
      'endless-corridor-waiters',
    ],
    'print-halftone-dither': [
      'ticket-printer-rush',
    ],
    'science-diagrams': [
      'bird-beak-toolbox', 'microscope-dinner-guests',
    ],
    'stone-crystal-glass': [
      'kaleidoscope-bird-cage',
    ],
    'stripes-lines': [
      'pirate-shirt-washing',
    ],
    tessellations: [
      'bear-and-honey-tiles',
    ],
    'textiles-weaves': [
      'patchwork-tent-circus', 'pin-cushion-hedgehogs',
    ],
    'three-d-dimensional': [
      'stair-block-penguins',
    ],
    'triangles-diamonds': [
      'metronome-music-class',
    ],
    'waves-scallops': [
      'jellyfish-skirt-dancers', 'oyster-pearl-beds',
    ],
    'zigzag-chevron': [
      'lightning-rod-cats',
    ],
  },
  lowestGranularity: {
    0.75: [
      'lollipop-wheel-garden', 'robot-translation-mixups', 'mochi-moon-rabbits', 'bird-beak-toolbox',
      'oyster-pearl-beds', 'traffic-light-gossip', 'jellyfish-chandelier-hall', 'seaweed-braid-mermaids',
      'microscope-dinner-guests', 'lightning-rod-cats',
    ],
    0.8: [
      'kora-harp-night', 'toga-laundry-day', 'plankton-disco-bay', 'island-ferry-timetable',
      'kaleidoscope-bird-cage', 'futurist-tram-rush', 'star-balloon-parade', 'sleeper-train-bunks',
      'picnic-map-argument', 'pirate-shirt-washing', 'brick-kiln-dragons', 'heart-key-locksmiths',
      'button-string-birds', 'sewer-crocodile-maze', 'bear-and-honey-tiles', 'tile-stove-salamanders',
      'treble-clef-tightrope', 'felt-tip-monster-bus', 'polar-bear-laundry', 'patchwork-tent-circus',
      'hedgehog-heap-huddle', 'olive-jar-swimmers', 'checkout-belt-race', 'sloth-express-post',
      'pin-cushion-hedgehogs', 'lighthouse-herring-nets', 'circle-family-house', 'bamboo-raft-musicians',
      'marble-cake-bakers', 'stair-block-penguins', 'gingham-apron-bakers', 'round-door-visitors',
      'arabesque-vine-foxes', 'endless-corridor-waiters', 'metronome-music-class', 'carousel-teacup-spin',
      'fern-dragon-tails', 'horseshoe-arch-horses', 'ticket-printer-rush', 'jellyfish-skirt-dancers',
    ],
  },
});
