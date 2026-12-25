import { creative50r6B01 } from '../registry/creative50r6-b01.js';
import { creative50r6B02 } from '../registry/creative50r6-b02.js';
import { creative50r6B03 } from '../registry/creative50r6-b03.js';
import { creative50r6B04 } from '../registry/creative50r6-b04.js';
import { creative50r6B05 } from '../registry/creative50r6-b05.js';
import { creative50r6B06 } from '../registry/creative50r6-b06.js';
import { creative50r6B07 } from '../registry/creative50r6-b07.js';
import { creative50r6B08 } from '../registry/creative50r6-b08.js';
import { creative50r6B09 } from '../registry/creative50r6-b09.js';
import { creative50r6B10 } from '../registry/creative50r6-b10.js';
import { describeStaticBatches } from './_static-batches-acceptance.js';

describeStaticBatches('Creative Patterns 50, round 6 integration (#6962)', {
  batches: [
    {
      patterns: creative50r6B01,
      slugs: ['moon-base-domes', 'campfire-tent-circles', 'floating-island-kingdoms', 'canal-market-boats', 'airport-apron-overhead'],
    },
    {
      patterns: creative50r6B02,
      slugs: ['subway-line-creatures', 'treehouse-village-bridges', 'volcano-lava-cutaways', 'escalator-crossing-halls', 'spiral-stairwell-views'],
    },
    {
      patterns: creative50r6B03,
      slugs: ['sheep-fence-jumpers', 'hedgehog-leaf-rolls', 'sloth-vine-hammocks', 'dalmatian-spot-mixup', 'cardboard-box-cats'],
    },
    {
      patterns: creative50r6B04,
      slugs: ['whale-song-rings', 'hermit-crab-homes', 'turtle-garden-shells', 'starling-shape-clouds', 'hanging-bat-rafters'],
    },
    {
      patterns: creative50r6B05,
      slugs: ['fuse-bead-boards', 'marquetry-wood-inlays', 'enamel-pin-boards', 'pop-up-book-spreads', 'sand-bottle-pictures'],
    },
    {
      patterns: creative50r6B06,
      slugs: ['photogram-object-shadows', 'balloon-animal-parade', 'knitted-jumper-wall', 'macrame-plant-hangers', 'blown-glass-shelf'],
    },
    {
      patterns: creative50r6B07,
      slugs: ['nile-reed-wall-paintings', 'cave-wall-herds', 'stepped-temple-serpents', 'world-tree-interlace', 'heraldic-shield-hall'],
    },
    {
      patterns: creative50r6B08,
      slugs: ['caravanserai-courtyards', 'astrolabe-brass-dials', 'mola-layered-animals', 'unrolled-story-scrolls', 'deco-cinema-fronts'],
    },
    {
      patterns: creative50r6B09,
      slugs: ['fractal-tree-village', 'interlocking-dancer-tiles', 'vase-or-faces-shelf', 'pavement-chalk-illusions', 'weather-in-jars'],
    },
    {
      patterns: creative50r6B10,
      slugs: ['breakfast-machine-chain', 'patchwork-farm-fields', 'cafe-chatter-tables', 'painted-pirogue-beach', 'ninja-rooftop-chase'],
    },
  ],
  families: {
    'african-tribal': [
      'painted-pirogue-beach',
    ],
    'art-movements-retro': [
      'deco-cinema-fronts',
    ],
    'bricks-tiles-mosaic': [
      'cardboard-box-cats',
    ],
    'cells-voronoi-packing': [
      'turtle-garden-shells',
    ],
    'celtic-nordic': [
      'world-tree-interlace',
    ],
    'checks-plaids': [
      'patchwork-farm-fields',
    ],
    'circles-rings': [
      'whale-song-rings', 'astrolabe-brass-dials',
    ],
    'circuits-networks': [
      'subway-line-creatures', 'breakfast-machine-chain',
    ],
    'classical-heritage': [
      'nile-reed-wall-paintings',
    ],
    'crosses-stars-icons': [
      'enamel-pin-boards', 'heraldic-shield-hall',
    ],
    'curves-spirographs': [
      'spiral-stairwell-views', 'sheep-fence-jumpers', 'hermit-crab-homes',
    ],
    'dots-spots': [
      'dalmatian-spot-mixup', 'fuse-bead-boards',
    ],
    'fractals-lsystems': [
      'fractal-tree-village',
    ],
    fukidashi: [
      'cafe-chatter-tables',
    ],
    'glow-liquid-cosmic': [
      'moon-base-domes', 'campfire-tent-circles',
    ],
    'hand-drawn-collage': [
      'pop-up-book-spreads',
    ],
    'indian-sea': [
      'unrolled-story-scrolls',
    ],
    'islamic-arabesque': [
      'caravanserai-courtyards',
    ],
    'japanese-manga': [
      'ninja-rooftop-chase',
    ],
    'knots-interlace': [
      'sloth-vine-hammocks', 'macrame-plant-hangers',
    ],
    'maps-terrain': [
      'floating-island-kingdoms', 'airport-apron-overhead',
    ],
    'mazes-truchet-paths': [
      'mola-layered-animals',
    ],
    'nature-animal': [
      'treehouse-village-bridges',
    ],
    'noise-flow-marble': [
      'starling-shape-clouds', 'sand-bottle-pictures',
    ],
    'optical-illusions': [
      'vase-or-faces-shelf', 'pavement-chalk-illusions',
    ],
    'print-halftone-dither': [
      'photogram-object-shadows',
    ],
    'science-diagrams': [
      'weather-in-jars',
    ],
    'stone-crystal-glass': [
      'volcano-lava-cutaways', 'blown-glass-shelf', 'cave-wall-herds',
    ],
    'stripes-lines': [
      'escalator-crossing-halls',
    ],
    tessellations: [
      'interlocking-dancer-tiles',
    ],
    'textiles-weaves': [
      'knitted-jumper-wall',
    ],
    'three-d-dimensional': [
      'balloon-animal-parade',
    ],
    'triangles-diamonds': [
      'hedgehog-leaf-rolls', 'marquetry-wood-inlays',
    ],
    'waves-scallops': [
      'canal-market-boats',
    ],
    'zigzag-chevron': [
      'hanging-bat-rafters', 'stepped-temple-serpents',
    ],
  },
  lowestGranularity: {
    0.7: [
      'moon-base-domes', 'campfire-tent-circles', 'floating-island-kingdoms', 'canal-market-boats',
      'airport-apron-overhead', 'subway-line-creatures', 'treehouse-village-bridges', 'volcano-lava-cutaways',
      'escalator-crossing-halls', 'spiral-stairwell-views', 'sheep-fence-jumpers', 'hedgehog-leaf-rolls',
      'sloth-vine-hammocks', 'dalmatian-spot-mixup', 'cardboard-box-cats', 'whale-song-rings',
      'hermit-crab-homes', 'turtle-garden-shells', 'starling-shape-clouds', 'hanging-bat-rafters',
      'fuse-bead-boards', 'marquetry-wood-inlays', 'enamel-pin-boards', 'pop-up-book-spreads',
      'sand-bottle-pictures', 'photogram-object-shadows', 'balloon-animal-parade', 'knitted-jumper-wall',
      'macrame-plant-hangers', 'blown-glass-shelf', 'nile-reed-wall-paintings', 'cave-wall-herds',
      'world-tree-interlace', 'heraldic-shield-hall', 'caravanserai-courtyards', 'astrolabe-brass-dials',
      'mola-layered-animals', 'unrolled-story-scrolls', 'deco-cinema-fronts',
    ],
    0.75: [
      'pavement-chalk-illusions', 'weather-in-jars', 'breakfast-machine-chain', 'patchwork-farm-fields',
      'cafe-chatter-tables', 'painted-pirogue-beach',
    ],
    0.8: [
      'stepped-temple-serpents', 'fractal-tree-village', 'interlocking-dancer-tiles', 'vase-or-faces-shelf',
      'ninja-rooftop-chase',
    ],
  },
});
