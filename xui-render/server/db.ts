import { and, asc, desc, eq, inArray, notInArray, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/mysql2";
import { InsertShopLink, InsertUser, apiKeys, groupRecords, groups, records, settings, shopLinks, users } from "../drizzle/schema";
import { ENV } from "./_core/env";

let _db: ReturnType<typeof drizzle> | null = null;

export async function getDb() {
  if (!_db && process.env.DATABASE_URL) {
    try {
      _db = drizzle(process.env.DATABASE_URL);
    } catch (error) {
      console.warn("[Database] Failed to connect:", error);
      _db = null;
    }
  }
  return _db;
}

// ─── User helpers ────────────────────────────────────────────────────────────

export async function upsertUser(user: InsertUser): Promise<void> {
  if (!user.openId) throw new Error("User openId is required for upsert");
  const db = await getDb();
  if (!db) return;

  const values: InsertUser = { openId: user.openId };
  const updateSet: Record<string, unknown> = {};
  const textFields = ["name", "email", "loginMethod"] as const;
  type TextField = (typeof textFields)[number];
  const assignNullable = (field: TextField) => {
    const value = user[field];
    if (value === undefined) return;
    const normalized = value ?? null;
    values[field] = normalized;
    updateSet[field] = normalized;
  };
  textFields.forEach(assignNullable);
  if (user.lastSignedIn !== undefined) {
    values.lastSignedIn = user.lastSignedIn;
    updateSet.lastSignedIn = user.lastSignedIn;
  }
  if (user.role !== undefined) {
    values.role = user.role;
    updateSet.role = user.role;
  } else if (user.openId === ENV.ownerOpenId) {
    values.role = "admin";
    updateSet.role = "admin";
  }
  if (!values.lastSignedIn) values.lastSignedIn = new Date();
  if (Object.keys(updateSet).length === 0) updateSet.lastSignedIn = new Date();

  await db.insert(users).values(values).onDuplicateKeyUpdate({ set: updateSet });
}

export async function getUserByOpenId(openId: string) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(users).where(eq(users.openId, openId)).limit(1);
  return result.length > 0 ? result[0] : undefined;
}

// ─── Records helpers ─────────────────────────────────────────────────────────

export async function getAllRecords(filter?: "assigned" | "unassigned") {
  const db = await getDb();
  if (!db) return [];

  if (filter === "assigned") {
    const assignedIds = db.selectDistinct({ recordId: groupRecords.recordId }).from(groupRecords);
    return db.select().from(records).where(inArray(records.id, assignedIds)).orderBy(desc(records.createdAt));
  } else if (filter === "unassigned") {
    const assignedIds = db.selectDistinct({ recordId: groupRecords.recordId }).from(groupRecords);
    return db.select().from(records).where(notInArray(records.id, assignedIds)).orderBy(desc(records.createdAt));
  }

  return db.select().from(records).orderBy(desc(records.createdAt));
}

/**
 * 获取所有记录，附带分组信息（用于管理后台展示）
 */
