import { creative50r2B01 } from '../registry/creative50r2-b01.js';
import { creative50r2B02 } from '../registry/creative50r2-b02.js';
import { creative50r2B03 } from '../registry/creative50r2-b03.js';
import { creative50r2B04 } from '../registry/creative50r2-b04.js';
import { creative50r2B05 } from '../registry/creative50r2-b05.js';
import { creative50r2B06 } from '../registry/creative50r2-b06.js';
import { creative50r2B07 } from '../registry/creative50r2-b07.js';
import { creative50r2B08 } from '../registry/creative50r2-b08.js';
import { creative50r2B09 } from '../registry/creative50r2-b09.js';
import { creative50r2B10 } from '../registry/creative50r2-b10.js';
import { describeStaticBatches } from './_static-batches-acceptance.js';

describeStaticBatches('Creative Patterns 50, round 2 integration (#6902)', {
  batches: [
    {
      patterns: creative50r2B01,
      slugs: ['bubble-wrap-sheet', 'inflated-foil-shapes', 'crumpled-paper-folds', 'cats-eye-marbles', 'stained-paper-lanterns'],
    },
    {
      patterns: creative50r2B02,
      slugs: ['masking-tape-painting', 'carved-stamp-prints', 'paint-by-number-partial', 'double-exposure-portraits', 'plasticine-garden'],
    },
    {
      patterns: creative50r2B03,
      slugs: ['penguin-huddle', 'sleeping-fox-dens', 'dewdrop-spiderwebs', 'owl-hollow-trees', 'bumblebee-garden-flights'],
    },
    {
      patterns: creative50r2B04,
      slugs: ['cactus-pot-parade', 'underground-garden-section', 'tide-pool-treasures', 'stacked-stone-cairns', 'firewood-log-stack'],
    },
    {
      patterns: creative50r2B05,
      slugs: ['hot-air-balloon-drift', 'paper-plane-loops', 'kite-festival-tails', 'lighthouse-beam-coast', 'cable-car-peaks'],
    },
    {
      patterns: creative50r2B06,
      slugs: ['suspension-bridge-spans', 'container-port-stacks', 'train-window-views', 'ferris-wheel-lights', 'bicycle-parade'],
    },
    {
      patterns: creative50r2B07,
      slugs: ['pasta-shape-toss', 'ice-cream-parlour', 'bento-box-compartments', 'pomegranate-seed-bursts', 'teacup-stack-towers'],
    },
    {
      patterns: creative50r2B08,
      slugs: ['nesting-doll-lineup', 'sewing-button-jar', 'yarn-ball-knitting', 'playing-card-fans', 'vinyl-record-crate'],
    },
    {
      patterns: creative50r2B09,
      slugs: ['neon-sign-tubes', 'side-scroller-level', 'motion-study-frames', 'exploded-view-parts', 'theatre-audience-rows'],
    },
    {
      patterns: creative50r2B10,
      slugs: ['midcentury-boomerangs', 'delft-picture-tiles', 'willow-bough-wallpaper', 'hanabi-festival-night', 'wagashi-sweets-tray'],
    },
  ],
  families: {
    'art-movements-retro': [
      'neon-sign-tubes', 'side-scroller-level', 'motion-study-frames', 'midcentury-boomerangs',
      'willow-bough-wallpaper',
    ],
    'classical-heritage': [
      'delft-picture-tiles',
    ],
    'glow-liquid-cosmic': [
      'stained-paper-lanterns',
    ],
    'hand-drawn-collage': [
      'masking-tape-painting', 'paint-by-number-partial', 'double-exposure-portraits', 'plasticine-garden',
    ],
    'illustrated-everyday': [
      'hot-air-balloon-drift', 'paper-plane-loops', 'kite-festival-tails', 'lighthouse-beam-coast',
      'cable-car-peaks', 'suspension-bridge-spans', 'container-port-stacks', 'train-window-views',
      'ferris-wheel-lights', 'bicycle-parade', 'pasta-shape-toss', 'ice-cream-parlour',
      'bento-box-compartments', 'pomegranate-seed-bursts', 'teacup-stack-towers', 'nesting-doll-lineup',
      'sewing-button-jar', 'yarn-ball-knitting', 'playing-card-fans', 'vinyl-record-crate',
      'theatre-audience-rows',
    ],
    'japanese-manga': [
      'hanabi-festival-night', 'wagashi-sweets-tray',
    ],
    'nature-animal': [
      'penguin-huddle', 'sleeping-fox-dens', 'dewdrop-spiderwebs', 'owl-hollow-trees',
      'bumblebee-garden-flights', 'cactus-pot-parade', 'underground-garden-section', 'tide-pool-treasures',
      'firewood-log-stack',
    ],
    'print-halftone-dither': [
      'carved-stamp-prints',
    ],
    'science-diagrams': [
      'exploded-view-parts',
    ],
    'stone-crystal-glass': [
      'cats-eye-marbles', 'stacked-stone-cairns',
    ],
    'three-d-dimensional': [
      'bubble-wrap-sheet', 'inflated-foil-shapes', 'crumpled-paper-folds',
    ],
  },
  lowestGranularity: {
    0.6: [
      'crumpled-paper-folds',
    ],
    0.7: [
      'bubble-wrap-sheet', 'inflated-foil-shapes', 'cats-eye-marbles', 'stained-paper-lanterns',
      'masking-tape-painting', 'paint-by-number-partial', 'plasticine-garden', 'penguin-huddle',
      'sleeping-fox-dens', 'dewdrop-spiderwebs', 'owl-hollow-trees', 'bumblebee-garden-flights',
      'cactus-pot-parade', 'underground-garden-section', 'tide-pool-treasures', 'stacked-stone-cairns',
      'firewood-log-stack', 'hot-air-balloon-drift', 'paper-plane-loops', 'container-port-stacks',
      'train-window-views', 'ferris-wheel-lights', 'bicycle-parade', 'pasta-shape-toss', 'ice-cream-parlour',
      'bento-box-compartments', 'pomegranate-seed-bursts', 'teacup-stack-towers', 'nesting-doll-lineup',
      'sewing-button-jar', 'yarn-ball-knitting', 'playing-card-fans', 'vinyl-record-crate', 'neon-sign-tubes',
      'side-scroller-level', 'motion-study-frames', 'exploded-view-parts', 'theatre-audience-rows',
      'midcentury-boomerangs', 'delft-picture-tiles', 'willow-bough-wallpaper', 'hanabi-festival-night',
      'wagashi-sweets-tray',
    ],
    0.75: [
      'carved-stamp-prints', 'kite-festival-tails', 'cable-car-peaks', 'suspension-bridge-spans',
    ],
    0.8: [
      'double-exposure-portraits', 'lighthouse-beam-coast',
    ],
  },
});
