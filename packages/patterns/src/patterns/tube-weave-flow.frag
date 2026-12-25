// =============================================================================
//   tube-weave-flow — over/under woven lattice of tubes with flowing highlights
//   3D & Dimensional family, batch basic-174 (animated)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The loader prepends the
//   standard lib chunks (precision, uniforms, transform, hash, noise2d, fbm,
//   palette, helpers2) — DO NOT redeclare. `transform` provides patternFragCoord().
//
//   Standard uniforms (lib/uniforms.glsl): u_resolution, u_seed, u_palette[24],
//   v_uv, outColor, u_modActive. u_timeSec is available but MUST NOT be used.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_flowPhase.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match CPU
//   generate() pixel-for-pixel: same basket-weave parity, same over/under tube
//   selection, same hard floor() bucket, same highlight/round shade.

uniform float u_flowPhase;  // host-resolved phase, neutral = 0
uniform float u_weaveCount; // weave cell count * granularity
uniform float u_tubeWidth;  // tube thickness fraction of a cell
uniform float u_highlight;  // flowing highlight strength

const float TWF_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float maxDim = max(u_resolution.x, u_resolution.y);
  float cell = maxDim / max(2.0, u_weaveCount);

  float gx = fragCoord.x / cell;
  float gy = fragCoord.y / cell;
  float cxi = floor(gx);
  float cyi = floor(gy);
  float fx = gx - cxi;
  float fy = gy - cyi;

  float parity = mod(mod(cxi + cyi, 2.0) + 2.0, 2.0);
  float halfW = u_tubeWidth * 0.5;

  float dH = abs(fy - 0.5);
  float dV = abs(fx - 0.5);

  float bucketRaw;
  float dark = 1.0;
  bool onH = dH <= halfW;
  bool onV = dV <= halfW;

  if (parity == 0.0 && onH) {
    bucketRaw = cyi;
    float flow = 0.5 + 0.5 * sin((gx - u_flowPhase) * TWF_TWO_PI);
    float round = 1.0 - (dH / halfW) * (dH / halfW);
    dark = 1.0 - u_highlight * (1.0 - flow * round);
  } else if (parity == 1.0 && onV) {
    bucketRaw = cxi;
    float flow = 0.5 + 0.5 * sin((gy - u_flowPhase) * TWF_TWO_PI);
    float round = 1.0 - (dV / halfW) * (dV / halfW);
    dark = 1.0 - u_highlight * (1.0 - flow * round);
  } else if (onH) {
    bucketRaw = cyi;
    dark = 0.55;
  } else if (onV) {
    bucketRaw = cxi;
    dark = 0.55;
  } else {
    bucketRaw = 0.0;
    dark = 0.35;
  }

  float bucketF = floor(bucketRaw);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket, must match CPU generate() exactly.
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — same hard bucket (motion is in the flowing highlight
    // already folded into `dark`); the palette index is structural here.
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  }

  outColor = vec4(rgb * dark, 1.0);
}
