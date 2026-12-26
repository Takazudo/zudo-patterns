import { creative50r11B01 } from '../registry/creative50r11-b01.js';
import { creative50r11B02 } from '../registry/creative50r11-b02.js';
import { creative50r11B03 } from '../registry/creative50r11-b03.js';
import { creative50r11B04 } from '../registry/creative50r11-b04.js';
import { creative50r11B05 } from '../registry/creative50r11-b05.js';
import { creative50r11B06 } from '../registry/creative50r11-b06.js';
import { creative50r11B07 } from '../registry/creative50r11-b07.js';
import { creative50r11B08 } from '../registry/creative50r11-b08.js';
import { creative50r11B09 } from '../registry/creative50r11-b09.js';
import { creative50r11B10 } from '../registry/creative50r11-b10.js';
import { describeStaticBatches } from './_static-batches-acceptance.js';

describeStaticBatches('Creative patterns, set 11', {
  batches: [
    {
      patterns: creative50r11B01,
      slugs: ['salmon-leap-bears', 'sleeping-giant-hills', 'gusty-day-street', 'stepwell-mirror-stairs', 'pigeon-tower-spirals'],
    },
    {
      patterns: creative50r11B02,
      slugs: ['hairpin-road-rally', 'broccoli-forest-hikers', 'sea-serpent-loops', 'cloud-animal-gazers', 'gnome-porridge-barns'],
    },
    {
      patterns: creative50r11B03,
      slugs: ['octopus-chef-kitchens', 'cuckoo-clock-quarrels', 'spectacle-shop-lenses', 'tiny-tailor-workshop', 'giant-vegetable-show'],
    },
    {
      patterns: creative50r11B04,
      slugs: ['bubble-tea-pearls', 'tiled-stove-corners', 'noren-curtain-alley', 'useless-invention-sheets', 'moon-phase-workshop'],
    },
    {
      patterns: creative50r11B05,
      slugs: ['tug-of-war-knots', 'rowing-crew-rhythms', 'kitchen-floor-curling', 'chain-swing-flyers', 'cannonball-circus-arcs'],
    },
    {
      patterns: creative50r11B06,
      slugs: ['yo-yo-string-tricks', 'friendly-joust-lists', 'bath-tub-regatta', 'sandcastle-tide-siege', 'hide-and-seek-park'],
    },
    {
      patterns: creative50r11B07,
      slugs: ['ant-picnic-heist', 'puppy-basket-heap', 'egg-carton-characters', 'whale-and-ship-tiles', 'wire-toy-car-rally'],
    },
    {
      patterns: creative50r11B08,
      slugs: ['mouse-wall-passages', 'geode-creature-nursery', 'robot-gardener-rows', 'stilt-walker-parade', 'goldfish-scoop-pools'],
    },
    {
      patterns: creative50r11B09,
      slugs: ['glass-floor-soles', 'topsy-turvy-faces', 'squares-learn-to-dance', 'halftone-detective-night', 'whisper-chain-mixups'],
    },
    {
      patterns: creative50r11B10,
      slugs: ['paper-snowflake-cutters', 'treasure-coin-faces', 'evening-long-shadows', 'rainbow-repair-crews', 'holiday-photo-album'],
    },
  ],
  families: {
    'african-tribal': [
      'wire-toy-car-rally',
    ],
    'art-movements-retro': [
      'cuckoo-clock-quarrels', 'topsy-turvy-faces',
    ],
    'bricks-tiles-mosaic': [
      'tiled-stove-corners',
    ],
    'cells-voronoi-packing': [
      'puppy-basket-heap',
    ],
    'celtic-nordic': [
      'gnome-porridge-barns',
    ],
    'checks-plaids': [
      'kitchen-floor-curling',
    ],
    'circles-rings': [
      'chain-swing-flyers', 'goldfish-scoop-pools',
    ],
    'circuits-networks': [
      'robot-gardener-rows',
    ],
    'classical-heritage': [
      'treasure-coin-faces',
    ],
    'crosses-stars-icons': [
      'paper-snowflake-cutters',
    ],
    'curves-spirographs': [
      'cannonball-circus-arcs', 'yo-yo-string-tricks',
    ],
    'dots-spots': [
      'bubble-tea-pearls', 'ant-picnic-heist',
    ],
    foundations: [
      'squares-learn-to-dance',
    ],
    'fractals-lsystems': [
      'broccoli-forest-hikers',
    ],
    fukidashi: [
      'whisper-chain-mixups',
    ],
    'glow-liquid-cosmic': [
      'moon-phase-workshop', 'rainbow-repair-crews',
    ],
    'grids-lattices': [
      'egg-carton-characters',
    ],
    'hand-drawn-collage': [
      'hide-and-seek-park', 'holiday-photo-album',
    ],
    'indian-sea': [
      'stepwell-mirror-stairs',
    ],
    'islamic-arabesque': [
      'pigeon-tower-spirals',
    ],
    'japanese-manga': [
      'noren-curtain-alley',
    ],
    'knots-interlace': [
      'octopus-chef-kitchens', 'tug-of-war-knots',
    ],
    'maps-terrain': [
      'sleeping-giant-hills',
    ],
    'mazes-truchet-paths': [
      'mouse-wall-passages',
    ],
    'nature-animal': [
      'salmon-leap-bears', 'giant-vegetable-show',
    ],
    'noise-flow-marble': [
      'gusty-day-street', 'cloud-animal-gazers',
    ],
    'optical-illusions': [
      'glass-floor-soles',
    ],
    'print-halftone-dither': [
      'halftone-detective-night',
    ],
    'science-diagrams': [
      'useless-invention-sheets',
    ],
    'stone-crystal-glass': [
      'spectacle-shop-lenses', 'geode-creature-nursery',
    ],
    'stripes-lines': [
      'rowing-crew-rhythms', 'stilt-walker-parade',
    ],
    tessellations: [
      'whale-and-ship-tiles',
    ],
    'textiles-weaves': [
      'tiny-tailor-workshop',
    ],
    'three-d-dimensional': [
      'sandcastle-tide-siege', 'evening-long-shadows',
    ],
    'triangles-diamonds': [
      'friendly-joust-lists',
    ],
    'waves-scallops': [
      'sea-serpent-loops', 'bath-tub-regatta',
    ],
    'zigzag-chevron': [
      'hairpin-road-rally',
    ],
  },
  lowestGranularity: {
    0.7: [
      'tug-of-war-knots', 'rowing-crew-rhythms', 'kitchen-floor-curling', 'chain-swing-flyers',
      'cannonball-circus-arcs', 'yo-yo-string-tricks', 'friendly-joust-lists', 'bath-tub-regatta',
      'sandcastle-tide-siege', 'hide-and-seek-park', 'ant-picnic-heist', 'puppy-basket-heap',
      'egg-carton-characters', 'whale-and-ship-tiles', 'wire-toy-car-rally', 'mouse-wall-passages',
      'geode-creature-nursery', 'robot-gardener-rows', 'goldfish-scoop-pools', 'paper-snowflake-cutters',
      'treasure-coin-faces', 'rainbow-repair-crews', 'holiday-photo-album',
    ],
    0.75: [
      'salmon-leap-bears', 'sleeping-giant-hills', 'gusty-day-street', 'stepwell-mirror-stairs',
      'pigeon-tower-spirals', 'hairpin-road-rally', 'broccoli-forest-hikers', 'sea-serpent-loops',
      'cloud-animal-gazers', 'gnome-porridge-barns', 'topsy-turvy-faces', 'squares-learn-to-dance',
      'halftone-detective-night', 'evening-long-shadows',
    ],
    0.8: [
      'octopus-chef-kitchens', 'cuckoo-clock-quarrels', 'spectacle-shop-lenses', 'tiny-tailor-workshop',
      'giant-vegetable-show', 'bubble-tea-pearls', 'tiled-stove-corners', 'noren-curtain-alley',
      'useless-invention-sheets', 'moon-phase-workshop', 'glass-floor-soles', 'whisper-chain-mixups',
    ],
    0.85: [
      'stilt-walker-parade',
    ],
  },
});