export async function getAllRecordsWithGroups(filter?: "assigned" | "unassigned") {
  const db = await getDb();
  if (!db) return [];

  // 查询所有记录
  let allRecords;
  if (filter === "assigned") {
    const assignedIds = db.selectDistinct({ recordId: groupRecords.recordId }).from(groupRecords);
    allRecords = await db.select().from(records).where(inArray(records.id, assignedIds)).orderBy(desc(records.createdAt));
  } else if (filter === "unassigned") {
    const assignedIds = db.selectDistinct({ recordId: groupRecords.recordId }).from(groupRecords);
    allRecords = await db.select().from(records).where(notInArray(records.id, assignedIds)).orderBy(desc(records.createdAt));
  } else {
    allRecords = await db.select().from(records).orderBy(desc(records.createdAt));
  }

  if (allRecords.length === 0) return [];

  // 查询所有分组关联
  const recordIds = allRecords.map(r => r.id);
  const grRows = await db
    .select({ recordId: groupRecords.recordId, groupId: groupRecords.groupId })
    .from(groupRecords)
    .where(inArray(groupRecords.recordId, recordIds));

  // 查询分组信息
  const groupIds = Array.from(new Set(grRows.map(r => r.groupId)));
  let groupMap: Record<number, { id: number; customerName: string; groupToken: string; status: string }> = {};
  if (groupIds.length > 0) {
    const groupRows = await db
      .select({ id: groups.id, customerName: groups.customerName, groupToken: groups.groupToken, status: groups.status })
      .from(groups)
      .where(inArray(groups.id, groupIds));
    groupRows.forEach(g => { groupMap[g.id] = g; });
  }

  // 构建记录ID -> 分组列表的映射
  const recordGroupMap: Record<number, typeof groupMap[number][]> = {};
  grRows.forEach(gr => {
    if (!recordGroupMap[gr.recordId]) recordGroupMap[gr.recordId] = [];
    if (groupMap[gr.groupId]) recordGroupMap[gr.recordId].push(groupMap[gr.groupId]);
  });

  return allRecords.map(r => ({
    ...r,
    groups: recordGroupMap[r.id] || [],
  }));
}

/**
 * 同步 / 导入写库的字段（insert / update 共用）。
 * 身份键为 panelId + acceleratePort（x-ui 服务器 IP + 加速端口）；
 * accelerateIp 不再是键的一部分，更新时一并写（加速 IP 变了要原地更新）。
 * panelForwardId 只有提供时才写：导入路径不提供，不能把已有值覆盖成空。
 */
export type RecordUpsertData = {
  panelId: string;
  inboundId: number;
  remark?: string;
  accelerateIp: string;
  acceleratePort: number;
  vmessLink?: string;
  /** 全部加速 IP 的链接 JSON（[{ip, link}]）；有值才写，无值不覆盖 */
  vmessLinks?: string;
  clashLink?: string;
  protocol?: string;
  batchId?: string;
  status?: "success" | "failed" | "skipped";
  note?: string;
  /** 面板转发编号（flux-panel forward id） */
  panelForwardId?: number;
};

/** insert / update 共用的 SET 字段 */
function recordUpdateSet(data: RecordUpsertData) {
  return {
    panelId: data.panelId,
    inboundId: data.inboundId,
    remark: data.remark ?? "",
    accelerateIp: data.accelerateIp,
    acceleratePort: data.acceleratePort,
    vmessLink: data.vmessLink ?? null,
    ...(data.vmessLinks !== undefined ? { vmessLinks: data.vmessLinks } : {}),
    clashLink: data.clashLink ?? null,
    protocol: data.protocol ?? "vmess",
    batchId: data.batchId ?? null,
    status: data.status ?? "success",
    note: data.note ?? null,
    ...(data.panelForwardId !== undefined ? { panelForwardId: data.panelForwardId } : {}),
  };
}

/**
 * 插入单条记录，按 panelId+acceleratePort 去重（upsert）
 * 重复时更新 vmessLink、clashLink、protocol、batchId
 */
export async function insertRecord(data: RecordUpsertData) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const result = await db.insert(records).values(data).onDuplicateKeyUpdate({
    set: recordUpdateSet(data),
  });
  return result;
}

/**
 * 批量插入记录，按 panelId+acceleratePort 去重（upsert）
 * 返回实际插入/更新的记录数
 */
export async function insertRecordsBatch(dataList: RecordUpsertData[]) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  if (dataList.length === 0) return [];

  // MySQL 不支持批量 onDuplicateKeyUpdate 返回所有 ID，逐条 upsert
  const insertedIds: number[] = [];
  for (const data of dataList) {
    const result = await db.insert(records).values(data).onDuplicateKeyUpdate({
      set: recordUpdateSet(data),
    });
    // insertId 为 0 表示是更新（重复），> 0 表示新插入
    const insertId = (result as unknown as { insertId: number }[])[0]?.insertId ?? 0;
    if (insertId > 0) {
      insertedIds.push(insertId);
    } else {
      // 重复时按新身份键查找现有记录 ID
      const existing = await db
        .select({ id: records.id })
        .from(records)
        .where(and(eq(records.panelId, data.panelId), eq(records.acceleratePort, data.acceleratePort)))
        .limit(1);
      if (existing.length > 0) insertedIds.push(existing[0].id);
    }
  }
  return insertedIds;
}

