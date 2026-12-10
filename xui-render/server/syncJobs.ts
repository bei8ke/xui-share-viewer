// ─── 云端同步后台任务 ────────────────────────────────────────────────────────
// 解决「点同步后一直转圈、不知道进度、切换页面任务就丢了」的问题：
//
// 旧流程：runCloudSync 是单次长 HTTP 请求，几十上百条转发要跑几分钟。
//   浏览器/代理随时可能掐掉长请求；切页面后前端拿不到结果，用户只能干等。
// 新流程：点「开始同步」只创建任务并立即返回 jobId，服务端在进程内逐条执行，
//   每完成一条就把进度写进数据库；前端每 2 秒轮询一次查进度。
//
// 免费服务器（Render 免费版）限制下的取舍：
//   - 免费版没有后台 worker / 定时任务，所以任务跑在 Web 进程内，不另起进程；
//   - 任务状态全部落库：刷新、切换页面、关闭浏览器都不会丢进度，回来继续看；
//   - 轮询请求本身就是心跳，同步进行中实例不会因 15 分钟无请求而休眠；
//   - 若实例休眠或重启导致任务中断，任务会被标记「已中断」，点「继续同步」
//     从断点重跑（已成功的条目不再重跑）；
//   - 同一时间只跑一个任务，避免并发重复写库。

import { and, desc, eq, inArray } from "drizzle-orm";
import { nanoid } from "nanoid";
import { getDb } from "./db";
import { records, syncJobItems, syncJobs } from "../drizzle/schema";
import {
  fetchForwardInventory,
  getSyncPanel,
  loadSyncSettings,
  processSyncItem,
  type ForwardInventoryItem,
  type SyncItemResult,
  type SyncItemStatus,
  type SyncPanelCache,
  type SyncRunResult,
} from "./cloudSync";
import { getRecordById, overwriteRecordById, upsertRecordGuarded } from "./db";

/** 任务多久没更新进度就视为中断（实例休眠/重启）。轮询间隔 2 秒，正常任务每条最多约 30 秒。 */
const STALE_MS = 10 * 60 * 1000;

/** 进程内正在跑的任务（防重复执行；进程重启后集合清空，靠 STALE_MS 兜底） */
const runningJobs = new Set<string>();

export type SyncJobStatus = "running" | "done" | "failed" | "interrupted";

export type SyncJobView = {
  jobId: string;
  batchId: string;
  status: SyncJobStatus;
  total: number;
  doneCount: number;
  successCount: number;
  failedCount: number;
  skippedCount: number;
  /** 冲突条数（撞键待用户处理覆盖/跳过） */
  conflictCount: number;
  currentName: string | null;
  error: string | null;
  createdAt: Date;
  updatedAt: Date;
};

/** 冲突对应的现存记录摘要（供前端显示“旧记录”） */
export type ConflictRecordSummary = {
  id: number;
  remark: string;
  panelId: string;
  accelerateIp: string;
  acceleratePort: number;
};

/** 任务明细里的逐条结果：进行中的任务会有 pending（待处理）条目 */
export type SyncJobItemResult = Omit<SyncItemResult, "status"> & {
  status: SyncItemStatus | "pending" | "conflict";
  /** 任务条目 id（冲突处理时用） */
  itemId: number;
  /** 冲突对应的现存记录 id（status=conflict 时有值） */
  conflictRecordId?: number;
  /** 冲突对应的现存记录摘要 */
  conflictRecord?: ConflictRecordSummary;
};

export type SyncJobDetail = SyncJobView & {
  results: SyncJobItemResult[];
  summary: SyncRunResult["summary"];
};

