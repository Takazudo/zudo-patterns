// =============================================================================
//   venetian-slat-depth-wave — sequential 3D slat rotation and face ordering
// =============================================================================
//
//   Standard chunks provide u_resolution, paletteRGB(), u_modActive,
//   patternFragCoord(), and outColor. u_tiltPhase is resolved by the host's
//   sawtooth preset; there is no shader-local clock.

uniform float u_slatPitch;
uniform float u_depth;
uniform float u_backShade;
uniform float u_tiltPhase;

const float VSDW_TWO_PI = 6.28318530717958647692;
const float VSDW_ROW_PHASE_LAG = 1.18;

vec3 vsdwShade(vec3 color, float shade) {
  if (shade <= 1.0) return color * shade;
  return mix(color, vec3(1.0), clamp(shade - 1.0, 0.0, 1.0));
}

vec3 vsdwResolvedColor(vec2 fragCoord) {
  float pitch = max(1.0, u_slatPitch);
  // Both exact signed rails wrap together. A depth-PI bipolar sawtooth spans
  // this period-2PI carrier once per host loop.
  float carrierAngle = fract(u_tiltPhase / VSDW_TWO_PI) * VSDW_TWO_PI;
  float originY = u_resolution.y * 0.5;
  float baseRow = floor((fragCoord.y - originY) / pitch);

  bool found = false;
  float bestDepth = -1000.0;
  float bestRow = 0.0;
  float bestAngle = 0.0;
  float bestFaceHalf = 0.0;
  float bestDistance = 0.0;
  float bestSignedDistance = 0.0;

  // Depth displacement stays below half a pitch, so seven local candidates
  // cover every possible overlap even at the maximum declared depth.
  for (int offset = -3; offset <= 3; offset++) {
    float row = baseRow + float(offset);
    float angle = carrierAngle + row * VSDW_ROW_PHASE_LAG;
    float sine = sin(angle);
    float cosine = cos(angle);
    float center = originY + (row + 0.5) * pitch + sine * u_depth * pitch * 0.32;
    float faceHalf = pitch * 0.44 * abs(cosine);
    float edgeHalf = pitch * (0.025 + u_depth * 0.065 * abs(sine));
    float distance = abs(fragCoord.y - center);
    float depthOrder = sine * u_depth;

    if (distance <= faceHalf + edgeHalf && (!found || depthOrder >= bestDepth)) {
      found = true;
      bestDepth = depthOrder;
      bestRow = row;
      bestAngle = angle;
      bestFaceHalf = faceHalf;
      bestDistance = distance;
      bestSignedDistance = fragCoord.y - center;
    }
  }

  if (!found) return paletteRGB(0);
  float wrappedRow = mod(mod(bestRow, 7.0) + 7.0, 7.0);
  vec3 base = paletteRGB(1 + int(wrappedRow));
  if (bestDistance > bestFaceHalf || bestFaceHalf <= 0.12) {
    return vsdwShade(base, 0.22 + u_depth * 0.14);
  }

  float sine = sin(bestAngle);
  float cosine = cos(bestAngle);
  float leading = 0.5 + sine * 0.5;
  float topShade;
  float bottomShade;
  if (cosine >= 0.0) {
    topShade = 0.76 + leading * 0.22;
    bottomShade = 1.08 - leading * 0.17;
  } else {
    topShade = u_backShade * (0.62 + leading * 0.16);
    bottomShade = u_backShade * (0.9 - leading * 0.12);
  }
  float faceT = clamp(bestSignedDistance / max(0.001, bestFaceHalf * 2.0) + 0.5, 0.0, 1.0);
  // A centered highlight remains tied to projected face curvature and never
  // changes alpha, so the wave cannot collapse to stripe opacity modulation.
  float centeredHighlight = 1.0 - bestDistance / max(0.001, bestFaceHalf);
  float shade = mix(topShade, bottomShade, faceT) + centeredHighlight * 0.08;
  return vsdwShade(base, shade);
}

void main() {
  vec2 fragCoord = patternFragCoord();
  vec3 resolved = vsdwResolvedColor(fragCoord);

  // Both host lanes perform identical front/back selection and z ordering.
  vec3 rgb;
  if (u_modActive == 0.0) {
    rgb = resolved;
  } else {
    rgb = resolved;
  }
  outColor = vec4(rgb, 1.0);
}
