import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  cropAndDedupeSubtitle,
  extractBvid,
  extractCommentTimeRange,
  getBiliCachePath,
  importBiliManual,
  loadTeacherList,
  parseBiliJsonSubtitle,
  parseSrtOrVtt,
  parseTimeRange,
  rankBiliCandidates,
  readBiliCache,
  writeBiliCache,
} from '../src/bili-ingest.ts';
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
