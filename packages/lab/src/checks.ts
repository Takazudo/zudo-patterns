import { fuzzProblems, monoProblems, smallProblems, wideProblems } from './extra-checks.ts';
import { isGranularityParam } from './granularity.ts';
import type { LoadedPattern } from './load-pattern.ts';
import { DARK, LIGHT, TWO_COLORS, TWO_COLORS_DARK } from './palettes.ts';
import {
  differingShare,
  dominantShare,
  isBlank,
  isOpaque,
  measureCalmSpace,
  paramVariants,
  pixelsEqual,
} from './pixels.ts';
import { defaultParams, readPixels, renderPattern, type RenderInput } from './render-pattern.ts';

export const CHECK_SEEDS = ['lab-one', 'lab-two', 'lab-three'] as const;
/** More seeds for the colours, because a wrong index into the palette shows for some seeds only. */
export const COLOR_SEEDS = 40;
/** What every browser and node-canvas read alike. */
const COLOR_FORMS = [
  /^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i,
  /^rgba?\([\d.]+(?:, ?[\d.]+){2,3}\)$/i,
  /^hsla?\(-?[\d.]+(?:(?:, ?| )[\d.]+%){2}(?:, ?[\d.]+)?\)$/i,
  /^transparent$/i,
];
/** Slowest accepted render at 1200x1200 with default settings, best of three runs. */
export const RENDER_LIMIT_MS = 1000;
/** A control has to change at least this share of the pixels for one seed. */
export const MIN_CONTROL_EFFECT = 0.002;
/** No single colour may cover more than this share of a 2-colour render. */
export const MAX_FLAT_SHARE = 0.985;
export const MIN_CALM_SHARE = 0.4;
export const MIN_TITLE_CONTRAST = 4.5;

export type CheckStatus = 'pass' | 'warn' | 'fail';
export interface CheckResult {
  id: string;
  status: CheckStatus;
  detail: string;
}

export interface CheckOptions {
  /** Also require room for a title. For background patterns with a `quietArea` control. */
  calm?: boolean;
  renderLimitMs?: number;
  /** Also look for colours from outside the palette. */
  mono?: boolean;
  /** Also time banners and tall frames. */
  wide?: boolean;
  /** Also look for small pictures that are nearly empty. */
  small?: boolean;
  /** Also try odd sizes and the ends of all sliders. */
  fuzz?: boolean;
  /** Slowest accepted picture in `wide` and `fuzz`. */
  extraLimitMs?: number;
}

const percent = (share: number) => `${(share * 100).toFixed(1)}%`;

