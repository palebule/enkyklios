import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_PATH = path.resolve(__dirname, '../dist/server.mjs');

class StdioMcpClient {
  constructor(dataDir) {
    this.proc = spawn('node', [SERVER_PATH, `--data-dir=${dataDir}`], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.nextId = 1;
    this.pending = new Map();
    this.buffer = '';
    this.stderr = '';

    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (chunk) => {
      this.buffer += chunk;
      let idx;
      while ((idx = this.buffer.indexOf('\n')) !== -1) {
        const line = this.buffer.slice(0, idx).trim();
        this.buffer = this.buffer.slice(idx + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.id && this.pending.has(msg.id)) {
            const { resolve, reject } = this.pending.get(msg.id);
            this.pending.delete(msg.id);
            if (msg.error) reject(new Error(JSON.stringify(msg.error)));
            else resolve(msg.result);
          }
        } catch {
          // ignore non-json stdout
        }
      }
    });

    this.proc.stderr.setEncoding('utf8');
    this.proc.stderr.on('data', (chunk) => {
      this.stderr += chunk;
    });
  }

  request(method, params = {}) {
    const id = this.nextId++;
    const payload = { jsonrpc: '2.0', id, method, params };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timeout waiting for ${method}. stderr=${this.stderr}`));
      }, 10000);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.proc.stdin.write(JSON.stringify(payload) + '\n');
    });
  }

  notify(method, params = {}) {
    this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }

  close() {
    this.proc.kill('SIGTERM');
  }
}

describe('MCP Server stdio smoke test', () => {
  it('passes initialize, tools/list (strictly 4 model-visible + 14 app-only), resources/read, and tool calls', async () => {
    assert.ok(fs.existsSync(SERVER_PATH), 'dist/server.mjs must exist (run npm run build first)');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'enkyklios-smoke-'));
    const client = new StdioMcpClient(tmpDir);

    try {
      const init = await client.request('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'smoke-test', version: '1.0.0' },
      });
      assert.equal(init.serverInfo.name, 'enkyklios');
      assert.ok(init.capabilities.tools);
      assert.ok(init.capabilities.resources);
      client.notify('notifications/initialized', {});

      // Verify tools/list
      const { tools } = await client.request('tools/list');
      const modelVisible = tools.filter((t) => {
        const vis = t._meta?.ui?.visibility;
        return !Array.isArray(vis) || vis.length === 0 || vis.includes('model');
      });
      const appOnly = tools.filter((t) => {
        const vis = t._meta?.ui?.visibility;
        return Array.isArray(vis) && vis.length === 1 && vis[0] === 'app';
      });

      assert.deepEqual(
        modelVisible.map((t) => t.name).sort(),
        ['commit_learning_update', 'get_learning_context', 'open_enkyklios', 'save_learning_plan']
      );
      assert.equal(appOnly.length, 14);

      // Verify open_enkyklios entrypoints
      const openTool = tools.find((t) => t.name === 'open_enkyklios');
      assert.equal(openTool._meta.ui.resourceUri, 'ui://enkyklios/app.html');
      const eps = openTool._meta['com.google.antigravity/ui'].entrypoints;
      assert.deepEqual(
        eps.map((e) => e.type).sort(),
        ['aux_pane', 'global']
      );
      assert.ok(eps.every((e) => e.title === 'Enkyklios'));

      // Verify resources/list & resources/read
      const { resources } = await client.request('resources/list');
      assert.equal(resources.length, 1);
      assert.equal(resources[0].uri, 'ui://enkyklios/app.html');
      assert.equal(resources[0].mimeType, 'text/html;profile=mcp-app');

      const readRes = await client.request('resources/read', { uri: 'ui://enkyklios/app.html' });
      assert.equal(readRes.contents.length, 1);
      assert.equal(readRes.contents[0].mimeType, 'text/html;profile=mcp-app');
      const html = readRes.contents[0].text;
      assert.ok(html.length > 1000, 'app.html should contain bundled UI');
      assert.equal(/<script[^>]+src=["']https?:/i.test(html), false, 'no external script src');
      assert.equal(/<link[^>]+href=["']https?:/i.test(html), false, 'no external link href');

      // Default first run is cleanly empty
      const emptyOpen = await client.request('tools/call', { name: 'open_enkyklios', arguments: {} });
      assert.ok(!emptyOpen.isError);
      assert.equal(emptyOpen.structuredContent.activeDomainId, null);

      // Load demo data via app_reset_store
      const resetDemo = await client.request('tools/call', {
        name: 'app_reset_store',
        arguments: { mode: 'demo' },
      });
      assert.ok(!resetDemo.isError);
      assert.equal(resetDemo.structuredContent.domainCount, 2);

      // Exercise open_enkyklios with boardUpdate (auto-open + live board write in one step)
      const openRes = await client.request('tools/call', {
        name: 'open_enkyklios',
        arguments: {
          boardUpdate: {
            mainlineGoal: '理解矩阵乘法作为空间变换',
            notes: [{ kind: 'formula', title: '矩阵乘向量', content: 'A·v = x·î + y·ĵ' }],
          },
        },
      });
      assert.ok(!openRes.isError);
      assert.equal(openRes.structuredContent.activeDomainId, 'domain-linear-algebra');
      assert.equal(openRes.structuredContent.boardUpdated, true);
      assert.equal(openRes.structuredContent.summary.boardNotesCount, 1);

      const boardState = await client.request('tools/call', { name: 'app_get_state', arguments: {} });
      const activeDom = boardState.structuredContent.store.domains.find(
        (d) => d.id === 'domain-linear-algebra'
      );
      assert.equal(activeDom.teachingBoard.mainlineGoal, '理解矩阵乘法作为空间变换');
      assert.equal(activeDom.teachingBoard.notes.length, 1);

      // Exercise get_learning_context (spoiler-free)
      const ctxRes = await client.request('tools/call', {
        name: 'get_learning_context',
        arguments: {},
      });
      assert.ok(!ctxRes.isError);
      assert.equal(ctxRes.structuredContent.domains.length, 2);
      assert.equal(ctxRes.structuredContent.timeCapsules.length, 3);
      for (const q of ctxRes.structuredContent.activeDomain.quizzes) {
        assert.equal('answer' in q, false);
        assert.equal('explanation' in q, false);
      }

      // Exercise app-only tools
      const stateRes = await client.request('tools/call', { name: 'app_get_state', arguments: {} });
      assert.ok(!stateRes.isError);
      assert.equal(stateRes.structuredContent.store.domains.length, 2);
      assert.ok(stateRes.structuredContent.feishuStatus);

      const clearBoardRes = await client.request('tools/call', {
        name: 'app_clear_board',
        arguments: { target: 'all' },
      });
      assert.ok(!clearBoardRes.isError);

      const quizRes = await client.request('tools/call', {
        name: 'app_submit_quiz_answer',
        arguments: { quizId: 'la-q1', userAnswer: 'A' },
      });
      assert.equal(quizRes.structuredContent.result.isCorrect, false);

      const propRes = await client.request('tools/call', {
        name: 'app_decide_proposal',
        arguments: { proposalId: 'prop-demo-focus', decision: 'accept' },
      });
      assert.equal(propRes.structuredContent.applied, true);
      assert.equal(propRes.structuredContent.profile.focusProfile.focusBlockMinutes, 20);

      const reportRes = await client.request('tools/call', {
        name: 'app_export_report',
        arguments: { scope: 'all' },
      });
      assert.match(reportRes.structuredContent.markdown, /Enkyklios · 进度报告/);

      // Ensure store.json persisted cleanly
      assert.ok(fs.existsSync(path.join(tmpDir, 'store.json')));
    } finally {
      client.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
