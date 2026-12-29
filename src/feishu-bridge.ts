import fs from 'node:fs';
import path from 'node:path';
import type * as larkTypes from '@larksuiteoapi/node-sdk';
import type { StoreManager } from './store.ts';
import { evaluateAttention } from './analytics.ts';
import { buildAtomicTempPath } from './store/atomic-fs.ts';

export interface FeishuBridgeRuntimeState {
  started: boolean;
  lastError: string | null;
  dataDir: string | null;
}

const feishuRuntimeState: FeishuBridgeRuntimeState = {
  started: false,
  lastError: null,
  dataDir: null,
};

export function getFeishuBridgeRuntimeState(): Readonly<FeishuBridgeRuntimeState> {
  return { ...feishuRuntimeState };
}

export function setFeishuBridgeRuntimeState(patch: Partial<FeishuBridgeRuntimeState>): void {
  if (typeof patch.started === 'boolean') feishuRuntimeState.started = patch.started;
  if (patch.lastError !== undefined) feishuRuntimeState.lastError = patch.lastError;
  if (patch.dataDir !== undefined) {
    feishuRuntimeState.dataDir = patch.dataDir === null ? null : path.resolve(patch.dataDir);
  }
}

export function resetFeishuBridgeRuntimeState(): void {
  feishuRuntimeState.started = false;
  feishuRuntimeState.lastError = null;
  feishuRuntimeState.dataDir = null;
}

