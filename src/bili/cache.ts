import fs from 'node:fs';
import path from 'node:path';
import type { Archetype, BiliDigest } from '../types.ts';
import { writeTextFileAtomic } from '../store/atomic-fs.ts';

export interface BiliTeacherConfig {
  byArchetype: Record<string, string[]>;
  global?: string[];
}

export const DEFAULT_TEACHER_CONFIG: BiliTeacherConfig = {
  byArchetype: {
    'formal-deductive': [
      '3Blue1Brown',
      '宋浩老师官方',
      '宋浩',
      '漫士沉思录',
      '李永乐老师',
      '李永乐',
      '妈咪说MommyTalk',
      '可汗学院',
    ],
    'conceptual-system': [
      '李永乐老师',
      '回形针',
      '毕导',
      '芳斯塔芙',
      '无穷小亮的科普日常',
      '一席',
    ],
    'procedural-build': [
      '黑马程序员',
      '尚硅谷',
      '技术胖',
      '遇见狂神说',
      'Fireship',
      '正月点灯笼',
    ],
    'memory-linguistic': ['英语兔', '小约翰可汗', '渤海小吏'],
    'creative-expression': ['doyoudo', '影视飓风', 'Oeasy'],
    'embodied-practice': ['卓叔增重', '欧阳春晓', '周六野'],
  },
  global: ['3Blue1Brown', '李永乐老师', '宋浩老师官方', '漫士沉思录'],
};

export function loadTeacherList(dataDir: string, archetype?: Archetype | string): string[] {
  const cfgPath = path.join(dataDir, 'bili-teachers.json');
  let config: BiliTeacherConfig = DEFAULT_TEACHER_CONFIG;
  if (fs.existsSync(cfgPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as Partial<BiliTeacherConfig>;
      if (parsed && typeof parsed === 'object' && parsed.byArchetype && typeof parsed.byArchetype === 'object') {
        config = {
          byArchetype: { ...DEFAULT_TEACHER_CONFIG.byArchetype, ...parsed.byArchetype },
          global: Array.isArray(parsed.global) ? parsed.global : DEFAULT_TEACHER_CONFIG.global,
        };
      }
    } catch {
      // Fallback to built-in config when local JSON is malformed
    }
  }
  const primary = archetype ? config.byArchetype[archetype] ?? [] : [];
  const global = config.global ?? [];
  return Array.from(new Set([...primary, ...global]));
}

function sanitizeNodeId(nodeId: string): string {
  return nodeId.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'default';
}

export function getBiliCachePath(dataDir: string, nodeId: string): string {
  return path.join(dataDir, 'bili_cache', `${sanitizeNodeId(nodeId)}.json`);
}

export function readBiliCache(dataDir: string, nodeId: string): BiliDigest | null {
  try {
    const filePath = getBiliCachePath(dataDir, nodeId);
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as BiliDigest;
    if (!parsed || typeof parsed.bvid !== 'string' || typeof parsed.transcript !== 'string') {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function writeBiliCache(dataDir: string, nodeId: string, digest: BiliDigest): void {
  const filePath = getBiliCachePath(dataDir, nodeId);
  writeTextFileAtomic(filePath, JSON.stringify(digest, null, 2));
}