export type GuardedUpsertResult =
  | { outcome: "inserted"; recordId: number }
  | { outcome: "updated"; recordId: number }
  | {
      outcome: "conflict";
      /** 撞键的现存记录（供前端显示“旧记录”） */
      record: { id: number; remark: string; panelId: string; accelerateIp: string; acceleratePort: number };
    };

/** 键检查的现存记录摘要（check-conflicts / 冲突结果共用） */
export type ExistingRecordSummary = {
  id: number;
  remark: string;
  panelId: string;
  accelerateIp: string;
  acceleratePort: number;
};

function toRecordSummary(row: {
  id: number;
  remark: string | null;
  panelId: string;
  accelerateIp: string;
  acceleratePort: number;
}): ExistingRecordSummary {
  return {
    id: row.id,
    remark: row.remark ?? "",
    panelId: row.panelId,
    accelerateIp: row.accelerateIp,
    acceleratePort: row.acceleratePort,
  };
}

export type RecordKeyCheck =
  | { status: "new" }
  | { status: "update" | "conflict"; existing: ExistingRecordSummary };

/**
 * 只查键、不写库：按 panelId + acceleratePort 查记录。
 * - 无记录 → 'new'；
 * - 有记录且 panelForwardId 缺省、现存为空或相同 → 'update'；
 * - 有记录且编号不同 → 'conflict'（附 existing 摘要）。
 * 供 /api/import/check-conflicts 与本地工具推送前检查复用。
 */
export async function checkRecordKey(
  panelId: string,
  acceleratePort: number,
  panelForwardId?: number
): Promise<RecordKeyCheck> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");

  const existing = await db
    .select()
    .from(records)
    .where(and(eq(records.panelId, panelId), eq(records.acceleratePort, acceleratePort)))
    .limit(1);
  if (existing.length === 0) return { status: "new" };

  const row = existing[0];
  const summary = toRecordSummary(row);
  if (
    panelForwardId === undefined ||
    row.panelForwardId === null ||
    row.panelForwardId === panelForwardId
  ) {
    return { status: "update", existing: summary };
  }
  return { status: "conflict", existing: summary };
}

/**
 * 带守卫的同步 upsert：身份键为 panelId + acceleratePort（x-ui 服务器 IP + 加速端口）。
 * - 没有现存记录 → 插入（旧记录已被用户删了也是这条路，不提示）；
 * - 现存记录 panelForwardId 为空（旧记录/导入记录）、传入编号缺省或与传入编号相同 → 更新（首次同步静默接纳并写入编号）；
 * - 编号不同 → 冲突，不写库（除非 opts.force，由调用方确认后按 id 覆盖）；
 * - opts.force 为 true 时撞键直接按 id 覆盖，不再做守卫判断。
 */
