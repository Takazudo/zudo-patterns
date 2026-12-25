// =============================================================================
//   lenticular-palette-flip — cylindrical lens sheet revealing two palette fields
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard library chunks
//   provide uniforms, patternFragCoord(), paletteRGB(), hashes, and helpers.
//   Motion is supplied only through host-resolved u_viewPhase; there is no
//   shader-local clock arithmetic.

uniform float u_lensPitch;
uniform float u_ridgeStrength;
uniform float u_fieldAngle;
uniform float u_viewPhase;

const float LPF_PI = 3.14159265358979323846;
const float LPF_TWO_PI = 6.28318530717958647692;
const float LPF_CARRIER_LIMIT = LPF_TWO_PI;
const float LPF_CARRIER_WARP = 1.55;

float lpfViewResponse(float viewPhase) {
  float carrierAngle = fract(viewPhase / (2.0 * LPF_CARRIER_LIMIT)) * LPF_TWO_PI;
  float carrierSine = sin(carrierAngle);
  float carrierCosine = cos(carrierAngle);
  float warpedAngle = carrierAngle
    + LPF_CARRIER_WARP * carrierSine * carrierCosine * carrierCosine;
  return sin(warpedAngle);
}

vec3 lpfShade(vec3 color, float shade) {
  if (shade <= 1.0) return color * shade;
  return mix(color, vec3(1.0), clamp(shade - 1.0, 0.0, 1.0));
}

vec3 lpfFieldColor(float across, float along, float cylinderNormal, float view) {
  float viewBias = view * (0.72 + u_ridgeStrength * 1.48);
  bool showFieldA = cylinderNormal + viewBias >= 0.0;
  float refracted = across
    + (view * 0.86 - cylinderNormal * 0.38) * u_lensPitch * u_ridgeStrength;
  float fieldSize = u_lensPitch * 4.0;

  float aX = floor((refracted + along * 0.28) / fieldSize);
  float aY = floor((along - refracted * 0.15) / (fieldSize * 1.1));
  float bX = floor((refracted - along * 0.32) / fieldSize);
  float bY = floor((along + refracted * 0.18) / (fieldSize * 0.82));
  int indexA = 1 + int(mod(aX + aY * 2.0, 7.0));
  int indexB = 1 + int(mod(4.0 + bX * 2.0 - bY, 7.0));
  return showFieldA ? paletteRGB(indexA) : paletteRGB(indexB);
}

void main() {
  vec2 fragCoord = patternFragCoord();
  float theta = u_fieldAngle * LPF_PI / 180.0;
  vec2 normal = vec2(cos(theta), sin(theta));
  vec2 tangent = vec2(-normal.y, normal.x);
  vec2 centered = fragCoord - u_resolution * 0.5;
  float across = dot(centered, normal);
  float along = dot(centered, tangent);

  float lensCoordinate = across / max(u_lensPitch, 1.0);
  float local = fract(lensCoordinate) - 0.5;
  float cylinderNormal = sin(local * LPF_PI);
  // Retain signed side-of-ridge parallax without a clamped motion plateau or
  // an offset-center mirror in the host sine cycle.
  float view = lpfViewResponse(u_viewPhase);

  // Both branches keep a hard optical field choice: modulation flips the
  // viewed field through a lens boundary, never crossfades two flat images.
  vec3 base;
  if (u_modActive == 0.0) {
    base = lpfFieldColor(across, along, cylinderNormal, view);
  } else {
    base = lpfFieldColor(across, along, cylinderNormal, view);
  }

  float edge = min(1.0, abs(local) * 2.0);
  float specularPosition = (local + 0.22 - view * 0.06) / 0.13;
  float specular = exp(-(specularPosition * specularPosition));
  float shade = 1.0
    - u_ridgeStrength * edge * 0.33
    + u_ridgeStrength * specular * 0.34;
  outColor = vec4(lpfShade(base, shade), 1.0);
}
