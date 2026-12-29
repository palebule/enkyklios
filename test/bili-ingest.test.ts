import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  activeTmpDirs,
  classifyYtDlpFailure,
  cleanupBiliTempDirs,
  cropAndDedupeSubtitle,
  extractBvid,
  extractCommentTimeRange,
  fetchBiliAround,
  fetchBiliPageWindow,
  formatSubtitleAround,
  getBiliCachePath,
  getCommandLookupBin,
  importBiliManual,
  ingestByBvid,
  loadTeacherList,
  matchBestBiliPage,
  parseBiliJsonSubtitle,
  parseSrtOrVtt,
  parseTimeRange,
  parseTimestampOrSeconds,
  rankBiliCandidates,
  readBiliCache,
  scoreBiliCandidate,
  searchBiliVideos,
  searchBiliVideosWithMeta,
  writeBiliCache,
} from '../src/bili-ingest.ts';
import { getBiliCookieFilePath, getBiliCookieHeader } from '../src/bili-auth.ts';
import crypto from 'node:crypto';
import type { BiliDigest } from '../src/types.ts';
import {
  clearWbiKeysCache,
  extractWbiKeyFromUrl,
  getMixinKey,
  getWbiMixinKey,
  signWbiParams,
} from '../src/bili-wbi.ts';

