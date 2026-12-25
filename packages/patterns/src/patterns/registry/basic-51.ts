import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { cellMosaic } from '../cell-mosaic.js';
import { diatomFrustule } from '../diatom-frustule.js';
import { pollenSpheres } from '../pollen-spheres.js';
import { capillaryNetwork } from '../capillary-network.js';
import { neuronDendrites } from '../neuron-dendrites.js';
import { bacterialColony } from '../bacterial-colony.js';
import { plantCellWall } from '../plant-cell-wall.js';
import { scaleEpithelium } from '../scale-epithelium.js';
import { chromosomeSpread } from '../chromosome-spread.js';
import { leafStomata } from '../leaf-stomata.js';

export const basic51: PatternGenerator[] = [
  cellMosaic,
  diatomFrustule,
  pollenSpheres,
  capillaryNetwork,
  neuronDendrites,
  bacterialColony,
  plantCellWall,
  scaleEpithelium,
  chromosomeSpread,
  leafStomata,
];
