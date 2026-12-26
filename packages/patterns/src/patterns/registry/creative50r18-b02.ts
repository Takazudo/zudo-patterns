import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { candyStickMakers } from '../candy-stick-makers.js';
import { marketScaleWeighings } from '../market-scale-weighings.js';
import { necktieKnotShop } from '../necktie-knot-shop.js';
import { sandalMakerSoles } from '../sandal-maker-soles.js';
import { shellShopScallops } from '../shell-shop-scallops.js';

export const creative50r18B02: PatternGenerator[] = [
  sandalMakerSoles,
  necktieKnotShop,
  candyStickMakers,
  shellShopScallops,
  marketScaleWeighings,
];
