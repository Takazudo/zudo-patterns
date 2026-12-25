// =============================================================================
//   acoustic-levitation-node-drift — standing-wave particle capture
// =============================================================================
// u_nodePhase is resolved by host modulation. No shader clock or accumulated
// particle velocity is used: every particle is sampled from its fixed free
// location, then pulled directly toward the nearest nodal plane.

uniform float u_nodePitch;
uniform float u_particlePitch;
uniform float u_particleDensity;
uniform float u_trapStrength;
uniform float u_nodePhase;
uniform float u_chamberHalfWidth;

const float ALND_TWO_PI = 6.28318530717958647692;

float alndCanonicalPhase(float value) {
  float wrapped = mod(mod(value, ALND_TWO_PI) + ALND_TWO_PI, ALND_TWO_PI);
  return wrapped < 0.0000001 || ALND_TWO_PI - wrapped < 0.0000001
    ? 0.0
    : wrapped;
}

float alndHash(vec2 cell, float salt) {
  // Exact twin of resolveLevitationParticleHash(). Cell indices and the three
  // integer salts stay exactly representable in float32; shared hash21 then
  // provides one audited uint avalanche and float normalization to both lanes.
  return hash21(vec2(cell.x + salt, cell.y - salt));
}

void main() {
  vec2 fragCoord = patternFragCoord();
  // buildUniforms resolves the same finite lower bounds as the Canvas path.
  // Preserve those resolved pitches here: shader-only upper clamps make large
  // canvases and low-granularity states plateau away from the CPU geometry.
  float nodePitch = u_nodePitch;
  float particlePitch = u_particlePitch;
  float density = clamp(u_particleDensity, 0.0, 1.0);
  float trapStrength = clamp(u_trapStrength, 0.0, 1.0);
  float phase = alndCanonicalPhase(u_nodePhase);
  float phaseShift = phase / ALND_TWO_PI * nodePitch;
  float originX = u_resolution.x * 0.5;
  float chamberHalfWidth = max(1.0, u_chamberHalfWidth);
  float chamberLeft = originX - chamberHalfWidth;
  float chamberRight = originX + chamberHalfWidth;
  float railWidth = max(0.8, chamberHalfWidth * 0.09);
  float emitterInset = max(railWidth, chamberHalfWidth * 0.11);
  float particleMinX = chamberLeft + emitterInset;
  float particleMaxX = chamberRight - emitterInset;
  float chamberInterior = step(particleMinX, fragCoord.x)
    * step(fragCoord.x, particleMaxX);

  // A node is a pressure zero. Its glow is subordinate to captured particles.
  float nodeCoordinate = (fragCoord.x - originX - phaseShift) / nodePitch;
  float distanceToNode = abs(fract(nodeCoordinate + 0.5) - 0.5) * nodePitch;
  float nodeGlow = 1.0 - smoothstep(0.0, nodePitch * 0.22, distanceToNode);
  vec3 rgb = mix(
    paletteRGB(0),
    paletteRGB(2),
    chamberInterior * nodeGlow * (0.12 + trapStrength * 0.13)
  );
  float nodeCore = 1.0 - smoothstep(0.35, max(0.7, nodePitch * 0.065), distanceToNode);
  rgb = mix(
    rgb,
    paletteRGB(1),
    chamberInterior * nodeCore * (0.42 + trapStrength * 0.42)
  );

  vec2 canvasCenter = u_resolution * 0.5;
  vec2 nearestCell = floor((fragCoord - canvasCenter) / particlePitch);
  float nearestParticle = 10000.0;
  float nearestIdentity = 0.0;
  float particleRadius = max(0.55, particlePitch * 0.105);

  // Fixed candidate cells replace velocity integration. Capture is visible in
  // the literal mix from each free x coordinate to its nearest node x.
  // Node capture can displace an origin by as much as 1.5 particle cells at
  // the supported spacing extremes; a fixed 5x5 neighborhood covers it.
  for (int rowOffset = -2; rowOffset <= 2; rowOffset++) {
    for (int columnOffset = -2; columnOffset <= 2; columnOffset++) {
      vec2 cell = nearestCell + vec2(float(columnOffset), float(rowOffset));
      float existence = alndHash(cell, 1267611.0);
      if (existence >= density) continue;
      float jitterX = alndHash(cell, 2386092.0);
      float jitterY = alndHash(cell, 5614131.0);
      vec2 freePoint = canvasCenter
        + (cell + vec2(0.12) + vec2(jitterX, jitterY) * 0.76) * particlePitch;
      if (freePoint.x <= particleMinX || freePoint.x >= particleMaxX) continue;
      float nodeIndex = floor(
        (freePoint.x - originX - phaseShift) / nodePitch + 0.5
      );
      float nodeX = originX + phaseShift + nodeIndex * nodePitch;
      float identity = cell.x * 0.754877666 + cell.y * 0.569840296 + existence;
      float physicalNodeIdentity = phase / ALND_TWO_PI + nodeIndex;
      vec2 trappedPoint = vec2(
        mix(freePoint.x, nodeX, trapStrength),
        freePoint.y + sin(phase + identity * 2.39996323 + physicalNodeIdentity * 0.73)
          * nodePitch * (0.025 + trapStrength * 0.105)
      );
      if (
        trappedPoint.x <= particleMinX + particleRadius * 2.15
        || trappedPoint.x >= particleMaxX - particleRadius * 2.15
      ) continue;
      float candidateDistance = length(fragCoord - trappedPoint);
      if (candidateDistance < nearestParticle) {
        nearestParticle = candidateDistance;
        nearestIdentity = identity;
      }
    }
  }

  float halo = chamberInterior
    * (1.0 - smoothstep(particleRadius, particleRadius * 2.15, nearestParticle));
  rgb = mix(rgb, paletteRGB(3), halo * (0.16 + trapStrength * 0.25));
  float particleMask;
  if (u_modActive == 0.0) {
    particleMask = step(nearestParticle, particleRadius);
  } else {
    particleMask = 1.0 - smoothstep(
      particleRadius * 0.74,
      particleRadius * 1.12,
      nearestParticle
    );
  }
  float particleBand = mod(floor(abs(nearestIdentity) * 13.0), 3.0);
  int particleSlot = 4 + int(particleBand);
  rgb = mix(
    rgb,
    paletteRGB(particleSlot),
    chamberInterior * particleMask * (0.76 + trapStrength * 0.24)
  );

  // Opposed ribbed emitter rails bound the standing-wave chamber.
  float leftRail = step(chamberLeft, fragCoord.x)
    * step(fragCoord.x, chamberLeft + railWidth);
  float rightRail = step(chamberRight - railWidth, fragCoord.x)
    * step(fragCoord.x, chamberRight);
  float railMask = max(leftRail, rightRail);
  rgb = mix(rgb, paletteRGB(6), railMask);
  float ribPitch = max(3.0, nodePitch * 0.7);
  float centeredY = fragCoord.y - canvasCenter.y;
  float leftLocalX = fragCoord.x - chamberLeft;
  float rightLocalX = chamberRight - fragCoord.x;
  float leftRib = abs(fract(
    centeredY / ribPitch - leftLocalX / railWidth * 0.42 + 0.5
  ) - 0.5);
  float rightRib = abs(fract(
    centeredY / ribPitch - rightLocalX / railWidth * 0.42 + 0.5
  ) - 0.5);
  float ribDistance = mix(rightRib, leftRib, leftRail);
  float rib = railMask * (1.0 - smoothstep(0.055, 0.14, ribDistance));
  rgb = mix(rgb, paletteRGB(7), rib);

  outColor = vec4(rgb, 1.0);
}
