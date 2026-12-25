import { createCanvas } from 'canvas';
import { describe, expect, it } from 'vitest';
import { createRandom } from '../index.js';
import {
  blobPoints,
  bristleStroke,
  contrastingColor,
  forkPlaces,
  forkRand,
  hasWarmth,
  nearestHue,
  paperGrain,
  pictureTest,
  tornEdge,
  tossLayout,
  traceClosedPath,
  wobblyPolygon,
  type Point,
  type Rand,
  type TossOptions,
} from '../illustration.js';

const TIERS = [{ radius: 0.16, fill: 0.8 }, { radius: 0.08 }, { radius: 0.025 }];
const BASE: TossOptions = { width: 1200, height: 630, granularity: 1, tiers: TIERS };

function canvas(width = 300, height = 200) {
  const ctx = createCanvas(width, height).getContext('2d') as unknown as CanvasRenderingContext2D;
  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, width, height);
  return ctx;
}
const pixels = (ctx: CanvasRenderingContext2D) => [...ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height).data];
const inked = (ctx: CanvasRenderingContext2D) => pixels(ctx).filter((value, i) => i % 4 === 0 && value !== 128).length;

function countDraws(run: (rand: Rand) => void): number {
  const random = createRandom(7);
  let draws = 0;
  run(() => {
    draws++;
    return random();
  });
  return draws;
}

function area(points: readonly Point[]): number {
  return points.reduce((sum, p, i) => {
    const q = points[(i + 1) % points.length];
    return sum + (p.x * q.y - q.x * p.y) / 2;
  }, 0);
}

const square = (size: number): Point[] => [
  { x: 0, y: 0 },
  { x: size, y: 0 },
  { x: size, y: size },
  { x: 0, y: size },
];

describe('random draws', () => {
  it('each helper draws one number, whatever its options are', () => {
    const line = { from: { x: 0, y: 50 }, to: { x: 300, y: 60 } };
    const path = [{ x: 10, y: 10 }, { x: 150, y: 90 }, { x: 290, y: 40 }];
    const calls: ((rand: Rand) => void)[] = [
      forkRand,
      (rand) => forkPlaces(rand)(4, 7)(),
      (rand) => tossLayout(rand, BASE),
      (rand) => tossLayout(rand, { ...BASE, granularity: 3, tiers: TIERS.slice(1) }),
      (rand) => blobPoints(rand, { x: 0, y: 0, rx: 10, points: 5 }),
      (rand) => blobPoints(rand, { x: 0, y: 0, rx: 10, points: 20 }),
      (rand) => wobblyPolygon(rand, square(40), 0),
      (rand) => wobblyPolygon(rand, square(400), 5),
      (rand) => bristleStroke(canvas(), rand, path, { width: 30, color: '#000000', dryness: 0 }),
      (rand) => bristleStroke(canvas(), rand, path, { width: 0, color: '#000000', dryness: 1 }),
      (rand) => tornEdge(rand, { ...line, roughness: 0, fibreWidth: 0 }),
      (rand) => tornEdge(rand, { ...line, roughness: 9, fibreWidth: 4 }),
      (rand) => paperGrain(canvas(), rand, { width: 300, height: 200, strength: 0 }),
      (rand) => paperGrain(canvas(), rand, { width: 300, height: 200, strength: 0.1 }),
    ];
    expect(calls.map(countDraws)).toEqual(calls.map(() => 1));
  });
});

describe('forkPlaces', () => {
  it('gives every place its own stream and repeats it', () => {
    const at = (seed: number, ...place: number[]) => forkPlaces(createRandom(seed))(...place)();
    expect(at(1, 2, 3)).toBe(at(1, 2, 3));
    const places = [at(1, 2, 3), at(1, 3, 2), at(1, -2, 3), at(1, 2), at(2, 2, 3)];
    expect(new Set(places).size).toBe(places.length);
  });
});

