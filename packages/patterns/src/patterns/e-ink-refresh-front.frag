// =============================================================================
//   e-ink-refresh-front — cellwise bistable update with coherent ghost residue
// =============================================================================
// Host-resolved u_refreshPhase is the only motion input. Standard chunks supply
// patternFragCoord(), paletteRGB(), u_resolution, and u_modActive.

uniform float u_dotPitch;
uniform float u_ghostAmount;
uniform float u_frontRoughness;
uniform float u_refreshPhase;
uniform vec2 u_logicalResolution;
uniform vec2 u_logicalOffset;

const float EIRF_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  vec2 logicalFragCoord = fragCoord - u_logicalOffset;
  vec2 q = (logicalFragCoord - u_logicalResolution * 0.5) / max(u_dotPitch, 0.001);
  vec2 cell = floor(q + 0.5);
  vec2 local = q - cell;

  float wrappedPhase = mod(
    mod(u_refreshPhase, EIRF_TWO_PI) + EIRF_TWO_PI,
    EIRF_TWO_PI
  );
  // The phase-shifted triangle keeps constant front speed through each sharp
  // reversal and makes both sides of the sawtooth seam converge continuously.
  float frontTurn = fract(wrappedPhase / EIRF_TWO_PI + 0.25);
  float progress = 1.0 - abs(frontTurn * 2.0 - 1.0);
  float rowWave = (
    sin(cell.y * 0.61 + 0.4)
    + 0.52 * sin(cell.y * 1.83 - 1.2)
    + 0.22 * sin(cell.y * 0.17 + 2.1)
  ) / 1.74;
  float front = progress + rowWave * u_frontRoughness * 0.22;
  float cellCenterX = u_logicalResolution.x * 0.5 + cell.x * u_dotPitch;
  float cellX01 = cellCenterX / max(u_logicalResolution.x, 1.0);
  bool updated = cellX01 <= front;

  // Opposite diagonal memories plus hollow-old/solid-new pigment geometry
  // expose the bistable change while keeping selection strictly cellwise.
  bool sourceState = mod(cell.x + cell.y, 4.0) < 2.0;
  bool targetState = mod(cell.x - cell.y + 1.0, 4.0) < 2.0;
  float distanceToDot = length(local);
  float aa = 1.25 / max(u_dotPitch, 1.0);

  float newPigmentMask;
  float oldPigmentMask;
  if (u_modActive == 0.0) {
    newPigmentMask = updated && targetState ? step(distanceToDot, 0.315) : 0.0;
    oldPigmentMask = !updated && sourceState
      ? step(0.2, distanceToDot) * step(distanceToDot, 0.315)
      : 0.0;
  } else {
    newPigmentMask = updated && targetState
      ? 1.0 - smoothstep(0.315 - aa, 0.315 + aa, distanceToDot)
      : 0.0;
    float oldOuter = 1.0 - smoothstep(0.315 - aa, 0.315 + aa, distanceToDot);
    float oldInner = 1.0 - smoothstep(0.2 - aa, 0.2 + aa, distanceToDot);
    oldPigmentMask = !updated && sourceState ? max(0.0, oldOuter - oldInner) : 0.0;
  }

  bool clearedCell = updated && sourceState && !targetState && u_ghostAmount > 0.0;
  float ghostRadius = 0.06 + 0.22 * u_ghostAmount;
  float ghostMask = clearedCell ? step(distanceToDot, ghostRadius) : 0.0;
  vec3 rgb = paletteRGB(0);
  rgb = mix(rgb, paletteRGB(2), ghostMask);
  rgb = mix(rgb, paletteRGB(1), max(newPigmentMask, oldPigmentMask));

  float frontBand = step(
    abs(cellX01 - front),
    max(0.005, u_dotPitch / u_logicalResolution.x * 0.6)
  );
  float electrodeRing = frontBand
    * step(0.345, distanceToDot)
    * step(distanceToDot, 0.43);
  float frontTrace = step(
    abs(logicalFragCoord.x / max(u_logicalResolution.x, 1.0) - front),
    max(
      1.25 / max(u_logicalResolution.x, 1.0),
      u_dotPitch / max(u_logicalResolution.x, 1.0) * 0.035
    )
  );
  rgb = mix(rgb, paletteRGB(3), max(electrodeRing, frontTrace));

  outColor = vec4(rgb, 1.0);
}
