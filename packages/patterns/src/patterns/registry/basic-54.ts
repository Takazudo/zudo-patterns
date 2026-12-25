import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';
import { chipDieMap } from '../chip-die-map.js';
import { busTrace } from '../bus-trace.js';
import { logicGates } from '../logic-gates.js';
import { graphMesh } from '../graph-mesh.js';
import { voronoiCircuit } from '../voronoi-circuit.js';
import { dataFlowPipes } from '../data-flow-pipes.js';
import { heatsinkFins } from '../heatsink-fins.js';
import { neuralNetLayers } from '../neural-net-layers.js';
import { hexGridNetwork } from '../hex-grid-network.js';
import { glitchDatastream } from '../glitch-datastream.js';

// Batch 54 — Circuit, cyber & graph-net (epic pgen#2659, Pattern Pack 200).
export const basic54: PatternGenerator[] = [
  chipDieMap,
  busTrace,
  logicGates,
  graphMesh,
  voronoiCircuit,
  dataFlowPipes,
  heatsinkFins,
  neuralNetLayers,
  hexGridNetwork,
  glitchDatastream,
];
