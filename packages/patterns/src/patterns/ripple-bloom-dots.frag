// =============================================================================
//   ripple-bloom-dots — dot grid lit by outward ripple rings (animated)
//   Dots & Spots family, animated batch basic-143 (pgen#2940)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, helpers2, palette) are
//   prepended — DO NOT redeclare. `transform` provides patternFragCoord().
//
//   Standard uniforms: u_resolution, u_seed, u_palette[24], v_uv, outColor,
//     u_modActive. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_wavePhase.
//
//   CPU/GPU PARITY: same lattice placement + same ring pulse. The
//   u_modActive == 0.0 static branch evaluates the pulse at wavePhase=0,
//   matching the CPU static frame.
//
//   Uniform list MUST match buildUniforms() in ripple-bloom-dots.ts 1:1.

uniform float u_gridDim;       // dots per shorter side = round(BASE * granularity)
uniform float u_dotRadius;     // dot radius as fraction of lattice cell
uniform float u_ringFrequency; // ripple rings per unit center distance
uniform float u_ringSharpness; // ring band sharpness exponent
uniform float u_wavePhase;     // host-resolved radial phase, neutral = 0

const float RBD_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  float minDim = min(u_resolution.x, u_resolution.y);

  float cell = minDim / u_gridDim;
  float dotPx = u_dotRadius * cell;

  vec2 center = u_resolution * 0.5;

  // Nearest lattice center for this pixel.
  vec2 cellIdx = floor(fragCoord / cell) + 0.5;
  vec2 dotPos = cellIdx * cell;
  vec2 d = fragCoord - dotPos;
  float dist = length(d) / dotPx;

  vec3 bg = paletteRGB(0);
  vec3 rgb = bg;

  if (dist < 1.0) {
    vec2 dd = dotPos - center;
    float centerDist = length(dd) / minDim;

    float ringArg;
    if (u_modActive == 0.0) {
      // Static branch — wavePhase=0 ring placement (matches CPU static frame).
      ringArg = centerDist * u_ringFrequency;
    } else {
      ringArg = centerDist * u_ringFrequency - u_wavePhase / RBD_TWO_PI;
    }

    float fr = fract(fract(ringArg) + 1.0);
    float tri = abs(fr - 0.5) * 2.0;
    float pulse = pow(max(0.0, 1.0 - tri), u_ringSharpness);

    float ix = floor(cellIdx.x);
    float iy = floor(cellIdx.y);
    int ci = int(mod(ix * 7.0 + iy * 13.0, float(PALETTE_SIZE - 1))) + 1;
    ci = clamp(ci, 1, PALETTE_SIZE - 1);
    vec3 fg = paletteRGB(ci);

    float disc = 1.0 - dist * dist;
    float lit = disc * pulse;
    rgb = mix(bg, fg, lit);
  }

  outColor = vec4(rgb, 1.0);
}
