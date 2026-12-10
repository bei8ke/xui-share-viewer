import { TRPCError } from "@trpc/server";
import { nanoid } from "nanoid";
import { z } from "zod";
import { COOKIE_NAME } from "@shared/const";
import { getSessionCookieOptions } from "./_core/cookies";
import { systemRouter } from "./_core/systemRouter";
import { protectedProcedure, publicProcedure, router } from "./_core/trpc";
import {
  addRecordsToGroup,
  createGroup,
  createShopLink,
  deleteApiKey,
  deleteGroup,
  deleteRecord,
  deleteRecordsBatch,
  deleteShopLink,
  getAllApiKeys,
  getAllGroups,
  getAllRecords,
  getAllRecordsWithGroups,
  getAllShopLinks,
  getEnabledShopLinks,
  getGroupById,
  getGroupByToken,
  getGroupIdByRecordNode,
  getGroupsWithRecordCount,
  getRecordById,
  getRecordsByGroupId,
  getRecordsByGroupToken,
  getSetting,
  getSettingsMap,
  getStats,
  setSetting,
  setSettings,
  toggleApiKey,
  updateGroup,
  updateGroupStatus,
  updateShopLink,
  createApiKey,
  insertRecord,
} from "./db";
import {
  DEFAULT_FLUX_BASE_URL,
  SYNC_SETTINGS_KEYS,
  fetchForwardInventory,
  loadSyncSettings,
  testConnections,
} from "./cloudSync";
import {
  getSyncJob,
  listSyncJobs,
  resolveSyncConflicts,
  resumeSyncJob,
  startSyncJob,
} from "./syncJobs";
import { createHash } from "crypto";

// ─── Admin guard middleware ───────────────────────────────────────────────────
const adminProcedure = protectedProcedure.use(({ ctx, next }) => {
  if (ctx.user.role !== "admin") {
    throw new TRPCError({ code: "FORBIDDEN", message: "仅管理员可操作" });
  }
  return next({ ctx });
});

