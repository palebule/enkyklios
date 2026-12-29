import fs from 'node:fs';
import path from 'node:path';
import type {
  AppStore,
  BoardStatus,
  LearnerProfile,
  LearningDomain,
} from './types.ts';
import { createDemoSeedStore, createEmptyStore } from './seed.ts';
import { getLatestAttention } from './analytics.ts';
import { withFileLock, writeTextFileAtomic } from './store/atomic-fs.ts';
import { isValidStore } from './store/helpers.ts';
import { buildMarkdownReport } from './store/report.ts';
import {
  buildFullState,
  buildModelContextFromStore,
  computeBoardStatusForDomain,
} from './store/context.ts';
import {
  type DeleteEntityArgs,
  type EnsureNodeArgs,
  type LogAttentionArgs,
  type LogDrillArgs,
  type RecordSessionArgs,
  type ResolveMistakeArgs,
  type SaveLearningPlanArgs,
  type SnoozeWarmupArgs,
  type SubmitQuizAnswerArgs,
  type SwitchOrCreateDomainArgs,
  type UpdateNodeArgs,
  type UpdateProblemStatusArgs,
  decideProposalInStore,
  deleteEntityInStore,
  deleteProblemMapItemInStore,
  ensureNodeInStore,
  loadProblemToBoardInStore,
  logAttentionInStore,
  logDrillInStore,
  recordSessionInStore,
  resolveMistakeInStore,
  saveLearningPlanInStore,
  saveProfileInStore,
  snoozeWarmupInStore,
  submitQuizAnswerInStore,
  switchOrCreateDomainInStore,
  touchDailyHeartbeatInStore,
  updateNodeInStore,
  updateProblemStatusInStore,
} from './store/learning-ops.ts';
import { type CommitLearningUpdateArgs, commitLearningUpdateInStore } from './store/commit.ts';
import {
  type SaveTrickArgs,
  deleteTrickInStore,
  pinTrickToBoardInStore,
  saveTrickInStore,
} from './store/tricks.ts';
import {
  type UpdateBoardNoteArgs,
  archiveBoardInStore,
  clearBoardInStore,
  deleteBoardHistoryInStore,
  updateBoardNoteInStore,
} from './store/board-ops.ts';
import {
  ingestInboxImageFileWithMutator,
  ingestVisualFileWithMutator,
  pullLatestFeishuPhotoWithMutator,
  syncActiveNodeToBoardInStore,
} from './store/visuals.ts';

export { buildTimeCapsules } from './store/board.ts';

export class StoreManager {
  public readonly dataDir: string;
  public readonly storePath: string;
  public readonly backupPath: string;
  public readonly lockPath: string;
  private readonly seedIfEmpty: boolean;
  private cache: AppStore | null = null;
  private cachedMtimeMs = -1;

  constructor(dataDir: string, options?: { seedIfEmpty?: boolean }) {
    this.dataDir = dataDir;
    this.storePath = path.join(dataDir, 'store.json');
    this.backupPath = path.join(dataDir, 'store.json.bak');
    this.lockPath = path.join(dataDir, '.store.lock');
    this.seedIfEmpty = options?.seedIfEmpty ?? false;
    fs.mkdirSync(dataDir, { recursive: true });
  }

