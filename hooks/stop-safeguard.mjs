import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const distEntry = path.resolve(here, '../dist/stop-safeguard.mjs');

try {
  const mod = await import(pathToFileURL(distEntry).href);
  if (typeof mod.runStopSafeguard === 'function') {
    mod.runStopSafeguard();
  }
} catch {
  // Always fail-open so Stop hook never breaks the session.
}

process.stdout.write('{"decision":"allow"}\n');
process.exit(0);
