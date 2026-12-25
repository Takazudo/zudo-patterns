// =============================================================================
//   iso-hex-prisms — isometric hexagonal prisms on a travelling height wave
//   Batch 32 (iso extruded fields) — sub pgen#2641 of epic pgen#2637
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   prepends standard lib chunks (precision, uniforms, transform, hash, noise2d,
//   fbm, palette, helpers2) — DO NOT redeclare. The `transform` chunk provides
//   patternFragCoord().
//
//   Standard uniforms (from lib/uniforms.glsl, listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_wavePhase.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU mirrors CPU generate(): same per-cell sine
//     height wave, same painter's order (front-most cell by row+col wins). Static
//     branch picks a hard face shade; animated branch may soften with mix().
//
//   ISO TECHNIQUE:
//     patternFragCoord() → iso lattice via the inverse 2:1 transform. A small
//     bounded set of front neighbour cells is tested: flat-top hex top + left /
//     front / right side faces given each prism's height; front-most hit wins.

uniform float u_divisions;
uniform float u_waveFreq;
uniform float u_waveAmp;
uniform float u_wavePhase;

float cellHeight(vec2 cell) {
  float wave = 0.5 + 0.5 * sin((cell.x + cell.y) * u_waveFreq + u_wavePhase);
  return 1.0 + u_waveAmp * wave;
}

int cellColorIndex(vec2 cell) {
  float k = cell.x * 7.0 + cell.y * 13.0;
  int m = int(mod(k, 7.0));
  m = clamp(m, 0, 6);
  return m + 1;
}

// Flat-top hexagon SDF (regular hex, "radius" = centre→vertex). <0 inside.
float hexSDF(vec2 p, float r) {
  p = abs(p);
  // Flat-top hex: clip against the two slanted edges and the vertical edge.
  const vec2 k = vec2(0.8660254, 0.5); // (cos30, sin30)
  p -= 2.0 * min(dot(k, p), 0.0) * k;
  return length(p - vec2(clamp(p.x, -0.5 * r, 0.5 * r), r)) * sign(p.y - r);
}

// Lower-rim Y (un-squashed, >0 downward) of a flat-top hexagon at column x.
// Flat-top hex: full radius r vertical extent is r*sin60 on the slanted edges,
// flat top/bottom segments span x in [-r/2, r/2] at y = r*sin60.
float bottomHexY(float x, float r) {
  float s = 0.8660254 * r; // r * sin60 — half-height of the hex
  float ax = abs(x);
  if (ax <= 0.5 * r) return s;            // flat bottom segment
  // Slanted edge from (0.5r, s) to (r, 0): y = s * (r - ax) / (0.5r).
  return s * (r - ax) / (0.5 * r);
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float divisions = max(2.0, u_divisions);
  float tw = max(u_resolution.x, u_resolution.y) / divisions;
  float halfW = tw;
  float halfH = tw * 0.5;
  float cubeH = tw;
  float hexR = tw * 0.62;
  float sy = (halfH * 2.0) / hexR; // vertical squash factor (matches CPU)

  float maxH = 1.0 + u_waveAmp;
  float originX = u_resolution.x * 0.5 - halfW;
  float originY = -cubeH * maxH;

  float a = (fragCoord.x - originX) / halfW;
  float b = (fragCoord.y - originY) / halfH;
  float c0 = (a + b) * 0.5;
  float r0 = (b - a) * 0.5;
  float cc = floor(c0);
  float cr = floor(r0);

  vec3 bg = paletteRGB(0);
  vec3 rgb = bg;
  bool hit = false;
  float bestDepth = -1e9;

  const int N = 6;
  vec2 offs[6];
  offs[0] = vec2(-1.0, -1.0);
  offs[1] = vec2( 0.0, -1.0);
  offs[2] = vec2(-1.0,  0.0);
  offs[3] = vec2( 0.0,  0.0);
  offs[4] = vec2( 1.0,  0.0);
  offs[5] = vec2( 0.0,  1.0);

  for (int i = 0; i < N; i++) {
    vec2 cell = vec2(cc, cr) + offs[i];
    float depth = cell.x + cell.y;
    if (depth <= bestDepth) continue;

    float h = cellHeight(cell);
    float riseH = h * cubeH;
    float sx = originX + (cell.x - cell.y) * halfW;
    float baseY = originY + (cell.x + cell.y) * halfH;
    float topY = baseY - riseH;

    // Local coords in the un-squashed hex frame (divide Y by sy to undo squash).
    float lx = fragCoord.x - sx;
    float lyTop = (fragCoord.y - topY) / sy; // hex-top frame
    bool inHexTop = hexSDF(vec2(lx, lyTop), hexR) <= 0.0;

    // Side faces: below the hex's lower silhouette, within riseH. The lower
    // silhouette boundary is the bottom edge of the squashed hex at this column.
    // Approximate: a point is on a side face if it is below the hex top region and
    // above the corresponding bottom edge + riseH, and within the hex x-span.
    int face = -1; // 0=top, 1=left, 2=front, 3=right
    if (inHexTop) {
      face = 0;
    } else if (abs(lx) <= hexR && fragCoord.y >= topY) {
      // Bottom silhouette y of the (squashed) hex at column lx.
      // For a flat-top hex, the lower boundary in the un-squashed frame is the
      // mirror of the top; reuse hexSDF on the lower half to find the rim.
      // March: the side face spans [rimY, rimY + riseH] for this column.
      float rimYun = bottomHexY(lx, hexR);   // un-squashed
      float rimY = topY + rimYun * sy;
      if (fragCoord.y >= rimY && fragCoord.y <= rimY + riseH) {
        // Classify by column: left third / centre / right third of the hex.
        if (lx < -hexR * 0.25) face = 1;
        else if (lx > hexR * 0.25) face = 3;
        else face = 2;
      }
    }

    if (face >= 0) {
      vec3 base = paletteRGB(cellColorIndex(cell));
      vec3 col;
      if (face == 0)      col = mix(base, vec3(1.0), 0.28); // top — lightest
      else if (face == 3) col = base * (1.0 - 0.45);        // right — darkest
      else                col = base;                        // left/front — mid

      if (u_modActive == 0.0) {
        // Static branch — hard face shade (mirrors CPU generate()).
        rgb = col;
      } else {
        // Animated branch — soften the hex top rim to reduce shimmer.
        float d = hexSDF(vec2(lx, lyTop), hexR);
        float rim = clamp(1.0 - abs(d) / (hexR * 0.08), 0.0, 1.0);
        vec3 top = mix(base, vec3(1.0), 0.28);
        rgb = (face == 0) ? col : mix(col, top, rim * 0.25);
      }
      bestDepth = depth;
      hit = true;
    }
  }

  if (!hit) rgb = bg;
  outColor = vec4(rgb, 1.0);
}
