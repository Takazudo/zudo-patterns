import { creative50r25B01 } from '../registry/creative50r25-b01.js';
import { creative50r25B02 } from '../registry/creative50r25-b02.js';
import { creative50r25B03 } from '../registry/creative50r25-b03.js';
import { creative50r25B04 } from '../registry/creative50r25-b04.js';
import { creative50r25B05 } from '../registry/creative50r25-b05.js';
import { creative50r25B06 } from '../registry/creative50r25-b06.js';
import { creative50r25B07 } from '../registry/creative50r25-b07.js';
import { creative50r25B08 } from '../registry/creative50r25-b08.js';
import { creative50r25B09 } from '../registry/creative50r25-b09.js';
import { creative50r25B10 } from '../registry/creative50r25-b10.js';
import { describeStaticBatches } from './_static-batches-acceptance.js';

describeStaticBatches('Creative patterns, set 25', {
  batches: [
    {
      patterns: creative50r25B01,
      slugs: ['baobab-story-night', 'seventies-wallpaper-hideout', 'castle-block-children', 'turtle-shell-gardens', 'spiral-hill-hares'],
    },
    {
      patterns: creative50r25B02,
      slugs: ['flannel-shirt-campers', 'onion-ring-lifebuoys', 'irrigation-ditch-ducks', 'amphora-ship-cargo', 'paper-star-folders'],
    },
    {
      patterns: creative50r25B03,
      slugs: ['spaghetti-fork-swirls', 'berry-picker-dots', 'line-dog-walkers', 'river-delta-otters', 'pigeon-post-messages'],
    },
    {
      patterns: creative50r25B04,
      slugs: ['lava-lamp-lounge', 'seed-tray-nursery', 'charcoal-cat-alley', 'dentist-waiting-room', 'mango-orchard-parrots'],
    },
    {
      patterns: creative50r25B05,
      slugs: ['calligrapher-birds', 'onigiri-train-lunch', 'rope-bridge-goats', 'zoo-plan-escape', 'pipe-slide-park'],
    },
    {
      patterns: creative50r25B06,
      slugs: ['hummingbird-tea-party', 'oil-puddle-ducks', 'wobbly-tile-waiters', 'seaside-photo-boards', 'pulley-elephant-lift'],
    },
    {
      patterns: creative50r25B07,
      slugs: ['chandelier-monkey-polish', 'striped-sock-snakes', 'elephant-and-mouse-tiles', 'yarn-dye-courtyard', 'drawer-stair-cats'],
    },
    {
      patterns: creative50r25B08,
      slugs: ['kite-maker-loft', 'wave-rider-otters', 'lightning-bolt-tailors', 'tree-crown-choir', 'teapot-family-tree'],
    },
    {
      patterns: creative50r25B09,
      slugs: ['beaded-crown-makers', 'rune-stone-picnic', 'knight-check-stables', 'nesting-doll-quarrel', 'switch-panel-monkeys'],
    },
    {
      patterns: creative50r25B10,
      slugs: ['ice-dancer-traces', 'button-eyed-dolls', 'lung-tree-breezes', 'chocolate-moon-mice', 'calendar-weather-house'],
    },
  ],
  families: {
    'african-tribal': [
      'baobab-story-night', 'beaded-crown-makers',
    ],
    'art-movements-retro': [
      'seventies-wallpaper-hideout',
    ],
    'bricks-tiles-mosaic': [
      'castle-block-children',
    ],
    'cells-voronoi-packing': [
      'turtle-shell-gardens',
    ],
    'celtic-nordic': [
      'spiral-hill-hares', 'rune-stone-picnic',
    ],
    'checks-plaids': [
      'flannel-shirt-campers', 'knight-check-stables',
    ],
    'circles-rings': [
      'onion-ring-lifebuoys', 'nesting-doll-quarrel',
    ],
    'circuits-networks': [
      'irrigation-ditch-ducks', 'switch-panel-monkeys',
    ],
    'classical-heritage': [
      'amphora-ship-cargo',
    ],
    'crosses-stars-icons': [
      'paper-star-folders',
    ],
    'curves-spirographs': [
      'spaghetti-fork-swirls', 'ice-dancer-traces',
    ],
    'dots-spots': [
      'berry-picker-dots', 'button-eyed-dolls',
    ],
    foundations: [
      'line-dog-walkers',
    ],
    'fractals-lsystems': [
      'river-delta-otters', 'lung-tree-breezes',
    ],
    fukidashi: [
      'pigeon-post-messages',
    ],
    'glow-liquid-cosmic': [
      'lava-lamp-lounge', 'chocolate-moon-mice',
    ],
    'grids-lattices': [
      'seed-tray-nursery', 'calendar-weather-house',
    ],
    'hand-drawn-collage': [
      'charcoal-cat-alley',
    ],
    'illustrated-everyday': [
      'dentist-waiting-room', 'teapot-family-tree',
    ],
    'indian-sea': [
      'mango-orchard-parrots',
    ],
    'islamic-arabesque': [
      'calligrapher-birds',
    ],
    'japanese-manga': [
      'onigiri-train-lunch',
    ],
    'knots-interlace': [
      'rope-bridge-goats',
    ],
    'maps-terrain': [
      'zoo-plan-escape',
    ],
    'mazes-truchet-paths': [
      'pipe-slide-park',
    ],
    'nature-animal': [
      'hummingbird-tea-party', 'tree-crown-choir',
    ],
    'noise-flow-marble': [
      'oil-puddle-ducks',
    ],
    'optical-illusions': [
      'wobbly-tile-waiters',
    ],
    'print-halftone-dither': [
      'seaside-photo-boards',
    ],
    'science-diagrams': [
      'pulley-elephant-lift',
    ],
    'stone-crystal-glass': [
      'chandelier-monkey-polish',
    ],
    'stripes-lines': [
      'striped-sock-snakes',
    ],
    tessellations: [
      'elephant-and-mouse-tiles',
    ],
    'textiles-weaves': [
      'yarn-dye-courtyard',
    ],
    'three-d-dimensional': [
      'drawer-stair-cats',
    ],
    'triangles-diamonds': [
      'kite-maker-loft',
    ],
    'waves-scallops': [
      'wave-rider-otters',
    ],
    'zigzag-chevron': [
      'lightning-bolt-tailors',
    ],
  },
  lowestGranularity: {
    0.7: [
      'elephant-and-mouse-tiles',
    ],
    0.75: [
      'spaghetti-fork-swirls', 'berry-picker-dots', 'line-dog-walkers', 'river-delta-otters',
      'pigeon-post-messages', 'lava-lamp-lounge', 'seed-tray-nursery', 'charcoal-cat-alley',
      'dentist-waiting-room', 'mango-orchard-parrots', 'calligrapher-birds', 'onigiri-train-lunch',
      'rope-bridge-goats', 'zoo-plan-escape', 'pipe-slide-park', 'hummingbird-tea-party', 'oil-puddle-ducks',
      'wobbly-tile-waiters', 'seaside-photo-boards', 'pulley-elephant-lift', 'beaded-crown-makers',
      'rune-stone-picnic', 'knight-check-stables', 'nesting-doll-quarrel', 'switch-panel-monkeys',
      'ice-dancer-traces', 'button-eyed-dolls', 'lung-tree-breezes', 'chocolate-moon-mice',
      'calendar-weather-house',
    ],
    0.8: [
      'baobab-story-night', 'seventies-wallpaper-hideout', 'castle-block-children', 'turtle-shell-gardens',
      'spiral-hill-hares', 'flannel-shirt-campers', 'onion-ring-lifebuoys', 'irrigation-ditch-ducks',
      'amphora-ship-cargo', 'paper-star-folders', 'chandelier-monkey-polish', 'striped-sock-snakes',
      'yarn-dye-courtyard', 'drawer-stair-cats', 'kite-maker-loft', 'wave-rider-otters',
      'lightning-bolt-tailors', 'tree-crown-choir', 'teapot-family-tree',
    ],
  },
});
