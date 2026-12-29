import os from 'node:os';
import path from 'node:path';
import {
  fetchBiliAround,
  fetchBiliPageWindow,
  searchBiliVideosWithMeta,
} from './bili-ingest.ts';

function resolveDataDir(): string {
  const envDir =
    process.env.PLUGIN_DATA?.trim() ||
    process.env.ENKYKLIOS_DATA_DIR?.trim() ||
    process.env.LEARN_COMPASS_DATA_DIR?.trim();
  if (envDir) return envDir;
  return path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'enkyklios');
}

function parseArgs(argv: string[]): { positionals: string[]; flags: Record<string, string> } {
  const positionals: string[] = [];
  const flags: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const eqIdx = token.indexOf('=');
      if (eqIdx !== -1) {
        flags[token.slice(2, eqIdx)] = token.slice(eqIdx + 1);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = 'true';
        }
      }
    } else {
      positionals.push(token);
    }
  }
  return { positionals, flags };
}

function writeJson(data: unknown): void {
  process.stdout.write(JSON.stringify(data) + '\n');
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.floor(n);
}

async function main(): Promise<void> {
  const { positionals, flags } = parseArgs(process.argv.slice(2));
  const cmd = positionals[0];
  const dataDir = flags['data-dir']?.trim() || resolveDataDir();

  if (cmd === 'search') {
    const query = positionals.slice(1).join(' ').trim();
    if (!query) {
      writeJson({ ok: false, error: '用法: node dist/bili-cli.mjs search "<关键词>" [--limit 5]' });
      process.exitCode = 1;
      return;
    }
    const limit = Math.min(20, parsePositiveInt(flags.limit, 5));
    const res = await searchBiliVideosWithMeta(query, {
      dataDir,
      limit,
      archetype: flags.archetype,
    });
    if (res.error) {
      writeJson({
        ok: false,
        query,
        count: 0,
        results: [],
        error: res.error,
        ...(res.code !== undefined ? { code: res.code } : {}),
      });
      process.exitCode = 1;
      return;
    }
    writeJson({ ok: true, query, count: res.items.length, results: res.items });
    return;
  }

  if (cmd === 'fetch') {
    const bvidOrUrl = positionals[1]?.trim();
    if (!bvidOrUrl) {
      writeJson({ ok: false, error: '用法: node dist/bili-cli.mjs fetch <bvid> [--p 1] [--range 00:00-08:00]' });
      process.exitCode = 1;
      return;
    }
    const page = parsePositiveInt(flags.p, 1);
    const range = flags.range?.trim() || undefined;
    const digest = await fetchBiliPageWindow(dataDir, { bvidOrUrl, page, timeRange: range });
    writeJson({
      ok: true,
      bvid: digest.bvid,
      page: digest.page,
      ...(digest.partTitle ? { partTitle: digest.partTitle } : {}),
      title: digest.title,
      author: digest.author,
      url: digest.url,
      ...(digest.timeRange ? { timeRange: digest.timeRange } : {}),
      ...(digest.totalDurationSec !== undefined ? { totalDurationSec: digest.totalDurationSec } : {}),
      ...(digest.nextTimeRange ? { nextTimeRange: digest.nextTimeRange } : {}),
      sourceKind: digest.sourceKind,
      transcript: digest.transcript,
      ...(digest.note ? { note: digest.note } : {}),
    });
    return;
  }

  if (cmd === 'around') {
    const bvidOrUrl = positionals[1]?.trim();
    const at = positionals[2]?.trim();
    if (!bvidOrUrl || !at) {
      writeJson({ ok: false, error: '用法: node dist/bili-cli.mjs around <bvid> <mm:ss|sec> [--p 1] [--radius 90]' });
      process.exitCode = 1;
      return;
    }
    const page = parsePositiveInt(flags.p, 1);
    const radiusSec = parsePositiveInt(flags.radius, 90);
    const result = await fetchBiliAround(dataDir, { bvidOrUrl, at, page, radiusSec });
    writeJson({ ok: true, ...result });
    return;
  }

  writeJson({
    ok: false,
    error: '用法: node dist/bili-cli.mjs <search|fetch|around> ...',
  });
  process.exitCode = 1;
}

main().catch((err) => {
  writeJson({ ok: false, error: err instanceof Error ? err.message : String(err) });
  process.exitCode = 1;
});
