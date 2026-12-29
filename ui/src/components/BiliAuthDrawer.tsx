import type { BiliDigest } from '../types.ts';

export interface BiliDepsState {
  ytDlp: boolean;
  whisper: 'mlx_whisper' | 'whisper' | null;
  ffmpeg: boolean;
}

export interface BiliAuthState {
  loggedIn: boolean;
  uname?: string;
  mid?: number;
  savedAt?: string;
}

export interface BiliQrState {
  qrcodeKey: string;
  qrDataUrl: string;
  status: 'waiting' | 'scanned' | 'confirmed' | 'expired' | 'error';
  message: string;
}

function biliSourceKindLabel(sourceKind: BiliDigest['sourceKind']): string {
  switch (sourceKind) {
    case 'subtitle':
      return 'CC/AI 字幕';
    case 'whisper':
      return '本地 Whisper 转写';
    default:
      return '评论与简介降级';
  }
}

export function BiliDepsBar({
  biliAuth,
  biliDeps,
}: {
  biliAuth: BiliAuthState;
  biliDeps: BiliDepsState | null;
}) {
  if (!biliDeps) return null;
  return (
    <div className="cb-bili-deps" aria-label="B 站抓取依赖状态">
      <span className={`cb-bili-dep-pill ${biliAuth.loggedIn ? 'is-ok' : 'is-warn'}`}>
        {biliAuth.loggedIn ? '登录态：已登录' : '登录态：未登录 · 易触发 412'}
      </span>
      <span className={`cb-bili-dep-pill ${biliDeps.ytDlp ? 'is-ok' : 'is-warn'}`}>
        {biliDeps.ytDlp ? 'yt-dlp：已就绪' : 'yt-dlp：未安装 · 无法拉字幕'}
      </span>
      <span className={`cb-bili-dep-pill ${biliDeps.whisper ? 'is-ok' : 'is-muted'}`}>
        {biliDeps.whisper
          ? `Whisper：已就绪 (${biliDeps.whisper})`
          : 'Whisper：未安装 · 无字幕时降级评论'}
      </span>
    </div>
  );
}

export function BiliDiagnostics({
  biliAuth,
  biliDeps,
  biliImportError,
  lastImportedBili,
}: {
  biliAuth: BiliAuthState;
  biliDeps: BiliDepsState | null;
  biliImportError: string | null;
  lastImportedBili: BiliDigest | null;
}) {
  const showDigestDiag =
    lastImportedBili && (lastImportedBili.sourceKind !== 'subtitle' || Boolean(lastImportedBili.note));
  if (!biliImportError && !showDigestDiag) return null;
  return (
    <>
      {biliImportError && (
        <div className="cb-bili-diag is-error" role="alert">
          <div className="cb-bili-diag-head">导入失败</div>
          <div className="cb-bili-diag-body">{biliImportError}</div>
          <div className="cb-bili-diag-hint">
            {/412|风控|登录/.test(biliImportError)
              ? '下一步：请点击上方扫码登录 B 站后重试导入。'
              : '下一步：请检查 BV 号/链接格式或时间区间（如 08:15-12:40）。'}
          </div>
        </div>
      )}
      {showDigestDiag && lastImportedBili && (
        <div
          className={`cb-bili-diag ${lastImportedBili.sourceKind === 'comments-fallback' ? 'is-warn' : 'is-info'}`}
        >
          <div className="cb-bili-diag-head">
            来源：{biliSourceKindLabel(lastImportedBili.sourceKind)}
          </div>
          {lastImportedBili.note && (
            <div className="cb-bili-diag-body">{lastImportedBili.note}</div>
          )}
          <div className="cb-bili-diag-hint">
            {!biliAuth.loggedIn && /412|风控|登录/.test(lastImportedBili.note ?? '')
              ? '建议操作：扫码登录 B 站后重新导入以解锁字幕与详情。'
              : biliDeps && !biliDeps.ytDlp
                ? '建议操作：本机执行 brew install yt-dlp 安装字幕抓取工具。'
                : biliDeps && !biliDeps.whisper && lastImportedBili.sourceKind === 'comments-fallback'
                  ? '建议操作：可安装 mlx-whisper（pipx install mlx-whisper）解锁无字幕视频本地转写。'
                  : '可直接点「让 AI 提炼口诀」复用当前摘要。'}
          </div>
        </div>
      )}
    </>
  );
}

export interface BiliAuthDrawerProps {
  biliAuth: BiliAuthState;
  biliDeps: BiliDepsState | null;
  biliQr: BiliQrState | null;
  biliAuthLoading: boolean;
  biliAuthError: string | null;
  biliImportError: string | null;
  lastImportedBili: BiliDigest | null;
  onClose: () => void;
  onStartQr: () => void;
  onLogout: () => void;
}

export function BiliAuthDrawer({
  biliAuth,
  biliDeps,
  biliQr,
  biliAuthLoading,
  biliAuthError,
  biliImportError,
  lastImportedBili,
  onClose,
  onStartQr,
  onLogout,
}: BiliAuthDrawerProps) {
  return (
    <div className="cb-history-drawer cb-bili-drawer">
      <div className="cb-history-head">
        <span>📺 B 站账号登录</span>
        <button type="button" className="cb-link-btn" onClick={onClose}>
          收起
        </button>
      </div>
      {biliAuth.loggedIn ? (
        <div className="cb-bili-drawer-logged">
          <div className="cb-bili-auth-status">
            ✅ 已登录 · {biliAuth.uname || 'B 站用户'}
          </div>
          <div className="cb-bili-qr-msg">
            登录态已本地持久化（重启不掉），搜索与字幕抓取将自动复用。
          </div>
          <div className="cb-bili-qr-actions">
            <button
              type="button"
              className="cb-trick-action-btn"
              disabled={biliAuthLoading}
              onClick={onLogout}
            >
              {biliAuthLoading ? '退出中…' : '退出登录'}
            </button>
          </div>
        </div>
      ) : biliAuthLoading && !biliQr ? (
        <div className="cb-bili-qr-msg">正在生成 B 站登录二维码…</div>
      ) : biliAuthError ? (
        <div className="cb-bili-drawer-logged">
          <div className="cb-bili-auth-error">{biliAuthError}</div>
          <div className="cb-bili-qr-actions">
            <button
              type="button"
              className="cb-trick-action-btn cb-bili-extract-btn"
              disabled={biliAuthLoading}
              onClick={onStartQr}
            >
              重试
            </button>
          </div>
        </div>
      ) : biliQr ? (
        <div className="cb-bili-qr-box">
          <img
            src={biliQr.qrDataUrl}
            alt="B站扫码登录"
            className="cb-bili-qr-img"
          />
          <div className="cb-bili-qr-meta">
            <div className="cb-bili-qr-msg">{biliQr.message}</div>
            <div className="cb-bili-qr-actions">
              <button
                type="button"
                className="cb-trick-action-btn cb-bili-extract-btn"
                disabled={biliAuthLoading}
                onClick={onStartQr}
              >
                刷新二维码
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="cb-bili-qr-actions">
          <button
            type="button"
            className="cb-trick-action-btn cb-bili-extract-btn"
            disabled={biliAuthLoading}
            onClick={onStartQr}
          >
            生成登录二维码
          </button>
        </div>
      )}
      <BiliDepsBar biliAuth={biliAuth} biliDeps={biliDeps} />
      <BiliDiagnostics
        biliAuth={biliAuth}
        biliDeps={biliDeps}
        biliImportError={biliImportError}
        lastImportedBili={lastImportedBili}
      />
    </div>
  );
}
