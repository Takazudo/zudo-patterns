// =============================================================================
//   capillary-soak-front — deterministic paper fibers carrying a wet ink front
// =============================================================================
//
//   Standard library chunks provide u_resolution, u_seed, hash21/hash22,
//   paletteRGB(), u_modActive, outColor, and patternFragCoord(). Motion is
//   host-only: u_soakPhase is the already-resolved sine carrier, never a clock.

uniform float u_fiberScale;
uniform float u_granularity;
uniform float u_wickBranching;
uniform float u_rimWidth;
uniform float u_soakPhase;
uniform float u_seedSalt;
uniform float u_oversampleScale;

const float CSF_PI = 3.14159265358979323846;
const float CSF_TWO_PI = 6.28318530717958647692;
const float CSF_CARRIER_LIMIT = CSF_TWO_PI;
const float CSF_CARRIER_WARP = 1.55;

float csfSoakAmount(float soakPhase) {
  float carrierAngle = fract(soakPhase / (2.0 * CSF_CARRIER_LIMIT)) * CSF_TWO_PI;
  float carrierSine = sin(carrierAngle);
  float carrierCosine = cos(carrierAngle);
  float warpedAngle = carrierAngle
    + CSF_CARRIER_WARP * carrierSine * carrierCosine * carrierCosine;
  return sin(warpedAngle);
}

float csfSegmentDistance(vec2 point, vec2 a, vec2 b) {
  vec2 ab = b - a;
  float t = clamp(dot(point - a, ab) / max(0.000001, dot(ab, ab)), 0.0, 1.0);
  return length(point - (a + ab * t));
}

float csfHash01(float x, float y, float salt) {
  return fract(sin(x * 109.417 + y * 283.133 + salt * 91.17) * 36107.294681);
}

float csfColumnX(float column, float qy) {
  float offset = csfHash01(column, 0.0, u_seedSalt);
  float bend = csfHash01(column, 1.0, u_seedSalt);
  float phase = csfHash01(column, 2.0, u_seedSalt) * CSF_PI * 2.0;
  return column
    + 0.5
    + (offset - 0.5) * 0.36
    + sin(qy * (0.58 + bend * 0.32) + phase) * (0.07 + offset * 0.08);
}

float csfFiberNetworkDistance(vec2 q) {
  vec2 baseCell = floor(q);
  float closest = 10.0;
  float branchAmount = clamp(u_wickBranching / 1.25, 0.0, 1.0);

  for (int ox = -1; ox <= 1; ox++) {
    float column = baseCell.x + float(ox);
    closest = min(closest, abs(q.x - csfColumnX(column, q.y)));

    for (int oy = -1; oy <= 1; oy++) {
      float row = baseCell.y + float(oy);
      float sideHash = csfHash01(column, row, u_seedSalt + 3.1);
      float heightHash = csfHash01(column + 7.3, row - 4.7, u_seedSalt + 5.9);
      float side = sideHash < 0.5 ? -1.0 : 1.0;
      float startY = row + 0.2 + heightHash * 0.16;
      float endY = row + 0.78 - sideHash * 0.14;
      float startX = csfColumnX(column, startY);
      float neighborX = csfColumnX(column + side, endY);
      float reach = 0.18 + branchAmount * 0.82;
      float endX = mix(startX, neighborX, reach);
      float branchDistance = csfSegmentDistance(
        q,
        vec2(startX, startY),
        vec2(endX, endY)
      ) + (1.0 - branchAmount) * 0.16;
      closest = min(closest, branchDistance);
    }
  }

  return closest;
}

vec3 csfResolvedColor(vec2 fragCoord) {
  vec2 logicalResolution = u_resolution / max(1.0, u_oversampleScale);
  vec2 cropOrigin = (u_resolution - logicalResolution) * 0.5;
  vec2 logicalFragCoord = fragCoord - cropOrigin;
  float minDim = max(1.0, min(logicalResolution.x, logicalResolution.y));
  vec2 p = (logicalFragCoord - logicalResolution * 0.5) / minDim;
  vec2 q = p * u_fiberScale;
  float fiberDistance = csfFiberNetworkDistance(q);
  float channel = exp(-fiberDistance * fiberDistance * 110.0);
  float poreInfluence = exp(-fiberDistance * fiberDistance * 18.0);

  // A lower reservoir rises through the connected graph. Local fibers lower
  // arrival time and form joined fingers ahead of the corrugated mean front.
  float verticalArrival = 0.5 - p.y * u_granularity;
  float frontCorrugation = 0.028 * sin(q.x * 0.72 + u_seedSalt * 1.7)
    + 0.016 * sin(q.x * 1.83 - u_seedSalt * 0.91);
  float branchAmount = clamp(u_wickBranching / 1.25, 0.0, 1.0);
  float capillaryAdvance = (0.045 + branchAmount * 0.085) * pow(channel, 0.58)
    + branchAmount * 0.025 * poreInfluence;
  float arrival = verticalArrival + frontCorrugation - capillaryAdvance;

  // The anchored warp keeps the threshold moving at offset modulation centers
  // while preserving the neutral, extrema, and signed-seam anchors.
  float phaseAmount = csfSoakAmount(u_soakPhase);
  float wetLevel = 0.48 + phaseAmount * 0.22;
  float signedWetness = wetLevel - arrival;
  float wetRimSpan = 0.018 + u_rimWidth * 0.22;
  float featherSpan = 0.03 + 0.028 * branchAmount;

  vec3 paper = paletteRGB(0);
  vec3 ink = paletteRGB(1);
  vec3 accent = paletteRGB(2);
  vec3 color = mix(paper, accent, 0.008 + poreInfluence * 0.025);

  if (signedWetness >= 0.0) {
    vec3 wetInk = mix(ink, accent, 0.06 + poreInfluence * 0.16);
    if (signedWetness <= wetRimSpan) {
      float rimPosition = signedWetness / wetRimSpan;
      color = wetInk * (0.4 + rimPosition * 0.2);
    } else {
      float absorptionDepth = clamp(signedWetness / (wetRimSpan * 3.0), 0.0, 1.0);
      color = wetInk * (0.78 + channel * 0.08 + absorptionDepth * 0.08);
    }
  } else if (signedWetness > -featherSpan) {
    float feather = 1.0 - (-signedWetness / featherSpan);
    float stipple = csfHash01(logicalFragCoord.x, logicalFragCoord.y, u_seedSalt + 11.9);
    if (stipple < feather * (0.1 + channel * 0.82)) {
      color = mix(paper, ink, 0.22 + channel * 0.46);
    }
  }

  return color;
}

void main() {
  // At identity this is the pixel center used for CPU geometry and feather
  // stipple alike; do not subtract 0.5 before csfResolvedColor().
  vec2 fragCoord = patternFragCoord();
  vec3 resolved = csfResolvedColor(fragCoord);

  // Both branches retain the same material front. u_modActive chooses no
  // opacity crossfade; only the host-resolved arrival threshold has changed.
  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = resolved;
  } else {
    rgb = resolved;
  }
  outColor = vec4(rgb, 1.0);
}
