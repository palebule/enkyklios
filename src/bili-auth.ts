import fs from 'node:fs';
import path from 'node:path';
import QRCode from 'qrcode';
import { writeTextFileAtomic } from './store/atomic-fs.ts';

const BILI_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  Referer: 'https://www.bilibili.com',
  Accept: 'application/json, text/plain, */*',
};

const DEFAULT_COOKIE_EXPIRY = () => Math.floor(Date.now() / 1000) + 180 * 24 * 3600;

export interface BiliAuthState {
  loggedIn: boolean;
  uname?: string;
  mid?: number;
  savedAt?: string;
}

export interface BiliQrStartResult {
  qrcodeKey: string;
  url: string;
  qrDataUrl: string;
}

export interface BiliQrPollResult {
  status: 'waiting' | 'scanned' | 'confirmed' | 'expired' | 'error';
  message: string;
  auth?: BiliAuthState;
}

interface StoredBiliAuth extends BiliAuthState {
  cookieHeader?: string;
  refreshToken?: string;
}

export function getBiliAuthJsonPath(dataDir: string): string {
  return path.join(dataDir, 'bili_auth.json');
}

export function getBiliCookieFilePath(dataDir: string): string {
  return path.join(dataDir, 'bili_cookies.txt');
}

function parseSetCookieLines(setCookies: string[]): Map<string, string> {
  const cookies = new Map<string, string>();
  for (const line of setCookies) {
    const firstPart = line.split(';', 1)[0]?.trim();
    if (!firstPart) continue;
    const eqIdx = firstPart.indexOf('=');
    if (eqIdx <= 0) continue;
    const name = firstPart.slice(0, eqIdx).trim();
    const value = firstPart.slice(eqIdx + 1).trim();
    if (name && value) {
      cookies.set(name, value);
    }
  }
  return cookies;
}

function mergeCookiesFromRedirectUrl(cookies: Map<string, string>, rawUrl: unknown): void {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return;
  try {
    const parsed = new URL(rawUrl);
    for (const key of ['SESSDATA', 'bili_jct', 'DedeUserID', 'DedeUserID__ckMd5', 'sid']) {
      if (cookies.has(key)) continue;
      const val = parsed.searchParams.get(key);
      if (val) cookies.set(key, val);
    }
  } catch {
    // ignore malformed URL
  }
}

function buildNetscapeCookiesFile(cookies: Map<string, string>): string {
  const expiry = DEFAULT_COOKIE_EXPIRY();
  const lines = ['# Netscape HTTP Cookie File'];
  for (const [name, value] of cookies.entries()) {
    const safeName = name.replace(/[\t\r\n]/g, '');
    const safeValue = value.replace(/[\t\r\n]/g, '');
    if (!safeName) continue;
    lines.push(`.bilibili.com\tTRUE\t/\tFALSE\t${expiry}\t${safeName}\t${safeValue}`);
  }
  return lines.join('\n') + '\n';
}