describe('bili-ingest offline unit tests', () => {
  it('extracts valid BV ids from bare id or full URL', () => {
    assert.equal(extractBvid('BV1ys411472E'), 'BV1ys411472E');
    assert.equal(extractBvid('https://www.bilibili.com/video/BV1ys411472E/?p=2'), 'BV1ys411472E');
    assert.equal(extractBvid('not-a-video'), null);
  });

  it('parses time ranges and rejects invalid ones', () => {
    assert.deepEqual(parseTimeRange('08:15-12:40'), {
      startSec: 495,
      endSec: 760,
      normalized: '08:15-12:40',
    });
    assert.deepEqual(parseTimeRange('1:02:05 ~ 1:06:00'), {
      startSec: 3725,
      endSec: 3960,
      normalized: '01:02:05-01:06:00',
    });
    assert.equal(parseTimeRange('12:40-08:15'), null);
    assert.equal(parseTimeRange('bad-range'), null);
    assert.equal(parseTimeRange(''), null);
  });

  it('extracts topic-matched time range from 课代表 comments and clamps to 6–10 min window', () => {
    const comments = [
      '课代表总结：\n00:00 开场引入\n05:10 线性变换与基向量\n14:20 矩阵乘法几何意义\n25:00 总结',
    ];
    const matched = extractCommentTimeRange(comments, ['矩阵乘法', '几何'], 1800);
    assert.ok(matched);
    assert.equal(matched.startSec, 860); // 14:20
    assert.equal(matched.endSec, 1460); // clamped to +600s (24:20)
    assert.equal(matched.normalized, '14:20-24:20');

    const short = extractCommentTimeRange(['01:00 矩阵乘法\n02:00 小结'], ['矩阵乘法'], 600);
    assert.ok(short);
    assert.equal(short.startSec, 60);
    assert.equal(short.endSec, 420); // clamped to min 360s window
    assert.equal(short.normalized, '01:00-07:00');
  });

  it('crops subtitle cues to window, deduplicates consecutive lines, and enforces maxChars', () => {
    const cues = [
      { startSec: 0, endSec: 5, text: '片头无关内容' },
      { startSec: 10, endSec: 14, text: '矩阵的每一列' },
      { startSec: 14, endSec: 16, text: '矩阵的每一列' },
      { startSec: 16, endSec: 20, text: '矩阵的每一列，就是基向量的去向' },
      { startSec: 25, endSec: 30, text: '片尾无关内容' },
    ];
    const cropped = cropAndDedupeSubtitle(cues, { startSec: 8, endSec: 22 }, 3000);
    assert.equal(cropped, '矩阵的每一列，就是基向量的去向');

    const longCues = Array.from({ length: 120 }, (_, i) => ({
      startSec: i,
      endSec: i + 1,
      text: `这是第 ${i} 行用于验证三千字上限裁剪的字幕内容abcdefghijklmnopqrstuvwxyz`,
    }));
    const limited = cropAndDedupeSubtitle(longCues, null, 300);
    assert.ok(limited.length <= 300);
    assert.ok(limited.endsWith('…'));
  });

  it('parses SRT/VTT and Bilibili JSON subtitles', () => {
    const srt = `1\n00:01:02,000 --> 00:01:05,500\n第一行\n\n2\n00:01:06,000 --> 00:01:09,000\n第二行\n`;
    const srtCues = parseSrtOrVtt(srt);
    assert.equal(srtCues.length, 2);
    assert.equal(srtCues[0].startSec, 62);
    assert.equal(srtCues[1].text, '第二行');

    const jsonCues = parseBiliJsonSubtitle({
      body: [{ from: 3.5, to: 6.2, content: '你好 B 站' }],
    });
    assert.equal(jsonCues.length, 1);
    assert.equal(jsonCues[0].text, '你好 B 站');
  });

  it('ranks whitelisted teachers ahead of generic candidates and uses fav/play + duration otherwise', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'enkyklios-bili-teachers-'));
    try {
      const defaults = loadTeacherList(tmpDir, 'formal-deductive');
      assert.ok(defaults.includes('3Blue1Brown'));
      assert.ok(defaults.includes('宋浩'));

      const ranked = rankBiliCandidates(
        [
          { bvid: 'BV1111111111', title: '低赞长视频', author: '路人A', play: 10000, favorites: 50, durationSec: 9000 },
          { bvid: 'BV2222222222', title: '高收藏中等时长', author: '路人B', play: 10000, favorites: 2000, durationSec: 900 },
          { bvid: 'BV3333333333', title: '线性代数的本质', author: '3Blue1Brown', play: 50000, favorites: 3000, durationSec: 600 },
        ],
        defaults
      );
      assert.deepEqual(
        ranked.map((r) => r.bvid),
        ['BV3333333333', 'BV2222222222', 'BV1111111111']
      );

      // Custom bili-teachers.json overrides archetype list
      fs.writeFileSync(
        path.join(tmpDir, 'bili-teachers.json'),
        JSON.stringify({ byArchetype: { 'formal-deductive': ['自定义名师'] }, global: [] }),
        'utf8'
      );
      const customTeachers = loadTeacherList(tmpDir, 'formal-deductive');
      assert.deepEqual(customTeachers, ['自定义名师']);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('penalizes >10h multi-P collections below 3-25min explainers and boosts explainer keywords', () => {
    const teachers = ['宋浩老师官方', '3Blue1Brown'];
    const ultraLongCourse = {
      bvid: 'BV1000000001',
      title: '线性代数全套零基础精讲合集',
      author: '宋浩老师官方',
      play: 500000,
      favorites: 50000,
      durationSec: 104400, // 29 hours
    };
    const shortExplainer = {
      bvid: 'BV1000000002',
      title: '3分钟直观理解矩阵乘法的本质',
      author: '普通科普作者',
      play: 100000,
      favorites: 8000,
      durationSec: 420, // 7 min
    };
    assert.ok(scoreBiliCandidate(shortExplainer, teachers) > scoreBiliCandidate(ultraLongCourse, teachers));

    const genericTitle = {
      bvid: 'BV1000000003',
      title: '线性代数矩阵乘法讲解',
      author: '路人',
      play: 10000,
      favorites: 500,
      durationSec: 600,
    };
    const keywordTitle = {
      ...genericTitle,
      bvid: 'BV1000000004',
      title: '速通矩阵乘法：直观可视化与口诀',
    };
    assert.ok(scoreBiliCandidate(keywordTitle, teachers) > scoreBiliCandidate(genericTitle, teachers));

    // Duration curve: 3-25m > 25-45m > 2-10h > >10h, and <60s short penalized
    const base = { bvid: 'BV1000000005', title: '普通视频', author: '路人', play: 10000, favorites: 500 };
    const s10m = scoreBiliCandidate({ ...base, durationSec: 600 }, teachers);
    const s40m = scoreBiliCandidate({ ...base, durationSec: 2400 }, teachers);
    const s3h = scoreBiliCandidate({ ...base, durationSec: 10800 }, teachers);
    const s12h = scoreBiliCandidate({ ...base, durationSec: 43200 }, teachers);
    const s30s = scoreBiliCandidate({ ...base, durationSec: 30 }, teachers);
    assert.ok(s10m > s40m);
    assert.ok(s40m > s3h);
    assert.ok(s3h > s12h);
    assert.ok(s10m > s30s);

    // Between two >10h collections, whitelisted teacher still wins
    const longOther = { ...ultraLongCourse, bvid: 'BV1000000006', author: '路人合集' };
    assert.ok(scoreBiliCandidate(ultraLongCourse, teachers) > scoreBiliCandidate(longOther, teachers));
  });

  it('matches the best page in a multi-P course by topic keywords', () => {
    const pages = [
      { page: 1, cid: 101, part: '课程导学与准备', durationSec: 300 },
      { page: 2, cid: 102, part: '行列式的定义与计算', durationSec: 1200 },
      { page: 3, cid: 103, part: '特征值与特征向量几何意义', durationSec: 1500 },
    ];
    const matched = matchBestBiliPage(pages, ['特征值与特征向量']);
    assert.ok(matched);
    assert.equal(matched.page, 3);

    const noMatch = matchBestBiliPage(pages, ['傅里叶变换']);
    assert.equal(noMatch, null);

    const singlePage = matchBestBiliPage([pages[0]], ['课程导学']);
    assert.equal(singlePage, null);
  });

  it('round-trips cache read/write atomically', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'enkyklios-bili-cache-'));
    try {
      const digest: BiliDigest = {
        bvid: 'BV1ys411472E',
        title: '线性代数的本质',
        author: '3Blue1Brown',
        url: 'https://www.bilibili.com/video/BV1ys411472E',
        timeRange: '08:15-12:40',
        transcript: '矩阵乘向量就是线性变换。',
        sourceKind: 'subtitle',
        fetchedAt: '2026-12-28T00:00:00.000Z',
      };
      assert.equal(readBiliCache(tmpDir, 'la/n2'), null);
      writeBiliCache(tmpDir, 'la/n2', digest);
      assert.ok(fs.existsSync(getBiliCachePath(tmpDir, 'la/n2')));
      assert.deepEqual(readBiliCache(tmpDir, 'la/n2'), digest);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('degrades gracefully on invalid bvid and offline manual import', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'enkyklios-bili-import-'));
    const prevNet = process.env.ENKYKLIOS_DISABLE_BILI_NETWORK;
    const prevPath = process.env.PATH;
    try {
      const bad = await importBiliManual(tmpDir, { bvidOrUrl: 'invalid-url' });
      assert.equal(bad.imported, false);
      assert.ok(bad.error);

      const badRange = await importBiliManual(tmpDir, {
        bvidOrUrl: 'BV1ys411472E',
        timeRange: '20:00-10:00',
      });
      assert.equal(badRange.imported, false);
      assert.ok(badRange.error);

      // Force offline + empty PATH (missing yt-dlp/ffmpeg/whisper)
      process.env.ENKYKLIOS_DISABLE_BILI_NETWORK = '1';
      process.env.PATH = '';
      const offline = await importBiliManual(tmpDir, {
        bvidOrUrl: 'https://www.bilibili.com/video/BV1ys411472E',
        timeRange: '08:15-12:40',
        nodeId: 'la-n2',
      });
      assert.equal(offline.imported, true);
      assert.ok(offline.digest);
      assert.equal(offline.digest.sourceKind, 'comments-fallback');
      assert.equal(offline.digest.timeRange, '08:15-12:40');
      assert.match(offline.digest.note ?? '', /yt-dlp/);
      assert.deepEqual(readBiliCache(tmpDir, 'la-n2'), offline.digest);
    } finally {
      if (prevNet === undefined) delete process.env.ENKYKLIOS_DISABLE_BILI_NETWORK;
      else process.env.ENKYKLIOS_DISABLE_BILI_NETWORK = prevNet;
      process.env.PATH = prevPath;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('bili-wbi signing unit tests', () => {
  it('extracts wbi keys from nav URLs and generates standard 32-char mixinKey', () => {
    const imgKey = extractWbiKeyFromUrl(
      'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png?foo=bar#hash'
    );
    const subKey = extractWbiKeyFromUrl(
      'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png'
    );
    assert.equal(imgKey, '7cd084941338484aae1ad9425b84077c');
    assert.equal(subKey, '4932caff0ff746eab6f01bf08b70ac45');
    assert.equal(extractWbiKeyFromUrl(''), '');
    assert.equal(getMixinKey(imgKey, subKey), 'ea1db124af3c7062474693fa704f4ff8');
  });

  it('signs sorted params, strips !\'()*, and computes exact MD5 w_rid', () => {
    const mixinKey = 'ea1db124af3c7062474693fa704f4ff8';
    const wts = 1702204169;
    const signed = signWbiParams(
      {
        search_type: 'video',
        keyword: "矩阵!'()*乘法",
      },
      mixinKey,
      wts
    );

    const expectedBase =
      `keyword=${encodeURIComponent('矩阵乘法')}&search_type=video&wts=${wts}`;
    const expectedRid = crypto
      .createHash('md5')
      .update(expectedBase + mixinKey)
      .digest('hex');

    assert.equal(signed.wts, wts);
    assert.match(signed.w_rid, /^[0-9a-f]{32}$/);
    assert.equal(signed.w_rid, expectedRid);
    assert.equal(signed.query, `${expectedBase}&w_rid=${expectedRid}`);
  });

  it('caches mixinKey in memory for TTL and respects ENKYKLIOS_DISABLE_BILI_NETWORK', async () => {
    const prevNet = process.env.ENKYKLIOS_DISABLE_BILI_NETWORK;
    clearWbiKeysCache();
    try {
      let calls = 0;
      const fetcher = async () => {
        calls += 1;
        return {
          code: 0,
          data: {
            wbi_img: {
              img_url: 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png',
              sub_url: 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png',
            },
          },
        };
      };

      const t0 = 1_700_000_000_000;
      assert.equal(await getWbiMixinKey(fetcher, t0), 'ea1db124af3c7062474693fa704f4ff8');
      assert.equal(await getWbiMixinKey(fetcher, t0 + 5 * 60 * 1000), 'ea1db124af3c7062474693fa704f4ff8');
      assert.equal(calls, 1);

      // Refetch after 10-minute TTL expires
      assert.equal(await getWbiMixinKey(fetcher, t0 + 10 * 60 * 1000), 'ea1db124af3c7062474693fa704f4ff8');
      assert.equal(calls, 2);

      // Disabled network mode returns null without calling fetcher
      clearWbiKeysCache();
      process.env.ENKYKLIOS_DISABLE_BILI_NETWORK = '1';
      let disabledCalls = 0;
      const disabledResult = await getWbiMixinKey(async () => {
        disabledCalls += 1;
        return null;
      }, t0);
      assert.equal(disabledResult, null);
      assert.equal(disabledCalls, 0);
    } finally {
      clearWbiKeysCache();
      if (prevNet === undefined) delete process.env.ENKYKLIOS_DISABLE_BILI_NETWORK;
      else process.env.ENKYKLIOS_DISABLE_BILI_NETWORK = prevNet;
    }
  });
});

describe('bili-cli helpers unit tests', () => {
  it('parses bare seconds and mm:ss/hh:mm:ss timestamps', () => {
    assert.equal(parseTimestampOrSeconds('90'), 90);
    assert.equal(parseTimestampOrSeconds('0'), 0);
    assert.equal(parseTimestampOrSeconds('125.9'), 125);
    assert.equal(parseTimestampOrSeconds('02:05'), 125);
    assert.equal(parseTimestampOrSeconds('1:02:05'), 3725);
    assert.equal(parseTimestampOrSeconds('-5'), null);
    assert.equal(parseTimestampOrSeconds('abc'), null);
  });

  it('formats subtitle cues around target timestamp with [mm:ss] prefixes and deduplication', () => {
    const cues = [
      { startSec: 10, endSec: 15, text: '窗口外' },
      { startSec: 55, endSec: 62, text: '行列式本质' },
      { startSec: 62, endSec: 65, text: '行列式本质' },
      { startSec: 65, endSec: 70, text: '行列式本质就是面积缩放倍数' },
      { startSec: 160, endSec: 170, text: '窗口外结束' },
    ];
    const formatted = formatSubtitleAround(cues, { startSec: 50, endSec: 150 }, 1000);
    assert.equal(formatted.cueCount, 1);
    assert.equal(formatted.transcript, '[00:55] 行列式本质就是面积缩放倍数');
  });

  it('reads Netscape bili_cookies.txt fallback when bili_auth.json is absent or older', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'enkyklios-bili-cookie-'));
    try {
      const cookiePath = getBiliCookieFilePath(tmpDir);
      fs.writeFileSync(
        cookiePath,
        [
          '# Netscape HTTP Cookie File',
          '.bilibili.com\tTRUE\t/\tFALSE\t1900000000\tSESSDATA\tabc123',
          '#HttpOnly_.bilibili.com\tTRUE\t/\tTRUE\t1900000000\tbuvid3\txyz789',
        ].join('\n'),
        'utf8'
      );
      assert.equal(getBiliCookieHeader(tmpDir), 'SESSDATA=abc123; buvid3=xyz789');

      // Newer json overrides cookie file
      const jsonPath = path.join(tmpDir, 'bili_auth.json');
      fs.writeFileSync(jsonPath, JSON.stringify({ loggedIn: true, cookieHeader: 'SESSDATA=fromjson' }), 'utf8');
      const future = new Date(Date.now() + 10000);
      fs.utimesSync(jsonPath, future, future);
      assert.equal(getBiliCookieHeader(tmpDir), 'SESSDATA=fromjson');

      // Newer cookie file overrides older json
      const newer = new Date(Date.now() + 20000);
      fs.utimesSync(cookiePath, newer, newer);
      assert.equal(getBiliCookieHeader(tmpDir), 'SESSDATA=abc123; buvid3=xyz789');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('handles offline page window and around requests cleanly', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'enkyklios-bili-cli-'));
    const prevNet = process.env.ENKYKLIOS_DISABLE_BILI_NETWORK;
    const prevPath = process.env.PATH;
    try {
      process.env.ENKYKLIOS_DISABLE_BILI_NETWORK = '1';
      process.env.PATH = '';
      const pageRes = await fetchBiliPageWindow(tmpDir, {
        bvidOrUrl: 'BV1ys411472E',
        page: 2,
      });
      assert.equal(pageRes.page, 2);
      assert.equal(pageRes.url, 'https://www.bilibili.com/video/BV1ys411472E?p=2');
      assert.equal(pageRes.timeRange, '00:00-08:00');
      assert.equal(pageRes.sourceKind, 'comments-fallback');

      const aroundRes = await fetchBiliAround(tmpDir, {
        bvidOrUrl: 'BV1ys411472E',
        at: '02:05',
        page: 2,
        radiusSec: 60,
      });
      assert.equal(aroundRes.targetSec, 125);
      assert.equal(aroundRes.startSec, 65);
      assert.equal(aroundRes.endSec, 185);
      assert.equal(aroundRes.url, 'https://www.bilibili.com/video/BV1ys411472E?p=2&t=125');
      assert.equal(aroundRes.sourceKind, 'comments-fallback');
    } finally {
      if (prevNet === undefined) delete process.env.ENKYKLIOS_DISABLE_BILI_NETWORK;
      else process.env.ENKYKLIOS_DISABLE_BILI_NETWORK = prevNet;
      process.env.PATH = prevPath;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('reports explicit errors from searchBiliVideosWithMeta on disabled network, WBI failure, HTTP 412, non-zero API code, and network error', async () => {
    const prevNet = process.env.ENKYKLIOS_DISABLE_BILI_NETWORK;
    const prevFetch = globalThis.fetch;
    const navOk = () =>
      new Response(
        JSON.stringify({
          code: 0,
          data: {
            wbi_img: {
              img_url: 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png',
              sub_url: 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png',
            },
          },
        }),
        { status: 200 }
      );
    try {
      const emptyRes = await searchBiliVideosWithMeta('   ');
      assert.equal(emptyRes.items.length, 0);
      assert.ok(emptyRes.error);

      process.env.ENKYKLIOS_DISABLE_BILI_NETWORK = '1';
      const disabledRes = await searchBiliVideosWithMeta('梯度下降');
      assert.equal(disabledRes.items.length, 0);
      assert.match(disabledRes.error ?? '', /ENKYKLIOS_DISABLE_BILI_NETWORK/);

      delete process.env.ENKYKLIOS_DISABLE_BILI_NETWORK;

      // WBI failure (/nav returns HTTP 500)
      clearWbiKeysCache();
      globalThis.fetch = (async () => new Response('Server Error', { status: 500 })) as typeof fetch;
      const wbiFail500 = await searchBiliVideosWithMeta('梯度下降');
      assert.equal(wbiFail500.items.length, 0);
      assert.match(wbiFail500.error ?? '', /WBI/);

      // WBI failure (/nav missing wbi_img)
      clearWbiKeysCache();
      globalThis.fetch = (async () => new Response(JSON.stringify({ code: 0, data: {} }), { status: 200 })) as typeof fetch;
      const wbiFailMissing = await searchBiliVideosWithMeta('梯度下降');
      assert.equal(wbiFailMissing.items.length, 0);
      assert.match(wbiFailMissing.error ?? '', /WBI/);

      // HTTP 412 with non-JSON HTML body
      clearWbiKeysCache();
      globalThis.fetch = (async (input: string | URL | Request) => {
        if (String(input).includes('/nav')) return navOk();
        return new Response('<html>412 Precondition Failed</html>', { status: 412 });
      }) as typeof fetch;
      const http412Html = await searchBiliVideosWithMeta('梯度下降');
      assert.equal(http412Html.items.length, 0);
      assert.equal(http412Html.code, 412);
      assert.match(http412Html.error ?? '', /412/);

      // HTTP 412 with JSON { code: -412, message: 'request was banned' }
      clearWbiKeysCache();
      globalThis.fetch = (async (input: string | URL | Request) => {
        if (String(input).includes('/nav')) return navOk();
        return new Response(JSON.stringify({ code: -412, message: 'request was banned' }), {
          status: 412,
        });
      }) as typeof fetch;
      const http412Json = await searchBiliVideosWithMeta('梯度下降');
      assert.equal(http412Json.items.length, 0);
      assert.equal(http412Json.code, -412);
      assert.match(http412Json.error ?? '', /-412/);

      // HTTP 200 with non-zero API code (-352)
      clearWbiKeysCache();
      globalThis.fetch = (async (input: string | URL | Request) => {
        if (String(input).includes('/nav')) return navOk();
        return new Response(JSON.stringify({ code: -352, message: 'risk control' }), {
          status: 200,
        });
      }) as typeof fetch;
      const riskRes = await searchBiliVideosWithMeta('梯度下降');
      assert.equal(riskRes.items.length, 0);
      assert.equal(riskRes.code, -352);
      assert.match(riskRes.error ?? '', /-352/);

      // Network error
      clearWbiKeysCache();
      globalThis.fetch = (async (input: string | URL | Request) => {
        if (String(input).includes('/nav')) return navOk();
        throw new Error('ECONNRESET');
      }) as typeof fetch;
      const netErrRes = await searchBiliVideosWithMeta('梯度下降');
      assert.equal(netErrRes.items.length, 0);
      assert.match(netErrRes.error ?? '', /ECONNRESET/);

      // Backward compatibility for searchBiliVideos()
      assert.deepEqual(await searchBiliVideos('梯度下降'), []);
      clearWbiKeysCache();
      globalThis.fetch = (async (input: string | URL | Request) => {
        if (String(input).includes('/nav')) return navOk();
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              result: [
                {
                  bvid: 'BV1ys411472E',
                  title: '<em>梯度下降</em>直观讲解',
                  author: '3Blue1Brown',
                  duration: '10:30',
                  description: '科普',
                  play: 10000,
                  favorites: 800,
                },
              ],
            },
          }),
          { status: 200 }
        );
      }) as typeof fetch;
      const okItems = await searchBiliVideos('梯度下降', { limit: 5 });
      assert.equal(okItems.length, 1);
      assert.equal(okItems[0].bvid, 'BV1ys411472E');
      assert.equal(okItems[0].title, '梯度下降直观讲解');
    } finally {
      clearWbiKeysCache();
      globalThis.fetch = prevFetch;
      if (prevNet === undefined) delete process.env.ENKYKLIOS_DISABLE_BILI_NETWORK;
      else process.env.ENKYKLIOS_DISABLE_BILI_NETWORK = prevNet;
    }
  });

  it('exits with code 1 and emits ok:false JSON from bili-cli search on error', async () => {
    const execFileAsync = promisify(execFile);
    const cliPath = path.resolve(import.meta.dirname, '..', 'src', 'bili-cli.ts');
    let exitCode: number | string | undefined;
    let stdout = '';
    try {
      await execFileAsync(process.execPath, [cliPath, 'search', '梯度下降'], {
        env: { ...process.env, ENKYKLIOS_DISABLE_BILI_NETWORK: '1' },
      });
    } catch (err) {
      const e = err as { code?: number | string; stdout?: string };
      exitCode = e.code;
      stdout = e.stdout ?? '';
    }
    assert.equal(exitCode, 1);
    const parsed = JSON.parse(stdout) as { ok?: boolean; error?: string };
    assert.equal(parsed.ok, false);
    assert.ok(typeof parsed.error === 'string' && parsed.error.length > 0);
  });

  it('falls back to local whisper in fetchBiliAround when subtitles are unavailable', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'enkyklios-bili-around-whisper-'));
    const binDir = path.join(tmpDir, 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    const prevNet = process.env.ENKYKLIOS_DISABLE_BILI_NETWORK;
    const prevPath = process.env.PATH;
    try {
      // Minimal stub yt-dlp: produce no subtitle file, but produce clip.mp3 when -x is passed
      const ytdlpStub = path.join(binDir, 'yt-dlp');
      fs.writeFileSync(
        ytdlpStub,
        [
          '#!/bin/sh',
          'out=""',
          'is_audio=0',
          'while [ "$#" -gt 0 ]; do',
          '  if [ "$1" = "-x" ]; then is_audio=1; fi',
          '  if [ "$1" = "-o" ]; then shift; out="$1"; fi',
          '  shift',
          'done',
          'if [ "$is_audio" = "1" ] && [ -n "$out" ]; then',
          '  target=$(echo "$out" | sed "s/%(ext)s/mp3/")',
          '  echo "fake-audio" > "$target"',
          '  exit 0',
          'fi',
          'exit 0',
        ].join('\n'),
        { mode: 0o755 }
      );
      // Minimal stub mlx_whisper: write transcript txt into --output-dir
      const whisperStub = path.join(binDir, 'mlx_whisper');
      fs.writeFileSync(
        whisperStub,
        [
          '#!/bin/sh',
          'outdir=""',
          'while [ "$#" -gt 0 ]; do',
          '  if [ "$1" = "--output-dir" ]; then shift; outdir="$1"; fi',
          '  shift',
          'done',
          'if [ -n "$outdir" ]; then',
          '  printf "第一句转写\\n第二句转写\\n" > "$outdir/clip.txt"',
          'fi',
          'exit 0',
        ].join('\n'),
        { mode: 0o755 }
      );

      process.env.ENKYKLIOS_DISABLE_BILI_NETWORK = '1';
      process.env.PATH = `${binDir}:/usr/bin:/bin`;

      const res = await fetchBiliAround(tmpDir, {
        bvidOrUrl: 'BV1ys411472E',
        at: '01:00',
        radiusSec: 30,
      });
      assert.equal(res.sourceKind, 'whisper');
      assert.equal(res.cueCount, 2);
      assert.match(res.transcript, /第一句转写/);
      assert.match(res.note ?? '', /mlx_whisper/);
      assert.equal(activeTmpDirs.size, 0);
    } finally {
      if (prevNet === undefined) delete process.env.ENKYKLIOS_DISABLE_BILI_NETWORK;
      else process.env.ENKYKLIOS_DISABLE_BILI_NETWORK = prevNet;
      process.env.PATH = prevPath;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('bili-ingest timeout budget, auth fallback, cleanup & cross-platform probe', () => {
  it('selects where on win32 and which on unix platforms', () => {
    assert.equal(getCommandLookupBin('win32'), 'where');
    assert.equal(getCommandLookupBin('darwin'), 'which');
    assert.equal(getCommandLookupBin('linux'), 'which');
  });

  it('classifies yt-dlp errors accurately without false-positive auth match on command line', () => {
    // Timeout via process kill / ETIMEDOUT / stderr text
    assert.deepEqual(
      { ...classifyYtDlpFailure({ killed: true, stderr: '' }) },
      { kind: 'timeout', shouldAbortFallback: true, timedOut: true, stderr: '' }
    );
    assert.equal(classifyYtDlpFailure({ code: 'ETIMEDOUT' }).kind, 'timeout');
    assert.equal(classifyYtDlpFailure({ code: 'ETIMEDOUT' }).shouldAbortFallback, true);
    assert.equal(classifyYtDlpFailure({ stderr: 'ERROR: Read timed out.' }).kind, 'timeout');

    // Non-auth terminal failures
    assert.equal(classifyYtDlpFailure({ stderr: 'ERROR: HTTP Error 404: Not Found' }).shouldAbortFallback, true);
    assert.equal(classifyYtDlpFailure({ stderr: 'ERROR: 啥都木有' }).kind, 'not-found');
    assert.equal(classifyYtDlpFailure({ stderr: 'ERROR: Video unavailable' }).kind, 'unavailable');
    assert.equal(classifyYtDlpFailure({ stderr: 'ERROR: ECONNREFUSED' }).kind, 'network');
    assert.equal(classifyYtDlpFailure({ stderr: 'ERROR: ECONNREFUSED' }).shouldAbortFallback, true);

    // Auth / cookie / 412 failures allow fallback
    assert.equal(classifyYtDlpFailure({ stderr: 'ERROR: HTTP Error 412: Precondition Failed' }).kind, 'auth');
    assert.equal(classifyYtDlpFailure({ stderr: 'ERROR: HTTP Error 412: Precondition Failed' }).shouldAbortFallback, false);
    assert.equal(classifyYtDlpFailure({ stderr: 'Please log in to view this video' }).kind, 'auth');
    assert.equal(classifyYtDlpFailure({ stderr: 'invalid cookie jar' }).shouldAbortFallback, false);
    assert.equal(classifyYtDlpFailure({ stderr: 'api code -352 risk control' }).kind, 'auth');

    // Regression: err.message contains `--cookies`, stderr is video unavailable
    const reg = classifyYtDlpFailure({
      message: 'Command failed: yt-dlp --cookies /tmp/bili_cookies.txt https://www.bilibili.com/video/BV1ys411472E',
      stderr: 'ERROR: Video unavailable',
    });
    assert.equal(reg.kind, 'unavailable');
    assert.equal(reg.shouldAbortFallback, true);
  });

  it('short-circuits auth fallback on non-auth errors and falls back to chrome on HTTP 412', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'enkyklios-bili-authfb-'));
    const binDir = path.join(tmpDir, 'bin');
    const logPath = path.join(tmpDir, 'ytdlp.log');
    fs.mkdirSync(binDir, { recursive: true });
    const prevNet = process.env.ENKYKLIOS_DISABLE_BILI_NETWORK;
    const prevPath = process.env.PATH;

    try {
      fs.writeFileSync(getBiliCookieFilePath(tmpDir), '# Netscape HTTP Cookie File\n', 'utf8');
      process.env.ENKYKLIOS_DISABLE_BILI_NETWORK = '1';
      process.env.PATH = `${binDir}:/usr/bin:/bin`;

      // Case 1: file mode fails with 404 -> must stop after 1 call
      const ytdlpStub = path.join(binDir, 'yt-dlp');
      fs.writeFileSync(
        ytdlpStub,
        [
          '#!/bin/sh',
          `echo "$*" >> "${logPath}"`,
          'echo "ERROR: [BiliBili] BV1ys411472E: HTTP Error 404: Not Found" >&2',
          'exit 1',
        ].join('\n'),
        { mode: 0o755 }
      );
      const notFoundRes = await ingestByBvid(tmpDir, {
        bvid: 'BV1ys411472E',
        skipContactSheet: true,
        budgetMs: 15_000,
      });
      assert.equal(notFoundRes.sourceKind, 'comments-fallback');
      const callsCase1 = fs.readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean);
      assert.equal(callsCase1.length, 1);
      assert.match(callsCase1[0], /--cookies /);
      assert.equal(activeTmpDirs.size, 0);

      // Case 2: file mode fails with 412 -> falls back to chrome and succeeds with subtitle
      fs.writeFileSync(logPath, '', 'utf8');
      fs.writeFileSync(
        ytdlpStub,
        [
          '#!/bin/sh',
          `echo "$*" >> "${logPath}"`,
          'mode="none"',
          'out=""',
          'while [ "$#" -gt 0 ]; do',
          '  if [ "$1" = "--cookies" ]; then mode="file"; fi',
          '  if [ "$1" = "--cookies-from-browser" ]; then mode="chrome"; fi',
          '  if [ "$1" = "-o" ]; then shift; out="$1"; fi',
          '  shift',
          'done',
          'if [ "$mode" = "file" ]; then',
          '  echo "ERROR: HTTP Error 412: Precondition Failed" >&2',
          '  exit 1',
          'fi',
          'if [ "$mode" = "chrome" ] && [ -n "$out" ]; then',
          '  target=$(echo "$out" | sed "s/%(ext)s/srt/")',
          '  printf "1\\n00:00:01,000 --> 00:00:04,000\\n来自chrome字幕\\n\\n" > "$target"',
          '  exit 0',
          'fi',
          'exit 1',
        ].join('\n'),
        { mode: 0o755 }
      );
      const authFallbackRes = await ingestByBvid(tmpDir, {
        bvid: 'BV1ys411472E',
        skipContactSheet: true,
        budgetMs: 15_000,
      });
      assert.equal(authFallbackRes.sourceKind, 'subtitle');
      assert.match(authFallbackRes.transcript, /来自chrome字幕/);
      const callsCase2 = fs.readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean);
      assert.equal(callsCase2.length, 2);
      assert.match(callsCase2[0], /--cookies /);
      assert.match(callsCase2[1], /--cookies-from-browser chrome/);
      assert.equal(activeTmpDirs.size, 0);
    } finally {
      if (prevNet === undefined) delete process.env.ENKYKLIOS_DISABLE_BILI_NETWORK;
      else process.env.ENKYKLIOS_DISABLE_BILI_NETWORK = prevNet;
      process.env.PATH = prevPath;
      cleanupBiliTempDirs();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('degrades quickly when total budget is pre-exhausted or hit mid-flight', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'enkyklios-bili-budget-'));
    const binDir = path.join(tmpDir, 'bin');
    const ytdlpLog = path.join(tmpDir, 'ytdlp.log');
    const whisperLog = path.join(tmpDir, 'whisper.log');
    fs.mkdirSync(binDir, { recursive: true });
    const prevNet = process.env.ENKYKLIOS_DISABLE_BILI_NETWORK;
    const prevPath = process.env.PATH;

    try {
      fs.writeFileSync(getBiliCookieFilePath(tmpDir), '# Netscape HTTP Cookie File\n', 'utf8');
      fs.writeFileSync(
        path.join(binDir, 'yt-dlp'),
        ['#!/bin/sh', `echo "call" >> "${ytdlpLog}"`, 'exec sleep 15'].join('\n'),
        { mode: 0o755 }
      );
      fs.writeFileSync(
        path.join(binDir, 'mlx_whisper'),
        ['#!/bin/sh', `echo "call" >> "${whisperLog}"`, 'exec sleep 15'].join('\n'),
        { mode: 0o755 }
      );
      process.env.ENKYKLIOS_DISABLE_BILI_NETWORK = '1';
      process.env.PATH = `${binDir}:/usr/bin:/bin`;

      // Pre-exhausted budget (< 2s)
      const t0 = Date.now();
      const preDigest = await ingestByBvid(tmpDir, {
        bvid: 'BV1ys411472E',
        budgetMs: 500,
      });
      const preAround = await fetchBiliAround(tmpDir, {
        bvidOrUrl: 'BV1ys411472E',
        at: '01:00',
        budgetMs: 500,
      });
      assert.ok(Date.now() - t0 < 1500);
      assert.equal(preDigest.sourceKind, 'comments-fallback');
      assert.equal(preAround.sourceKind, 'comments-fallback');
      assert.match(preDigest.note ?? '', /超时|预算/);
      assert.match(preAround.note ?? '', /超时|预算/);
      assert.equal(fs.existsSync(ytdlpLog), false);
      assert.equal(fs.existsSync(whisperLog), false);
      assert.equal(activeTmpDirs.size, 0);

      // Mid-flight budget hit in fetchBiliAround (2.5s budget)
      const t1 = Date.now();
      const midAround = await fetchBiliAround(tmpDir, {
        bvidOrUrl: 'BV1ys411472E',
        at: '01:00',
        budgetMs: 2500,
      });
      const midAroundElapsed = Date.now() - t1;
      assert.ok(midAroundElapsed < 4500, `expected < 4500ms, got ${midAroundElapsed}ms`);
      assert.equal(midAround.sourceKind, 'comments-fallback');
      assert.match(midAround.note ?? '', /超时|预算/);
      assert.equal(fs.readFileSync(ytdlpLog, 'utf8').trim().split('\n').filter(Boolean).length, 1);
      assert.equal(fs.existsSync(whisperLog), false);
      assert.equal(activeTmpDirs.size, 0);

      // Mid-flight budget hit in ingestByBvid with skipContactSheet=false
      fs.writeFileSync(ytdlpLog, '', 'utf8');
      const t2 = Date.now();
      const midDigest = await ingestByBvid(tmpDir, {
        bvid: 'BV1ys411472E',
        skipContactSheet: false,
        defaultWindowIfMissing: true,
        budgetMs: 2500,
      });
      const midDigestElapsed = Date.now() - t2;
      assert.ok(midDigestElapsed < 4500, `expected < 4500ms, got ${midDigestElapsed}ms`);
      assert.equal(midDigest.sourceKind, 'comments-fallback');
      assert.match(midDigest.note ?? '', /超时|预算/);
      assert.equal(fs.readFileSync(ytdlpLog, 'utf8').trim().split('\n').filter(Boolean).length, 1);
      assert.equal(fs.existsSync(whisperLog), false);
      assert.equal(activeTmpDirs.size, 0);
    } finally {
      if (prevNet === undefined) delete process.env.ENKYKLIOS_DISABLE_BILI_NETWORK;
      else process.env.ENKYKLIOS_DISABLE_BILI_NETWORK = prevNet;
      process.env.PATH = prevPath;
      cleanupBiliTempDirs();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('tracks activeTmpDirs during execution and removes them via cleanupBiliTempDirs()', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'enkyklios-bili-cleanup-'));
    const binDir = path.join(tmpDir, 'bin');
    const readyMarker = path.join(tmpDir, 'ready');
    fs.mkdirSync(binDir, { recursive: true });
    const prevNet = process.env.ENKYKLIOS_DISABLE_BILI_NETWORK;
    const prevPath = process.env.PATH;

    try {
      cleanupBiliTempDirs();
      fs.writeFileSync(getBiliCookieFilePath(tmpDir), '# Netscape HTTP Cookie File\n', 'utf8');
      fs.writeFileSync(
        path.join(binDir, 'yt-dlp'),
        ['#!/bin/sh', `touch "${readyMarker}"`, 'exec sleep 15'].join('\n'),
        { mode: 0o755 }
      );
      process.env.ENKYKLIOS_DISABLE_BILI_NETWORK = '1';
      process.env.PATH = `${binDir}:/usr/bin:/bin`;

      const promise = fetchBiliAround(tmpDir, {
        bvidOrUrl: 'BV1ys411472E',
        at: '01:00',
        budgetMs: 2500,
      });

      const waitDeadline = Date.now() + 2000;
      while (!fs.existsSync(readyMarker) && Date.now() < waitDeadline) {
        await new Promise((r) => setTimeout(r, 20));
      }
      assert.equal(fs.existsSync(readyMarker), true, 'yt-dlp stub should have started');
      assert.equal(activeTmpDirs.size, 1);
      const trackedDir = Array.from(activeTmpDirs)[0];
      assert.equal(fs.existsSync(trackedDir), true);

      const cleaned = cleanupBiliTempDirs();
      assert.ok(cleaned >= 1);
      assert.equal(activeTmpDirs.size, 0);
      assert.equal(fs.existsSync(trackedDir), false);
      assert.equal(cleanupBiliTempDirs(), 0);

      const res = await promise;
      assert.equal(res.sourceKind, 'comments-fallback');
      assert.equal(activeTmpDirs.size, 0);
    } finally {
      if (prevNet === undefined) delete process.env.ENKYKLIOS_DISABLE_BILI_NETWORK;
      else process.env.ENKYKLIOS_DISABLE_BILI_NETWORK = prevNet;
      process.env.PATH = prevPath;
      cleanupBiliTempDirs();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
