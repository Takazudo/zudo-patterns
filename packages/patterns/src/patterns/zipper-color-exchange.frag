// =============================================================================
//   zipper-color-exchange — opposed teeth meeting behind one closure front
// =============================================================================
//
//   Standard chunks provide u_resolution, paletteRGB(), u_modActive,
//   patternFragCoord(), and outColor. Motion is host-only: u_zipPhase is the
//   already resolved sine carrier and this source contains no clock arithmetic.

uniform float u_toothPitch;
uniform float u_seamWidth;
uniform float u_closureSharpness;
uniform float u_zipPhase;
uniform vec2 u_logicalResolution;
uniform vec2 u_logicalOffset;

const float ZCE_CARRIER_LIMIT = 6.2832;
const float ZCE_TWO_PI = 6.28318530717958647692;
const float ZCE_CARRIER_WARP = 1.55;

float zceSmoothstep(float edge0, float edge1, float value) {
  float t = clamp((value - edge0) / max(0.000001, edge1 - edge0), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

vec3 zceSeamProfile(float seamWidth) {
  float normalized = clamp((seamWidth - 0.04) / 0.36, 0.0, 1.0);
  return vec3(
    0.18 + normalized * 0.95,
    0.7 + normalized * 0.25,
    0.055 + normalized * 0.07
  );
}

float zceCarrierTravel(float zipPhase) {
  float carrierAngle = fract(zipPhase / (2.0 * ZCE_CARRIER_LIMIT)) * ZCE_TWO_PI;
  float carrierSine = sin(carrierAngle);
  float carrierCosine = cos(carrierAngle);
  float warpedAngle = carrierAngle
    + ZCE_CARRIER_WARP * carrierSine * carrierCosine * carrierCosine;
  return 0.5 + sin(warpedAngle) * 0.5;
}

vec3 zceResolvedColor(vec2 fragCoord) {
  float pitch = max(1.0, u_toothPitch);
  float seamY = u_logicalResolution.y * 0.5;

  // The anchored phase warp preserves the default center, extrema, and signed
  // endpoint seam while keeping offset modulation centers physically moving.
  float travel = zceCarrierTravel(u_zipPhase);
  float frontX = travel * u_logicalResolution.x;
  float transition = max(
    0.75,
    pitch * (0.08 + (1.0 - u_closureSharpness) * 1.25)
  );
  float closureBase = 1.0 - zceSmoothstep(frontX - transition, frontX + transition, fragCoord.x);
  float closure = pow(
    clamp(closureBase, 0.0, 1.0),
    0.72 + u_closureSharpness * 1.15
  );

  float local = fract(fragCoord.x / pitch);
  float triangle = 1.0 - 4.0 * abs(local - 0.5);
  float toothExponent = 0.5 + u_closureSharpness * 1.85;
  float shapedTooth = sign(triangle) * pow(abs(triangle), toothExponent);
  vec3 seamProfile = zceSeamProfile(u_seamWidth);
  float toothDepth = pitch * seamProfile.y;
  float amplitude = toothDepth * (0.18 + closure * 0.82);
  float openGap = pitch * seamProfile.x * (1.0 - closure);
  float upperBoundary = seamY - openGap + amplitude * max(0.0, shapedTooth);
  float lowerBoundary = seamY + openGap - amplitude * max(0.0, -shapedTooth);

  float sliderDistance = abs(fragCoord.x - frontX) / max(1.0, pitch * 0.68)
    + abs(fragCoord.y - seamY) / max(1.0, pitch * 0.92);
  if (sliderDistance <= 1.0) return paletteRGB(6);

  bool upperInside = fragCoord.y <= upperBoundary;
  bool lowerInside = fragCoord.y >= lowerBoundary;
  int bucket = 0;
  if (upperInside && lowerInside) {
    // The overlap is the physical interlock: adjacent tooth signs alternate
    // which palette region crosses and sits above the other at the seam.
    bucket = shapedTooth >= 0.0 ? 1 : 2;
  } else if (upperInside) {
    bucket = 1;
  } else if (lowerInside) {
    bucket = 2;
  }

  float edgeWidth = max(0.65, pitch * seamProfile.z);
  if (bucket == 1 && abs(fragCoord.y - upperBoundary) <= edgeWidth) bucket = 4;
  if (bucket == 2 && abs(fragCoord.y - lowerBoundary) <= edgeWidth) bucket = 5;
  return paletteRGB(bucket);
}

void main() {
  vec2 fragCoord = patternFragCoord() - u_logicalOffset;
  vec3 resolved = zceResolvedColor(fragCoord);

  // Static and modulated lanes share the same closure/interlock geometry; only
  // the host-resolved front position differs.
  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = resolved;
  } else {
    rgb = resolved;
  }
  outColor = vec4(rgb, 1.0);
}
