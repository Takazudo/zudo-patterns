// =============================================================================
//   orb-planet-rings — shaded planets each with a thin drifting elliptical ring
//   GLSL Animated Patterns epic pgen#2637, batch 38 (orbs), sub pgen#2647
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, helpers2, palette) are
//   prepended by the loader — DO NOT redeclare. transform → patternFragCoord().
//
//   Standard uniforms consumed: u_resolution, u_seed, u_palette[24], v_uv,
//     outColor, u_modActive. u_timeSec available but MUST NOT drive motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_orbitPhase.
//
//   ANALYTIC PLANET SHADING (no raymarch): inside a cell's circle z = sqrt(1-r^2),
//   N = (x, y, z), Lambert + specular → a shaded planet. Around it a thin
//   ELLIPTICAL ring (squashed vertically to read as a tilted disc) is drawn as
//   an annulus in elliptical coordinates; a bright segment drifts around the
//   ring driven by u_orbitPhase (its angular position).
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU matches CPU generate();
//   the static branch hard-quantizes, the animated branch may mix().

// Cell size in pixels after granularity fold (= BASE_CELL / granularity).
uniform float u_cell;

// Planet radius as a fraction of the cell half-extent (0..1).
uniform float u_radius;

// Already-modulated ring orbit phase in radians (resolveModulatedParams host-side).
// Neutral = 0 → static output matching CPU generate() at orbitPhase=0.
uniform float u_orbitPhase;

// Fixed light direction (normalized), shared with the CPU path.
const vec3 OPR_LIGHT = vec3(0.5773502691896258, 0.5773502691896258, 0.5773502691896258);

// Ring geometry sliders (seedRandomize:false, not modulatable). Threaded
// identically to generate(): elliptical ring radius, band half-width and the
// vertical squash. Defaults (1.5 / 0.18 / 3.0) reproduce the old constants.
uniform float u_ringRadius;
uniform float u_ringWidth;
uniform float u_ringSquash; // y compressed → ellipse

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 cellIdx = floor(fragCoord / u_cell);
  vec2 local = (fragCoord - cellIdx * u_cell) / u_cell; // 0..1
  vec2 rel = (local - 0.5) / (u_radius * 0.5);

  float r2 = dot(rel, rel);

  vec3 rgb;
  if (r2 <= 1.0) {
    // ── Planet body ──
    float z = sqrt(max(0.0, 1.0 - r2));
    vec3 nrm = vec3(rel, z);
    float diff = max(0.0, dot(nrm, OPR_LIGHT));
    vec3 h = normalize(OPR_LIGHT + vec3(0.0, 0.0, 1.0));
    float spec = pow(max(0.0, dot(nrm, h)), 32.0);
    float v = clamp(0.15 + 0.85 * diff + 0.5 * spec, 0.0, 1.0);
    float f = v * 7.0;
    float bucketF = floor(f);
    if (u_modActive == 0.0) {
      rgb = paletteRGB(1 + int(clamp(bucketF, 0.0, 6.0)));
    } else {
      int i0 = 1 + int(clamp(bucketF, 0.0, 6.0));
      int i1 = 1 + int(clamp(bucketF + 1.0, 0.0, 6.0));
      rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(f));
    }
  } else {
    // ── Ring (elliptical annulus) ──
    // Squash y to make a tilted-disc ellipse, then measure elliptical radius.
    vec2 e = vec2(rel.x, rel.y * u_ringSquash);
    float er = length(e);
    float band = abs(er - u_ringRadius);
    if (band <= u_ringWidth) {
      // Angular position around the ring; a bright segment drifts with orbitPhase.
      float ang = atan(e.y, e.x);
      float seg = 0.5 + 0.5 * cos(ang - u_orbitPhase);
      // Ring brightness: fade across the band thickness, brighten at the segment.
      float across = 1.0 - band / u_ringWidth;
      float v = clamp(0.25 + 0.55 * across + 0.4 * seg, 0.0, 1.0);
      float f = v * 7.0;
      float bucketF = floor(f);
      if (u_modActive == 0.0) {
        rgb = paletteRGB(1 + int(clamp(bucketF, 0.0, 6.0)));
      } else {
        int i0 = 1 + int(clamp(bucketF, 0.0, 6.0));
        int i1 = 1 + int(clamp(bucketF + 1.0, 0.0, 6.0));
        rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(f));
      }
    } else {
      rgb = paletteRGB(0);
    }
  }

  outColor = vec4(rgb, 1.0);
}
