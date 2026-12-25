import { creative50r3B01 } from '../registry/creative50r3-b01.js';
import { creative50r3B02 } from '../registry/creative50r3-b02.js';
import { creative50r3B03 } from '../registry/creative50r3-b03.js';
import { creative50r3B04 } from '../registry/creative50r3-b04.js';
import { creative50r3B05 } from '../registry/creative50r3-b05.js';
import { creative50r3B06 } from '../registry/creative50r3-b06.js';
import { creative50r3B07 } from '../registry/creative50r3-b07.js';
import { creative50r3B08 } from '../registry/creative50r3-b08.js';
import { creative50r3B09 } from '../registry/creative50r3-b09.js';
import { creative50r3B10 } from '../registry/creative50r3-b10.js';
import { describeStaticBatches } from './_static-batches-acceptance.js';

describeStaticBatches('Creative Patterns 50, round 3 integration (#6917)', {
  batches: [
    {
      patterns: creative50r3B01,
      slugs: ['rain-on-window-bokeh', 'thunderstorm-towers', 'snow-globe-shelf', 'puddle-reflections', 'iceberg-undersides'],
    },
    {
      patterns: creative50r3B02,
      slugs: ['kelp-forest-sunbeams', 'desert-caravan-dunes', 'waterfall-gorge-steps', 'snow-monkey-hot-spring', 'moonlit-lake-ripples'],
    },
    {
      patterns: creative50r3B03,
      slugs: ['sneaker-lineup', 'masquerade-masks', 'embroidery-hoop-samplers', 'zipper-reveals', 'denim-patch-jacket'],
    },
    {
      patterns: creative50r3B04,
      slugs: ['applique-animal-quilt', 'folding-fan-scatter', 'gemstone-necklace-drapes', 'millefleur-tapestry-hunt', 'carousel-horses'],
    },
    {
      patterns: creative50r3B05,
      slugs: ['rocket-blueprint-sheets', 'laboratory-glassware', 'planet-cutaways', 'dinosaur-fossil-dig', 'clockwork-movements'],
    },
    {
      patterns: creative50r3B06,
      slugs: ['robot-assembly-line', 'pinball-playfield', 'vending-machine-night', 'voxel-island-dioramas', 'isometric-room-boxes'],
    },
    {
      patterns: creative50r3B07,
      slugs: ['cloud-dragon-coils', 'marginalia-vine-beasts', 'greek-vase-friezes', 'fairytale-forest-cutouts', 'celestial-card-spread'],
    },
    {
      patterns: creative50r3B08,
      slugs: ['roman-mosaic-sea', 'leaded-glass-birds', 'chess-midgame-board', 'curiosity-cabinet-drawers', 'lucky-charm-steps'],
    },
    {
      patterns: creative50r3B09,
      slugs: ['zebra-herd-illusion', 'bird-to-fish-morph', 'halftone-eye-closeups', 'engraved-celestial-chart', 'ticket-stub-collage'],
    },
    {
      patterns: creative50r3B10,
      slugs: ['matchbox-label-wall', 'graffiti-wall-burst', 'manga-action-panels', 'hedge-maze-gardens', 'sailor-knot-board'],
    },
  ],
  families: {
    'art-movements-retro': [
      'pinball-playfield', 'celestial-card-spread', 'matchbox-label-wall',
    ],
    'classical-heritage': [
      'masquerade-masks', 'millefleur-tapestry-hunt', 'cloud-dragon-coils', 'marginalia-vine-beasts',
      'greek-vase-friezes', 'roman-mosaic-sea',
    ],
    'glow-liquid-cosmic': [
      'rain-on-window-bokeh', 'moonlit-lake-ripples',
    ],
    'hand-drawn-collage': [
      'fairytale-forest-cutouts', 'ticket-stub-collage', 'graffiti-wall-burst',
    ],
    'illustrated-everyday': [
      'snow-globe-shelf', 'puddle-reflections', 'sneaker-lineup', 'carousel-horses', 'robot-assembly-line',
      'chess-midgame-board', 'curiosity-cabinet-drawers',
    ],
    'japanese-manga': [
      'snow-monkey-hot-spring', 'folding-fan-scatter', 'vending-machine-night', 'lucky-charm-steps',
      'manga-action-panels',
    ],
    'knots-interlace': [
      'sailor-knot-board',
    ],
    'maps-terrain': [
      'desert-caravan-dunes',
    ],
    'mazes-truchet-paths': [
      'hedge-maze-gardens',
    ],
    'nature-animal': [
      'thunderstorm-towers', 'iceberg-undersides', 'kelp-forest-sunbeams', 'waterfall-gorge-steps',
    ],
    'optical-illusions': [
      'zebra-herd-illusion',
    ],
    'print-halftone-dither': [
      'halftone-eye-closeups', 'engraved-celestial-chart',
    ],
    'science-diagrams': [
      'rocket-blueprint-sheets', 'laboratory-glassware', 'planet-cutaways', 'dinosaur-fossil-dig',
      'clockwork-movements',
    ],
    'stone-crystal-glass': [
      'gemstone-necklace-drapes', 'leaded-glass-birds',
    ],
    tessellations: [
      'bird-to-fish-morph',
    ],
    'textiles-weaves': [
      'embroidery-hoop-samplers', 'zipper-reveals', 'denim-patch-jacket', 'applique-animal-quilt',
    ],
    'three-d-dimensional': [
      'voxel-island-dioramas', 'isometric-room-boxes',
    ],
  },
  lowestGranularity: {
    0.7: [
      'rain-on-window-bokeh', 'sneaker-lineup', 'masquerade-masks', 'embroidery-hoop-samplers',
      'zipper-reveals', 'denim-patch-jacket', 'applique-animal-quilt', 'folding-fan-scatter',
      'gemstone-necklace-drapes', 'millefleur-tapestry-hunt', 'carousel-horses', 'zebra-herd-illusion',
      'bird-to-fish-morph', 'halftone-eye-closeups', 'engraved-celestial-chart', 'ticket-stub-collage',
      'matchbox-label-wall', 'graffiti-wall-burst', 'manga-action-panels', 'hedge-maze-gardens',
      'sailor-knot-board',
    ],
    0.75: [
      'snow-globe-shelf', 'puddle-reflections', 'planet-cutaways', 'clockwork-movements', 'cloud-dragon-coils',
      'marginalia-vine-beasts', 'greek-vase-friezes', 'celestial-card-spread', 'roman-mosaic-sea',
      'leaded-glass-birds', 'chess-midgame-board', 'curiosity-cabinet-drawers', 'lucky-charm-steps',
    ],
    0.8: [
      'thunderstorm-towers', 'iceberg-undersides', 'kelp-forest-sunbeams', 'desert-caravan-dunes',
      'waterfall-gorge-steps', 'snow-monkey-hot-spring', 'moonlit-lake-ripples', 'rocket-blueprint-sheets',
      'laboratory-glassware', 'robot-assembly-line', 'pinball-playfield', 'vending-machine-night',
      'voxel-island-dioramas', 'isometric-room-boxes', 'fairytale-forest-cutouts',
    ],
    0.85: [
      'dinosaur-fossil-dig',
    ],
  },
});
