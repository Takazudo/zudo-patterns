import { creative50r4B01 } from '../registry/creative50r4-b01.js';
import { creative50r4B02 } from '../registry/creative50r4-b02.js';
import { creative50r4B03 } from '../registry/creative50r4-b03.js';
import { creative50r4B04 } from '../registry/creative50r4-b04.js';
import { creative50r4B05 } from '../registry/creative50r4-b05.js';
import { creative50r4B06 } from '../registry/creative50r4-b06.js';
import { creative50r4B07 } from '../registry/creative50r4-b07.js';
import { creative50r4B08 } from '../registry/creative50r4-b08.js';
import { creative50r4B09 } from '../registry/creative50r4-b09.js';
import { creative50r4B10 } from '../registry/creative50r4-b10.js';
import { describeStaticBatches } from './_static-batches-acceptance.js';

describeStaticBatches('Creative Patterns 50, round 4 integration (#6934)', {
  batches: [
    {
      patterns: creative50r4B01,
      slugs: ['romanesco-spiral-heads', 'leaf-vein-skeletons', 'frost-fern-panes', 'nautilus-shell-cutaways', 'mushroom-gill-undersides'],
    },
    {
      patterns: creative50r4B02,
      slugs: ['honeycomb-bee-city', 'soap-foam-rainbows', 'turing-fish-skins', 'slot-canyon-walls', 'deep-sea-lantern-fish'],
    },
    {
      patterns: creative50r4B03,
      slugs: ['viking-longship-fleet', 'carved-beast-doors', 'wax-print-bird-cloth', 'painted-house-fronts', 'beaded-collar-rings'],
    },
    {
      patterns: creative50r4B04,
      slugs: ['shadow-puppet-theatre', 'festival-elephant-procession', 'pierced-screen-gardens', 'painted-dome-looking-up', 'tiled-stair-risers'],
    },
    {
      patterns: creative50r4B05,
      slugs: ['impossible-staircase-town', 'picture-in-picture-frames', 'jigsaw-picture-partial', 'origami-animal-folds', 'harlequin-acrobat-towers'],
    },
    {
      patterns: creative50r4B06,
      slugs: ['hamster-tunnel-city', 'plumbing-pipe-maze', 'pretzel-knot-bakery', 'headphone-cord-tangle', 'modular-synth-patchbay'],
    },
    {
      patterns: creative50r4B07,
      slugs: ['deckchair-canvas-rows', 'picnic-blanket-spread', 'terrier-tartan-coats', 'drum-kit-overhead', 'ladybird-leaf-walk'],
    },
    {
      patterns: creative50r4B08,
      slugs: ['surfers-curling-waves', 'ski-slope-zigzags', 'victorian-glasshouse-palms', 'scaffold-building-site', 'chimney-pot-rooftops'],
    },
    {
      patterns: creative50r4B09,
      slugs: ['thought-bubble-dreams', 'animal-speech-chorus', 'megaphone-shout-bursts', 'crayon-kid-drawings', 'sketchbook-bird-studies'],
    },
    {
      patterns: creative50r4B10,
      slugs: ['pressed-flower-pages', 'painted-postcard-journeys', 'paper-doll-wardrobe', 'love-letter-envelopes', 'broken-china-mosaic'],
    },
  ],
  families: {
    'african-tribal': [
      'wax-print-bird-cloth', 'painted-house-fronts', 'beaded-collar-rings',
    ],
    'bricks-tiles-mosaic': [
      'tiled-stair-risers', 'chimney-pot-rooftops', 'broken-china-mosaic',
    ],
    'cells-voronoi-packing': [
      'honeycomb-bee-city', 'soap-foam-rainbows',
    ],
    'celtic-nordic': [
      'viking-longship-fleet', 'carved-beast-doors',
    ],
    'checks-plaids': [
      'picnic-blanket-spread', 'terrier-tartan-coats',
    ],
    'circles-rings': [
      'drum-kit-overhead',
    ],
    'circuits-networks': [
      'modular-synth-patchbay',
    ],
    'curves-spirographs': [
      'nautilus-shell-cutaways', 'mushroom-gill-undersides',
    ],
    'dots-spots': [
      'ladybird-leaf-walk',
    ],
    'fractals-lsystems': [
      'romanesco-spiral-heads', 'leaf-vein-skeletons', 'frost-fern-panes',
    ],
    fukidashi: [
      'thought-bubble-dreams', 'animal-speech-chorus', 'megaphone-shout-bursts',
    ],
    'glow-liquid-cosmic': [
      'deep-sea-lantern-fish',
    ],
    'grids-lattices': [
      'victorian-glasshouse-palms', 'scaffold-building-site',
    ],
    'hand-drawn-collage': [
      'crayon-kid-drawings', 'sketchbook-bird-studies', 'pressed-flower-pages', 'painted-postcard-journeys',
      'paper-doll-wardrobe', 'love-letter-envelopes',
    ],
    'indian-sea': [
      'shadow-puppet-theatre', 'festival-elephant-procession',
    ],
    'islamic-arabesque': [
      'pierced-screen-gardens', 'painted-dome-looking-up',
    ],
    'knots-interlace': [
      'pretzel-knot-bakery', 'headphone-cord-tangle',
    ],
    'mazes-truchet-paths': [
      'hamster-tunnel-city', 'plumbing-pipe-maze',
    ],
    'noise-flow-marble': [
      'turing-fish-skins', 'slot-canyon-walls',
    ],
    'optical-illusions': [
      'impossible-staircase-town', 'picture-in-picture-frames',
    ],
    'stripes-lines': [
      'deckchair-canvas-rows',
    ],
    tessellations: [
      'jigsaw-picture-partial',
    ],
    'triangles-diamonds': [
      'origami-animal-folds', 'harlequin-acrobat-towers',
    ],
    'waves-scallops': [
      'surfers-curling-waves',
    ],
    'zigzag-chevron': [
      'ski-slope-zigzags',
    ],
  },
  lowestGranularity: {
    0.7: [
      'romanesco-spiral-heads', 'leaf-vein-skeletons', 'nautilus-shell-cutaways', 'soap-foam-rainbows',
      'wax-print-bird-cloth', 'beaded-collar-rings', 'festival-elephant-procession', 'painted-dome-looking-up',
      'impossible-staircase-town', 'picture-in-picture-frames', 'jigsaw-picture-partial',
      'origami-animal-folds', 'harlequin-acrobat-towers', 'hamster-tunnel-city', 'plumbing-pipe-maze',
      'pretzel-knot-bakery', 'headphone-cord-tangle', 'modular-synth-patchbay', 'deckchair-canvas-rows',
      'picnic-blanket-spread', 'terrier-tartan-coats', 'drum-kit-overhead', 'ladybird-leaf-walk',
      'surfers-curling-waves', 'ski-slope-zigzags', 'victorian-glasshouse-palms', 'scaffold-building-site',
      'chimney-pot-rooftops', 'thought-bubble-dreams', 'animal-speech-chorus', 'megaphone-shout-bursts',
      'crayon-kid-drawings', 'sketchbook-bird-studies', 'pressed-flower-pages', 'painted-postcard-journeys',
      'paper-doll-wardrobe', 'love-letter-envelopes', 'broken-china-mosaic',
    ],
    0.75: [
      'frost-fern-panes', 'honeycomb-bee-city', 'carved-beast-doors',
    ],
    0.8: [
      'mushroom-gill-undersides', 'turing-fish-skins', 'slot-canyon-walls', 'deep-sea-lantern-fish',
      'viking-longship-fleet', 'painted-house-fronts', 'shadow-puppet-theatre', 'pierced-screen-gardens',
      'tiled-stair-risers',
    ],
  },
});