describe('pictureTest', () => {
  it('finds what shows in a turned plane on a wide banner', () => {
    const shows = pictureTest({ width: 1000, height: 100 }, { unit: 50, angle: Math.PI / 2 });
    expect(shows(0, 0, 0)).toBe(true);
    expect(shows(0, -9.9, 0)).toBe(true);
    expect(shows(9.9, 0, 0)).toBe(false);
    expect(shows(1.5, 0, 0.4)).toBe(false);
    expect(shows(1.5, 0, 0.6)).toBe(true);
  });
});

describe('nearestHue', () => {
  it('measures around the colour wheel and avoids greys', () => {
    expect(nearestHue(['#2f7d5b', '#1f4e79', '#d9482b'], 210)).toBe('#1f4e79');
    expect(nearestHue(['#2f7d5b', '#1f4e79', '#cc2244'], 5)).toBe('#cc2244');
    expect(nearestHue(['#7a7f7a', '#d9482b'], 120)).toBe('#d9482b');
    expect(nearestHue(['#777777'], 120)).toBe('#777777');
  });
});

describe('hasWarmth', () => {
  it('needs a red, an orange or a brown that is strong enough', () => {
    expect(hasWarmth(['#1f4e79', '#d9482b'])).toBe(true);
    expect(hasWarmth(['#1f4e79', '#8a5a34'])).toBe(true);
    expect(hasWarmth(['#1f4e79', '#2f7d5b', '#777777'])).toBe(false);
    expect(hasWarmth(['#f7f1e3', '#1f4e79'])).toBe(false);
  });
});

describe('contrastingColor', () => {
  it('takes the first candidate that stands out', () => {
    expect(contrastingColor('#ffffff', ['#fefefe', '#224488', '#000000'])).toBe('#224488');
  });
  it('falls back to the strongest candidate', () => {
    expect(contrastingColor('#777777', ['#787878', '#8a8a8a'])).toBe('#8a8a8a');
  });
});

describe('tossLayout', () => {
  const place = (options: Partial<TossOptions> = {}, seed = 3) =>
    tossLayout(createRandom(seed), { ...BASE, ...options }).map(({ x, y, r, rotation, tier, rand }) => ({
      x,
      y,
      r,
      rotation,
      tier,
      own: rand(),
    }));

  it('repeats for a seed and changes with it', () => {
    expect(place()).toEqual(place());
    expect(place({}, 4)).not.toEqual(place());
  });

  it('keeps the gap between all circles', () => {
    const items = place({ gap: 0.02 });
    for (let i = 0; i < items.length; i++) {
      for (let j = 0; j < i; j++) {
        const free = Math.hypot(items[i].x - items[j].x, items[i].y - items[j].y) - items[i].r - items[j].r;
        expect(free).toBeGreaterThan(0.02 * 630 - 1e-6);
      }
    }
  });

  it('uses every tier, largest first', () => {
    const tiers = place().map((item) => item.tier);
    expect(new Set(tiers)).toEqual(new Set([0, 1, 2]));
    expect(tiers).toEqual([...tiers].sort());
  });

  it.each([
    [400, 400],
    [1200, 630],
    [1500, 500],
    [2000, 300],
    [300, 900],
  ])('shows the same arrangement at twice the size and granularity (%ix%i)', (width, height) => {
    const inside = (scale: number, seed: number) =>
      place({ width: width * scale, height: height * scale, granularity: scale }, seed)
        .map((item) => ({ ...item, x: item.x - (width * scale) / 2, y: item.y - (height * scale) / 2 }))
        .filter((item) => Math.abs(item.x) < width / 2 && Math.abs(item.y) < height / 2)
        .map((item) => [item.tier, item.x, item.y, item.r, item.own].map((value) => value.toFixed(4)).join())
        .sort();
    for (let seed = 0; seed < 12; seed++) {
      expect(inside(1, seed).length).toBeGreaterThan(10);
      expect(inside(2, seed)).toEqual(inside(1, seed));
    }
  });

  it('keeps out of refused places and still fills the rest', () => {
    const items = place({ accept: (x) => x > 600 });
    expect(items.length).toBeGreaterThan(20);
    expect(items.every((item) => item.x > 600)).toBe(true);
  });

  it('stays bounded at the smallest size and the highest granularity', () => {
    expect(place({ width: 64, height: 64, granularity: 5 }).length).toBeLessThan(400);
    expect(place({ width: 64, height: 64 }).length).toBeGreaterThan(5);
  });
});

