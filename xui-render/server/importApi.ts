import { createHash } from "crypto";
import type { Express, Request, Response } from "express";
import { nanoid } from "nanoid";
import {
  addRecordsToGroup,
  checkRecordKey,
  createGroup,
  getApiKeyByHash,
  getGroupByToken,
  getGroupsWithRecordCount,
  updateApiKeyUsage,
  getGroupIdByRecordNode,
  upsertRecordGuarded,
} from "./db";
import type { ExistingRecordSummary, RecordUpsertData } from "./db";

/**
 * 验证 API Key
 * 请求头格式: Authorization: Bearer xui_xxxxxxxx...
 */
async function verifyApiKey(req: Request): Promise<{ valid: boolean; keyId?: number }> {
  const authHeader = req.headers["authorization"];
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return { valid: false };
  }
  const rawKey = authHeader.slice(7).trim();
  if (!rawKey) return { valid: false };
  const keyHash = createHash("sha256").update(rawKey).digest("hex");
  const apiKey = await getApiKeyByHash(keyHash);
  if (!apiKey) return { valid: false };
  return { valid: true, keyId: apiKey.id };
}

/**
 * 为 Import API 路由设置 CORS 响应头
 */
function setCorsHeaders(res: Response) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
}

/** 多 IP 链接归一化：接受 [{ip, link}] 数组或其 JSON 字符串，存入 records.vmessLinks */
function normalizeVmessLinks(value: unknown): { json?: string; firstLink?: string } {
  let list: unknown = value;
  if (typeof value === "string" && value.trim()) {
    try {
      list = JSON.parse(value);
    } catch {
      return {};
    }
  }
  if (!Array.isArray(list)) return {};
  const links = list
    .filter((e): e is Record<string, unknown> => typeof e === "object" && e !== null)
    .map((e) => ({ ip: String(e.ip ?? ""), link: String(e.link ?? "") }))
    .filter((e) => e.link);
  if (links.length === 0) return {};
  return { json: JSON.stringify(links), firstLink: links[0].link };
}

/** 单条导入记录的逐条结果（与输入顺序对齐） */
type ImportResult = {
  index: number;
  panel_id: string;
  accelerate_port: number;
  outcome: "inserted" | "update" | "conflict" | "skipped" | "failed";
  recordId?: number;
  existing?: ExistingRecordSummary;
  error?: string;
};

/** 本地工具导入的写库数据：RecordUpsertData + 强制覆盖开关（force_overwrite） */
type ImportUpsertData = RecordUpsertData & { forceOverwrite?: boolean };

/**
 * 注册 REST API 路由
 */