export function stopFeishuBridge(wsClient: larkTypes.WSClient | null | undefined): void {
  feishuRuntimeState.started = false;
  if (!wsClient) return;
  try {
    wsClient.close({ force: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    feishuRuntimeState.lastError = message;
    process.stderr.write(`[enkyklios:feishu] 关闭 WebSocket 连接失败: ${message}\n`);
  }
}

export interface FeishuConfig {
  appId: string;
  appSecret: string;
  enabled?: boolean;
  allowedOpenIds?: string[];
}

export interface InboxItem {
  id: string;
  source: 'feishu';
  kind: 'image' | 'text' | 'file';
  createdAt: string;
  senderOpenId?: string;
  chatId?: string;
  text?: string;
  filePath?: string;
  domainId?: string;
}

export function loadFeishuConfig(dataDir: string): FeishuConfig | null {
  const envId = process.env.FEISHU_APP_ID?.trim();
  const envSecret = process.env.FEISHU_APP_SECRET?.trim();
  if (envId && envSecret) {
    const allowed = process.env.FEISHU_ALLOWED_OPEN_IDS
      ?.split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    return {
      appId: envId,
      appSecret: envSecret,
      enabled: true,
      ...(allowed && allowed.length > 0 ? { allowedOpenIds: allowed } : {}),
    };
  }

  const configPath = path.join(dataDir, 'feishu.json');
  if (!fs.existsSync(configPath)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf8')) as Partial<FeishuConfig>;
    if (raw.enabled === false) return null;
    if (!raw.appId || !raw.appSecret) return null;
    return {
      appId: raw.appId.trim(),
      appSecret: raw.appSecret.trim(),
      enabled: true,
      ...(Array.isArray(raw.allowedOpenIds) ? { allowedOpenIds: raw.allowedOpenIds } : {}),
    };
  } catch (err) {
    process.stderr.write(`[enkyklios:feishu] 读取 feishu.json 失败: ${String(err)}\n`);
    return null;
  }
}

function appendInboxItem(dataDir: string, item: InboxItem): void {
  const inboxDir = path.join(dataDir, 'inbox');
  fs.mkdirSync(inboxDir, { recursive: true });
  const jsonlPath = path.join(inboxDir, 'items.jsonl');
  fs.appendFileSync(jsonlPath, `${JSON.stringify(item)}\n`, 'utf8');
}

async function sendTextReply(
  client: larkTypes.Client,
  chatId: string,
  text: string
): Promise<void> {
  try {
    await client.im.message.create({
      params: { receive_id_type: 'chat_id' },
      data: {
        receive_id: chatId,
        msg_type: 'text',
        content: JSON.stringify({ text }),
      },
    });
  } catch (err) {
    process.stderr.write(`[enkyklios:feishu] 回复消息失败: ${String(err)}\n`);
  }
}

export async function downloadImageResource(
  client: larkTypes.Client,
  dataDir: string,
  messageId: string,
  imageKey: string
): Promise<string | null> {
  let tmpPath: string | null = null;
  try {
    const res = await client.im.messageResource.get({
      path: {
        message_id: messageId,
        file_key: imageKey,
      },
      params: { type: 'image' },
    });
    const imgDir = path.join(dataDir, 'inbox', 'images');
    fs.mkdirSync(imgDir, { recursive: true });
    const safeTs = new Date().toISOString().replace(/[:.]/g, '-');
    const outPath = path.join(imgDir, `${safeTs}-${messageId.slice(-8)}.jpg`);
    tmpPath = buildAtomicTempPath(outPath);
    await res.writeFile(tmpPath);
    fs.renameSync(tmpPath, outPath);
    tmpPath = null;
    return outPath;
  } catch (err) {
    if (tmpPath) {
      try {
        if (fs.existsSync(tmpPath)) {
          fs.unlinkSync(tmpPath);
        }
      } catch {
        // ignore secondary cleanup error
      }
    }
    process.stderr.write(`[enkyklios:feishu] 下载图片失败: ${String(err)}\n`);
    return null;
  }
}

export function handleQuickCommand(store: StoreManager, text: string): string | null {
  const trimmed = text.trim();

  // 1) 状态查询
  if (/^(状态|status|进度)$/i.test(trimmed)) {
    const state = store.load();
    const active = state.domains.find((d) => d.id === state.activeDomainId);
    const latestAtt = state.attentionSamples[state.attentionSamples.length - 1];
    const snap = state.resumeSnapshot;
    const lines = [
      `📍 当前领域：${active ? `${active.icon} ${active.name}` : '未选择'}`,
      latestAtt
        ? `🧠 最新注意力：${latestAtt.score}/10（${evaluateAttention(latestAtt.score).label}）`
        : '🧠 最新注意力：暂无样本',
    ];
    if (snap) {
      lines.push(`⏸️ 上次断点：${snap.stuckAt}`);
      lines.push(`➡️ 下一步：${snap.nextStep}`);
    }
    return lines.join('\n');
  }

  // 2) 注意力打分（例："注意力 6" 或 "4分"）
  const attMatch = trimmed.match(/^(?:注意力\s*)?([1-9]|10)\s*分?$/);
  if (attMatch) {
    const score = Number(attMatch[1]);
    const state = store.load();
    store.logAttention({
      score,
      trigger: 'manual',
      domainId: state.activeDomainId ?? undefined,
      note: '来自飞书手机端快评',
    });
    const advice = evaluateAttention(score);
    return [
      `已记录注意力：${score}/10（${advice.label}）`,
      `策略：${advice.strategy}`,
      `休息建议：${advice.restAction}`,
    ].join('\n');
  }

  // 3) 断点暂存（例："断点 卡在跳闪 / 下次离墙 1.5 米拍"）
  const snapMatch = trimmed.match(/^断点\s+([^/｜|]+?)\s*[/｜|]\s*(.+)$/);
  if (snapMatch) {
    const stuckAt = snapMatch[1].trim();
    const nextStep = snapMatch[2].trim();
    const state = store.load();
    if (!state.activeDomainId) {
      return '当前没有激活的学习领域，请先在电脑面板选择一个领域。';
    }
    store.logAttention({
      score: state.attentionSamples[state.attentionSamples.length - 1]?.score ?? 5,
      trigger: 'switch-away',
      domainId: state.activeDomainId,
      resumeSnapshot: {
        stuckAt,
        nextStep,
      },
      note: '来自飞书断点暂存',
    });
    return `已保存断点快照 ✅\n卡在：${stuckAt}\n下一步：${nextStep}`;
  }

  return null;
}

export async function startFeishuBridge(
  store: StoreManager,
  dataDir: string,
  config: FeishuConfig
): Promise<larkTypes.WSClient> {
  feishuRuntimeState.dataDir = path.resolve(dataDir);
  feishuRuntimeState.started = false;
  feishuRuntimeState.lastError = null;

  try {
    const lark = await import('@larksuiteoapi/node-sdk');
    const stderrLogger = {
      error: (...args: unknown[]) => {
        process.stderr.write(`[enkyklios:feishu:error] ${args.map(String).join(' ')}\n`);
      },
      warn: (...args: unknown[]) => {
        process.stderr.write(`[enkyklios:feishu:warn] ${args.map(String).join(' ')}\n`);
      },
      info: (...args: unknown[]) => {
        process.stderr.write(`[enkyklios:feishu:info] ${args.map(String).join(' ')}\n`);
      },
      debug: (...args: unknown[]) => {
        process.stderr.write(`[enkyklios:feishu:debug] ${args.map(String).join(' ')}\n`);
      },
      trace: (...args: unknown[]) => {
        process.stderr.write(`[enkyklios:feishu:trace] ${args.map(String).join(' ')}\n`);
      },
    };

    let wsStartError: string | null = null;
    const wsLogger = {
      ...stderrLogger,
      error: (...args: unknown[]) => {
        const msg = args.map(String).join(' ');
        if (!wsStartError) {
          wsStartError = msg;
        }
        stderrLogger.error(...args);
      },
    };

    const client = new lark.Client({
      appId: config.appId,
      appSecret: config.appSecret,
      loggerLevel: lark.LoggerLevel.error,
      logger: stderrLogger,
    });

    const seenIds = new Set<string>();
    const allowSet =
      config.allowedOpenIds && config.allowedOpenIds.length > 0
        ? new Set(config.allowedOpenIds)
        : null;

    const eventDispatcher = new lark.EventDispatcher({}).register({
      'im.message.receive_v1': async (data: {
        sender?: { sender_id?: { open_id?: string } };
        message?: {
          message_id?: string;
          chat_id?: string;
          message_type?: string;
          content?: string;
        };
      }) => {
        const msg = data.message;
        const openId = data.sender?.sender_id?.open_id;
        if (!msg?.message_id || !msg.chat_id) return;
        if (seenIds.has(msg.message_id)) return;
        seenIds.add(msg.message_id);
        if (seenIds.size > 500) {
          const first = seenIds.values().next().value;
          if (first) seenIds.delete(first);
        }

        if (allowSet && (!openId || !allowSet.has(openId))) {
          return;
        }

        const state = store.load();
        const now = new Date().toISOString();

        if (msg.message_type === 'text' && msg.content) {
          let text = '';
          try {
            text = String((JSON.parse(msg.content) as { text?: string }).text ?? '').trim();
          } catch {
            text = '';
          }
          if (!text) return;

          const quickReply = handleQuickCommand(store, text);
          if (quickReply) {
            await sendTextReply(client, msg.chat_id, quickReply);
            return;
          }

          appendInboxItem(dataDir, {
            id: msg.message_id,
            source: 'feishu',
            kind: 'text',
            createdAt: now,
            senderOpenId: openId,
            chatId: msg.chat_id,
            text,
            domainId: state.activeDomainId ?? undefined,
          });
          await sendTextReply(
            client,
            msg.chat_id,
            '已存入 Enkyklios 收件箱 ✅\n快捷指令：状态 / 注意力 1-10 / 断点 卡点 / 下一步'
          );
          return;
        }

        if (msg.message_type === 'image' && msg.content) {
          let imageKey = '';
          try {
            imageKey = String((JSON.parse(msg.content) as { image_key?: string }).image_key ?? '');
          } catch {
            imageKey = '';
          }
          if (!imageKey) return;

          const filePath = await downloadImageResource(client, dataDir, msg.message_id, imageKey);
          appendInboxItem(dataDir, {
            id: msg.message_id,
            source: 'feishu',
            kind: 'image',
            createdAt: now,
            senderOpenId: openId,
            chatId: msg.chat_id,
            ...(filePath ? { filePath } : {}),
            domainId: state.activeDomainId ?? undefined,
          });
          await sendTextReply(
            client,
            msg.chat_id,
            filePath
              ? `📸 照片已保存到电脑收件箱！\n回到 Antigravity 打开 Enkyklios 随堂白板即可查看/一键让 AI 讲这题。\n（路径：${path.basename(filePath)}）`
              : '收到图片，但下载失败，请检查飞书应用是否开启 im:resource / 图片读取权限。'
          );
        }
      },
    });

    const wsClient = new lark.WSClient({
      appId: config.appId,
      appSecret: config.appSecret,
      loggerLevel: lark.LoggerLevel.error,
      logger: wsLogger,
      onReady: () => {
        feishuRuntimeState.started = true;
        feishuRuntimeState.lastError = null;
      },
      onReconnected: () => {
        feishuRuntimeState.started = true;
        feishuRuntimeState.lastError = null;
      },
      onError: (err: Error) => {
        const message = err instanceof Error ? err.message : String(err);
        feishuRuntimeState.started = false;
        feishuRuntimeState.lastError = message;
        process.stderr.write(`[enkyklios:feishu] WebSocket 连接异常: ${message}\n`);
      },
    });

    await wsClient.start({ eventDispatcher });
    if (wsStartError) {
      feishuRuntimeState.started = false;
      feishuRuntimeState.lastError = wsStartError;
    } else {
      feishuRuntimeState.started = true;
      feishuRuntimeState.lastError = null;
      process.stderr.write('[enkyklios:feishu] WebSocket 长连接已启动\n');
    }
    return wsClient;
  } catch (err) {
    feishuRuntimeState.started = false;
    feishuRuntimeState.lastError = err instanceof Error ? err.message : String(err);
    throw err;
  }
}

export async function maybeStartFeishuBridge(
  store: StoreManager,
  dataDir: string
): Promise<larkTypes.WSClient | null> {
  const config = loadFeishuConfig(dataDir);
  if (!config) {
    feishuRuntimeState.started = false;
    feishuRuntimeState.dataDir = path.resolve(dataDir);
    return null;
  }
  return startFeishuBridge(store, dataDir, config);
}