function buildCookieHeader(cookies: Map<string, string>): string {
  return Array.from(cookies.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

export async function generateBiliQrCode(): Promise<BiliQrStartResult> {
  const res = await fetch('https://passport.bilibili.com/x/passport-login/web/qrcode/generate', {
    headers: BILI_HEADERS,
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    throw new Error(`获取 B 站登录二维码失败：HTTP ${res.status}`);
  }
  const json = (await res.json()) as {
    code?: number;
    message?: string;
    data?: { url?: string; qrcode_key?: string };
  };
  const url = json.data?.url?.trim();
  const qrcodeKey = json.data?.qrcode_key?.trim();
  if (json.code !== 0 || !url || !qrcodeKey) {
    throw new Error(`获取 B 站登录二维码失败：${json.message || '返回数据异常'}`);
  }
  const svg = await QRCode.toString(url, { type: 'svg', margin: 1, width: 160 });
  const qrDataUrl = `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
  return { qrcodeKey, url, qrDataUrl };
}

export async function pollBiliQrCode(dataDir: string, qrcodeKey: string): Promise<BiliQrPollResult> {
  const key = qrcodeKey.trim();
  if (!key) {
    return { status: 'error', message: '缺少 qrcodeKey' };
  }

  let res: Response;
  try {
    res = await fetch(
      `https://passport.bilibili.com/x/passport-login/web/qrcode/poll?qrcode_key=${encodeURIComponent(key)}`,
      {
        headers: BILI_HEADERS,
        signal: AbortSignal.timeout(10000),
      }
    );
  } catch (err) {
    return {
      status: 'error',
      message: `轮询扫码状态失败：${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (!res.ok) {
    return { status: 'error', message: `轮询扫码状态失败：HTTP ${res.status}` };
  }

  const json = (await res.json()) as {
    code?: number;
    message?: string;
    data?: {
      url?: string;
      refresh_token?: string;
      timestamp?: number;
      code?: number;
      message?: string;
    };
  };

  const data = json.data;
  if (!data || typeof data.code !== 'number') {
    return { status: 'error', message: json.message || '扫码接口返回异常' };
  }

  if (data.code === 86101) {
    return { status: 'waiting', message: '请用手机 B 站 App 扫码' };
  }
  if (data.code === 86090) {
    return { status: 'scanned', message: '已扫码，请在手机上点击确认登录' };
  }
  if (data.code === 86038) {
    return { status: 'expired', message: '二维码已失效，请重新获取' };
  }
  if (data.code !== 0) {
    return { status: 'error', message: data.message || `扫码失败（code=${data.code}）` };
  }

  const setCookies =
    typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  const cookies = parseSetCookieLines(setCookies);
  mergeCookiesFromRedirectUrl(cookies, data.url);

  // Fetch buvid3/buvid4 to avoid HTTP 412 on Bilibili search API
  if (!cookies.has('buvid3') || !cookies.has('buvid4')) {
    try {
      const spiRes = await fetch('https://api.bilibili.com/x/frontend/finger/spi', {
        headers: BILI_HEADERS,
        signal: AbortSignal.timeout(6000),
      });
      if (spiRes.ok) {
        const spiJson = (await spiRes.json()) as {
          code?: number;
          data?: { b_3?: string; b_4?: string };
        };
        if (spiJson.data?.b_3 && !cookies.has('buvid3')) {
          cookies.set('buvid3', spiJson.data.b_3);
        }
        if (spiJson.data?.b_4 && !cookies.has('buvid4')) {
          cookies.set('buvid4', spiJson.data.b_4);
        }
      }
    } catch {
      // Non-fatal; proceed with login cookies
    }
  }

  if (!cookies.has('SESSDATA')) {
    return { status: 'error', message: '登录响应中未提取到 SESSDATA Cookie' };
  }

  const cookieHeader = buildCookieHeader(cookies);

  let uname: string | undefined;
  let mid: number | undefined;
  try {
    const navRes = await fetch('https://api.bilibili.com/x/web-interface/nav', {
      headers: { ...BILI_HEADERS, Cookie: cookieHeader },
      signal: AbortSignal.timeout(6000),
    });
    if (navRes.ok) {
      const navJson = (await navRes.json()) as {
        code?: number;
        data?: { isLogin?: boolean; uname?: string; mid?: number };
      };
      if (navJson.data?.uname) uname = navJson.data.uname;
      if (typeof navJson.data?.mid === 'number') mid = navJson.data.mid;
    }
  } catch {
    // Non-fatal; still save valid cookies
  }

  const savedAt = new Date().toISOString();
  const stored: StoredBiliAuth = {
    loggedIn: true,
    ...(uname ? { uname } : {}),
    ...(typeof mid === 'number' ? { mid } : {}),
    cookieHeader,
    ...(data.refresh_token ? { refreshToken: data.refresh_token } : {}),
    savedAt,
  };

  writeTextFileAtomic(getBiliCookieFilePath(dataDir), buildNetscapeCookiesFile(cookies));
  writeTextFileAtomic(getBiliAuthJsonPath(dataDir), JSON.stringify(stored, null, 2));

  return {
    status: 'confirmed',
    message: '登录成功',
    auth: {
      loggedIn: true,
      ...(uname ? { uname } : {}),
      ...(typeof mid === 'number' ? { mid } : {}),
      savedAt,
    },
  };
}

export function getBiliAuthStatus(dataDir: string): BiliAuthState {
  try {
    const jsonPath = getBiliAuthJsonPath(dataDir);
    const cookiePath = getBiliCookieFilePath(dataDir);
    if (!fs.existsSync(jsonPath) || !fs.existsSync(cookiePath)) {
      return { loggedIn: false };
    }
    const parsed = JSON.parse(fs.readFileSync(jsonPath, 'utf8')) as StoredBiliAuth;
    if (!parsed || !parsed.loggedIn || !parsed.cookieHeader) {
      return { loggedIn: false };
    }
    return {
      loggedIn: true,
      ...(parsed.uname ? { uname: parsed.uname } : {}),
      ...(typeof parsed.mid === 'number' ? { mid: parsed.mid } : {}),
      ...(parsed.savedAt ? { savedAt: parsed.savedAt } : {}),
    };
  } catch {
    return { loggedIn: false };
  }
}

function parseNetscapeCookieHeader(filePath: string): string | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    const pairs: string[] = [];
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || (trimmed.startsWith('#') && !trimmed.startsWith('#HttpOnly_'))) continue;
      const body = trimmed.startsWith('#HttpOnly_') ? trimmed.slice('#HttpOnly_'.length) : trimmed;
      const cols = body.split('\t');
      if (cols.length < 7) continue;
      const name = cols[5]?.trim();
      const value = cols[6]?.trim();
      if (name && value) pairs.push(`${name}=${value}`);
    }
    return pairs.length > 0 ? pairs.join('; ') : null;
  } catch {
    return null;
  }
}

export function getBiliCookieHeader(dataDir?: string): string | null {
  if (!dataDir) return null;
  const jsonPath = getBiliAuthJsonPath(dataDir);
  const cookiePath = getBiliCookieFilePath(dataDir);
  let jsonHeader: string | null = null;
  let jsonMtime = 0;
  let cookieMtime = 0;
  try {
    if (fs.existsSync(jsonPath)) {
      jsonMtime = fs.statSync(jsonPath).mtimeMs;
      const parsed = JSON.parse(fs.readFileSync(jsonPath, 'utf8')) as StoredBiliAuth;
      if (parsed && typeof parsed.cookieHeader === 'string' && parsed.cookieHeader.trim()) {
        jsonHeader = parsed.cookieHeader.trim();
      }
    }
  } catch {
    // ignore malformed json and fall back to bili_cookies.txt
  }
  try {
    if (fs.existsSync(cookiePath)) {
      cookieMtime = fs.statSync(cookiePath).mtimeMs;
    }
  } catch {
    // ignore stat error
  }
  if (cookieMtime > 0 && (!jsonHeader || cookieMtime > jsonMtime)) {
    const fileHeader = parseNetscapeCookieHeader(cookiePath);
    if (fileHeader) return fileHeader;
  }
  if (jsonHeader) return jsonHeader;
  return parseNetscapeCookieHeader(cookiePath);
}

export function logoutBili(dataDir: string): void {
  for (const filePath of [getBiliAuthJsonPath(dataDir), getBiliCookieFilePath(dataDir)]) {
    try {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {
      // ignore cleanup error
    }
  }
}
