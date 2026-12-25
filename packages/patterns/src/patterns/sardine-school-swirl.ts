import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  createRandom,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'fishSize', label: 'Fish Size', min: 0.6, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'swirl', label: 'Swirl', min: 0, max: 1, step: 0.05, defaultValue: 0.4 },
  { type: 'slider', key: 'eyeSize', label: 'Eye Size', min: 0.4, max: 2, step: 0.1, defaultValue: 1 },
  granularityParam({ min: 0.6 }),
];

const TAU = Math.PI * 2;
/** The school is seen at a slant, so its rings are flattened. */
const SLANT = 0.8;

/** Half the body height along the fish, from nose (0) to tail root (1). */
const PROFILE = [0, 0.05, 0.078, 0.094, 0.1, 0.098, 0.088, 0.072, 0.052, 0.034, 0.024];

interface Sardine {
  radius: number;
  angle: number;
  length: number;
  back: string;
  belly: string;
  stripe: string;
  far: boolean;
  /** Side to side bend of the tail. */
  flick: number;
}

/** One fish whose body bends along its ring. The back faces away from the eye. */
function drawSardine(ctx: CanvasRenderingContext2D, fish: Sardine, turn: number, lean: number, gapColor: string): void {
  const { radius, angle, length, flick } = fish;
  const at = (along: number, out: number): [number, number] => {
    const distance = (0.5 - along) * length;
    const r = radius - distance * Math.sin(lean) + (out + flick * along * along * 0.07) * length;
    const theta = angle + (turn * distance * Math.cos(lean)) / radius;
    return [Math.cos(theta) * r, Math.sin(theta) * r];
  };
  const last = PROFILE.length - 1;
  const body = () => {
    ctx.beginPath();
    PROFILE.forEach((half, i) => ctx.lineTo(...at((i / last) * 0.84, half)));
    ctx.quadraticCurveTo(...at(0.88, 0.03), ...at(1.03, 0.115));
    ctx.quadraticCurveTo(...at(0.93, 0.01), ...at(1.02, -0.105));
    ctx.quadraticCurveTo(...at(0.88, -0.03), ...at(0.84, -PROFILE[last]));
    for (let i = last - 1; i >= 0; i--) ctx.lineTo(...at((i / last) * 0.84, -PROFILE[i]));
    ctx.closePath();
  };

  if (fish.far) {
    ctx.fillStyle = fish.back;
    body();
    ctx.fill();
    return;
  }

  // Fins sit behind the body.
  ctx.fillStyle = fish.back;
  ctx.beginPath();
  ctx.moveTo(...at(0.36, 0.08));
  ctx.quadraticCurveTo(...at(0.45, 0.18), ...at(0.54, 0.155));
  ctx.lineTo(...at(0.52, 0.07));
  ctx.moveTo(...at(0.5, -0.08));
  ctx.quadraticCurveTo(...at(0.57, -0.15), ...at(0.63, -0.135));
  ctx.lineTo(...at(0.62, -0.05));
  ctx.fill();

  body();
  ctx.strokeStyle = gapColor;
  ctx.lineWidth = length * 0.035;
  ctx.stroke();
  ctx.fillStyle = fish.back;
  ctx.fill();

  // Pale belly, from the mouth to the tail root.
  ctx.fillStyle = fish.belly;
  ctx.beginPath();
  ctx.moveTo(...at(0.02, -0.012));
  for (let i = 1; i < last; i++) ctx.lineTo(...at((i / last) * 0.84, -PROFILE[i] * 0.8));
  for (let i = last - 1; i > 2; i--) ctx.lineTo(...at((i / last) * 0.84, PROFILE[i] * 0.12));
  ctx.lineTo(...at(0.2, -0.03));
  ctx.closePath();
  ctx.fill();

  // Flank stripe and the row of spots that marks a sardine.
  ctx.strokeStyle = fish.stripe;
  ctx.lineCap = 'round';
  ctx.lineWidth = length * 0.02;
  ctx.beginPath();
  ctx.moveTo(...at(0.25, 0.034));
  for (let i = 4; i < last; i++) ctx.lineTo(...at((i / last) * 0.84, 0.036 - i * 0.0018));
  ctx.stroke();
  ctx.fillStyle = fish.back;
  ctx.beginPath();
  for (let i = 0; i < 5; i++) {
    const [x, y] = at(0.3 + i * 0.09, -0.016);
    const r = length * (0.013 - i * 0.0012);
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, TAU);
  }
  ctx.fill();

  // Gill and eye.
  ctx.strokeStyle = fish.belly;
  ctx.lineWidth = length * 0.014;
  ctx.beginPath();
  ctx.moveTo(...at(0.185, 0.062));
  ctx.quadraticCurveTo(...at(0.235, 0.01), ...at(0.19, -0.045));
  ctx.stroke();
  const [eyeX, eyeY] = at(0.1, 0.014);
  ctx.fillStyle = fish.belly;
  ctx.beginPath();
  ctx.arc(eyeX, eyeY, length * 0.024, 0, TAU);
  ctx.fill();
  ctx.fillStyle = fish.back;
  ctx.beginPath();
  ctx.arc(eyeX, eyeY, length * 0.012, 0, TAU);
  ctx.fill();
}

