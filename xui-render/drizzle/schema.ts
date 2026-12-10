import {
  int,
  mysqlEnum,
  mysqlTable,
  text,
  timestamp,
  varchar,
  bigint,
  boolean,
  index,
  unique,
} from "drizzle-orm/mysql-core";

/**
 * Core user table backing auth flow.
 */
export const users = mysqlTable("users", {
  id: int("id").autoincrement().primaryKey(),
  openId: varchar("openId", { length: 64 }).notNull().unique(),
  name: text("name"),
  email: varchar("email", { length: 320 }),
  loginMethod: varchar("loginMethod", { length: 64 }),
  role: mysqlEnum("role", ["user", "admin"]).default("user").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  lastSignedIn: timestamp("lastSignedIn").defaultNow().notNull(),
});

export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;

/**
 * x-ui 批量操作结果记录表
 * 由本地端工具通过 REST API 推送
 * 按 panelId + acceleratePort（x-ui 服务器 IP + 加速端口）唯一约束去重；
 * 加速 IP 经常换，不再参与身份判定，只当内容更新
 */
export const records = mysqlTable(
  "records",
  {
    id: int("id").autoincrement().primaryKey(),
    /** x-ui 服务器 IP（纯 IP） */
    panelId: varchar("panelId", { length: 256 }).notNull(),
    /** 入站 ID */
    inboundId: int("inboundId").notNull(),
    /** 面板转发编号（flux-panel forward id）：区分“同一条转发”与“不同转发撞键”；旧记录首次同步时静默接纳并写入 */
    panelForwardId: int("panelForwardId"),
    /** 入站备注 */
    remark: varchar("remark", { length: 256 }).default(""),
    /** 加速 IP */
    accelerateIp: varchar("accelerateIp", { length: 64 }).notNull(),
    /** 加速端口 */
    acceleratePort: int("acceleratePort").notNull(),
    /** VMess 链接（主链接，对应第一个加速 IP） */
    vmessLink: text("vmessLink"),
    /** 全部加速 IP 的 VMess 链接（JSON 数组，元素 {ip, link}；一个入站多个加速 IP 时每 IP 一个链接/二维码） */
    vmessLinks: text("vmessLinks"),
    /** Clash 订阅链接 */
    clashLink: text("clashLink"),
    /** 协议类型 */
    protocol: varchar("protocol", { length: 32 }).default("vmess"),
    /** 批次标识，同一次批量操作共享同一 batchId */
    batchId: varchar("batchId", { length: 64 }),
    /** 操作状态 */
    status: mysqlEnum("status", ["success", "failed", "skipped"]).default("success").notNull(),
    /** 备注信息（操作日志） */
    note: text("note"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (table) => [
    index("idx_records_panelId").on(table.panelId),
    index("idx_records_batchId").on(table.batchId),
    index("idx_records_createdAt").on(table.createdAt),
    /** 按 x-ui 服务器 IP + 加速端口去重 */
    unique("uq_records_node").on(table.panelId, table.acceleratePort),
  ]
);

export type Record = typeof records.$inferSelect;
export type InsertRecord = typeof records.$inferInsert;

/**
 * 客户分组表
 * 每个分组对应一个客户，通过 groupToken 访问
 * groupToken 可以更换（更换后旧链接失效）
 */
export const groups = mysqlTable(
  "groups",
  {
    id: int("id").autoincrement().primaryKey(),
    /** 客户名称 */
    customerName: varchar("customerName", { length: 128 }).notNull(),
    /** 专属访问 Token，用于生成客户链接，可更换 */
    groupToken: varchar("groupToken", { length: 64 }).notNull().unique(),
    /** 分组状态：active=正常，disabled=已禁用 */
    status: mysqlEnum("status", ["active", "disabled"]).default("active").notNull(),
    /** 分组描述 */
    description: text("description"),
    /** 创建者 openId */
    createdBy: varchar("createdBy", { length: 64 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (table) => [
    index("idx_groups_groupToken").on(table.groupToken),
    index("idx_groups_status").on(table.status),
  ]
);

export type Group = typeof groups.$inferSelect;
export type InsertGroup = typeof groups.$inferInsert;

/**
 * 分组-记录关联表
 */
export const groupRecords = mysqlTable(
  "group_records",
  {
    id: int("id").autoincrement().primaryKey(),
    groupId: int("groupId").notNull(),
    recordId: int("recordId").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (table) => [
    index("idx_gr_groupId").on(table.groupId),
    index("idx_gr_recordId").on(table.recordId),
    unique("uq_gr_group_record").on(table.groupId, table.recordId),
  ]
);

export type GroupRecord = typeof groupRecords.$inferSelect;
export type InsertGroupRecord = typeof groupRecords.$inferInsert;

/**
 * REST API 鉴权密钥表
 */
export const apiKeys = mysqlTable(
  "api_keys",
  {
    id: int("id").autoincrement().primaryKey(),
    name: varchar("name", { length: 128 }).notNull(),
    keyHash: varchar("keyHash", { length: 128 }).notNull().unique(),
    keyPrefix: varchar("keyPrefix", { length: 16 }).notNull(),
    isActive: boolean("isActive").default(true).notNull(),
    lastUsedAt: timestamp("lastUsedAt"),
    usageCount: bigint("usageCount", { mode: "number" }).default(0).notNull(),
    createdBy: varchar("createdBy", { length: 64 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (table) => [index("idx_apikeys_keyHash").on(table.keyHash)]
);

export type ApiKey = typeof apiKeys.$inferSelect;
export type InsertApiKey = typeof apiKeys.$inferInsert;

/**
 * 云端同步配置表（键值存储）
 * 用于存放 flux-panel 与 x-ui 面板的连接配置，由管理后台「云端同步」页填写。
 * 密码只存放在数据库中，不进入代码、日志或 git；部署后初始值全部为空，由管理员填写。
 */
export const settings = mysqlTable("settings", {
  key: varchar("key", { length: 128 }).primaryKey(),
  value: text("value").default(""),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type Setting = typeof settings.$inferSelect;
export type InsertSetting = typeof settings.$inferInsert;

/**
 * 云端同步任务表（后台任务 + 进度）
 * 同步不再是单次长 HTTP 请求：点「开始同步」只创建任务并立即返回，
 * 服务端在进程内逐条执行，每完成一条就把进度写回数据库；前端轮询查进度。
 * 免费服务器限制下的设计要点（Render 免费版无后台 worker、15 分钟无请求休眠）：
 *   - 任务状态全部落库，刷新/切换页面/关闭浏览器都不会丢进度；
 *   - 轮询请求本身就是心跳，同步进行中实例不会休眠；
 *   - 若实例休眠或重启导致任务中断，任务会变「已中断」，可从断点继续（已成功的条目不再重跑）。
 */
export const syncJobs = mysqlTable(
  "sync_jobs",
  {
    id: int("id").autoincrement().primaryKey(),
    /** 任务标识（nanoid），前端轮询用 */
    jobId: varchar("jobId", { length: 32 }).notNull().unique(),
    /** 与 records.batchId 同源的批次标识 */
    batchId: varchar("batchId", { length: 64 }).notNull(),
    /** running=进行中 done=已完成 failed=失败 interrupted=已中断（实例休眠/重启） */
    status: mysqlEnum("status", ["running", "done", "failed", "interrupted"]).default("running").notNull(),
    total: int("total").default(0).notNull(),
    doneCount: int("doneCount").default(0).notNull(),
    successCount: int("successCount").default(0).notNull(),
    failedCount: int("failedCount").default(0).notNull(),
    skippedCount: int("skippedCount").default(0).notNull(),
    /** 冲突条数（撞键待用户处理覆盖/跳过） */
    conflictCount: int("conflictCount").default(0).notNull(),
    /** 正在处理的那条转发的名称（进度展示用） */
    currentName: varchar("currentName", { length: 256 }),
    /** 任务级错误（例如拉取转发列表失败） */
    error: text("error"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (table) => [index("idx_sync_jobs_status").on(table.status)]
);

export type SyncJob = typeof syncJobs.$inferSelect;
export type InsertSyncJob = typeof syncJobs.$inferInsert;

/** 同步任务的逐条明细：创建时快照转发映射，执行后写回逐条结果 */
export const syncJobItems = mysqlTable(
  "sync_job_items",
  {
    id: int("id").autoincrement().primaryKey(),
    jobId: varchar("jobId", { length: 32 }).notNull(),
    forwardId: int("forwardId").notNull(),
    name: varchar("name", { length: 256 }).default(""),
    tunnelName: varchar("tunnelName", { length: 256 }).default(""),
    panelIp: varchar("panelIp", { length: 64 }).default(""),
    inboundPort: int("inboundPort").default(0).notNull(),
    accelerateIp: varchar("accelerateIp", { length: 64 }).default(""),
    /** 全部加速 IP（JSON 数组），快照自转发映射 */
    accelerateIps: text("accelerateIps"),
    acceleratePort: int("acceleratePort").default(0).notNull(),
    /** pending=待处理 success/failed/skipped=已完成 conflict=撞键待用户处理 */
    status: mysqlEnum("status", ["pending", "success", "failed", "skipped", "conflict"]).default("pending").notNull(),
    inboundId: int("inboundId"),
    protocol: varchar("protocol", { length: 32 }),
    /** 生成的链接 JSON（[{ip, link}]） */
    vmessLinks: text("vmessLinks"),
    clashLink: text("clashLink"),
    recordId: int("recordId"),
    /** 冲突对应的现存记录 id（status=conflict 时有值） */
    conflictRecordId: int("conflictRecordId"),
    error: text("error"),
    warning: text("warning"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (table) => [
    index("idx_sync_job_items_jobId").on(table.jobId),
    index("idx_sync_job_items_status").on(table.jobId, table.status),
  ]
);

export type SyncJobItem = typeof syncJobItems.$inferSelect;
export type InsertSyncJobItem = typeof syncJobItems.$inferInsert;

/**
 * 前端菜单（方案 A 跳转菜单）
 * 客户页显示的跳转按钮配置：后台配名称/链接/图标/排序/开关，点开跳到站外店铺。
 * 本系统不经手钱、不存订单；无启用记录时客户页不显示该区域。
 */
export const shopLinks = mysqlTable(
  "shop_links",
  {
    id: int("id").autoincrement().primaryKey(),
    /** 按钮名称，如“闲鱼店铺” */
    name: varchar("name", { length: 64 }).notNull(),
    /** 跳转链接，必须以 http:// 或 https:// 开头 */
    url: text("url").notNull(),
    /** 图标 key（前端映射到 lucide 图标），如 store / shopping-bag / message / link / external / gift */
    icon: varchar("icon", { length: 32 }).default("store").notNull(),
    /** 排序（越小越靠前） */
    sortOrder: int("sortOrder").default(0).notNull(),
    /** 是否启用；停用的不在客户页显示 */
    enabled: boolean("enabled").default(true).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  (table) => [index("idx_shop_links_sort").on(table.sortOrder)]
);

export type ShopLink = typeof shopLinks.$inferSelect;
export type InsertShopLink = typeof shopLinks.$inferInsert;