function toJobView(row: typeof syncJobs.$inferSelect): SyncJobView {
  return {
    jobId: row.jobId,
    batchId: row.batchId,
    status: row.status as SyncJobStatus,
    total: row.total,
    doneCount: row.doneCount,
    successCount: row.successCount,
    failedCount: row.failedCount,
    skippedCount: row.skippedCount,
    conflictCount: row.conflictCount,
    currentName: row.currentName,
    error: row.error,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function parseLinks(json: string | null | undefined): Array<{ ip: string; link: string }> | undefined {
  if (!json) return undefined;
  try {
    const parsed = JSON.parse(json) as unknown;
    if (Array.isArray(parsed)) return parsed as Array<{ ip: string; link: string }>;
  } catch {
    // 解析失败则忽略
  }
  return undefined;
}

/**
 * 解析任务快照里的加速 IP 列表。
 * 注意：startSyncJob 存的是字符串数组 JSON（["1.2.3.4", ...]），不是 [{ip, link}]；
 * 旧版 parseLinks 按对象解析再取 .ip 会得到 [undefined, undefined]，导致后续
 * 生成的链接地址为空（扫码后地址栏空白，节点无法使用）。两种形状都兼容。
 */
function parseIpList(json: string | null | undefined): string[] {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: string[] = [];
    for (const e of parsed) {
      if (typeof e === "string" && e) out.push(e);
      else if (e && typeof e === "object" && typeof (e as { ip?: unknown }).ip === "string" && (e as { ip: string }).ip) {
        out.push((e as { ip: string }).ip);
      }
    }
    return out;
  } catch {
    return [];
  }
}

function itemToResult(row: typeof syncJobItems.$inferSelect): SyncJobItemResult {
  return {
    forwardId: row.forwardId,
    itemId: row.id,
    name: row.name || "",
    tunnelName: row.tunnelName || "",
    panelIp: row.panelIp || "",
    inboundPort: row.inboundPort,
    accelerateIp: row.accelerateIp || "",
    accelerateIps: parseIpList(row.accelerateIps).length > 0 ? parseIpList(row.accelerateIps) : row.accelerateIp ? [row.accelerateIp] : [],
    acceleratePort: row.acceleratePort,
    inboundId: row.inboundId ?? undefined,
    protocol: row.protocol ?? undefined,
    status: row.status as SyncJobItemResult["status"],
    vmessLinks: parseLinks(row.vmessLinks),
    vmessLink: parseLinks(row.vmessLinks)?.[0]?.link ?? null,
    clashLink: row.clashLink,
    recordId: row.recordId ?? undefined,
    conflictRecordId: row.conflictRecordId ?? undefined,
    error: row.error ?? undefined,
    warning: row.warning ?? undefined,
  };
}

/** 把任务条目快照还原成转发对象（执行器与冲突处理共用） */
function itemToForward(item: typeof syncJobItems.$inferSelect): ForwardInventoryItem {
  return {
    id: item.forwardId,
    name: item.name || "",
    tunnelId: 0,
    tunnelName: item.tunnelName || "",
    inIp: "",
    inPort: 0,
    remoteAddr: `${item.panelIp}:${item.inboundPort}`,
    strategy: "",
    status: 1,
    panelIp: item.panelIp || "",
    inboundPort: item.inboundPort,
    accelerateIp: item.accelerateIp || "",
    accelerateIps: parseIpList(item.accelerateIps),
    acceleratePort: item.acceleratePort,
  };
}

/** 运行中的任务若超过 STALE_MS 没有进度更新，标记为已中断（实例休眠/重启所致） */
async function markStaleJobsInterrupted(): Promise<void> {
  const db = await getDb();
  if (!db) return;
  const rows = await db.select().from(syncJobs).where(eq(syncJobs.status, "running"));
  const now = Date.now();
  for (const row of rows) {
    if (!runningJobs.has(row.jobId) && now - new Date(row.updatedAt).getTime() > STALE_MS) {
      await db
        .update(syncJobs)
        .set({ status: "interrupted", error: "任务中断：服务器休眠或重启，可点「继续同步」从断点重跑", currentName: null })
        .where(eq(syncJobs.jobId, row.jobId));
    }
  }
}

async function getRunningJob(): Promise<SyncJobView | null> {
  await markStaleJobsInterrupted();
  const db = await getDb();
  if (!db) return null;
  const rows = await db
    .select()
    .from(syncJobs)
    .where(eq(syncJobs.status, "running"))
    .orderBy(desc(syncJobs.createdAt))
    .limit(1);
  return rows.length > 0 ? toJobView(rows[0]) : null;
}

/**
 * 创建同步任务：快照选中的转发映射，立即返回 jobId，后台逐条执行。
 * 已有任务在跑时不再新建，直接返回正在跑的任务（避免并发重复写库）。
 */
export async function startSyncJob(forwardIds: number[]): Promise<{ jobId: string; resumed: boolean }> {
  const running = await getRunningJob();
  if (running) return { jobId: running.jobId, resumed: true };

  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const settings = await loadSyncSettings();
  const inventory = await fetchForwardInventory(settings);
  const byId = new Map(inventory.forwards.map((f) => [f.id, f]));

  const jobId = nanoid(16);
  const batchId = `cloudsync_${nanoid(12)}`;

  const items: Array<typeof syncJobItems.$inferInsert> = [];
  let skipped = 0;
  for (const forwardId of forwardIds) {
    const f = byId.get(forwardId);
    if (!f) {
      items.push({
        jobId,
        forwardId,
        name: "",
        status: "skipped",
        error: "该转发已不存在（请重新拉取转发列表）",
      });
      skipped += 1;
      continue;
    }
    // 映射失败的条目创建时直接记为跳过，不进入执行队列
    if (f.mappingError || !f.panelIp || !f.accelerateIp) {
      items.push({
        jobId,
        forwardId: f.id,
        name: f.name,
        tunnelName: f.tunnelName || "",
        panelIp: f.panelIp,
        inboundPort: f.inboundPort,
        accelerateIp: f.accelerateIp,
        accelerateIps: JSON.stringify(f.accelerateIps ?? []),
        acceleratePort: f.acceleratePort,
        status: "skipped",
        error: f.mappingError || "映射信息不完整",
      });
      skipped += 1;
      continue;
    }
    items.push({
      jobId,
      forwardId: f.id,
      name: f.name,
      tunnelName: f.tunnelName || "",
      panelIp: f.panelIp,
      inboundPort: f.inboundPort,
      accelerateIp: f.accelerateIp,
      accelerateIps: JSON.stringify(f.accelerateIps ?? []),
      acceleratePort: f.acceleratePort,
      status: "pending",
    });
  }

  await db.insert(syncJobs).values({
    jobId,
    batchId,
    status: "running",
    total: items.length,
    doneCount: skipped,
    successCount: 0,
    failedCount: 0,
    skippedCount: skipped,
    conflictCount: 0,
  });
  for (const item of items) {
    await db.insert(syncJobItems).values(item);
  }

  // 后台执行，不阻塞返回
  void executeSyncJob(jobId).catch((e) => {
    console.error(`[SyncJob ${jobId}] runner failed:`, e);
  });
  return { jobId, resumed: false };
}

/** 后台执行器：逐条处理 pending 条目，每条完成后写回进度 */
export async function executeSyncJob(jobId: string): Promise<void> {
  if (runningJobs.has(jobId)) return;
  runningJobs.add(jobId);
  const db = await getDb();
  try {
    if (!db) throw new Error("Database not available");
    const jobRows = await db.select().from(syncJobs).where(eq(syncJobs.jobId, jobId)).limit(1);
    if (jobRows.length === 0) return;
    const job = jobRows[0];
    if (job.status !== "running") return;

    const settings = await loadSyncSettings();
    const pending = await db
      .select()
      .from(syncJobItems)
      .where(and(eq(syncJobItems.jobId, jobId), eq(syncJobItems.status, "pending")))
      .orderBy(syncJobItems.id);

    const panelCache: SyncPanelCache = new Map();
    let done = job.doneCount;
    let success = job.successCount;
    let failed = job.failedCount;
    let skipped = job.skippedCount;
    let conflict = job.conflictCount;

    for (const item of pending) {
      // 任务被外部改成非 running（理论上不会发生）时停下
      const cur = await db.select({ status: syncJobs.status }).from(syncJobs).where(eq(syncJobs.jobId, jobId)).limit(1);
      if (cur.length === 0 || cur[0].status !== "running") return;

      await db
        .update(syncJobs)
        .set({ currentName: item.name || null })
        .where(eq(syncJobs.jobId, jobId));

      const snapshot = itemToForward(item);
      const panelUrl = `http://${snapshot.panelIp}:${settings.xuiPanelPort}`;

      try {
        const panel = await getSyncPanel(panelCache, panelUrl, settings);
        const { result, upsert } = await processSyncItem(snapshot, panel, panelUrl, job.batchId);
        // 逐条写库：带守卫的 upsert（身份键 panelId + acceleratePort）。
        // 同一条转发静默更新；编号不同的转发撞键时记为 conflict，先不写库，等用户处理。
        let itemStatus: SyncJobItemResult["status"] = result.status;
        let recordId: number | null = null;
        let conflictRecordId: number | null = null;
        let error = result.error ?? null;
        if (upsert) {
          const guarded = await upsertRecordGuarded({ ...upsert, panelForwardId: snapshot.id });
          if (guarded.outcome === "conflict") {
            itemStatus = "conflict";
            recordId = guarded.record.id;
            conflictRecordId = guarded.record.id;
            error = `该位置已被另一条转发占用（${guarded.record.remark || "未命名"}），请选择覆盖或跳过`;
          } else {
            recordId = guarded.recordId;
          }
        }
        await db
          .update(syncJobItems)
          .set({
            status: itemStatus,
            conflictRecordId,
            inboundId: result.inboundId ?? null,
            protocol: result.protocol ?? null,
            vmessLinks: result.vmessLinks ? JSON.stringify(result.vmessLinks) : null,
            clashLink: result.clashLink ?? null,
            recordId,
            error,
            warning: result.warning ?? null,
          })
          .where(eq(syncJobItems.id, item.id));
        done += 1;
        if (itemStatus === "success") success += 1;
        else if (itemStatus === "failed") failed += 1;
        else if (itemStatus === "conflict") conflict += 1;
        else skipped += 1;
      } catch (e) {
        const msg = e instanceof Error ? e.message : "未知错误";
        await db
          .update(syncJobItems)
          .set({ status: "failed", error: msg })
          .where(eq(syncJobItems.id, item.id));
        done += 1;
        failed += 1;
      }

      await db
        .update(syncJobs)
        .set({ doneCount: done, successCount: success, failedCount: failed, skippedCount: skipped, conflictCount: conflict })
        .where(eq(syncJobs.jobId, jobId));
    }

    await db
      .update(syncJobs)
      .set({ status: "done", currentName: null })
      .where(eq(syncJobs.jobId, jobId));
  } catch (e) {
    console.error(`[SyncJob ${jobId}] fatal:`, e);
    try {
      const db2 = await getDb();
      if (db2) {
        await db2
          .update(syncJobs)
          .set({ status: "failed", currentName: null, error: e instanceof Error ? e.message : "同步任务异常终止" })
          .where(eq(syncJobs.jobId, jobId));
      }
    } catch {
      // 写库也失败时无能为力，任务靠 STALE_MS 兜底变「已中断」
    }
  } finally {
    runningJobs.delete(jobId);
  }
}

/** 查单个任务（含逐条结果）；顺带把超时的 running 任务标为已中断 */
export async function getSyncJob(jobId: string): Promise<SyncJobDetail | null> {
  await markStaleJobsInterrupted();
  const db = await getDb();
  if (!db) return null;
  const rows = await db.select().from(syncJobs).where(eq(syncJobs.jobId, jobId)).limit(1);
  if (rows.length === 0) return null;
  const job = toJobView(rows[0]);
  const itemRows = await db
    .select()
    .from(syncJobItems)
    .where(eq(syncJobItems.jobId, jobId))
    .orderBy(syncJobItems.id);
  const results = itemRows.map(itemToResult);
  // 给冲突条目附上现存记录摘要（供前端显示“旧记录”）
  const conflictIds = Array.from(
    new Set(results.filter((r) => r.status === "conflict" && r.conflictRecordId).map((r) => r.conflictRecordId as number))
  );
  if (conflictIds.length > 0) {
    const recs = await db.select().from(records).where(inArray(records.id, conflictIds));
    const map = new Map(
      recs.map((r) => [
        r.id,
        { id: r.id, remark: r.remark ?? "", panelId: r.panelId, accelerateIp: r.accelerateIp, acceleratePort: r.acceleratePort } as ConflictRecordSummary,
      ])
    );
    for (const r of results) {
      if (r.status === "conflict" && r.conflictRecordId) r.conflictRecord = map.get(r.conflictRecordId);
    }
  }
  return {
    ...job,
    results,
    summary: {
      total: results.length,
      success: results.filter((r) => r.status === "success").length,
      failed: results.filter((r) => r.status === "failed").length,
      skipped: results.filter((r) => r.status === "skipped").length,
      conflict: results.filter((r) => r.status === "conflict").length,
    },
  };
}

/** 最近的同步任务（供同步页展示进行中/历史任务） */
export async function listSyncJobs(limit = 5): Promise<SyncJobView[]> {
  await markStaleJobsInterrupted();
  const db = await getDb();
  if (!db) return [];
  const rows = await db
    .select()
    .from(syncJobs)
    .orderBy(desc(syncJobs.createdAt))
    .limit(limit);
  return rows.map(toJobView);
}

/** 从断点继续：仅重跑 pending 条目，已成功的条目不再重跑（冲突条目也不动，等用户处理） */
export async function resumeSyncJob(jobId: string): Promise<{ jobId: string; resumed: boolean }> {
  const running = await getRunningJob();
  if (running) return { jobId: running.jobId, resumed: true };
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const rows = await db.select().from(syncJobs).where(eq(syncJobs.jobId, jobId)).limit(1);
  if (rows.length === 0) throw new Error("任务不存在");
  const job = rows[0];
  if (job.status === "running") return { jobId, resumed: true };
  if (job.status === "done") {
    const pending = await db
      .select({ id: syncJobItems.id })
      .from(syncJobItems)
      .where(and(eq(syncJobItems.jobId, jobId), eq(syncJobItems.status, "pending")))
      .limit(1);
    if (pending.length === 0) return { jobId, resumed: false };
  }
  await db
    .update(syncJobs)
    .set({ status: "running", error: null, currentName: null })
    .where(eq(syncJobs.jobId, jobId));
  void executeSyncJob(jobId).catch((e) => {
    console.error(`[SyncJob ${jobId}] resume failed:`, e);
  });
  return { jobId, resumed: true };
}

/** 按条目现状重算任务计数（冲突处理后调用；done = 非 pending 条目数） */
async function recountJob(jobId: string): Promise<void> {
  const db = await getDb();
  if (!db) return;
  const items = await db
    .select({ status: syncJobItems.status })
    .from(syncJobItems)
    .where(eq(syncJobItems.jobId, jobId));
  const count = (s: string) => items.filter((i) => i.status === s).length;
  await db
    .update(syncJobs)
    .set({
      doneCount: items.filter((i) => i.status !== "pending").length,
      successCount: count("success"),
      failedCount: count("failed"),
      skippedCount: count("skipped"),
      conflictCount: count("conflict"),
    })
    .where(eq(syncJobs.jobId, jobId));
}

export type ConflictResolution = { itemId: number; action: "overwrite" | "skip" };

/**
 * 处理同步冲突：逐条覆盖或跳过。
 * - 覆盖：按条目快照重建转发对象、重新生成链接，直接更新冲突的那条现存记录
 *   （含 panelForwardId 改成新转发编号）；旧记录已被用户删了则按守卫逻辑重走一遍（一般是直接新增）。
 * - 跳过：条目记为 skipped，旧记录不动。
 * - 非 conflict 状态的条目跳过不处理；任务进行中时拒绝（等任务结束后再处理）。
 */
export async function resolveSyncConflicts(
  jobId: string,
  resolutions: ConflictResolution[]
): Promise<{ resolved: number; overwritten: number; skipped: number }> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const jobRows = await db.select().from(syncJobs).where(eq(syncJobs.jobId, jobId)).limit(1);
  if (jobRows.length === 0) throw new Error("任务不存在");
  const job = jobRows[0];
  if (job.status === "running") throw new Error("任务进行中，请等任务结束后再处理冲突");

  const settings = await loadSyncSettings();
  const panelCache: SyncPanelCache = new Map();
  let overwritten = 0;
  let skipped = 0;

  for (const { itemId, action } of resolutions) {
    const itemRows = await db
      .select()
      .from(syncJobItems)
      .where(and(eq(syncJobItems.id, itemId), eq(syncJobItems.jobId, jobId)))
      .limit(1);
    if (itemRows.length === 0) continue;
    const item = itemRows[0];
    if (item.status !== "conflict") continue;

    if (action === "skip") {
      await db.update(syncJobItems).set({ status: "skipped" }).where(eq(syncJobItems.id, item.id));
      skipped += 1;
      continue;
    }

    const snapshot = itemToForward(item);
    const panelUrl = `http://${snapshot.panelIp}:${settings.xuiPanelPort}`;
    try {
      const panel = await getSyncPanel(panelCache, panelUrl, settings);
      const { result, upsert } = await processSyncItem(snapshot, panel, panelUrl, job.batchId);
      if (!upsert || result.status !== "success") {
        await db
          .update(syncJobItems)
          .set({ status: "failed", error: result.error ?? "重新生成链接失败" })
          .where(eq(syncJobItems.id, item.id));
        continue;
      }
      const upsertData = { ...upsert, panelForwardId: snapshot.id };
      const targetId = item.conflictRecordId;
      const target = targetId ? await getRecordById(targetId) : undefined;
      if (target) {
        // 旧记录还在：直接覆盖它，并把编号改成新转发
        await overwriteRecordById(target.id, upsertData);
        await db
          .update(syncJobItems)
          .set({
            status: "success",
            inboundId: result.inboundId ?? null,
            protocol: result.protocol ?? null,
            vmessLinks: result.vmessLinks ? JSON.stringify(result.vmessLinks) : null,
            clashLink: result.clashLink ?? null,
            recordId: target.id,
            error: null,
            warning: result.warning ?? null,
          })
          .where(eq(syncJobItems.id, item.id));
        overwritten += 1;
      } else {
        // 旧记录已被用户删了：按守卫逻辑重走一遍（一般是直接新增）
        const guarded = await upsertRecordGuarded(upsertData);
        if (guarded.outcome === "conflict") {
          // 处理期间又有另一条转发占了这个位置：保持冲突，更新成新的冲突记录
          await db
            .update(syncJobItems)
            .set({
              conflictRecordId: guarded.record.id,
              recordId: guarded.record.id,
              error: `该位置又被另一条转发占用（${guarded.record.remark || "未命名"}），请重新选择`,
            })
            .where(eq(syncJobItems.id, item.id));
          continue;
        }
        await db
          .update(syncJobItems)
          .set({
            status: "success",
            inboundId: result.inboundId ?? null,
            protocol: result.protocol ?? null,
            vmessLinks: result.vmessLinks ? JSON.stringify(result.vmessLinks) : null,
            clashLink: result.clashLink ?? null,
            recordId: guarded.recordId,
            error: null,
            warning: result.warning ?? null,
          })
          .where(eq(syncJobItems.id, item.id));
        overwritten += 1;
      }
    } catch (e) {
      await db
        .update(syncJobItems)
        .set({ status: "failed", error: e instanceof Error ? e.message : "处理失败" })
        .where(eq(syncJobItems.id, item.id));
    }
  }

  await recountJob(jobId);
  return { resolved: overwritten + skipped, overwritten, skipped };
}