describe('closed shapes', () => {
  it('bends polygon edges both ways and keeps the corners', () => {
    const areas = Array.from({ length: 200 }, (_, seed) => {
      const points = wobblyPolygon(createRandom(seed), square(100), 6);
      for (const corner of square(100)) expect(points).toContainEqual(corner);
      return area(points);
    });
    const average = areas.reduce((sum, value) => sum + value, 0) / areas.length;
    expect(Math.abs(average - 10_000)).toBeLessThan(150);
    expect(Math.max(...areas)).toBeGreaterThan(10_100);
    expect(Math.min(...areas)).toBeLessThan(9_900);
  });

  it('draws a filled blob', () => {
    const ctx = canvas();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    traceClosedPath(ctx, blobPoints(createRandom(2), { x: 150, y: 100, rx: 60, ry: 40 }));
    ctx.fill();
    const expected = Math.PI * 60 * 40;
    expect(inked(ctx)).toBeGreaterThan(expected * 0.6);
    expect(inked(ctx)).toBeLessThan(expected * 1.4);
  });
});

describe('bristleStroke', () => {
  const stroke = (dryness: number) => {
    const ctx = canvas();
    bristleStroke(ctx, createRandom(5), [{ x: 20, y: 100 }, { x: 280, y: 100 }], { width: 60, color: '#ffffff', dryness });
    return ctx;
  };
  const inkBetween = (ctx: CanvasRenderingContext2D, from: number, to: number) => {
    const { data } = ctx.getImageData(from, 0, to - from, 200);
    let count = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i] > 200) count++;
    return count;
  };

  it('lays down less ink when dry', () => {
    expect(inked(stroke(1))).toBeLessThan(inked(stroke(0)) * 0.8);
  });
  it('starts loaded and ends in streaks', () => {
    const ctx = stroke(0.7);
    expect(inkBetween(ctx, 180, 260)).toBeLessThan(inkBetween(ctx, 40, 120) * 0.7);
  });
  it('restores the canvas state', () => {
    const ctx = canvas();
    ctx.lineWidth = 3;
    bristleStroke(ctx, createRandom(1), [{ x: 0, y: 0 }, { x: 50, y: 50 }], { width: 10, color: '#ffffff' });
    expect(ctx.lineWidth).toBe(3);
  });
});

describe('tornEdge', () => {
  it('runs from end to end with the fibre above a left-to-right tear', () => {
    const tear = tornEdge(createRandom(9), { from: { x: 0, y: 50 }, to: { x: 300, y: 50 }, roughness: 10, fibreWidth: 5 });
    expect(tear.edge[0].x).toBe(0);
    expect(tear.edge.at(-1)?.x).toBe(300);
    tear.edge.forEach((point, i) => {
      expect(Math.abs(point.y - 50)).toBeLessThan(12);
      expect(tear.fibre[i].y).toBeLessThan(point.y);
    });
    expect(new Set(tear.edge.map((point) => point.y.toFixed(2))).size).toBeGreaterThan(20);
  });
});

describe('paperGrain', () => {
  it('varies the lightness a little, keeps the average and stays opaque', () => {
    const ctx = canvas();
    paperGrain(ctx, createRandom(4), { width: 300, height: 200, strength: 0.1 });
    const data = pixels(ctx);
    const reds = data.filter((_, i) => i % 4 === 0);
    expect(Math.abs(reds.reduce((sum, value) => sum + value, 0) / reds.length - 128)).toBeLessThan(2);
    expect(Math.max(...reds) - Math.min(...reds)).toBeGreaterThan(20);
    expect(data.every((value, i) => i % 4 !== 3 || value === 255)).toBe(true);
  });
});
