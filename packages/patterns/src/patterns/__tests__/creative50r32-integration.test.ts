import { creative50r32B01 } from '../registry/creative50r32-b01.js';
import { creative50r32B02 } from '../registry/creative50r32-b02.js';
import { creative50r32B03 } from '../registry/creative50r32-b03.js';
import { creative50r32B04 } from '../registry/creative50r32-b04.js';
import { creative50r32B05 } from '../registry/creative50r32-b05.js';
import { creative50r32B06 } from '../registry/creative50r32-b06.js';
import { creative50r32B07 } from '../registry/creative50r32-b07.js';
import { creative50r32B08 } from '../registry/creative50r32-b08.js';
import { creative50r32B09 } from '../registry/creative50r32-b09.js';
import { creative50r32B10 } from '../registry/creative50r32-b10.js';
import { describeStaticBatches } from './_static-batches-acceptance.js';

describeStaticBatches('Creative patterns, set 32', {
  batches: [
    {
      patterns: creative50r32B01,
      slugs: ['savanna-choir-rehearsal', 'discus-pancake-throwers', 'deep-sea-tailors', 'plaited-garlic-ladies', 'gargoyle-tea-break'],
    },
    {
      patterns: creative50r32B02,
      slugs: ['roller-diner-waitresses', 'marble-bust-barbers', 'tackle-box-fish', 'vineyard-hill-foxes', 'tiger-pyjama-party'],
    },
    {
      patterns: creative50r32B03,
      slugs: ['space-age-hairdos', 'compass-rose-dancers', 'crayon-zoo-breakout', 'rabbit-burrow-hotel', 'rabbit-and-hat-tiles'],
    },
    {
      patterns: creative50r32B04,
      slugs: ['hopscotch-tile-children', 'snail-shell-ballrooms', 'leaf-print-foxes', 'heron-fishing-school', 'elephant-and-peanut-tiles'],
    },
    {
      patterns: creative50r32B05,
      slugs: ['pocket-fluff-creatures', 'polka-dot-painters', 'lunch-box-surprises', 'meerkat-lookout-shifts', 'zip-and-thread-railway'],
    },
    {
      patterns: creative50r32B06,
      slugs: ['viking-hairdresser-boats', 'dalmatian-fire-crew', 'pickle-jar-rooftop', 'soup-pot-currents', 'ice-block-walruses'],
    },
    {
      patterns: creative50r32B07,
      slugs: ['checked-blanket-forts', 'stripe-and-dot-quarrel', 'sari-shop-mountains', 'corridor-or-carpet', 'pine-forest-tailors'],
    },
    {
      patterns: creative50r32B08,
      slugs: ['bathroom-tile-ducklings', 'candelabra-candle-families', 'orange-garden-musicians', 'woodblock-wave-cats', 'coat-hanger-bats'],
    },
    {
      patterns: creative50r32B09,
      slugs: ['drum-major-beetles', 'detective-clue-balloons', 'konbini-night-spirits', 'stamp-pad-elephants', 'fan-dance-lobsters'],
    },
    {
      patterns: creative50r32B10,
      slugs: ['lift-shaft-mice', 'ghost-introduction-party', 'shoelace-mouse-race', 'weather-instrument-band', 'hemline-zigzag-mice'],
    },
  ],
  families: {
    'african-tribal': [
      'savanna-choir-rehearsal',
    ],
    'art-movements-retro': [
      'roller-diner-waitresses', 'space-age-hairdos',
    ],
    'bricks-tiles-mosaic': [
      'hopscotch-tile-children',
    ],
    'cells-voronoi-packing': [
      'pocket-fluff-creatures',
    ],
    'celtic-nordic': [
      'viking-hairdresser-boats',
    ],
    'checks-plaids': [
      'checked-blanket-forts', 'bathroom-tile-ducklings',
    ],
    'circles-rings': [
      'drum-major-beetles',
    ],
    'circuits-networks': [
      'lift-shaft-mice',
    ],
    'classical-heritage': [
      'discus-pancake-throwers', 'marble-bust-barbers',
    ],
    'crosses-stars-icons': [
      'compass-rose-dancers',
    ],
    'curves-spirographs': [
      'snail-shell-ballrooms',
    ],
    'dots-spots': [
      'polka-dot-painters', 'dalmatian-fire-crew',
    ],
    foundations: [
      'stripe-and-dot-quarrel',
    ],
    'fractals-lsystems': [
      'candelabra-candle-families',
    ],
    fukidashi: [
      'detective-clue-balloons', 'ghost-introduction-party',
    ],
    'glow-liquid-cosmic': [
      'deep-sea-tailors',
    ],
    'grids-lattices': [
      'tackle-box-fish',
    ],
    'hand-drawn-collage': [
      'crayon-zoo-breakout', 'leaf-print-foxes',
    ],
    'illustrated-everyday': [
      'lunch-box-surprises',
    ],
    'indian-sea': [
      'pickle-jar-rooftop', 'sari-shop-mountains',
    ],
    'islamic-arabesque': [
      'orange-garden-musicians',
    ],
    'japanese-manga': [
      'konbini-night-spirits',
    ],
    'knots-interlace': [
      'plaited-garlic-ladies', 'shoelace-mouse-race',
    ],
    'maps-terrain': [
      'vineyard-hill-foxes',
    ],
    'mazes-truchet-paths': [
      'rabbit-burrow-hotel',
    ],
    'nature-animal': [
      'heron-fishing-school', 'meerkat-lookout-shifts',
    ],
    'noise-flow-marble': [
      'soup-pot-currents',
    ],
    'optical-illusions': [
      'corridor-or-carpet',
    ],
    'print-halftone-dither': [
      'woodblock-wave-cats', 'stamp-pad-elephants',
    ],
    'science-diagrams': [
      'weather-instrument-band',
    ],
    'stone-crystal-glass': [
      'gargoyle-tea-break',
    ],
    'stripes-lines': [
      'tiger-pyjama-party',
    ],
    tessellations: [
      'rabbit-and-hat-tiles', 'elephant-and-peanut-tiles',
    ],
    'textiles-weaves': [
      'zip-and-thread-railway',
    ],
    'three-d-dimensional': [
      'ice-block-walruses',
    ],
    'triangles-diamonds': [
      'pine-forest-tailors', 'coat-hanger-bats',
    ],
    'waves-scallops': [
      'fan-dance-lobsters',
    ],
    'zigzag-chevron': [
      'hemline-zigzag-mice',
    ],
  },
  lowestGranularity: {
    0.7: [
      'rabbit-and-hat-tiles', 'elephant-and-peanut-tiles',
    ],
    0.8: [
      'savanna-choir-rehearsal', 'discus-pancake-throwers', 'deep-sea-tailors', 'plaited-garlic-ladies',
      'gargoyle-tea-break', 'roller-diner-waitresses', 'marble-bust-barbers', 'tackle-box-fish',
      'vineyard-hill-foxes', 'tiger-pyjama-party', 'space-age-hairdos', 'compass-rose-dancers',
      'crayon-zoo-breakout', 'rabbit-burrow-hotel', 'hopscotch-tile-children', 'snail-shell-ballrooms',
      'leaf-print-foxes', 'heron-fishing-school', 'pocket-fluff-creatures', 'polka-dot-painters',
      'lunch-box-surprises', 'meerkat-lookout-shifts', 'zip-and-thread-railway', 'viking-hairdresser-boats',
      'dalmatian-fire-crew', 'pickle-jar-rooftop', 'soup-pot-currents', 'ice-block-walruses',
      'checked-blanket-forts', 'stripe-and-dot-quarrel', 'sari-shop-mountains', 'corridor-or-carpet',
      'pine-forest-tailors', 'bathroom-tile-ducklings', 'candelabra-candle-families',
      'orange-garden-musicians', 'woodblock-wave-cats', 'coat-hanger-bats', 'drum-major-beetles',
      'detective-clue-balloons', 'konbini-night-spirits', 'stamp-pad-elephants', 'fan-dance-lobsters',
      'lift-shaft-mice', 'ghost-introduction-party', 'shoelace-mouse-race', 'weather-instrument-band',
      'hemline-zigzag-mice',
    ],
  },
});
