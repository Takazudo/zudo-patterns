// =============================================================================
//   contour-basin-fill-tide — reversible elevation-band flooding of basins
// =============================================================================
//
//   Standard library chunks provide u_resolution, hash21, paletteRGB(),
//   u_modActive, outColor, and patternFragCoord(). The explicit u_seedSalt is
//   shared with the CPU fallback; u_tidePhase is resolved by the host sine
//   preset, and this source contains no clock arithmetic.

uniform float u_basinScale;
uniform float u_contourLevels;
uniform float u_tideRange;
uniform float u_tidePhase;
uniform float u_seedSalt;

const float CBFT_PI = 3.14159265358979323846;
const float CBFT_TWO_PI = 6.28318530717958647692;
const float CBFT_CARRIER_LIMIT = CBFT_TWO_PI;
const float CBFT_CARRIER_WARP = 1.55;

float cbftTideAmount(float tidePhase) {
  float carrierAngle = fract(tidePhase / (2.0 * CBFT_CARRIER_LIMIT)) * CBFT_TWO_PI;
  float carrierSine = sin(carrierAngle);
  float carrierCosine = cos(carrierAngle);
  float warpedAngle = carrierAngle
    + CBFT_CARRIER_WARP * carrierSine * carrierCosine * carrierCosine;
  return sin(warpedAngle);
}

float cbftSmoothstep(float edge0, float edge1, float value) {
  float t = clamp((value - edge0) / max(0.000001, edge1 - edge0), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

float cbftHash01(float x, float y) {
  return hash21(vec2(x + u_seedSalt, y - u_seedSalt));
}

vec2 cbftBasinSample(vec2 q) {
  vec2 baseCell = floor(q);
  float nearestDistanceSquared = 100.0;
  float secondDistanceSquared = 100.0;
  vec2 nearestCell = vec2(0.0);

  for (int oy = -1; oy <= 1; oy++) {
    for (int ox = -1; ox <= 1; ox++) {
      vec2 cell = baseCell + vec2(float(ox), float(oy));
      vec2 jitter = vec2(
        0.16 + cbftHash01(cell.x, cell.y) * 0.68,
        0.16 + cbftHash01(cell.x + 19.7, cell.y - 8.3) * 0.68
      );
      vec2 delta = q - (cell + jitter);
      float distanceSquared = dot(delta, delta);
      if (distanceSquared < nearestDistanceSquared) {
        secondDistanceSquared = nearestDistanceSquared;
        nearestDistanceSquared = distanceSquared;
        nearestCell = cell;
      } else if (distanceSquared < secondDistanceSquared) {
        secondDistanceSquared = distanceSquared;
      }
    }
  }

  float nearest = sqrt(nearestDistanceSquared);
  float second = sqrt(secondDistanceSquared);
  float basinClass = cbftHash01(nearestCell.x + 31.4, nearestCell.y - 21.8);
  float divide = 1.0 - cbftSmoothstep(0.015, 0.18, second - nearest);
  float shelfUndulation = 0.045 * sin(q.x * 2.13 + basinClass * CBFT_PI * 2.0)
    + 0.035 * sin(q.y * 2.71 - q.x * 0.37 + u_seedSalt);
  float elevation = clamp(
    nearest / (0.62 + basinClass * 0.12) + divide * 0.17 + shelfUndulation,
    0.0,
    1.0
  );
  return vec2(elevation, basinClass);
}

vec3 cbftResolvedColor(vec2 fragCoord) {
  float minDim = max(1.0, min(u_resolution.x, u_resolution.y));
  vec2 q = ((fragCoord - u_resolution * 0.5) / minDim) * u_basinScale;
  vec2 basin = cbftBasinSample(q);
  float elevation = basin.x;
  float levels = max(2.0, floor(u_contourLevels + 0.5));
  float scaledElevation = elevation * levels;
  float band = min(levels - 1.0, floor(scaledElevation));
  float withinBand = scaledElevation - band;
  int bucket = 1 + int(mod(band + floor(basin.y * 3.0), 7.0));
  vec3 bandColor = paletteRGB(bucket);

  float tideAmount = cbftTideAmount(u_tidePhase);
  float waterLevel = 0.42 + u_tideRange * (0.075 + 0.42 * tideAmount);
  float crestWidth = max(0.008, 0.46 / levels);
  vec3 color = mix(paletteRGB(0), bandColor, withinBand < 0.075 ? 0.42 : 0.16);

  if (elevation <= waterLevel) {
    color = mix(paletteRGB(0), bandColor, withinBand < 0.075 ? 0.94 : 0.76);
    if (waterLevel - elevation <= crestWidth) color *= 0.5;
  }
  return color;
}

void main() {
  vec2 fragCoord = patternFragCoord();
  vec3 resolved = cbftResolvedColor(fragCoord);

  // The same seeded elevation field serves both paths. There is no y wipe or
  // contour translation: only the host-resolved scalar water level changes.
  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = resolved;
  } else {
    rgb = resolved;
  }
  outColor = vec4(rgb, 1.0);
}
