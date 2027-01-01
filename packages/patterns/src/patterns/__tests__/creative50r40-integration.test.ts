import { creative50r40B01 } from '../registry/creative50r40-b01.js';
import { creative50r40B02 } from '../registry/creative50r40-b02.js';
import { creative50r40B03 } from '../registry/creative50r40-b03.js';
import { creative50r40B04 } from '../registry/creative50r40-b04.js';
import { creative50r40B05 } from '../registry/creative50r40-b05.js';
import { creative50r40B06 } from '../registry/creative50r40-b06.js';
import { creative50r40B07 } from '../registry/creative50r40-b07.js';
import { creative50r40B08 } from '../registry/creative50r40-b08.js';
import { creative50r40B09 } from '../registry/creative50r40-b09.js';
import { creative50r40B10 } from '../registry/creative50r40-b10.js';
import { describeStaticBatches } from './_static-batches-acceptance.js';

describeStaticBatches('Creative patterns, set 40', {
  batches: [
    {
      patterns: creative50r40B01,
      slugs: ['buttonhole-viaduct', 'bobbin-courtyard', 'dart-fold-topography', 'shuttle-lace-junction', 'patch-pocket-orbits'],
    },
    {
      patterns: creative50r40B02,
      slugs: ['hemline-tide-charts', 'selvedge-flight-school', 'pleat-shadow-trellis', 'tailor-chalk-comets', 'zip-pull-fishbones'],
    },
    {
      patterns: creative50r40B03,
      slugs: ['tram-ticket-estuary', 'postbox-periscopes', 'awning-waterfall-block', 'manhole-planetarium', 'bicycle-spoke-anamorphs'],
    },
    {
      patterns: creative50r40B04,
      slugs: ['lift-door-aqueduct', 'umbrella-drain-vortices', 'curb-ramp-parade', 'balcony-wind-socks', 'platform-echo-booths'],
    },
    {
      patterns: creative50r40B05,
      slugs: ['iris-shutter-herons', 'bat-roost-vaults', 'mole-window-bulbs', 'swallow-scissor-cuts', 'newt-water-lenses'],
    },
    {
      patterns: creative50r40B06,
      slugs: ['weevil-winding-keys', 'beaver-log-jigsaw', 'owl-pellet-museum', 'rabbit-warren-umbels', 'snail-watershed-compass'],
    },
    {
      patterns: creative50r40B07,
      slugs: ['ladle-caustic-fans', 'tea-strainer-islands', 'whisk-gear-waltz', 'ravioli-pressure-map', 'rice-scoop-terraces'],
    },
    {
      patterns: creative50r40B08,
      slugs: ['bento-shadow-boxes', 'sugar-cube-sinkholes', 'peeler-peel-mobius', 'toast-tong-negative', 'colander-rain-screen'],
    },
    {
      patterns: creative50r40B09,
      slugs: ['sundial-folded-charts', 'astrolabe-harbour-lines', 'parallax-lantern-slits', 'pinhole-roof-flocks', 'weather-balloon-wakes'],
    },
    {
      patterns: creative50r40B10,
      slugs: ['pendulum-sand-interrupts', 'retroreflector-canyons', 'planet-transit-ledger', 'telescope-flock-insets', 'horizon-mirage-ferries'],
    },
  ],
  families: {
    'art-movements-retro': ['tailor-chalk-comets'],
    'bricks-tiles-mosaic': ['rice-scoop-terraces'],
    'cells-voronoi-packing': ['ravioli-pressure-map'],
    'checks-plaids': ['pleat-shadow-trellis'],
    'circles-rings': ['patch-pocket-orbits', 'telescope-flock-insets'],
    'circuits-networks': ['astrolabe-harbour-lines'],
    'classical-heritage': ['bat-roost-vaults'],
    'crosses-stars-icons': ['weevil-winding-keys'],
    'curves-spirographs': ['bicycle-spoke-anamorphs', 'whisk-gear-waltz', 'pendulum-sand-interrupts'],
    'dots-spots': ['tea-strainer-islands', 'pinhole-roof-flocks'],
    foundations: ['toast-tong-negative'],
    'fractals-lsystems': ['rabbit-warren-umbels'],
    fukidashi: ['platform-echo-booths'],
    'glow-liquid-cosmic': ['manhole-planetarium', 'ladle-caustic-fans'],
    'grids-lattices': ['bobbin-courtyard', 'planet-transit-ledger'],
    'hand-drawn-collage': ['swallow-scissor-cuts'],
    'illustrated-everyday': ['postbox-periscopes'],
    'japanese-manga': ['bento-shadow-boxes'],
    'knots-interlace': ['shuttle-lace-junction', 'peeler-peel-mobius'],
    'maps-terrain': ['dart-fold-topography', 'snail-watershed-compass'],
    'mazes-truchet-paths': ['tram-ticket-estuary'],
    'nature-animal': ['mole-window-bulbs'],
    'noise-flow-marble': ['umbrella-drain-vortices', 'weather-balloon-wakes'],
    'optical-illusions': ['newt-water-lenses', 'parallax-lantern-slits'],
    'print-halftone-dither': ['colander-rain-screen'],
    'science-diagrams': ['owl-pellet-museum', 'sundial-folded-charts'],
    'stone-crystal-glass': ['sugar-cube-sinkholes'],
    'stripes-lines': ['selvedge-flight-school', 'awning-waterfall-block'],
    tessellations: ['iris-shutter-herons', 'beaver-log-jigsaw'],
    'textiles-weaves': ['buttonhole-viaduct'],
    'three-d-dimensional': ['lift-door-aqueduct'],
    'triangles-diamonds': ['curb-ramp-parade', 'retroreflector-canyons'],
    'waves-scallops': ['hemline-tide-charts', 'balcony-wind-socks', 'horizon-mirage-ferries'],
    'zigzag-chevron': ['zip-pull-fishbones'],
  },
  lowestGranularity: {
    0.8: [
      'buttonhole-viaduct', 'bobbin-courtyard', 'dart-fold-topography', 'shuttle-lace-junction', 'patch-pocket-orbits',
      'hemline-tide-charts', 'selvedge-flight-school', 'pleat-shadow-trellis', 'tailor-chalk-comets', 'zip-pull-fishbones',
      'tram-ticket-estuary', 'postbox-periscopes', 'awning-waterfall-block', 'manhole-planetarium', 'bicycle-spoke-anamorphs',
      'lift-door-aqueduct', 'umbrella-drain-vortices', 'curb-ramp-parade', 'balcony-wind-socks', 'platform-echo-booths',
      'iris-shutter-herons', 'bat-roost-vaults', 'mole-window-bulbs', 'swallow-scissor-cuts', 'newt-water-lenses',
      'weevil-winding-keys', 'beaver-log-jigsaw', 'owl-pellet-museum', 'rabbit-warren-umbels', 'snail-watershed-compass',
      'ladle-caustic-fans', 'tea-strainer-islands', 'whisk-gear-waltz', 'ravioli-pressure-map', 'rice-scoop-terraces',
      'bento-shadow-boxes', 'sugar-cube-sinkholes', 'peeler-peel-mobius', 'toast-tong-negative', 'colander-rain-screen',
      'sundial-folded-charts', 'astrolabe-harbour-lines', 'parallax-lantern-slits', 'pinhole-roof-flocks', 'weather-balloon-wakes',
      'pendulum-sand-interrupts', 'retroreflector-canyons', 'planet-transit-ledger', 'telescope-flock-insets', 'horizon-mirage-ferries',
    ],
  },
});
