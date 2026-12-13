import { access, constants, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

const volume = process.env.RAILWAY_VOLUME_MOUNT_PATH;
if (!volume || !isAbsolute(volume) || !(await stat(volume)).isDirectory()) {
  throw new Error('Attach the paper data volume before starting the Railway service.');
}
await access(volume, constants.W_OK | constants.X_OK);
const port = Number(process.env.PORT);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Railway must supply a valid PORT.');
process.umask(0o077);
process.env.MARKET_REPS_API_ADDR ??= '0.0.0.0:' + port;
process.env.V0CAP_THESIS_DIR = join(volume, 'theses');
process.env.MARKET_REPS_EVIDENCE_DB = join(volume, 'evidence.sqlite');
await import('./src/server.ts');
