import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { adventWindowHouses } from '../advent-window-houses.js';
import { carpStreamerSky } from '../carp-streamer-sky.js';
import { gingerbreadHouseStreet } from '../gingerbread-house-street.js';
import { pumpkinLanternPorch } from '../pumpkin-lantern-porch.js';
import { wishPaperBamboo } from '../wish-paper-bamboo.js';

export const creative50r5B01: PatternGenerator[] = [
  carpStreamerSky,
  wishPaperBamboo,
  pumpkinLanternPorch,
  gingerbreadHouseStreet,
  adventWindowHouses,
];