export function registerImportApi(app: Express) {
  // OPTIONS 预检请求
  app.options("/api/import", (_req: Request, res: Response) => {
    setCorsHeaders(res);
    return res.sendStatus(204);
  });
  app.options("/api/import/health", (_req: Request, res: Response) => {
    setCorsHeaders(res);
    return res.sendStatus(204);
  });
  app.options("/api/import/groups", (_req: Request, res: Response) => {
    setCorsHeaders(res);
    return res.sendStatus(204);
  });
  app.options("/api/import/ping", (_req: Request, res: Response) => {
    setCorsHeaders(res);
    return res.sendStatus(204);
  });
  app.options("/api/import/check-conflicts", (_req: Request, res: Response) => {
    setCorsHeaders(res);
    return res.sendStatus(204);
  });

  /**
   * POST /api/import/check-conflicts
   * 推送前检查冲突（本地工具当场问用户，不在查看器后台问）。
   * Body: { records: [{ panel_id, accelerate_port, panel_forward_id? }] }
   * 返回: { success: true, results: [{ panel_id, accelerate_port, panel_forward_id,
   *   status: 'new'|'update'|'conflict', existing?: { id, remark, accelerate_ip, accelerate_port, panel_id } }] }
   * results 与输入顺序对齐。判定见 db.checkRecordKey。
   */
  app.post("/api/import/check-conflicts", async (req: Request, res: Response) => {
    setCorsHeaders(res);
    try {
      // 鉴权在 try 内：DB 不可达时 verifyApiKey 抛错走 500，不让未捕获异常崩掉进程
      const auth = await verifyApiKey(req);
      if (!auth.valid) {
        return res.status(401).json({ success: false, error: "Unauthorized: invalid or missing API key" });
      }
      const body = req.body;
      if (!body.records || !Array.isArray(body.records)) {
        return res.status(400).json({
          success: false,
          error: "Request body must contain a 'records' array",
        });
      }
      const parsed = body.records.map((item: Record<string, unknown>) => ({
        panelId: String(item.panel_id || ""),
        acceleratePort: Number(item.accelerate_port || 0),
        panelForwardId:
          item.panel_forward_id != null && Number.isFinite(Number(item.panel_forward_id))
            ? Number(item.panel_forward_id)
            : undefined,
      }));
      for (const p of parsed) {
        if (!p.panelId || !p.acceleratePort) {
          return res.status(400).json({
            success: false,
            error: "Each record must have panel_id and accelerate_port",
          });
        }
      }
      const results: Array<{
        panel_id: string;
        accelerate_port: number;
        panel_forward_id?: number;
        status: "new" | "update" | "conflict";
        existing?: ExistingRecordSummary;
      }> = [];
      for (const p of parsed) {
        const check = await checkRecordKey(p.panelId, p.acceleratePort, p.panelForwardId);
        results.push({
          panel_id: p.panelId,
          accelerate_port: p.acceleratePort,
          ...(p.panelForwardId !== undefined ? { panel_forward_id: p.panelForwardId } : {}),
          status: check.status,
          ...(check.status !== "new" ? { existing: check.existing } : {}),
        });
      }
      return res.json({ success: true, results });
    } catch (err) {
      console.error("[Import API] check-conflicts error:", err);
      return res.status(500).json({ success: false, error: "Internal server error" });
    }
  });

  /**
   * GET /api/import/groups
   * 获取所有分组列表（供本地端拉取，用于同步时选择分组）
   * 返回: { groups: [{ id, customerName, groupToken, status, recordCount }] }
   */
  app.get("/api/import/groups", async (req: Request, res: Response) => {
    setCorsHeaders(res);
    const auth = await verifyApiKey(req);
    if (!auth.valid) {
      return res.status(401).json({ success: false, error: "Unauthorized" });
    }
    try {
      const groupList = await getGroupsWithRecordCount();
      return res.json({
        success: true,
        groups: groupList.map((g) => ({
          id: g.id,
          customerName: g.customerName,
          groupToken: g.groupToken,
          status: g.status,
          recordCount: g.recordCount,
        })),
      });
    } catch (err) {
      console.error("[Import API] Failed to get groups:", err);
      return res.status(500).json({ success: false, error: "Internal server error" });
    }
  });

  /**
   * POST /api/import
   * 推送批量操作结果，并关联到指定分组
   *
   * Body:
   * {
   *   records: Array<{
   *     panel_id, inbound_id, remark?,
   *     accelerate_ip, accelerate_port,
   *     vmess_link?, vmess_links?, clash_link?, protocol?, batch_id?, status?, note?,
   *     panel_forward_id?,   // 面板转发编号（用于冲突判定）
   *     force_overwrite?,   // 冲突时是否强制覆盖（本地工具问过用户后才传 true）
   *   }>,
   *   group_token?: string,   // 已有分组的 token（优先使用）
   *   group_name?: string,    // 新建分组时的客户名称（group_token 不匹配时使用）
   *   origin?: string,        // 前端 origin，用于构建分享链接
   * }
   * 响应保留原有字段，新增 results（逐条对齐）与 recordIds（与输入顺序对齐，
   * 冲突/失败位置为 null）。
   */
  app.post("/api/import", async (req: Request, res: Response) => {
    setCorsHeaders(res);
    try {
      const auth = await verifyApiKey(req);
      if (!auth.valid) {
        return res.status(401).json({ success: false, error: "Unauthorized: invalid or missing API key" });
      }

      const body = req.body;

      // 必须是批量模式
      if (!body.records || !Array.isArray(body.records)) {
        return res.status(400).json({
          success: false,
          error: "Request body must contain a 'records' array",
        });
      }

      const batchId = body.batch_id || nanoid(16);
      const dataList: ImportUpsertData[] = body.records.map((item: Record<string, unknown>) => {
        const { json: vmessLinks, firstLink } = normalizeVmessLinks(item.vmess_links);
        return {
          panelId: String(item.panel_id || ""),
          inboundId: Number(item.inbound_id || 0),
          remark: item.remark ? String(item.remark) : "",
          accelerateIp: String(item.accelerate_ip || ""),
          acceleratePort: Number(item.accelerate_port || 0),
          vmessLink: item.vmess_link ? String(item.vmess_link) : firstLink,
          ...(vmessLinks !== undefined ? { vmessLinks } : {}),
          clashLink: item.clash_link ? String(item.clash_link) : undefined,
          protocol: item.protocol ? String(item.protocol) : "vmess",
          batchId: item.batch_id ? String(item.batch_id) : batchId,
          status: (["success", "failed", "skipped"].includes(String(item.status))
            ? item.status
            : "success") as "success" | "failed" | "skipped",
          note: item.note ? String(item.note) : undefined,
          panelForwardId:
            item.panel_forward_id != null && Number.isFinite(Number(item.panel_forward_id))
              ? Number(item.panel_forward_id)
              : undefined,
          forceOverwrite: item.force_overwrite === true,
        };
      });

      // 验证必填字段
      for (const d of dataList) {
        if (!d.panelId || !d.accelerateIp || !d.acceleratePort) {
          return res.status(400).json({
            success: false,
            error: "Each record must have panel_id, accelerate_ip, accelerate_port",
          });
        }
      }

      // 逐条带守卫 upsert（身份键 panelId + acceleratePort，冲突不写库除非 force_overwrite）
      const results: ImportResult[] = [];
      const recordIds: (number | null)[] = [];
      for (let i = 0; i < dataList.length; i++) {
        const d = dataList[i];
        const base = { index: i, panel_id: d.panelId, accelerate_port: d.acceleratePort };
        try {
          const r = await upsertRecordGuarded(d, { force: d.forceOverwrite === true });
          if (r.outcome === "conflict") {
            recordIds.push(null);
            results.push({ ...base, outcome: "conflict", existing: r.record });
          } else {
            recordIds.push(r.recordId);
            results.push({
              ...base,
              outcome: r.outcome === "inserted" ? "inserted" : "update",
              recordId: r.recordId,
            });
          }
        } catch (err) {
          console.error("[Import API] Failed to upsert record:", err);
          recordIds.push(null);
          results.push({
            ...base,
            outcome: "failed",
            error: err instanceof Error ? err.message : "Upsert failed",
          });
        }
      }

      if (auth.keyId) await updateApiKeyUsage(auth.keyId);

      // ─── 分组关联逻辑 ─────────────────────────────────────────────────────────
      let shareUrl: string | undefined;
      let groupToken: string | undefined;
      let groupId: number | undefined;
      let isNewGroup = false;

      // ─── 自动匹配模式（auto_match: true） ──────────────────────────────────────
      // 每条记录独立根据 panelId+acceleratePort 匹配已有分组
      // 匹配到则更新对应分组，未匹配则不关联任何分组（即进入“无分组”状态）
      if (body.auto_match === true) {
        for (let i = 0; i < dataList.length; i++) {
          const d = dataList[i];
          const rid = recordIds[i];
          if (!rid) continue;
          const matchedGroupId = await getGroupIdByRecordNode(d.panelId, d.acceleratePort);
          if (matchedGroupId) {
            await addRecordsToGroup(matchedGroupId, [rid]);
          }
          // 未匹配则不操作，记录会处于“未分配”状态
        }
        return res.json({
          success: true,
          inserted: dataList.length,
          batch_id: batchId,
          auto_match: true,
          recordIds,
          results,
        });
      }

      const providedToken = body.group_token && typeof body.group_token === "string"
        ? body.group_token.trim()
        : null;
      const groupName = body.group_name && typeof body.group_name === "string"
        ? body.group_name.trim()
        : null;

      if (providedToken) {
        // 尝试匹配已有分组
        const existingGroup = await getGroupByToken(providedToken);
        if (existingGroup) {
          groupId = existingGroup.id;
          groupToken = existingGroup.groupToken;
        } else {
          // token 不匹配，视为新建分组
          isNewGroup = true;
        }
      }

      if (!groupId && (groupName || isNewGroup)) {
        // 新建分组
        const newToken = nanoid(32);
        await createGroup({
          customerName: groupName || "未命名分组",
          groupToken: newToken,
          description: `通过 API 自动创建，batch_id: ${batchId}`,
          createdBy: "api",
        });
        const created = await getGroupByToken(newToken);
        if (created) {
          groupId = created.id;
          groupToken = created.groupToken;
        }
      }

      // 关联记录到分组（冲突/失败的记录 id 为 null，不关联）
      const validRecordIds = recordIds.filter((id): id is number => id !== null);
      if (groupId && validRecordIds.length > 0) {
        await addRecordsToGroup(groupId, validRecordIds);
        const origin = body.origin || `${req.protocol}://${req.get("host")}`;
        shareUrl = `${origin}/s/${groupToken}`;
      }

      return res.json({
        success: true,
        inserted: dataList.length,
        batch_id: batchId,
        recordIds,
        results,
        group_token: groupToken,
        groupId,
        is_new_group: isNewGroup,
        ...(shareUrl ? { share_url: shareUrl } : {}),
      });
    } catch (err) {
      console.error("[Import API] Error:", err);
      return res.status(500).json({ success: false, error: "Internal server error" });
    }
  });

  /**
   * GET /api/import/health
   * 健康检查，验证 API Key 是否有效
   */
  app.get("/api/import/health", async (req: Request, res: Response) => {
    setCorsHeaders(res);
    const auth = await verifyApiKey(req);
    if (!auth.valid) {
      return res.status(401).json({ success: false, error: "Unauthorized" });
    }
    return res.json({ success: true, message: "API key is valid" });
  });

  /**
   * GET /api/import/ping
   * 公开的健康检查接口，用于外部唤醒
   */
  app.get("/api/import/ping", async (req: Request, res: Response) => {
    setCorsHeaders(res);
    return res.json({ success: true, message: "pong", timestamp: Date.now() });
  });
}
