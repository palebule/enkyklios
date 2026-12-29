import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import util from 'node:util';
import pkg from '../package.json' with { type: 'json' };
import { StoreManager } from './store.ts';
import { maybeStartFeishuBridge, stopFeishuBridge } from './feishu-bridge.ts';
import { startDataWatchers } from './watcher.ts';
import { cleanupBiliTempDirs } from './bili-ingest.ts';
import {
  APP_MIME_TYPE,
  APP_RESOURCE_URI,
  TOOL_DEFINITIONS,
  handleToolCall,
} from './tools.ts';

function parseDataDir(argv: string[]): string {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--data-dir=')) {
      const value = arg.slice('--data-dir='.length).trim();
      if (value) return value;
    } else if (arg === '--data-dir' && argv[i + 1]) {
      return argv[i + 1].trim();
    }
  }
  const envDir =
    process.env.PLUGIN_DATA?.trim() ||
    process.env.ENKYKLIOS_DATA_DIR?.trim() ||
    process.env.LEARN_COMPASS_DATA_DIR?.trim();
  if (envDir) return envDir;
  return path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'enkyklios');
}

function loadAppHtml(): string {
  const overridePath = process.env.ENKYKLIOS_APP_HTML?.trim() || process.env.LEARN_COMPASS_APP_HTML?.trim();
  if (overridePath && fs.existsSync(overridePath)) {
    return fs.readFileSync(overridePath, 'utf8');
  }
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidate = path.join(here, 'app.html');
  if (fs.existsSync(candidate)) {
    return fs.readFileSync(candidate, 'utf8');
  }
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>Enkyklios</title></head><body><p>未找到 dist/app.html，请先运行 npm run build。</p></body></html>`;
}

async function main() {
  const writeStderr = (prefix: string) => (...args: unknown[]) => {
    process.stderr.write(`${prefix}${util.format(...args)}\n`);
  };
  console.log = writeStderr('');
  console.info = writeStderr('[info] ');
  console.warn = writeStderr('[warn] ');
  console.debug = writeStderr('[debug] ');

  const dataDir = parseDataDir(process.argv.slice(2));
  const store = new StoreManager(dataDir, { seedIfEmpty: false });
  // Ensure initial store exists (clean empty store on first run)
  store.load();

  const server = new Server(
    {
      name: 'enkyklios',
      version: pkg.version,
    },
    {
      capabilities: {
        tools: {},
        resources: {},
      },
    }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    return {
      tools: TOOL_DEFINITIONS.map((t) => ({
        name: t.name,
        title: t.title,
        description: t.description,
        inputSchema: t.inputSchema,
        ...(t._meta ? { _meta: t._meta } : {}),
      })),
    };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: rawArgs } = request.params;
    const args =
      rawArgs && typeof rawArgs === 'object' ? (rawArgs as Record<string, unknown>) : {};
    return handleToolCall(store, name, args);
  });

  server.setRequestHandler(ListResourcesRequestSchema, async () => {
    return {
      resources: [
        {
          uri: APP_RESOURCE_URI,
          name: 'Enkyklios 独立大黑板',
          description: 'Enkyklios 独立大黑板专属页面（默认展示大黑板，支持墨绿黑板/暖米白笔记纸切换与历史板书翻页）与独立学习工作台（单文件自包含 MCP App）',
          mimeType: APP_MIME_TYPE,
          _meta: {
            ui: {
              prefersBorder: false,
            },
          },
        },
      ],
    };
  });

  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    if (request.params.uri !== APP_RESOURCE_URI) {
      throw new Error(`未知资源 URI: ${request.params.uri}`);
    }
    const html = loadAppHtml();
    return {
      contents: [
        {
          uri: APP_RESOURCE_URI,
          mimeType: APP_MIME_TYPE,
          text: html,
          _meta: {
            ui: {
              prefersBorder: false,
            },
          },
        },
      ],
    };
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);

  // Start lightweight non-blocking directory watchers for visuals/ and inbox/images/.
  const watchers = startDataWatchers(store, dataDir);
  let feishuClient: Awaited<ReturnType<typeof maybeStartFeishuBridge>> = null;
  let shuttingDown = false;
  const cleanupResources = () => {
    shuttingDown = true;
    cleanupBiliTempDirs();
    watchers.close();
    if (feishuClient) {
      const clientToClose = feishuClient;
      feishuClient = null;
      stopFeishuBridge(clientToClose);
    }
  };
  const cleanupAndExit = () => {
    cleanupResources();
    process.exit(0);
  };
  const prevOnClose = transport.onclose;
  transport.onclose = () => {
    cleanupResources();
    prevOnClose?.();
  };
  process.once('SIGINT', cleanupAndExit);
  process.once('SIGTERM', cleanupAndExit);
  process.once('exit', cleanupResources);

  // Optional: start Feishu WebSocket long-connection bridge if configured.
  maybeStartFeishuBridge(store, dataDir)
    .then((wsClient) => {
      if (!wsClient) return;
      if (shuttingDown) {
        stopFeishuBridge(wsClient);
        return;
      }
      feishuClient = wsClient;
    })
    .catch((err) => {
      process.stderr.write(
        `[enkyklios:feishu] 启动飞书桥接失败: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`
      );
    });
}

main().catch((err) => {
  process.stderr.write(`[enkyklios] Fatal error: ${err instanceof Error ? err.stack : String(err)}\n`);
  process.exit(1);
});