export function runChecks(loaded: LoadedPattern, options: CheckOptions = {}): CheckResult[] {
  const { pattern, sources } = loaded;
  const paramDefs = pattern.paramDefs ?? [];
  const defaults = defaultParams(paramDefs);
  const results: CheckResult[] = [];

  /** What is no colour, and the first picture it was in. A canvas ignores it and keeps the colour before. */
  const lostColors = new Map<string, string>();
  const pixels = (input: Partial<RenderInput>) => {
    const { seed = CHECK_SEEDS[0], params = defaults } = input;
    const onColor = (color: unknown) => {
      if (typeof color === 'string' && COLOR_FORMS.some((form) => form.test(color))) return;
      const pinned = Object.keys(params).filter((key) => params[key] !== defaults[key]);
      const picture = [`seed ${seed}`, ...pinned.map((key) => `${key}=${params[key]}`)].join(', ');
      if (!lostColors.has(`${color}`)) lostColors.set(`${color}`, picture);
    };
    return readPixels(
      renderPattern(loaded, {
        width: 256,
        height: 256,
        seed,
        palette: LIGHT.colors,
        params: defaults,
        onColor,
        ...input,
      }),
    );
  };

  /** Run one check. A crash inside it is a failure of that check. */
  const check = (id: string, run: () => Omit<CheckResult, 'id'>) => {
    try {
      results.push({ id, ...run() });
    } catch (error) {
      results.push({ id, status: 'fail', detail: `threw: ${error instanceof Error ? error.message : String(error)}` });
    }
  };
  const verdict = (problems: string[], ok: string, status: CheckStatus = 'fail') =>
    problems.length > 0 ? { status, detail: problems.join('; ') } : { status: 'pass' as const, detail: ok };

  check('source', () => {
    const problems = sources.flatMap(({ path, code }) =>
      [
        { pattern: /\bMath\s*\.\s*random\b/, name: 'Math.random' },
        { pattern: /\b(fill|stroke)Text\b/, name: 'fillText or strokeText' },
      ]
        .filter((rule) => rule.pattern.test(code))
        .map((rule) => `${path} uses ${rule.name}`),
    );
    return verdict(problems, 'no Math.random, no drawn fonts');
  });

  check('granularity', () =>
    verdict(paramDefs.some(isGranularityParam) ? [] : ['no granularity control in paramDefs'], 'control declared'),
  );

  check('deterministic', () => {
    const problems = CHECK_SEEDS.filter((seed) => !pixelsEqual(pixels({ seed }), pixels({ seed })));
    return verdict(problems.map((seed) => `seed ${seed} gives different pixels each time`), 'same input, same pixels');
  });

  check('seeds', () => {
    // A plain tiling may keep its layout, but the seed's own controls and colours have to show.
    const images = CHECK_SEEDS.map((seed) => pixels({ seed, params: undefined }));
    if (differingShare(images[0], images[1]) < MIN_CONTROL_EFFECT || differingShare(images[1], images[2]) < MIN_CONTROL_EFFECT) {
      return { status: 'fail', detail: 'two seeds draw the same picture' };
    }
    const layouts = CHECK_SEEDS.map((seed) => pixels({ seed, palette: TWO_COLORS.colors }));
    const fixed = differingShare(layouts[0], layouts[1]) < MIN_CONTROL_EFFECT;
    return verdict(
      fixed ? ['the arrangement at default settings does not depend on the seed'] : [],
      'each seed draws a different arrangement',
      'warn',
    );
  });

  check('painted', () => {
    const problems: string[] = [];
    for (const [width, height] of [[1200, 630], [600, 600], [64, 64]]) {
      for (const seed of CHECK_SEEDS) {
        const image = pixels({ width, height, seed });
        if (!isOpaque(image)) problems.push(`${width}x${height} ${seed} has transparent pixels`);
        if (isBlank(image, LIGHT.colors[0])) problems.push(`${width}x${height} ${seed} is blank`);
      }
    }
    return verdict(problems, 'opaque and not blank, 64x64 included');
  });

  check('two-colours', () => {
    const problems: string[] = [];
    for (const palette of [TWO_COLORS, TWO_COLORS_DARK]) {
      for (const seed of CHECK_SEEDS) {
        const share = dominantShare(pixels({ width: 600, height: 600, seed, palette: palette.colors }));
        if (share > MAX_FLAT_SHARE) problems.push(`${palette.label}, ${seed}: one flat colour covers ${percent(share)}`);
      }
    }
    return verdict(problems, 'readable with one foreground colour');
  });

  const countedPixels = (seed: string, params: Record<string, number>) => {
    let draws = 0;
    const image = pixels({ seed, params, onDraw: () => draws++ });
    return { image, draws };
  };
  // Filled inside the first control check, so a crash is reported there.
  let baselines: { seed: string; image: Uint8ClampedArray; draws: number }[] | undefined;
  const driftingDraws: string[] = [];
  for (const def of paramDefs) {
    check(`control:${def.key}`, () => {
      baselines ??= CHECK_SEEDS.map((seed) => ({ seed, ...countedPixels(seed, defaults) }));
      let effect = 0;
      const problems: string[] = [];
      const variants = paramVariants(def);
      if (def.type === 'slider') {
        // A looping phase draws the same picture at both ends, so look inside the range too.
        const inside = def.min + Math.round(((def.max - def.min) * 0.3) / def.step) * def.step;
        variants.push({ label: `value=${inside}`, params: { [def.key]: inside } });
      }
      for (const variant of variants) {
        const params = { ...defaults, ...variant.params };
        for (const { seed, ...baseline } of baselines) {
          const { image, draws } = countedPixels(seed, params);
          if (isBlank(image, LIGHT.colors[0])) problems.push(`${variant.label} is blank for ${seed}`);
          effect = Math.max(effect, differingShare(image, baseline.image));
          if (draws !== baseline.draws && !driftingDraws.includes(def.key)) driftingDraws.push(def.key);
        }
      }
      if (effect < MIN_CONTROL_EFFECT) problems.push(`changes only ${percent(effect)} of the image at default settings`);
      return verdict(problems, `changes up to ${percent(effect)} of the image`);
    });
  }

  check('random-draws', () =>
    verdict(
      driftingDraws.map((key) => `"${key}" changes how many random numbers are drawn`),
      'the same number of draws for every control value',
      'warn',
    ),
  );

  check('colours', () => {
    for (let index = 1; index <= COLOR_SEEDS; index++) pixels({ seed: `lab-${index}`, params: undefined });
    const problems = [...lostColors].map(([color, picture]) => `"${color}" is no plain hex, rgb() or hsl() colour (${picture})`);
    if (problems.length > 3) problems.splice(3, Infinity, `${problems.length - 3} more`);
    return verdict(problems, `every colour is readable, ${COLOR_SEEDS} more seeds included`);
  });

  check('speed', () => {
    const limit = options.renderLimitMs ?? RENDER_LIMIT_MS;
    let best = Infinity;
    for (let run = 0; run < 3 && best > limit / 4; run++) {
      const started = performance.now();
      renderPattern(loaded, { width: 1200, height: 1200, seed: CHECK_SEEDS[0], palette: DARK.colors, params: defaults });
      best = Math.min(best, performance.now() - started);
    }
    const detail = `${Math.round(best)} ms at 1200x1200 (limit ${limit} ms)`;
    return { status: best > limit ? 'fail' : 'pass', detail };
  });

  if (options.mono) {
    check('mono', () => verdict(monoProblems(loaded, CHECK_SEEDS), 'only palette hues with grey and one-hue palettes'));
  }
  if (options.wide) {
    check('wide', () => verdict(wideProblems(loaded, options.extraLimitMs), 'banners and tall frames are fast'));
  }
  if (options.small) {
    check('small', () => verdict(smallProblems(loaded, CHECK_SEEDS), 'small pictures stay full, at high granularity too'));
  }
  if (options.fuzz) {
    check('fuzz', () => verdict(fuzzProblems(loaded, options.extraLimitMs), 'odd sizes and slider ends work'));
  }

  if (options.calm) {
    check('calm-space', () => {
      const problems: string[] = [];
      let smallest = 1;
      for (const [width, height] of [[1200, 630], [600, 600]]) {
        for (const palette of [LIGHT, DARK, TWO_COLORS]) {
          for (const seed of CHECK_SEEDS) {
            const calm = measureCalmSpace(pixels({ width, height, seed, palette: palette.colors }), width, height);
            const where = `${width}x${height} ${palette.label} ${seed}`;
            smallest = Math.min(smallest, calm.share);
            if (calm.share < MIN_CALM_SHARE) problems.push(`${where}: only ${percent(calm.share)} calm`);
            if (calm.titleContrast < MIN_TITLE_CONTRAST) {
              problems.push(`${where}: title contrast ${calm.titleContrast.toFixed(1)}`);
            }
          }
        }
      }
      return verdict(problems, `at least ${percent(smallest)} calm, a title stays readable`);
    });
  }
  return results;
}