// ─── Router ───────────────────────────────────────────────────────────────────
export const appRouter = router({
  system: systemRouter,

  auth: router({
    me: publicProcedure.query((opts) => opts.ctx.user),
    logout: publicProcedure.mutation(({ ctx }) => {
      const cookieOptions = getSessionCookieOptions(ctx.req);
      ctx.res.clearCookie(COOKIE_NAME, { ...cookieOptions, maxAge: -1 });
      return { success: true } as const;
    }),
  }),

  // ─── Public: 客户展示页查询（groupToken校验） ─────────────────────────────
  share: router({
    getByToken: publicProcedure
      .input(z.object({ token: z.string().min(1) }))
      .query(async ({ input }) => {
        const { group, records } = await getRecordsByGroupToken(input.token);

        if (!group) {
          return { status: "not_found" as const, group: null, records: [] };
        }
        if (group.status === "disabled") {
          return { status: "disabled" as const, group: null, records: [] };
        }

        // 只返回客户需要看到的字段，不暴露内部信息
        const safeRecords = records.map((r) => ({
          id: r.id,
          remark: r.remark,
          accelerateIp: r.accelerateIp,
          acceleratePort: r.acceleratePort,
          vmessLink: r.vmessLink,
          vmessLinks: r.vmessLinks ?? null,
          clashLink: r.clashLink,
          protocol: r.protocol,
          status: r.status,
        }));

        return {
          status: "ok" as const,
          group: {
            customerName: group.customerName,
            createdAt: group.createdAt,
          },
          records: safeRecords,
        };
      }),

    // 客户页前端菜单（公开，只读已启用的跳转链接）
    getShopLinks: publicProcedure.query(async () => {
      return getEnabledShopLinks();
    }),
  }),

  // ─── Admin: 数据总览 ──────────────────────────────────────────────────────
  admin: router({
    getStats: adminProcedure.query(async () => {
      return getStats();
    }),

    // 获取所有记录，支持筛选
    getRecords: adminProcedure
      .input(
        z.object({
          filter: z.enum(["all", "assigned", "unassigned"]).default("all"),
        })
      )
      .query(async ({ input }) => {
        const filter =
          input.filter === "all" ? undefined : (input.filter as "assigned" | "unassigned");
        return getAllRecordsWithGroups(filter);
      }),

    // 删除单条记录
    deleteRecord: adminProcedure
      .input(z.object({ recordId: z.number() }))
      .mutation(async ({ input }) => {
        await deleteRecord(input.recordId);
        return { success: true };
      }),

    // 批量删除记录
    deleteRecordsBatch: adminProcedure
      .input(z.object({ recordIds: z.array(z.number()).min(1) }))
      .mutation(async ({ input }) => {
        await deleteRecordsBatch(input.recordIds);
        return { success: true, deleted: input.recordIds.length };
      }),

    // 获取所有分组（含记录数）
    getGroups: adminProcedure.query(async () => {
      return getGroupsWithRecordCount();
    }),

    // 获取分组详情（含记录列表）
    getGroupDetail: adminProcedure
      .input(z.object({ groupId: z.number() }))
      .query(async ({ input }) => {
        const group = await getGroupById(input.groupId);
        if (!group) throw new TRPCError({ code: "NOT_FOUND", message: "分组不存在" });
        const recs = await getRecordsByGroupId(input.groupId);
        return { group, records: recs };
      }),

    // 创建分组
    createGroup: adminProcedure
      .input(
        z.object({
          customerName: z.string().min(1).max(128),
          description: z.string().max(500).optional(),
          recordIds: z.array(z.number()).optional(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const groupToken = nanoid(32);
        await createGroup({
          customerName: input.customerName,
          groupToken,
          description: input.description,
          createdBy: ctx.user.openId,
        });

        const group = await getGroupByToken(groupToken);
        if (!group) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });

        if (input.recordIds && input.recordIds.length > 0) {
          await addRecordsToGroup(group.id, input.recordIds);
        }

        return { groupId: group.id, groupToken };
      }),

    // 向已有分组添加记录
    addRecordsToGroup: adminProcedure
      .input(
        z.object({
          groupId: z.number(),
          recordIds: z.array(z.number()).min(1),
        })
      )
      .mutation(async ({ input }) => {
        const group = await getGroupById(input.groupId);
        if (!group) throw new TRPCError({ code: "NOT_FOUND", message: "分组不存在" });
        await addRecordsToGroup(input.groupId, input.recordIds);
        return { success: true };
      }),

    // 禁用/启用分组
    toggleGroupStatus: adminProcedure
      .input(
        z.object({
          groupId: z.number(),
          status: z.enum(["active", "disabled"]),
        })
      )
      .mutation(async ({ input }) => {
        await updateGroupStatus(input.groupId, input.status);
        return { success: true };
      }),

    // 更新分组（客户名称 / 更换groupToken）
    updateGroup: adminProcedure
      .input(
        z.object({
          groupId: z.number(),
          customerName: z.string().min(1).max(128).optional(),
          regenerateToken: z.boolean().optional(),
        })
      )
      .mutation(async ({ input }) => {
        const group = await getGroupById(input.groupId);
        if (!group) throw new TRPCError({ code: "NOT_FOUND", message: "分组不存在" });

        const updateData: { customerName?: string; groupToken?: string } = {};
        if (input.customerName) updateData.customerName = input.customerName;
        if (input.regenerateToken) updateData.groupToken = nanoid(32);

        await updateGroup(input.groupId, updateData);

        const updated = await getGroupById(input.groupId);
        return { success: true, groupToken: updated?.groupToken };
      }),

    // 删除分组
    deleteGroup: adminProcedure
      .input(z.object({ groupId: z.number() }))
      .mutation(async ({ input }) => {
        await deleteGroup(input.groupId);
        return { success: true };
      }),

    // ─── API Key 管理 ──────────────────────────────────────────────────────
    getApiKeys: adminProcedure.query(async () => {
      return getAllApiKeys();
    }),

    createApiKey: adminProcedure
      .input(z.object({ name: z.string().min(1).max(128) }))
      .mutation(async ({ input, ctx }) => {
        const rawKey = `xui_${nanoid(40)}`;
        const keyHash = createHash("sha256").update(rawKey).digest("hex");
        const keyPrefix = rawKey.substring(0, 12);

        await createApiKey({
          name: input.name,
          keyHash,
          keyPrefix,
          createdBy: ctx.user.openId,
        });

        return { rawKey, keyPrefix };
      }),

    deleteApiKey: adminProcedure
      .input(z.object({ keyId: z.number() }))
      .mutation(async ({ input }) => {
        await deleteApiKey(input.keyId);
        return { success: true };
      }),

    toggleApiKey: adminProcedure
      .input(z.object({ keyId: z.number(), isActive: z.boolean() }))
      .mutation(async ({ input }) => {
        await toggleApiKey(input.keyId, input.isActive);
        return { success: true };
      }),

    // ─── 云端同步（Route B：直读 flux-panel 转发列表） ───────────────────────
    // 同步设置：只存放在数据库中，部署后初始值为空，由管理员在页面上填写
    getSyncSettings: adminProcedure.query(async () => {
      return getSettingsMap([...SYNC_SETTINGS_KEYS]);
    }),

    updateSyncSettings: adminProcedure
      .input(
        z.object({
          flux_base_url: z.string().max(256).optional(),
          flux_username: z.string().max(128).optional(),
          flux_password: z.string().max(256).optional(),
          xui_username: z.string().max(128).optional(),
          xui_password: z.string().max(256).optional(),
          xui_panel_port: z.string().max(10).optional(),
        })
      )
      .mutation(async ({ input }) => {
        const values: Record<string, string> = {};
        if (input.flux_base_url !== undefined) values["flux_base_url"] = input.flux_base_url.trim() || DEFAULT_FLUX_BASE_URL;
        if (input.flux_username !== undefined) values["flux_username"] = input.flux_username.trim();
        if (input.flux_password !== undefined) values["flux_password"] = input.flux_password;
        if (input.xui_username !== undefined) values["xui_username"] = input.xui_username.trim();
        if (input.xui_password !== undefined) values["xui_password"] = input.xui_password;
        if (input.xui_panel_port !== undefined) values["xui_panel_port"] = input.xui_panel_port.trim();
        await setSettings(values);
        return { success: true };
      }),

    // 测试连接：flux-panel 登录 + x-ui 面板登录（只读），用于验证 Render 能否直连面板
    testSyncConnections: adminProcedure
      .input(z.object({ panelIp: z.string().max(64).optional() }))
      .mutation(async ({ input }) => {
        const settings = await loadSyncSettings();
        return testConnections(settings, input.panelIp);
      }),

    // 拉取 flux-panel 转发清单（含解析后的映射）
    listCloudForwards: adminProcedure.query(async () => {
      const settings = await loadSyncSettings();
      return fetchForwardInventory(settings);
    }),

    // 开始一次云端同步（后台任务）：只创建任务并立即返回 jobId，
    // 服务端逐条执行、进度写库；前端轮询 getSyncJob 查进度。
    // 切换页面/关闭浏览器不会中断任务；实例休眠导致中断时可 resumeSyncJob 继续。
    startCloudSync: adminProcedure
      .input(z.object({ forwardIds: z.array(z.number()).min(1).max(500) }))
      .mutation(async ({ input }) => {
        return startSyncJob(input.forwardIds);
      }),

    // 查单个同步任务的进度与逐条结果
    getSyncJob: adminProcedure
      .input(z.object({ jobId: z.string().min(1) }))
      .query(async ({ input }) => {
        const job = await getSyncJob(input.jobId);
        if (!job) throw new TRPCError({ code: "NOT_FOUND", message: "任务不存在" });
        return job;
      }),

    // 最近的同步任务（进行中/历史）
    listSyncJobs: adminProcedure
      .input(z.object({ limit: z.number().min(1).max(20).optional() }).optional())
      .query(async ({ input }) => {
        return listSyncJobs(input?.limit ?? 5);
      }),

    // 从断点继续一个已中断/失败的同步任务（只重跑未完成的条目）
    resumeSyncJob: adminProcedure
      .input(z.object({ jobId: z.string().min(1) }))
      .mutation(async ({ input }) => {
        return resumeSyncJob(input.jobId);
      }),

    // 处理同步冲突：逐条覆盖或跳过（勾选“本次同步全部记录”时前端一次提交全部）
    resolveSyncConflicts: adminProcedure
      .input(
        z.object({
          jobId: z.string().min(1),
          resolutions: z
            .array(
              z.object({
                itemId: z.number(),
                action: z.enum(["overwrite", "skip"]),
              })
            )
            .min(1)
            .max(500),
        })
      )
      .mutation(async ({ input }) => {
        return resolveSyncConflicts(input.jobId, input.resolutions);
      }),

    // 同步后的分组步骤：自动匹配 或 手动选择分组
    applySyncGrouping: adminProcedure
      .input(
        z.object({
          recordIds: z.array(z.number()).min(1),
          mode: z.enum(["auto", "manual"]),
          groupId: z.number().optional(),
          customerName: z.string().min(1).max(128).optional(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const grouped = new Map<number, { groupId: number; customerName: string; groupToken: string; count: number }>();
        const unmatched: number[] = [];

        const registerGroup = async (groupId: number) => {
          if (!grouped.has(groupId)) {
            const g = await getGroupById(groupId);
            if (!g) return;
            grouped.set(groupId, { groupId: g.id, customerName: g.customerName, groupToken: g.groupToken, count: 0 });
          }
        };

        if (input.mode === "auto") {
          // 按 accelerateIp+acceleratePort 自动匹配已有分组
          for (const recordId of input.recordIds) {
            const record = await getRecordById(recordId);
            if (!record) continue;
            const groupId = await getGroupIdByRecordNode(record.accelerateIp, record.acceleratePort);
            if (!groupId) {
              unmatched.push(recordId);
              continue;
            }
            await addRecordsToGroup(groupId, [recordId]);
            await registerGroup(groupId);
            grouped.get(groupId)!.count += 1;
          }
        } else {
          // 手动选择：指定已有分组，或新建分组
          let groupId = input.groupId;
          if (!groupId) {
            if (!input.customerName) {
              throw new TRPCError({ code: "BAD_REQUEST", message: "请选择已有分组或输入新客户名称" });
            }
            const groupToken = nanoid(32);
            await createGroup({
              customerName: input.customerName,
              groupToken,
              description: "云端同步创建",
              createdBy: ctx.user.openId,
            });
            const created = await getGroupByToken(groupToken);
            if (!created) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "分组创建失败" });
            groupId = created.id;
          } else {
            const existing = await getGroupById(groupId);
            if (!existing) throw new TRPCError({ code: "NOT_FOUND", message: "分组不存在" });
          }
          await addRecordsToGroup(groupId, input.recordIds);
          await registerGroup(groupId);
          grouped.get(groupId)!.count = input.recordIds.length;
        }

        return {
          success: true,
          // 客户链接由前端用 window.location.origin + groupToken 拼接
          groups: Array.from(grouped.values()),
          unmatchedRecordIds: unmatched,
        };
      }),

    // ─── 手动录入节点 ──────────────────────────────────────────────────────
    // ─── 前端菜单（方案 A 跳转菜单）─────────────────────────────────────────
    // 后台配置客户页显示的跳转按钮：名称 / 链接 / 图标 / 排序 / 开关。
    // 只做跳转，不经手钱、不存订单。
    listShopLinks: adminProcedure.query(async () => {
      return getAllShopLinks();
    }),

    // 前端菜单总开关：是否在客户页显示菜单入口（默认显示；关闭后客户页不显示，配置保留）
    getFrontendMenuVisible: adminProcedure.query(async () => {
      const value = await getSetting("frontend_menu_visible");
      return { visible: value !== "0" && value !== "false" };
    }),

    setFrontendMenuVisible: adminProcedure
      .input(z.object({ visible: z.boolean() }))
      .mutation(async ({ input }) => {
        await setSetting("frontend_menu_visible", input.visible ? "1" : "0");
        return { success: true };
      }),

    createShopLink: adminProcedure
      .input(
        z.object({
          name: z.string().min(1).max(64),
          url: z
            .string()
            .min(1)
            .max(2048)
            .refine((v) => v.startsWith("http://") || v.startsWith("https://"), {
              message: "链接必须以 http:// 或 https:// 开头",
            }),
          icon: z.enum(["store", "shopping-bag", "message", "link", "external", "gift"]).default("store"),
          sortOrder: z.number().int().min(0).max(9999).default(0),
          enabled: z.boolean().default(true),
        })
      )
      .mutation(async ({ input }) => {
        await createShopLink({
          name: input.name.trim(),
          url: input.url.trim(),
          icon: input.icon,
          sortOrder: input.sortOrder,
          enabled: input.enabled,
        });
        return { success: true };
      }),

    updateShopLink: adminProcedure
      .input(
        z.object({
          linkId: z.number(),
          name: z.string().min(1).max(64).optional(),
          url: z
            .string()
            .min(1)
            .max(2048)
            .refine((v) => v.startsWith("http://") || v.startsWith("https://"), {
              message: "链接必须以 http:// 或 https:// 开头",
            })
            .optional(),
          icon: z.enum(["store", "shopping-bag", "message", "link", "external", "gift"]).optional(),
          sortOrder: z.number().int().min(0).max(9999).optional(),
          enabled: z.boolean().optional(),
        })
      )
      .mutation(async ({ input }) => {
        const { linkId, ...fields } = input;
        const data: Record<string, unknown> = { ...fields };
        if (typeof data.name === "string") data.name = (data.name as string).trim();
        if (typeof data.url === "string") data.url = (data.url as string).trim();
        await updateShopLink(linkId, data as Parameters<typeof updateShopLink>[1]);
        return { success: true };
      }),

    deleteShopLink: adminProcedure
      .input(z.object({ linkId: z.number() }))
      .mutation(async ({ input }) => {
        await deleteShopLink(input.linkId);
        return { success: true };
      }),

    addManualRecord: adminProcedure
      .input(
        z.object({
          remark: z.string().min(1).max(256),
          nodeLink: z.string().min(1),
          clashLink: z.string().optional(),
          groupId: z.number().optional(),
        })
      )
      .mutation(async ({ input }) => {
        // 从节点链接解析协议类型
        let protocol = "vmess";
        const linkLower = input.nodeLink.toLowerCase();
        if (linkLower.startsWith("vless://")) protocol = "vless";
        else if (linkLower.startsWith("trojan://")) protocol = "trojan";
        else if (linkLower.startsWith("ss://")) protocol = "shadowsocks";
        else if (linkLower.startsWith("ssr://")) protocol = "shadowsocksr";

        // 手动录入节点使用唯一占位 accelerateIp / panelId，避免触发唯一约束冲突
        // （记录身份键为 panelId + acceleratePort；panelId 若固定写 "manual"、端口固定为 0，多条会撞键互相覆盖）
        const uniqueIp = `manual_${nanoid(12)}`;

        const result = await insertRecord({
          panelId: uniqueIp,
          inboundId: 0,
          remark: input.remark,
          accelerateIp: uniqueIp,
          acceleratePort: 0,
          vmessLink: input.nodeLink,
          clashLink: input.clashLink || undefined,
          protocol,
          status: "success",
          note: "手动录入",
        });

        // 获取新插入的记录 ID
        const insertId = (result as unknown as { insertId: number }[])[0]?.insertId ?? 0;

        // 如果指定了分组，则关联
        if (input.groupId && insertId > 0) {
          await addRecordsToGroup(input.groupId, [insertId]);
        }

        return { success: true, recordId: insertId };
      }),
  }),
});

export type AppRouter = typeof appRouter;