export async function upsertRecordGuarded(
  data: RecordUpsertData & { panelForwardId?: number },
  opts?: { force?: boolean }
): Promise<GuardedUpsertResult> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");

  const existing = await db
    .select()
    .from(records)
    .where(and(eq(records.panelId, data.panelId), eq(records.acceleratePort, data.acceleratePort)))
    .limit(1);
  if (existing.length > 0) {
    const row = existing[0];
    if (opts?.force === true) {
      await overwriteRecordById(row.id, data);
      return { outcome: "updated", recordId: row.id };
    }
    if (
      data.panelForwardId === undefined ||
      row.panelForwardId === null ||
      row.panelForwardId === data.panelForwardId
    ) {
      await db.update(records).set(recordUpdateSet(data)).where(eq(records.id, row.id));
      return { outcome: "updated", recordId: row.id };
    }
    return {
      outcome: "conflict",
      record: toRecordSummary(row),
    };
  }

  try {
    const result = await db.insert(records).values(data);
    const insertId = (result as unknown as { insertId: number }[])[0]?.insertId ?? 0;
    if (insertId > 0) return { outcome: "inserted", recordId: insertId };
    // 兜底：按新身份键反查
    const again = await db
      .select({ id: records.id })
      .from(records)
      .where(and(eq(records.panelId, data.panelId), eq(records.acceleratePort, data.acceleratePort)))
      .limit(1);
    if (again.length > 0) return { outcome: "inserted", recordId: again[0].id };
    throw new Error("插入记录后无法取回记录 ID");
  } catch (e) {
    // 并发写入撞键：重新按守卫逻辑走一遍（这次一定能查到现存记录，不会再递归）
    if ((e as { code?: string })?.code === "ER_DUP_ENTRY") {
      return upsertRecordGuarded(data, opts);
    }
    throw e;
  }
}

/** 按 id 直接覆盖一条记录（冲突处理“覆盖”用：调用方已确认，不再做守卫判断） */
export async function overwriteRecordById(id: number, data: RecordUpsertData & { panelForwardId?: number }) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.update(records).set(recordUpdateSet(data)).where(eq(records.id, id));
}

export async function getRecordById(id: number) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(records).where(eq(records.id, id)).limit(1);
  return result.length > 0 ? result[0] : undefined;
}

/**
 * 通过 panelId+acceleratePort（x-ui 服务器 IP + 加速端口）查找该节点已属于哪个分组
 * 返回第一个匹配的分组 ID，若不存在则返回 undefined
 */
export async function getGroupIdByRecordNode(
  panelId: string,
  acceleratePort: number
): Promise<number | undefined> {
  const db = await getDb();
  if (!db) return undefined;

  // 先找到对应的记录
  const existing = await db
    .select({ id: records.id })
    .from(records)
    .where(and(eq(records.panelId, panelId), eq(records.acceleratePort, acceleratePort)))
    .limit(1);

  if (existing.length === 0) return undefined;
  const recordId = existing[0].id;

  // 再找该记录所属的分组
  const gr = await db
    .select({ groupId: groupRecords.groupId })
    .from(groupRecords)
    .where(eq(groupRecords.recordId, recordId))
    .limit(1);

  return gr.length > 0 ? gr[0].groupId : undefined;
}

/**
 * 删除单条记录（同时清理关联）
 */
export async function deleteRecord(id: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.delete(groupRecords).where(eq(groupRecords.recordId, id));
  await db.delete(records).where(eq(records.id, id));
}

/**
 * 批量删除记录
 */
export async function deleteRecordsBatch(ids: number[]) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  if (ids.length === 0) return;
  await db.delete(groupRecords).where(inArray(groupRecords.recordId, ids));
  await db.delete(records).where(inArray(records.id, ids));
}

// ─── Groups helpers ───────────────────────────────────────────────────────────

export async function getAllGroups() {
  const db = await getDb();
  if (!db) return [];
  return db.select().from(groups).orderBy(desc(groups.createdAt));
}

export async function getGroupByToken(groupToken: string) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(groups).where(eq(groups.groupToken, groupToken)).limit(1);
  return result.length > 0 ? result[0] : undefined;
}

export async function getGroupById(id: number) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db.select().from(groups).where(eq(groups.id, id)).limit(1);
  return result.length > 0 ? result[0] : undefined;
}

export async function createGroup(data: {
  customerName: string;
  groupToken: string;
  description?: string;
  createdBy?: string;
}) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  const result = await db.insert(groups).values(data);
  return result;
}

export async function updateGroupStatus(id: number, status: "active" | "disabled") {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.update(groups).set({ status, updatedAt: new Date() }).where(eq(groups.id, id));
}

