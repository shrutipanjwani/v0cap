import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { defaultReplaySetup, readRecordedReplayRules, replayFills } from './fill-replay.ts';

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      side: { type: 'string', default: defaultReplaySetup.side },
      notional: { type: 'string', default: String(defaultReplaySetup.notionalUsd) },
      'cap-bps': { type: 'string', default: String(defaultReplaySetup.capBps) },
      slices: { type: 'string', default: String(defaultReplaySetup.slices) },
      'interval-ms': { type: 'string', default: String(defaultReplaySetup.intervalMs) },
      'latency-ms': { type: 'string', default: String(defaultReplaySetup.latencyMs) },
      'max-book-age-ms': { type: 'string', default: String(defaultReplaySetup.maxBookAgeMs) },
      out: { type: 'string' },
      help: { type: 'boolean' },
    },
  });

  if (values.help) {
    console.log(`Usage: npm run replay:fills -- <tape.ndjson> [options]
  --side <buy|sell>         Direction (default buy)
  --notional <usd>         Positive gross target at decision midpoint (default 200000)
  --cap-bps <integer>      Fixed price boundary from decision midpoint, 0-100 (default 3)
  --slices <integer>       Number of clips, 2-100 (default 6)
  --interval-ms <integer>  Time between clips, 1-900000 (default 8000)
  --latency-ms <integer>   Delay between order decision and arrival, 0-60000 (default 250)
  --max-book-age-ms <ms>   Maximum age at order arrival, 1-60000 and capped by tape (default 1000)
  --out <file.json>        Save the report without replacing an existing file`);
  } else {
    if (positionals.length !== 1 || (values.side !== 'buy' && values.side !== 'sell')) {
      throw new Error('Provide one tape path and a buy or sell side. Run replay:fills with --help for usage.');
    }
    const root = process.env.INIT_CWD || process.cwd();
    const rules = await readRecordedReplayRules();
    const report = await replayFills(resolve(root, positionals[0]), {
      side: values.side,
      notionalUsd: Number(values.notional),
      capBps: Number(values['cap-bps']),
      slices: Number(values.slices),
      intervalMs: Number(values['interval-ms']),
      latencyMs: Number(values['latency-ms']),
      maxBookAgeMs: Number(values['max-book-age-ms']),
    }, rules);
    const content = `${JSON.stringify(report, null, 2)}\n`;
    if (values.out !== undefined) {
      const path = resolve(root, values.out);
      await writeFile(path, content, { flag: 'wx', mode: 0o600 });
      console.log(path);
    } else {
      process.stdout.write(content);
    }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