  private tryReadFile(filePath: string): AppStore | null {
    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed: unknown = JSON.parse(raw);
      return isValidStore(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  public load(): AppStore {
    let statMtime = -1;
    let exists = false;
    try {
      const st = fs.statSync(this.storePath);
      statMtime = st.mtimeMs;
      exists = true;
    } catch {
      exists = false;
    }

    if (exists && this.cache && statMtime === this.cachedMtimeMs) {
      return structuredClone(this.cache);
    }

    if (exists) {
      const primary = this.tryReadFile(this.storePath);
      if (primary) {
        this.cache = primary;
        this.cachedMtimeMs = statMtime;
        return structuredClone(primary);
      }
    }

    return withFileLock(this.lockPath, () => {
      let lockedMtime = -1;
      try {
        lockedMtime = fs.statSync(this.storePath).mtimeMs;
      } catch {
        lockedMtime = -1;
      }
      const recoveredPrimary = this.tryReadFile(this.storePath);
      if (recoveredPrimary) {
        this.cache = recoveredPrimary;
        this.cachedMtimeMs = lockedMtime;
        return structuredClone(recoveredPrimary);
      }

      // Primary file missing or corrupted -> fallback to .bak
      const backup = this.tryReadFile(this.backupPath);
      if (backup) {
        this.writeAtomicFile(backup, false);
        return structuredClone(backup);
      }

      const initial = this.seedIfEmpty ? createDemoSeedStore() : createEmptyStore();
      this.writeAtomicFile(initial, true);
      return structuredClone(initial);
    });
  }

  private writeAtomicFile(store: AppStore, updateBackup: boolean): void {
    fs.mkdirSync(this.dataDir, { recursive: true });

    if (updateBackup && fs.existsSync(this.storePath)) {
      const existing = this.tryReadFile(this.storePath);
      if (existing) {
        writeTextFileAtomic(this.backupPath, JSON.stringify(existing, null, 2));
      }
    }

    const payload = JSON.stringify(store, null, 2);
    writeTextFileAtomic(this.storePath, payload);

    const st = fs.statSync(this.storePath);
    this.cache = structuredClone(store);
    this.cachedMtimeMs = st.mtimeMs;
  }

  public save(store: AppStore): void {
    withFileLock(this.lockPath, () => {
      this.writeAtomicFile(store, true);
    });
  }

  public mutate<T>(fn: (store: AppStore) => T): T {
    return withFileLock(this.lockPath, () => {
      this.cachedMtimeMs = -1;
      const store = this.load();
      const result = fn(store);
      this.writeAtomicFile(store, true);
      return result;
    });
  }

  public getFullState(now = new Date(), options?: { historySnapshotId?: string | null }) {
    return buildFullState(this.load(), this.dataDir, now, options);
  }

  public computeBoardStatus(domain: LearningDomain | null, now = new Date()): BoardStatus {
    return computeBoardStatusForDomain(this.dataDir, domain, now);
  }

  public buildModelContext(
    domainId?: string,
    options?: { includeBarrierMap?: boolean; includeRoadmap?: boolean; includeQuizMeta?: boolean },
    now = new Date()
  ) {
    return buildModelContextFromStore(this.load(), this.dataDir, domainId, options, now);
  }

  public touchDailyHeartbeat(
    store: AppStore,
    domainId: string,
    nodeId?: string,
    takeaway?: string,
    now = new Date()
  ): void {
    touchDailyHeartbeatInStore(store, domainId, nodeId, takeaway, now);
  }

  public switchOrCreateDomain(args: SwitchOrCreateDomainArgs) {
    return this.mutate((store) => switchOrCreateDomainInStore(store, args));
  }

  public saveProfile(patch: Partial<LearnerProfile>) {
    return this.mutate((store) => saveProfileInStore(store, patch));
  }

  public decideProposal(proposalId: string, decision: 'accept' | 'dismiss') {
    return this.mutate((store) => decideProposalInStore(store, proposalId, decision));
  }

  public updateNode(args: UpdateNodeArgs) {
    return this.mutate((store) => updateNodeInStore(store, args));
  }

  public submitQuizAnswer(args: SubmitQuizAnswerArgs) {
    return this.mutate((store) => submitQuizAnswerInStore(store, args));
  }

  public logDrill(args: LogDrillArgs) {
    return this.mutate((store) => logDrillInStore(store, args));
  }

  public resolveMistake(args: ResolveMistakeArgs) {
    return this.mutate((store) => resolveMistakeInStore(store, args));
  }

  public recordSession(args: RecordSessionArgs) {
    return this.mutate((store) => recordSessionInStore(store, args));
  }

  public logAttention(args: LogAttentionArgs) {
    return this.mutate((store) => logAttentionInStore(store, args));
  }

  public saveLearningPlan(args: SaveLearningPlanArgs) {
    return this.mutate((store) => saveLearningPlanInStore(store, args));
  }

  public ensureNode(params: EnsureNodeArgs) {
    return this.mutate((store) => ensureNodeInStore(store, params));
  }

  public commitLearningUpdate(args: CommitLearningUpdateArgs) {
    return this.mutate((store) => commitLearningUpdateInStore(store, args));
  }

  public saveTrick(args: SaveTrickArgs) {
    return this.mutate((store) => saveTrickInStore(store, args));
  }

  public deleteTrick(args: { domainId?: string; trickId: string }) {
    return this.mutate((store) => deleteTrickInStore(store, args));
  }

  public pinTrickToBoard(args: { domainId?: string; trickId: string }) {
    return this.mutate((store) => pinTrickToBoardInStore(store, args));
  }

  public loadProblemToBoard(args: { domainId?: string; problemId: string }) {
    return this.mutate((store) => loadProblemToBoardInStore(store, args));
  }

  public updateProblemStatus(args: UpdateProblemStatusArgs) {
    return this.mutate((store) => updateProblemStatusInStore(store, args));
  }

  public snoozeWarmup(args?: SnoozeWarmupArgs) {
    return this.mutate((store) => snoozeWarmupInStore(store, args));
  }

  public deleteProblemMapItem(args: { domainId?: string; problemId: string }) {
    return this.mutate((store) => deleteProblemMapItemInStore(store, args));
  }

  public resetStore(mode: 'empty' | 'demo') {
    const next = mode === 'demo' ? createDemoSeedStore() : createEmptyStore();
    this.save(next);
    return {
      mode,
      domainCount: next.domains.length,
      activeDomainId: next.activeDomainId,
    };
  }

  public updateBoardNote(args: UpdateBoardNoteArgs) {
    return this.mutate((store) => updateBoardNoteInStore(store, args));
  }

  public clearBoard(
    target: 'notes' | 'problem' | 'visuals' | 'all' = 'all',
    domainId?: string
  ) {
    return this.mutate((store) => clearBoardInStore(store, target, domainId));
  }

  public archiveBoard(args?: { domainId?: string; clearAfter?: boolean; title?: string }) {
    return this.mutate((store) => archiveBoardInStore(store, args));
  }

  public deleteBoardHistory(args: { snapshotId: string; domainId?: string }) {
    return this.mutate((store) => deleteBoardHistoryInStore(store, args));
  }

  public ingestVisualFile(filePath: string) {
    return ingestVisualFileWithMutator((fn) => this.mutate(fn), filePath);
  }

  public ingestInboxImageFile(filePath: string) {
    return ingestInboxImageFileWithMutator(this.dataDir, (fn) => this.mutate(fn), filePath);
  }

  public pullLatestFeishuPhoto(domainId?: string) {
    return pullLatestFeishuPhotoWithMutator(this.dataDir, (fn) => this.mutate(fn), domainId);
  }

  public syncActiveNodeToBoard(domainId?: string, nodeId?: string) {
    return this.mutate((store) => syncActiveNodeToBoardInStore(store, domainId, nodeId));
  }

  public exportReport(scope: 'active' | 'all' = 'active', domainId?: string): string {
    const store = this.load();
    return buildMarkdownReport(store, scope, domainId);
  }

  public deleteEntity(args: DeleteEntityArgs) {
    return this.mutate((store) => deleteEntityInStore(store, args));
  }

  public getLatestAttentionScore(): number | null {
    const store = this.load();
    return getLatestAttention(store.attentionSamples)?.score ?? null;
  }
}