/**
 * 更新分组信息（客户名称 / groupToken）
 */
export async function updateGroup(id: number, data: { customerName?: string; groupToken?: string }) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.update(groups).set({ ...data, updatedAt: new Date() }).where(eq(groups.id, id));
}

export async function deleteGroup(id: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.delete(groupRecords).where(eq(groupRecords.groupId, id));
  await db.delete(groups).where(eq(groups.id, id));
}

// ─── GroupRecords helpers ─────────────────────────────────────────────────────

export async function addRecordsToGroup(groupId: number, recordIds: number[]) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  if (recordIds.length === 0) return;
  // 使用 INSERT IGNORE 避免重复关联报错
  for (const recordId of recordIds) {
    await db.insert(groupRecords).values({ groupId, recordId }).onDuplicateKeyUpdate({
      set: { groupId, recordId },
    });
  }
}

export async function getRecordsByGroupId(groupId: number) {
  const db = await getDb();
  if (!db) return [];
  const rows = await db
    .select({ record: records })
    .from(groupRecords)
    .innerJoin(records, eq(groupRecords.recordId, records.id))
    .where(eq(groupRecords.groupId, groupId))
    .orderBy(desc(records.createdAt));
  return rows.map((r) => r.record);
}

export async function getRecordsByGroupToken(groupToken: string) {
  const db = await getDb();
  if (!db) return { group: undefined, records: [] };

  const group = await getGroupByToken(groupToken);
  if (!group) return { group: undefined, records: [] };

  const recs = await getRecordsByGroupId(group.id);
  return { group, records: recs };
}

export async function getGroupsWithRecordCount() {
  const db = await getDb();
  if (!db) return [];

  // 使用子查询方式避免 TiDB only_full_group_by 严格模式报错
  const groupList = await db
    .select()
    .from(groups)
    .orderBy(desc(groups.createdAt));

  if (groupList.length === 0) return [];

  // 批量查询每个分组的记录数
  const counts = await db
    .select({
      groupId: groupRecords.groupId,
      recordCount: sql<number>`COUNT(*)`,
    })
    .from(groupRecords)
    .groupBy(groupRecords.groupId);

  const countMap = new Map(counts.map((c) => [c.groupId, Number(c.recordCount)]));

  return groupList.map((g) => ({
    ...g,
    recordCount: countMap.get(g.id) ?? 0,
  }));
}

// ─── API Keys helpers ─────────────────────────────────────────────────────────

export async function getAllApiKeys() {
  const db = await getDb();
  if (!db) return [];
  return db
    .select({
      id: apiKeys.id,
      name: apiKeys.name,
      keyPrefix: apiKeys.keyPrefix,
      isActive: apiKeys.isActive,
      lastUsedAt: apiKeys.lastUsedAt,
      usageCount: apiKeys.usageCount,
      createdBy: apiKeys.createdBy,
      createdAt: apiKeys.createdAt,
    })
    .from(apiKeys)
    .orderBy(desc(apiKeys.createdAt));
}

export async function getApiKeyByHash(keyHash: string) {
  const db = await getDb();
  if (!db) return undefined;
  const result = await db
    .select()
    .from(apiKeys)
    .where(and(eq(apiKeys.keyHash, keyHash), eq(apiKeys.isActive, true)))
    .limit(1);
  return result.length > 0 ? result[0] : undefined;
}

export async function createApiKey(data: {
  name: string;
  keyHash: string;
  keyPrefix: string;
  createdBy?: string;
}) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.insert(apiKeys).values(data);
}

export async function updateApiKeyUsage(id: number) {
  const db = await getDb();
  if (!db) return;
  await db
    .update(apiKeys)
    .set({ lastUsedAt: new Date(), usageCount: sql`${apiKeys.usageCount} + 1` })
    .where(eq(apiKeys.id, id));
}

export async function deleteApiKey(id: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.delete(apiKeys).where(eq(apiKeys.id, id));
}

