import crypto from 'node:crypto';

export const MIXIN_KEY_ENC_TAB = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35,
  27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13,
  37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4,
  22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52,
] as const;

export const WBI_CACHE_TTL_MS = 10 * 60 * 1000;

interface CachedWbiKeys {
  imgKey: string;
  subKey: string;
  mixinKey: string;
  fetchedAt: number;
}

let cachedWbiKeys: CachedWbiKeys | null = null;

export function extractWbiKeyFromUrl(url: string): string {
  if (typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (!trimmed) return '';
  const withoutSuffix = trimmed.split(/[?#]/, 1)[0] ?? '';
  if (!withoutSuffix) return '';
  const fileName = withoutSuffix.slice(withoutSuffix.lastIndexOf('/') + 1);
  if (!fileName) return '';
  const dotIdx = fileName.lastIndexOf('.');
  return dotIdx > 0 ? fileName.slice(0, dotIdx) : fileName;
}

export function getMixinKey(imgKey: string, subKey: string): string {
  const raw = imgKey + subKey;
  return MIXIN_KEY_ENC_TAB.map((idx) => raw[idx] ?? '')
    .join('')
    .slice(0, 32);
}

export function signWbiParams(
  params: Record<string, string | number>,
  mixinKey: string,
  wts?: number
): { query: string; w_rid: string; wts: number } {
  const resolvedWts = typeof wts === 'number' ? Math.floor(wts) : Math.floor(Date.now() / 1000);
  const merged: Record<string, string | number> = { ...params, wts: resolvedWts };
  const keys = Object.keys(merged).sort();
  const baseQuery = keys
    .map((k) => {
      const filteredVal = String(merged[k]).replace(/[!'()*]/g, '');
      return `${encodeURIComponent(k)}=${encodeURIComponent(filteredVal)}`;
    })
    .join('&');
  const w_rid = crypto.createHash('md5').update(baseQuery + mixinKey).digest('hex');
  return {
    query: `${baseQuery}&w_rid=${w_rid}`,
    w_rid,
    wts: resolvedWts,
  };
}

export function clearWbiKeysCache(): void {
  cachedWbiKeys = null;
}

export async function getWbiMixinKey(
  fetchNavJson: () => Promise<Record<string, unknown> | null>,
  now = Date.now()
): Promise<string | null> {
  if (process.env.ENKYKLIOS_DISABLE_BILI_NETWORK === '1') return null;
  if (cachedWbiKeys && now - cachedWbiKeys.fetchedAt < WBI_CACHE_TTL_MS) {
    return cachedWbiKeys.mixinKey;
  }

  const navJson = await fetchNavJson();
  const wbiImg = (navJson?.data as { wbi_img?: { img_url?: string; sub_url?: string } } | undefined)?.wbi_img;
  const imgKey = extractWbiKeyFromUrl(String(wbiImg?.img_url ?? ''));
  const subKey = extractWbiKeyFromUrl(String(wbiImg?.sub_url ?? ''));
  if (!imgKey || !subKey) return null;

  const mixinKey = getMixinKey(imgKey, subKey);
  if (mixinKey.length < 32) return null;

  cachedWbiKeys = {
    imgKey,
    subKey,
    mixinKey,
    fetchedAt: now,
  };
  return mixinKey;
}
