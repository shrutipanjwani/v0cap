#!/usr/bin/env bun
import { replayPhoenixPaperRound } from './index.ts';

const [directory, ...extra] = process.argv.slice(2);
if (!directory || extra.length || directory === '--help') {
  console.log('Usage: v0cap-replay <recorded Phoenix maker round directory>');
  process.exitCode = directory === '--help' && !extra.length ? 0 : 1;
} else {
  try {
    const { receipt } = await replayPhoenixPaperRound(directory);
    console.log(JSON.stringify(receipt, null, 2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
