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
      env: { ...process.env, ENKYKLIOS_DISABLE_BILI_PREFETCH: '1', ENKYKLIOS_DISABLE_BILI_NETWORK: '1' },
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
  it('passes initialize, tools/list (strictly 4 model-visible + 26 app-only), resources/read, and tool calls', async () => {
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
      assert.equal(appOnly.length, 26);
      assert.ok(appOnly.some((t) => t.name === 'app_import_bili'));
      assert.ok(appOnly.some((t) => t.name === 'app_bili_auth'));
      assert.ok(appOnly.some((t) => t.name === 'app_problem_map'));
      assert.ok(appOnly.some((t) => t.name === 'app_snooze_warmup'));
      assert.ok(appOnly.some((t) => t.name === 'app_update_board_note'));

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
      assert.ok(ctxRes.structuredContent.boardStatus);
      assert.equal(ctxRes.structuredContent.boardStatus.state, 'fresh');
      assert.equal(ctxRes.structuredContent.activeDomain.biliDigest, null);
      assert.ok(ctxRes.structuredContent.activeDomain.conceptMap);
      assert.ok(ctxRes.structuredContent.activeDomain.conceptMap.oneLiner.length > 0);
      assert.equal(ctxRes.structuredContent.activeDomain.parentConcept, '逆矩阵与秩');
      assert.equal(typeof ctxRes.structuredContent.boardStatus.visualCount, 'number');
      assert.equal(typeof ctxRes.structuredContent.boardStatus.pendingInboxCount, 'number');
      for (const q of ctxRes.structuredContent.activeDomain.quizzes) {
        assert.equal('answer' in q, false);
        assert.equal('explanation' in q, false);
      }

      // Exercise save_learning_plan(kind="concept_map") and verify via get_learning_context
      const cmSave = await client.request('tools/call', {
        name: 'save_learning_plan',
        arguments: {
          kind: 'concept_map',
          payload: {
            oneLiner: '烟雾测试主线：基向量驱动矩阵变换。',
            coreConcepts: [
              { id: 'la-c1', name: '基向量', summary: '标准尺子', relations: [{ to: 'la-c4', label: '支撑' }] },
              { id: 'la-c4', name: '逆与秩', summary: '是否可逆' },
            ],
          },
        },
      });
      assert.ok(!cmSave.isError);
      assert.equal(cmSave.structuredContent.coreConceptsCount, 2);
      const cmCtx = await client.request('tools/call', {
        name: 'get_learning_context',
        arguments: {},
      });
      assert.equal(
        cmCtx.structuredContent.activeDomain.conceptMap.oneLiner,
        '烟雾测试主线：基向量驱动矩阵变换。'
      );
      assert.equal(cmCtx.structuredContent.activeDomain.parentConcept, '逆与秩');

      // Exercise app-only tools
      const stateRes = await client.request('tools/call', { name: 'app_get_state', arguments: {} });
      assert.ok(!stateRes.isError);
      assert.equal(stateRes.structuredContent.store.domains.length, 2);
      assert.ok(stateRes.structuredContent.feishuStatus);

      const biliAuthRes = await client.request('tools/call', {
        name: 'app_bili_auth',
        arguments: { action: 'status' },
      });
      assert.ok(!biliAuthRes.isError);
      assert.equal(biliAuthRes.structuredContent.auth.loggedIn, false);
      assert.ok(biliAuthRes.structuredContent.deps);
      assert.equal(typeof biliAuthRes.structuredContent.deps.ytDlp, 'boolean');

      // Exercise app_update_board_note (add -> update -> delete)
      const addNoteRes = await client.request('tools/call', {
        name: 'app_update_board_note',
        arguments: {
          action: 'add',
          kind: 'concept',
          title: '烟测手写板书',
          content: '初始手写内容',
        },
      });
      assert.ok(!addNoteRes.isError);
      assert.equal(addNoteRes.structuredContent.action, 'add');
      assert.ok(addNoteRes.structuredContent.note.id);
      assert.ok(addNoteRes.structuredContent.state);
      const addedNoteId = addNoteRes.structuredContent.note.id;

      const updNoteRes = await client.request('tools/call', {
        name: 'app_update_board_note',
        arguments: {
          action: 'update',
          noteId: addedNoteId,
          kind: 'formula',
          title: '烟测已修改',
          content: '更新后 $A v = \\lambda v$',
        },
      });
      assert.ok(!updNoteRes.isError);
      assert.equal(updNoteRes.structuredContent.note.kind, 'formula');
      assert.equal(updNoteRes.structuredContent.note.title, '烟测已修改');

      const delNoteRes = await client.request('tools/call', {
        name: 'app_update_board_note',
        arguments: {
          action: 'delete',
          noteId: addedNoteId,
        },
      });
      assert.ok(!delNoteRes.isError);
      assert.equal(delNoteRes.structuredContent.deleted, true);

      // Exercise app_save_profile sprintMode toggle & verify get_learning_context
      const sprintOnRes = await client.request('tools/call', {
        name: 'app_save_profile',
        arguments: { profile: { sprintMode: true } },
      });
      assert.ok(!sprintOnRes.isError);
      const sprintCtxRes = await client.request('tools/call', {
        name: 'get_learning_context',
        arguments: {},
      });
      assert.equal(sprintCtxRes.structuredContent.sprintMode, true);
      assert.ok(sprintCtxRes.structuredContent.sprintModeHint);
      const sprintOffRes = await client.request('tools/call', {
        name: 'app_save_profile',
        arguments: { profile: { sprintMode: false } },
      });
      assert.ok(!sprintOffRes.isError);

      const clearBoardRes = await client.request('tools/call', {
        name: 'app_clear_board',
        arguments: { target: 'all' },
      });
      assert.ok(!clearBoardRes.isError);
      assert.ok(clearBoardRes.structuredContent.archivedSnapshotId);

      // Test app_archive_board and app_delete_board_history
      await client.request('tools/call', {
        name: 'open_enkyklios',
        arguments: {
          boardUpdate: {
            mainlineGoal: '历史测试页',
            notes: [{ kind: 'concept', title: '测试', content: '归档内容' }],
          },
        },
      });
      const archiveRes = await client.request('tools/call', {
        name: 'app_archive_board',
        arguments: { clearAfter: true },
      });
      assert.ok(!archiveRes.isError);
      assert.equal(archiveRes.structuredContent.archived, true);
      const snapId = archiveRes.structuredContent.snapshot.id;
      const delHistRes = await client.request('tools/call', {
        name: 'app_delete_board_history',
        arguments: { snapshotId: snapId },
      });
      assert.ok(!delHistRes.isError);
      assert.equal(delHistRes.structuredContent.deleted, true);

      // Test UI takeover app-only tools
      const syncNodeRes = await client.request('tools/call', {
        name: 'app_sync_active_node_to_board',
        arguments: {},
      });
      assert.ok(!syncNodeRes.isError);
      assert.equal(syncNodeRes.structuredContent.synced, true);

      const emptyPullRes = await client.request('tools/call', {
        name: 'app_pull_latest_feishu_photo',
        arguments: {},
      });
      assert.ok(!emptyPullRes.isError);
      assert.equal(emptyPullRes.structuredContent.pulled, false);

      const inboxImgDir = path.join(tmpDir, 'inbox', 'images');
      fs.mkdirSync(inboxImgDir, { recursive: true });
      fs.writeFileSync(path.join(inboxImgDir, 'smoke.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      const pullRes = await client.request('tools/call', {
        name: 'app_pull_latest_feishu_photo',
        arguments: {},
      });
      assert.ok(!pullRes.isError);
      assert.equal(pullRes.structuredContent.pulled, true);
      assert.equal(pullRes.structuredContent.filename, 'smoke.png');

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

      // Exercise Phase 1 trick tools & context fields
      const trickPlanRes = await client.request('tools/call', {
        name: 'save_learning_plan',
        arguments: {
          kind: 'trick',
          payload: {
            tricks: [
              {
                nodeId: 'la-n2',
                kind: 'analogy',
                title: '矩阵就是动作',
                oneLiner: '左乘矩阵等于扭曲整个坐标网格',
                boundary: '仅限线性变换（原点不动）',
                source: '3B1B',
              },
            ],
          },
        },
      });
      assert.ok(!trickPlanRes.isError);
      assert.equal(trickPlanRes.structuredContent.addedTrickIds.length, 1);
      const savedTrickId = trickPlanRes.structuredContent.addedTrickIds[0];

      const commitTrickRes = await client.request('tools/call', {
        name: 'commit_learning_update',
        arguments: {
          trickAdditions: [
            {
              nodeId: 'la-n2',
              kind: 'mnemonic',
              title: '列看基向量',
              oneLiner: '矩阵的每一列就是基向量变换后的去向',
              pinned: true,
            },
            // duplicate should be ignored
            {
              nodeId: 'la-n2',
              kind: 'analogy',
              title: '矩阵就是动作',
              oneLiner: '左乘矩阵等于扭曲整个坐标网格',
            },
          ],
        },
      });
      assert.ok(!commitTrickRes.isError);
      assert.equal(commitTrickRes.structuredContent.tricksAdded, 1);

      const trickCtxRes = await client.request('tools/call', {
        name: 'get_learning_context',
        arguments: {},
      });
      assert.ok(!trickCtxRes.isError);
      assert.ok(trickCtxRes.structuredContent.activeDomain.researchCue);
      assert.equal(typeof trickCtxRes.structuredContent.activeDomain.researchCue.shouldSearch, 'boolean');
      assert.equal(trickCtxRes.structuredContent.activeDomain.tricksCount, 2);
      assert.ok(Array.isArray(trickCtxRes.structuredContent.activeDomain.activeNodeTricks));
      assert.equal(trickCtxRes.structuredContent.activeDomain.pinnedTricks.length, 1);

      const appSaveTrickRes = await client.request('tools/call', {
        name: 'app_save_trick',
        arguments: {
          id: savedTrickId,
          pinned: true,
          status: 'saved',
          boundary: '仅限线性变换，平移需齐次坐标',
        },
      });
      assert.ok(!appSaveTrickRes.isError);
      assert.equal(appSaveTrickRes.structuredContent.created, false);
      assert.equal(appSaveTrickRes.structuredContent.trick.pinned, true);
      assert.ok(appSaveTrickRes.structuredContent.state);

      const pinTrickRes = await client.request('tools/call', {
        name: 'app_pin_trick_to_board',
        arguments: { trickId: savedTrickId },
      });
      assert.ok(!pinTrickRes.isError);
      assert.equal(pinTrickRes.structuredContent.pinned, true);
      assert.equal(pinTrickRes.structuredContent.note.kind, 'trick');
      assert.ok(pinTrickRes.structuredContent.state);

      const delTrickRes = await client.request('tools/call', {
        name: 'app_delete_trick',
        arguments: { trickId: savedTrickId },
      });
      assert.ok(!delTrickRes.isError);
      assert.equal(delTrickRes.structuredContent.deleted, true);
      assert.equal(delTrickRes.structuredContent.totalTricks, 1);
      assert.ok(delTrickRes.structuredContent.state);

      // Exercise Problem Coverage Map end-to-end
      const pmPlanRes = await client.request('tools/call', {
        name: 'save_learning_plan',
        arguments: {
          kind: 'problem_map',
          items: [
            {
              id: 'smoke-pm-1',
              nodeId: 'la-n4',
              conceptTag: '矩阵乘法',
              title: '烟测：先旋转再剪切',
              source: 'homework',
              prompt: '比较 $SR$ 与 $RS$ 的区别。',
              answer: 'SHOULD_BE_STRIPPED',
              explanation: 'SHOULD_BE_STRIPPED',
            },
            {
              // duplicate conceptTag + title should dedup
              conceptTag: '矩阵乘法',
              title: '烟测：先旋转再剪切',
              source: 'past_exam',
              prompt: '比较 $SR$ 与 $RS$ 对单位正方形的影响。',
            },
          ],
        },
      });
      assert.ok(!pmPlanRes.isError);
      assert.deepEqual(pmPlanRes.structuredContent.addedProblemIds, ['smoke-pm-1']);
      assert.equal(pmPlanRes.structuredContent.dedupedCount, 1);

      const pmCtxRes = await client.request('tools/call', {
        name: 'get_learning_context',
        arguments: {},
      });
      assert.ok(!pmCtxRes.isError);
      const pmCtxDomain = pmCtxRes.structuredContent.activeDomain;
      assert.ok(pmCtxDomain.problemCoverage);
      assert.ok(pmCtxDomain.practiceCue);
      assert.equal(typeof pmCtxDomain.problemCoverage.total, 'number');
      assert.equal(typeof pmCtxDomain.problemCoverage.solved, 'number');
      assert.equal(typeof pmCtxDomain.practiceCue.shouldPractice, 'boolean');
      assert.equal(pmCtxDomain.problemCoverage.total, 4);
      assert.equal('answer' in pmCtxDomain.problemCoverage, false);

      const loadPmRes = await client.request('tools/call', {
        name: 'app_problem_map',
        arguments: { action: 'load_to_board', problemId: 'smoke-pm-1' },
      });
      assert.ok(!loadPmRes.isError);
      assert.equal(loadPmRes.structuredContent.loaded, true);
      assert.equal(loadPmRes.structuredContent.problem.status, 'in_progress');
      assert.equal(loadPmRes.structuredContent.activeProblem.problemId, 'smoke-pm-1');

      const updPmWrong = await client.request('tools/call', {
        name: 'commit_learning_update',
        arguments: {
          problemUpdates: [
            { id: 'smoke-pm-1', isCorrect: false, errorReason: '乘序写反' },
          ],
        },
      });
      assert.ok(!updPmWrong.isError);
      assert.equal(updPmWrong.structuredContent.updatedProblems, 1);

      const updPmSolved = await client.request('tools/call', {
        name: 'commit_learning_update',
        arguments: {
          problemUpdates: [{ id: 'smoke-pm-1', isCorrect: true }],
        },
      });
      assert.ok(!updPmSolved.isError);
      assert.equal(updPmSolved.structuredContent.updatedProblems, 1);

      const pmCtxAfter = await client.request('tools/call', {
        name: 'get_learning_context',
        arguments: {},
      });
      assert.equal(pmCtxAfter.structuredContent.activeDomain.problemCoverage.solved, 2);

      // Stringified boardUpdate compatibility (single, double-serialized, and malformed JSON)
      const strOnceRes = await client.request('tools/call', {
        name: 'open_enkyklios',
        arguments: {
          boardUpdate: JSON.stringify({
            mainlineGoal: '字符串化板书测试',
            notes: [{ kind: 'concept', title: '解析兼容', content: '单次序列化 JSON 应正常落板' }],
          }),
        },
      });
      assert.ok(!strOnceRes.isError);
      assert.equal(strOnceRes.structuredContent.boardUpdated, true);

      const doublePayload = JSON.stringify(
        JSON.stringify({
          activeProblem: {
            problemId: 'smoke-str-pm',
            title: '二次序列化例题',
            stem: '计算 2+3。\n参考答案：5\n解析：直接相加。',
            currentStep: '尚未完成推导',
            answer: '5',
            explanation: 'MUST_DROP',
            solution: 'MUST_DROP',
            analysis: 'MUST_DROP',
          },
        })
      );
      const strTwiceRes = await client.request('tools/call', {
        name: 'commit_learning_update',
        arguments: {
          boardUpdate: doublePayload,
        },
      });
      assert.ok(!strTwiceRes.isError);
      assert.equal(strTwiceRes.structuredContent.boardUpdated, true);

      const afterStrState = await client.request('tools/call', { name: 'app_get_state', arguments: {} });
      const activeLa = afterStrState.structuredContent.store.domains.find(
        (d) => d.id === 'domain-linear-algebra'
      );
      assert.equal(activeLa.teachingBoard.activeProblem.title, '二次序列化例题');
      assert.equal('answer' in activeLa.teachingBoard.activeProblem, false);
      assert.equal('explanation' in activeLa.teachingBoard.activeProblem, false);
      assert.equal('solution' in activeLa.teachingBoard.activeProblem, false);
      assert.equal('analysis' in activeLa.teachingBoard.activeProblem, false);
      const syncedStrProb = activeLa.problemMap.find((p) => p.id === 'smoke-str-pm');
      assert.ok(syncedStrProb);
      assert.equal(syncedStrProb.status, 'in_progress');
      assert.doesNotMatch(syncedStrProb.prompt, /参考答案|直接相加/);

      const badBoardRes = await client.request('tools/call', {
        name: 'open_enkyklios',
        arguments: { boardUpdate: '{bad' },
      });
      assert.ok(!badBoardRes.isError);
      assert.equal(badBoardRes.structuredContent.boardUpdated, false);
      assert.ok(Array.isArray(badBoardRes.structuredContent.warnings));
      assert.ok(badBoardRes.structuredContent.warnings.length > 0);

      // Guilt-free warmup + app_snooze_warmup smoke test
      const warmupStateBefore = await client.request('tools/call', { name: 'app_get_state', arguments: {} });
      const warmupList = warmupStateBefore.structuredContent.warmupSuggestions ?? [];
      assert.ok(Array.isArray(warmupList));
      assert.ok(warmupList.length >= 1 && warmupList.length <= 2);
      assert.equal('overdueCount' in warmupStateBefore.structuredContent, false);
      for (const item of warmupList) {
        assert.equal('overdueCount' in item, false);
      }
      const firstWarmup = warmupList[0];
      const snoozeRes = await client.request('tools/call', {
        name: 'app_snooze_warmup',
        arguments: {
          targets: [{ targetKind: firstWarmup.targetKind, targetId: firstWarmup.targetId }],
        },
      });
      assert.ok(!snoozeRes.isError);
      const remainingIds = (snoozeRes.structuredContent.state.warmupSuggestions ?? []).map(
        (w) => w.id
      );
      assert.equal(remainingIds.includes(firstWarmup.id), false);

      // Ensure store.json persisted cleanly
      assert.ok(fs.existsSync(path.join(tmpDir, 'store.json')));
    } finally {
      client.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
