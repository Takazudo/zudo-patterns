import type { PatternGenerator } from '@takazudo/zudo-patterns-sdk';

export const sheetJobTest: PatternGenerator = {
  name: 'sheet-job-test',
  displayName: 'Sheet Job Test',
  description: 'Shows once that the sheet job draws. Reverted in the next commit.',
  generate(ctx, { width, height, rand, colorScheme }) {
    ctx.fillStyle = colorScheme.palette[0];
    ctx.fillRect(0, 0, width, height);
    for (let i = 0; i < 40; i++) {
      ctx.fillStyle = colorScheme.palette[1 + (i % (colorScheme.palette.length - 1))];
      ctx.fillRect(rand() * width, rand() * height, height / 6, height / 6);
    }
  },
};