// scheme-mode: semantic — bg + all fgColors from palette
export const sardineSchoolSwirl: PatternGenerator = {
  name: 'sardine-school-swirl',
  displayName: 'Sardine School Swirl',
  description:
    'A dense school of striped sardines turns as one around a calm empty eye, small fish deep inside and large ones at the rim. Ocean, bait ball, vortex of fish.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const fishSize = getParam(options, paramDefs, 'fishSize');
    const swirl = getParam(options, paramDefs, 'swirl');
    const eyeSize = getParam(options, paramDefs, 'eyeSize');
    const granularity = getParam(options, paramDefs, 'granularity');

    const unit = Math.min(width, height) / granularity;
    const scene = forkRand(rand);
    const seed = Math.floor(rand() * 4294967296);
    const turn = scene() < 0.5 ? 1 : -1;
    const slantAngle = (scene() - 0.5) * 0.9;
    const offsetX = (scene() - 0.5) * 0.7;
    const offsetY = (scene() - 0.5) * 0.24;
    const wave = scene() * TAU;
    const lean = swirl * 0.75;
    const eye = 0.17 * eyeSize;

    const byContrast = [...fgColors].sort((a, b) => contrastRatio(b, bg) - contrastRatio(a, bg));
    const schoolColors = byContrast.slice(0, Math.max(1, Math.ceil(byContrast.length * 0.4)));
    const accents = byContrast.slice(schoolColors.length);

    const reach = (Math.hypot(width, height) / 2 / unit + Math.hypot(offsetX, offsetY) + 0.2) / SLANT;
    /** Fish length by distance from the centre: small and deep near the eye, large at the rim. */
    const lengthAt = (radius: number) => fishSize * (0.095 + 0.17 * Math.min(1, Math.max(0, (radius - eye) / 0.72)));

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.translate(offsetX, offsetY);
    ctx.rotate(slantAngle);
    ctx.scale(1, SLANT);

    /** Is any part of a fish at this place on the canvas? */
    const visible = (radius: number, angle: number, length: number) => {
      const x = Math.cos(angle) * radius;
      const y = Math.sin(angle) * radius * SLANT;
      const cx = (x * Math.cos(slantAngle) - y * Math.sin(slantAngle) + offsetX) * unit;
      const cy = (x * Math.sin(slantAngle) + y * Math.cos(slantAngle) + offsetY) * unit;
      const margin = length * unit * 1.2;
      return Math.abs(cx) < width / 2 + margin && Math.abs(cy) < height / 2 + margin;
    };

    const drawRings = (far: boolean) => {
      let radius = eye + (far ? 0.005 : 0.03);
      for (let ring = 0; radius < reach; ring++) {
        const random = createRandom(seed ^ Math.imul(ring + (far ? 5003 : 1), 73856093));
        const length = lengthAt(radius) * (far ? 0.8 : 1);
        const count = Math.max(5, Math.floor((TAU * radius) / (length * 1.13 * Math.cos(lean) + length * 0.24 * Math.sin(lean))));
        const start = random() * TAU;
        for (let i = 0; i < count; i++) {
          const angle = start + ((i + (random() - 0.5) * 0.34) / count) * TAU;
          const wobble = 1 + 0.05 * Math.sin(angle * 2 + wave) + 0.03 * Math.sin(angle * 3 - wave);
          const r = radius * wobble + (random() - 0.5) * length * 0.09;
          const scale = 0.88 + random() * 0.2;
          const colorPick = random();
          const accentPick = random();
          const flick = random() * 2 - 1;
          const absent = random() < (far ? 0.3 : 0.05);
          if (absent || !visible(r, angle, length)) continue;
          const back =
            accents.length > 0 && colorPick > 0.86
              ? accents[Math.floor(accentPick * accents.length)]
              : schoolColors[Math.floor(Math.pow(colorPick / 0.87, 1.6) * schoolColors.length) % schoolColors.length];
          const belly = lerpColor(bg, back, 0.1);
          drawSardine(
            ctx,
            {
              radius: r,
              angle,
              length: length * scale,
              back: far ? lerpColor(bg, schoolColors[0], 0.24) : back,
              belly,
              stripe: contrastingColor(back, [accents[Math.floor(accentPick * accents.length)] ?? belly, belly]),
              far,
              flick,
            },
            turn,
            lean,
            bg,
          );
        }
        radius += length * (0.27 + 0.4 * Math.sin(lean));
      }
    };
    drawRings(true);
    drawRings(false);
    ctx.restore();
  },
};