export async function toggleApiKey(id: number, isActive: boolean) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.update(apiKeys).set({ isActive }).where(eq(apiKeys.id, id));
}

// ─── Settings helpers ────────────────────────────────────────────────────────
// 通用配置（键值存储）。密码只存放在数据库中，不进入代码、日志或 git。

export async function getSetting(key: string): Promise<string | null> {
  const db = await getDb();
  if (!db) return null;
  const result = await db.select().from(settings).where(eq(settings.key, key)).limit(1);
  return result.length > 0 ? (result[0].value ?? "") : null;
}

export async function getSettingsMap(keys: string[]): Promise<Record<string, string>> {
  const db = await getDb();
  if (!db) return {};
  const rows = await db.select().from(settings).where(inArray(settings.key, keys));
  const map: Record<string, string> = {};
  for (const k of keys) map[k] = "";
  for (const row of rows) map[row.key] = row.value ?? "";
  return map;
}

export async function setSetting(key: string, value: string): Promise<void> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db
    .insert(settings)
    .values({ key, value })
    .onDuplicateKeyUpdate({ set: { value } });
}

export async function setSettings(values: Record<string, string>): Promise<void> {
  for (const [key, value] of Object.entries(values)) {
    await setSetting(key, value);
  }
}

// ─── Stats ────────────────────────────────────────────────────────────────────

export async function getStats() {
  const db = await getDb();
  if (!db) return { totalRecords: 0, totalGroups: 0, activeGroups: 0, unassignedRecords: 0 };

  const [totalRecordsResult, totalGroupsResult, activeGroupsResult] = await Promise.all([
    db.select({ count: sql<number>`COUNT(*)` }).from(records),
    db.select({ count: sql<number>`COUNT(*)` }).from(groups),
    db.select({ count: sql<number>`COUNT(*)` }).from(groups).where(eq(groups.status, "active")),
  ]);

  const assignedIds = db.selectDistinct({ recordId: groupRecords.recordId }).from(groupRecords);
  const unassignedResult = await db
    .select({ count: sql<number>`COUNT(*)` })
    .from(records)
    .where(notInArray(records.id, assignedIds));

  return {
    totalRecords: totalRecordsResult[0]?.count ?? 0,
    totalGroups: totalGroupsResult[0]?.count ?? 0,
    activeGroups: activeGroupsResult[0]?.count ?? 0,
    unassignedRecords: unassignedResult[0]?.count ?? 0,
  };
}

// ─── 前端菜单（方案 A 跳转菜单）──────────────────────────────────────────────

/** 客户页公开读取：只返回已启用的链接，按排序升序（只含展示需要的字段）。
 *  前端菜单总开关关闭时返回空数组，客户页不显示菜单入口。 */
export async function getEnabledShopLinks() {
  const db = await getDb();
  if (!db) return [];
  const visible = await getSetting("frontend_menu_visible");
  if (visible === "0" || visible === "false") return [];
  const rows = await db
    .select({ id: shopLinks.id, name: shopLinks.name, url: shopLinks.url, icon: shopLinks.icon })
    .from(shopLinks)
    .where(eq(shopLinks.enabled, true))
    .orderBy(asc(shopLinks.sortOrder), asc(shopLinks.id));
  return rows;
}

/** 管理后台：全部链接（含停用），按排序升序 */
export async function getAllShopLinks() {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  return db.select().from(shopLinks).orderBy(asc(shopLinks.sortOrder), asc(shopLinks.id));
}

export async function createShopLink(data: InsertShopLink) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.insert(shopLinks).values(data);
}

export async function updateShopLink(
  id: number,
  data: Partial<Pick<InsertShopLink, "name" | "url" | "icon" | "sortOrder" | "enabled">>
) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.update(shopLinks).set(data).where(eq(shopLinks.id, id));
}

export async function deleteShopLink(id: number) {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db.delete(shopLinks).where(eq(shopLinks.id, id));
}
