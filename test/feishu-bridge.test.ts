import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type * as larkTypes from '@larksuiteoapi/node-sdk';
import { StoreManager } from '../src/store.ts';
import { loadFeishuStatus } from '../src/store/board.ts';
import {
  downloadImageResource,
  handleQuickCommand,
  loadFeishuConfig,
  resetFeishuBridgeRuntimeState,
  setFeishuBridgeRuntimeState,
} from '../src/feishu-bridge.ts';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function saveFeishuEnv() {
  return {
    FEISHU_APP_ID: process.env.FEISHU_APP_ID,
    FEISHU_APP_SECRET: process.env.FEISHU_APP_SECRET,
    FEISHU_ALLOWED_OPEN_IDS: process.env.FEISHU_ALLOWED_OPEN_IDS,
  };
}

function restoreFeishuEnv(saved: ReturnType<typeof saveFeishuEnv>) {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

describe('Feishu bridge helpers & runtime status', () => {
  it('loads config from env and feishu.json with validation and stderr logging', () => {
    const dir = makeTempDir('enkyklios-feishu-cfg-');
    const savedEnv = saveFeishuEnv();
    const stderrChunks: string[] = [];
    const writeSpy = mock.method(
      process.stderr,
      'write',
      (chunk: string | Uint8Array): boolean => {
        stderrChunks.push(String(chunk));
        return true;
      }
    );

    try {
      delete process.env.FEISHU_APP_ID;
      delete process.env.FEISHU_APP_SECRET;
      delete process.env.FEISHU_ALLOWED_OPEN_IDS;

      // No config
      assert.equal(loadFeishuConfig(dir), null);

      // Valid feishu.json with whitespace trimming & allowedOpenIds
      const cfgPath = path.join(dir, 'feishu.json');
      fs.writeFileSync(
        cfgPath,
        JSON.stringify({
          appId: '  cli_0123456789abcdef  ',
          appSecret: '  secret_abc  ',
          allowedOpenIds: ['ou_1', 'ou_2'],
        }),
        'utf8'
      );
      assert.deepEqual(loadFeishuConfig(dir), {
        appId: 'cli_0123456789abcdef',
        appSecret: 'secret_abc',
        enabled: true,
        allowedOpenIds: ['ou_1', 'ou_2'],
      });

      // Disabled in feishu.json
      fs.writeFileSync(
        cfgPath,
        JSON.stringify({
          appId: 'cli_0123456789abcdef',
          appSecret: 'secret_abc',
          enabled: false,
        }),
        'utf8'
      );
      assert.equal(loadFeishuConfig(dir), null);

      // Missing fields
      fs.writeFileSync(cfgPath, JSON.stringify({ appId: 'cli_only' }), 'utf8');
      assert.equal(loadFeishuConfig(dir), null);

      // Malformed JSON logs to stderr and returns null
      fs.writeFileSync(cfgPath, '{bad json', 'utf8');
      assert.equal(loadFeishuConfig(dir), null);
      assert.ok(stderrChunks.join('').includes('读取 feishu.json 失败'));

      // Env vars override feishu.json
      process.env.FEISHU_APP_ID = '  cli_envoverride00001  ';
      process.env.FEISHU_APP_SECRET = '  env_secret  ';
      process.env.FEISHU_ALLOWED_OPEN_IDS = ' ou_a , ou_b , ';
      assert.deepEqual(loadFeishuConfig(dir), {
        appId: 'cli_envoverride00001',
        appSecret: 'env_secret',
        enabled: true,
        allowedOpenIds: ['ou_a', 'ou_b'],
      });
    } finally {
      writeSpy.mock.restore();
      restoreFeishuEnv(savedEnv);
      resetFeishuBridgeRuntimeState();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('handles quick commands for status, attention, and resume snapshot', () => {
    const emptyDir = makeTempDir('enkyklios-feishu-cmd-empty-');
    const dir = makeTempDir('enkyklios-feishu-cmd-');
    try {
      const emptyStore = new StoreManager(emptyDir, { seedIfEmpty: false });
      emptyStore.load();

      const emptyStatus = handleQuickCommand(emptyStore, '状态');
      assert.ok(emptyStatus && emptyStatus.includes('未选择'));
      assert.ok(emptyStatus.includes('暂无样本'));

      const noDomainSnap = handleQuickCommand(emptyStore, '断点 卡点 / 下一步');
      assert.ok(noDomainSnap && noDomainSnap.includes('当前没有激活的学习领域'));

      const store = new StoreManager(dir, { seedIfEmpty: true });
      store.load();

      // Status aliases
      for (const cmd of ['状态', 'status', '进度']) {
        const reply = handleQuickCommand(store, cmd);
        assert.ok(reply && reply.includes('当前领域'));
        assert.ok(reply.includes('最新注意力'));
      }

      // Attention command (valid & out-of-range)
      const beforeSamples = store.load().attentionSamples.length;
      const att8 = handleQuickCommand(store, '注意力 8');
      assert.ok(att8 && att8.includes('8/10'));
      assert.equal(store.load().attentionSamples.length, beforeSamples + 1);
      assert.equal(store.load().attentionSamples.at(-1)?.score, 8);

      const att4 = handleQuickCommand(store, '4分');
      assert.ok(att4 && att4.includes('4/10'));
      assert.equal(store.load().attentionSamples.at(-1)?.score, 4);

      const att10 = handleQuickCommand(store, '10');
      assert.ok(att10 && att10.includes('10/10'));
      assert.equal(store.load().attentionSamples.at(-1)?.score, 10);

      assert.equal(handleQuickCommand(store, '注意力 0'), null);
      assert.equal(handleQuickCommand(store, '11'), null);

      // Snapshot command with '/', '|', and '｜' separators
      for (const [idx, sep] of ['/', '|', '｜'].entries()) {
        const stuckAt = `卡在步骤-${idx}`;
        const nextStep = `下一步动作-${idx}`;
        const reply = handleQuickCommand(store, `断点 ${stuckAt} ${sep} ${nextStep}`);
        assert.ok(reply && reply.includes('已保存断点快照'));
        const snap = store.load().resumeSnapshot;
        assert.equal(snap?.stuckAt, stuckAt);
        assert.equal(snap?.nextStep, nextStep);
      }

      // Normal text returns null
      assert.equal(handleQuickCommand(store, '今天帮我讲讲特征值'), null);
    } finally {
      fs.rmSync(emptyDir, { recursive: true, force: true });
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('downloads image resources atomically via .tmp file and cleans up on failure', async () => {
    const dir = makeTempDir('enkyklios-feishu-dl-');
    const stderrChunks: string[] = [];
    const writeSpy = mock.method(
      process.stderr,
      'write',
      (chunk: string | Uint8Array): boolean => {
        stderrChunks.push(String(chunk));
        return true;
      }
    );

    try {
      const imgDir = path.join(dir, 'inbox', 'images');
      let seenWritePath = '';
      const imgBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);

      const okClient = {
        im: {
          messageResource: {
            get: async () => ({
              writeFile: async (target: string) => {
                seenWritePath = target;
                fs.writeFileSync(target, imgBytes);
              },
            }),
          },
        },
      } as unknown as larkTypes.Client;

      const outPath = await downloadImageResource(okClient, dir, 'om_msg_12345678', 'img_key_1');
      assert.ok(outPath);
      assert.ok(outPath.endsWith('.jpg'));
      assert.ok(seenWritePath.includes('.tmp.'), `expected .tmp. path, got: ${seenWritePath}`);
      assert.equal(path.dirname(seenWritePath), path.resolve(imgDir));
      assert.deepEqual(fs.readFileSync(outPath), imgBytes);
      assert.deepEqual(
        fs.readdirSync(imgDir).filter((f) => f.includes('.tmp.')),
        []
      );

      // Failure path cleans up partial .tmp file and leaves no .jpg
      const failDir = path.join(dir, 'fail-case');
      const failImgDir = path.join(failDir, 'inbox', 'images');
      const failClient = {
        im: {
          messageResource: {
            get: async () => ({
              writeFile: async (target: string) => {
                fs.writeFileSync(target, Buffer.from('partial'));
                throw new Error('simulated network drop');
              },
            }),
          },
        },
      } as unknown as larkTypes.Client;

      const failedOut = await downloadImageResource(failClient, failDir, 'om_msg_fail9999', 'img_key_2');
      assert.equal(failedOut, null);
      assert.deepEqual(fs.readdirSync(failImgDir), []);
      assert.ok(stderrChunks.join('').includes('下载图片失败'));
    } finally {
      writeSpy.mock.restore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reflects bridge runtime state in loadFeishuStatus', () => {
    const dir = makeTempDir('enkyklios-feishu-status-');
    const savedEnv = saveFeishuEnv();
    try {
      delete process.env.FEISHU_APP_ID;
      delete process.env.FEISHU_APP_SECRET;
      resetFeishuBridgeRuntimeState();

      fs.writeFileSync(
        path.join(dir, 'feishu.json'),
        JSON.stringify({ appId: 'cli_0123456789abcdef', appSecret: 'secret_abc' }),
        'utf8'
      );

      // Configured on disk, bridge not started -> enabled: false
      const notStarted = loadFeishuStatus(dir);
      assert.equal(notStarted.configured, true);
      assert.equal(notStarted.enabled, false);
      assert.equal(notStarted.started, false);
      assert.equal(notStarted.lastError, null);

      // Started for this dataDir -> enabled: true
      setFeishuBridgeRuntimeState({ dataDir: dir, started: true, lastError: null });
      const running = loadFeishuStatus(dir);
      assert.equal(running.configured, true);
      assert.equal(running.enabled, true);
      assert.equal(running.started, true);
      assert.equal(running.lastError, null);

      // Error recorded -> enabled: false, lastError surfaced
      setFeishuBridgeRuntimeState({
        dataDir: dir,
        started: false,
        lastError: 'invalid appId',
      });
      const errored = loadFeishuStatus(dir);
      assert.equal(errored.configured, true);
      assert.equal(errored.enabled, false);
      assert.equal(errored.started, false);
      assert.equal(errored.lastError, 'invalid appId');
    } finally {
      resetFeishuBridgeRuntimeState();
      restoreFeishuEnv(savedEnv);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
