// ─── 云端同步引擎 ────────────────────────────────────────────────────────────
// 把本地端工具（xui-input-tool-enhanced v3.0.0）的批量操作逻辑搬到服务端：
//   flux-panel 转发列表 → 解析映射 → 登录 x-ui 面板（只读）→ 生成协议链接 → 写库
// 关键约束：
//   - 只读：绝不调用 /xui/inbound/update（不改 speedIp / speedPort）
//   - 手动触发：没有定时任务，全部由管理后台点按钮发起
//   - 密码 / token 只存在内存中，绝不打印到日志
//   - 面板直连失败时不走 Clash 代理（云端没有本地 Clash），直接报错

import axios, { type AxiosInstance } from "axios";
import https from "https";
import { nanoid } from "nanoid";
import { DBInbound } from "./xray.js";
import { getSettingsMap, insertRecordsBatch } from "./db";

// ─── 配置键 ───────────────────────────────────────────────────────────────────

export const SYNC_SETTINGS_KEYS = [
  "flux_base_url",
  "flux_username",
  "flux_password",
  "xui_username",
  "xui_password",
  "xui_panel_port",
] as const;

export const DEFAULT_FLUX_BASE_URL = "https://panel.trunion.cc";
export const DEFAULT_XUI_PANEL_PORT = 43210;

export type SyncSettings = {
  fluxBaseUrl: string;
  fluxUsername: string;
  fluxPassword: string;
  xuiUsername: string;
  xuiPassword: string;
  xuiPanelPort: number;
};

export async function loadSyncSettings(): Promise<SyncSettings> {
  const map = await getSettingsMap([...SYNC_SETTINGS_KEYS]);
  const port = parseInt(map["xui_panel_port"] || "", 10);
  return {
    fluxBaseUrl: (map["flux_base_url"] || "").trim() || DEFAULT_FLUX_BASE_URL,
    fluxUsername: (map["flux_username"] || "").trim(),
    fluxPassword: map["flux_password"] || "",
    xuiUsername: (map["xui_username"] || "").trim(),
    xuiPassword: map["xui_password"] || "",
    xuiPanelPort: Number.isFinite(port) && port > 0 && port <= 65535 ? port : DEFAULT_XUI_PANEL_PORT,
  };
}

// ─── flux-panel 类型 ──────────────────────────────────────────────────────────

export type FluxForward = {
  id: number;
  name: string;
  tunnelId: number;
  tunnelName: string;
  inIp: string;
  inPort: number;
  remoteAddr: string;
  strategy: string;
  status: number;
  serviceRunning?: boolean;
};

export type FluxNode = {
  id: number;
  name: string;
  ip: string;
  serverIp: string;
  status: number;
};

export type FluxTunnel = {
  id: number;
  name: string;
  inNodeId: Array<{ nodeId: number }>;
  inIp: string;
};

export type ForwardInventoryItem = FluxForward & {
  panelIp: string;
  inboundPort: number;
  accelerateIp: string;
  acceleratePort: number;
  mappingError?: string;
};

// ─── 工具函数 ─────────────────────────────────────────────────────────────────

function normalizeFluxApiBase(baseUrl: string): string {
  const base = baseUrl.replace(/\/+$/, "");
  return base.endsWith("/api/v1") ? base : `${base}/api/v1`;
}

function isUsableIp(ip: string): boolean {
  const v = ip.trim();
  if (!v) return false;
  if (v === "0.0.0.0" || v === "::" || v === "127.0.0.1" || v.toLowerCase() === "localhost") return false;
  return true;
}

/** 从可能包含多个地址的字符串中取第一个可用地址（逗号/分号/空白/换行分隔） */
function firstUsableIp(raw: string | undefined | null): string {
  if (!raw) return "";
  const parts = raw.split(/[,;\s\n]+/).map((p) => p.trim()).filter(Boolean);
  for (const p of parts) {
    // 形如 [ipv6]:port 或 host:port 时只取主机部分
    const host = p.startsWith("[") ? p.slice(1, p.indexOf("]")) : p.split(":")[0];
    if (isUsableIp(host)) return host;
  }
  return "";
}

/** 解析 remoteAddr（可能多行/逗号分隔），取第一条 host:port */
function parseRemoteAddr(
  remoteAddr: string | undefined | null
): { panelIp: string; inboundPort: number } | { error: string } {
  if (!remoteAddr || !remoteAddr.trim()) return { error: "转发没有远程地址（remoteAddr 为空）" };
  const first = remoteAddr.split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean)[0];
  if (!first) return { error: "转发没有远程地址（remoteAddr 为空）" };
  // 支持 host:port 与 [ipv6]:port
  const m = first.match(/^\[([^\]]+)\]:(\d+)$/) || first.match(/^([^:]+):(\d+)$/);
  if (!m) return { error: `远程地址格式无法解析：${first}（应为 面板IP:入站端口）` };
  const port = parseInt(m[2], 10);
  if (!Number.isFinite(port) || port <= 0 || port > 65535) {
    return { error: `远程地址端口无效：${first}` };
  }
  return { panelIp: m[1], inboundPort: port };
}

function axiosErrorMessage(err: unknown): string {
  if (axios.isAxiosError(err)) {
    const code = err.code || "";
    if (code === "ECONNABORTED") return "连接超时（12 秒）";
    if (code === "ECONNREFUSED") return "连接被拒绝（面板未监听该端口或已关机）";
    if (code === "ENOTFOUND") return "域名无法解析";
    if (code === "ECONNRESET" || code === "EHOSTUNREACH" || code === "ENETUNREACH") return "网络不可达";
    if (code === "CERT_HAS_EXPIRED" || code === "UNABLE_TO_VERIFY_LEAF_SIGNATURE" || code === "DEPTH_ZERO_SELF_SIGNED_CERT") {
      return "证书验证失败（自签名证书）";
    }
    if (err.response) return `HTTP ${err.response.status}`;
    return err.message || "网络请求失败";
  }
  return err instanceof Error ? err.message : "未知错误";
}

// ─── flux-panel 客户端 ────────────────────────────────────────────────────────

type FluxApiEnvelope<T> = { code: number; msg: string; data: T };

export class FluxPanelClient {
  private http: AxiosInstance;
  private token: string | null = null;

  constructor(
    private baseUrl: string,
    private username: string,
    private password: string
  ) {
    this.http = axios.create({
      baseURL: normalizeFluxApiBase(baseUrl),
      timeout: 15000,
      validateStatus: () => true,
      headers: { "Content-Type": "application/json" },
    });
  }

  /** 登录，成功后缓存 token。captchaId 为空串（面板未开启验证码时可直接登录）。 */
  async login(): Promise<{ ok: boolean; ms: number; error?: string }> {
    const start = Date.now();
    try {
      const res = await this.http.post<FluxApiEnvelope<{ token?: string }>>("/user/login", {
        username: this.username,
        password: this.password,
        captchaId: "",
      });
      const body = res.data;
      if ((body.code === 0 || body.code === 200) && body.data?.token) {
        this.token = body.data.token;
        return { ok: true, ms: Date.now() - start };
      }
      if (body.code === 401) return { ok: false, ms: Date.now() - start, error: "账号或密码错误" };
      return { ok: false, ms: Date.now() - start, error: body.msg || `登录失败（code=${body.code}）` };
    } catch (err) {
      return { ok: false, ms: Date.now() - start, error: axiosErrorMessage(err) };
    }
  }

  private async post<T>(path: string, body: Record<string, unknown> = {}): Promise<T> {
    const doPost = async () => {
      const res = await this.http.post<FluxApiEnvelope<T>>(path, body, {
        headers: this.token ? { Authorization: this.token } : {},
      });
      return res.data;
    };
    let envelope = await doPost();
    // token 过期：重新登录一次后重试
    if (envelope.code === 401) {
      const relogin = await this.login();
      if (!relogin.ok) throw new Error(`flux-panel 登录失败：${relogin.error || "未知错误"}`);
      envelope = await doPost();
    }
    if (envelope.code !== 0 && envelope.code !== 200) {
      // 部分接口成功时 code 也可能不是 0/200；只要 data 存在即视为成功
      if (envelope.data === undefined || envelope.data === null) {
        throw new Error(envelope.msg || `flux-panel 接口返回 code=${envelope.code}`);
      }
    }
    return envelope.data as T;
  }

  async listForwards(): Promise<FluxForward[]> {
    const data = await this.post<FluxForward[]>("/forward/list", {});
    return Array.isArray(data) ? data : [];
  }

  async listNodes(): Promise<FluxNode[]> {
    const data = await this.post<FluxNode[]>("/node/list", {});
    return Array.isArray(data) ? data : [];
  }

  async listTunnels(): Promise<FluxTunnel[]> {
    const data = await this.post<FluxTunnel[]>("/tunnel/list", {});
    return Array.isArray(data) ? data : [];
  }
}

// ─── 转发映射解析 ─────────────────────────────────────────────────────────────

export function resolveAccelerateIp(
  forward: FluxForward,
  tunnelsById: Map<number, FluxTunnel>,
  nodesById: Map<number, FluxNode>
): { ip: string } | { error: string } {
  // 1) 优先用转发自身的 inIp（可能多个地址，取第一个可用）
  const fromForward = firstUsableIp(forward.inIp);
  if (fromForward) return { ip: fromForward };

  // 2) 通过隧道入口节点解析
  const tunnel = tunnelsById.get(forward.tunnelId);
  if (tunnel) {
    const entryNodeIds = (tunnel.inNodeId || []).map((n) => n.nodeId);
    for (const nodeId of entryNodeIds) {
      const node = nodesById.get(nodeId);
      if (!node) continue;
      const ip = firstUsableIp(node.serverIp) || firstUsableIp(node.ip);
      if (ip) return { ip };
    }
    // 3) 隧道自身的 inIp
    const fromTunnel = firstUsableIp(tunnel.inIp);
    if (fromTunnel) return { ip: fromTunnel };
  }

  return { error: "无法确定加速 IP（转发 inIp 为空或 0.0.0.0，且隧道入口节点也无可用 IP）" };
}

export function resolveForwardMapping(
  forward: FluxForward,
  tunnelsById: Map<number, FluxTunnel>,
  nodesById: Map<number, FluxNode>
): ForwardInventoryItem {
  const base: ForwardInventoryItem = {
    ...forward,
    panelIp: "",
    inboundPort: 0,
    accelerateIp: "",
    acceleratePort: forward.inPort,
  };

  const remote = parseRemoteAddr(forward.remoteAddr);
  if ("error" in remote) {
    base.mappingError = remote.error;
    return base;
  }
  base.panelIp = remote.panelIp;
  base.inboundPort = remote.inboundPort;

  const acc = resolveAccelerateIp(forward, tunnelsById, nodesById);
  if ("error" in acc) {
    base.mappingError = acc.error;
    return base;
  }
  base.accelerateIp = acc.ip;
  return base;
}

// ─── 转发清单 ─────────────────────────────────────────────────────────────────

export type ForwardInventory = {
  forwards: ForwardInventoryItem[];
  fluxMs: number;
  fetchedAt: number;
};

export async function fetchForwardInventory(
  settings: SyncSettings
): Promise<ForwardInventory> {
  const client = new FluxPanelClient(settings.fluxBaseUrl, settings.fluxUsername, settings.fluxPassword);
  const start = Date.now();
  const login = await client.login();
  if (!login.ok) throw new Error(`flux-panel 登录失败：${login.error || "未知错误"}`);

  const [forwards, nodes, tunnels] = await Promise.all([
    client.listForwards(),
    client.listNodes().catch(() => [] as FluxNode[]),
    client.listTunnels().catch(() => [] as FluxTunnel[]),
  ]);

  const nodesById = new Map(nodes.map((n) => [n.id, n]));
  const tunnelsById = new Map(tunnels.map((t) => [t.id, t]));
  const items = forwards.map((f) => resolveForwardMapping(f, tunnelsById, nodesById));

  return { forwards: items, fluxMs: Date.now() - start, fetchedAt: Date.now() };
}

// ─── x-ui 面板客户端（只读） ──────────────────────────────────────────────────

const xuiHttpsAgent = new https.Agent({ rejectUnauthorized: false });

type XuiPanelSession = {
  ok: boolean;
  cookie?: string;
  error?: string;
  unreachable?: boolean;
  ms: number;
};

async function xuiLogin(panelUrl: string, username: string, password: string): Promise<XuiPanelSession> {
  const start = Date.now();
  try {
    const params = new URLSearchParams({ username, password });
    const res = await axios.post(`${panelUrl}/login`, params.toString(), {
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      timeout: 12000,
      httpsAgent: xuiHttpsAgent,
      validateStatus: () => true,
    });
    const setCookie = res.headers["set-cookie"];
    const cookie = Array.isArray(setCookie)
      ? setCookie.map((c) => c.split(";")[0]).join("; ")
      : "";
    const body = res.data as { success?: boolean; msg?: string };
    if (res.status === 200 && body && body.success) {
      return { ok: true, cookie, ms: Date.now() - start };
    }
    return {
      ok: false,
      ms: Date.now() - start,
      error: `登录失败：${body?.msg || `HTTP ${res.status}`}`,
    };
  } catch (err) {
    return { ok: false, unreachable: true, ms: Date.now() - start, error: `面板无法访问：${axiosErrorMessage(err)}` };
  }
}

type XuiInboundList = {
  ok: boolean;
  inbounds?: Array<Record<string, unknown>>;
  error?: string;
};

async function xuiListInbounds(panelUrl: string, cookie: string): Promise<XuiInboundList> {
  try {
    const res = await axios.post(
      `${panelUrl}/xui/inbound/list`,
      {},
      {
        headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
        timeout: 15000,
        httpsAgent: xuiHttpsAgent,
        validateStatus: () => true,
      }
    );
    const body = res.data as { success?: boolean; msg?: string; obj?: Array<Record<string, unknown>> };
    if (res.status === 200 && body && body.success) {
      return { ok: true, inbounds: Array.isArray(body.obj) ? body.obj : [] };
    }
    return { ok: false, error: `获取入站失败：${body?.msg || `HTTP ${res.status}`}` };
  } catch (err) {
    return { ok: false, error: `获取入站失败：${axiosErrorMessage(err)}` };
  }
}

// ─── 同步执行 ─────────────────────────────────────────────────────────────────

export type SyncItemStatus = "success" | "failed" | "skipped";

export type SyncItemResult = {
  forwardId: number;
  name: string;
  tunnelName: string;
  panelIp: string;
  inboundPort: number;
  accelerateIp: string;
  acceleratePort: number;
  inboundId?: number;
  protocol?: string;
  status: SyncItemStatus;
  vmessLink?: string | null;
  clashLink?: string | null;
  recordId?: number;
  error?: string;
  warning?: string;
};

export type SyncRunResult = {
  batchId: string;
  results: SyncItemResult[];
  summary: { total: number; success: number; failed: number; skipped: number };
};

/**
 * 对选中的转发执行一次云端同步（只读面板，不改任何入站配置）。
 * 面板登录与入站列表按 panelUrl 缓存，同一面板只登录一次。
 */
export async function runCloudSync(
  forwardIds: number[],
  settings: SyncSettings
): Promise<SyncRunResult> {
  const batchId = `cloudsync_${nanoid(12)}`;
  const inventory = await fetchForwardInventory(settings);
  const selected = inventory.forwards.filter((f) => forwardIds.includes(f.id));
  const byId = new Map(selected.map((f) => [f.id, f]));

  const results: SyncItemResult[] = [];
  const toUpsert: Array<{ data: Parameters<typeof insertRecordsBatch>[0][number]; resultIndex: number }> = [];

  // panelUrl -> 登录会话 + 入站列表（缓存）
  const panelCache = new Map<string, { session: XuiPanelSession; inbounds?: Array<Record<string, unknown>>; listError?: string }>();

  for (const forwardId of forwardIds) {
    const f = byId.get(forwardId);
    if (!f) {
      results.push({
        forwardId,
        name: "",
        tunnelName: "",
        panelIp: "",
        inboundPort: 0,
        accelerateIp: "",
        acceleratePort: 0,
        status: "skipped",
        error: "该转发已不存在（请重新拉取转发列表）",
      });
      continue;
    }

    const base: Omit<SyncItemResult, "status"> = {
      forwardId: f.id,
      name: f.name,
      tunnelName: f.tunnelName || "",
      panelIp: f.panelIp,
      inboundPort: f.inboundPort,
      accelerateIp: f.accelerateIp,
      acceleratePort: f.acceleratePort,
    };

    // 映射失败（无远程地址 / 无加速 IP）
    if (f.mappingError || !f.panelIp || !f.accelerateIp) {
      results.push({ ...base, status: "skipped", error: f.mappingError || "映射信息不完整" });
      continue;
    }

    const panelUrl = `http://${f.panelIp}:${settings.xuiPanelPort}`;
    let panel = panelCache.get(panelUrl);
    if (!panel) {
      const session = await xuiLogin(panelUrl, settings.xuiUsername, settings.xuiPassword);
      panel = { session };
      panelCache.set(panelUrl, panel);
      if (session.ok && session.cookie) {
        const list = await xuiListInbounds(panelUrl, session.cookie);
        if (list.ok) panel.inbounds = list.inbounds;
        else panel.listError = list.error;
      }
    }

    if (!panel.session.ok) {
      results.push({ ...base, status: "failed", error: panel.session.error || "面板登录失败" });
      continue;
    }
    if (panel.listError || !panel.inbounds) {
      results.push({ ...base, status: "failed", error: panel.listError || "获取入站列表失败" });
      continue;
    }

    const matched = panel.inbounds.find((ib) => (ib as { port?: number }).port === f.inboundPort) as
      | Record<string, unknown>
      | undefined;
    if (!matched) {
      results.push({ ...base, status: "skipped", error: `面板上未找到端口 ${f.inboundPort} 的入站` });
      continue;
    }

    const protocol = String((matched as { protocol?: unknown }).protocol || "");
    const inboundId = Number((matched as { id?: unknown }).id || 0);

    // 生成协议链接（x-ui 原生逻辑，服务端运行）
    let vmessLink: string | null = null;
    let warning: string | undefined;
    try {
      const dbInbound = new DBInbound(matched);
      dbInbound.speedIp = f.accelerateIp;
      dbInbound.speedPort = f.acceleratePort;
      dbInbound.remark = f.name;
      if (dbInbound.hasLink()) {
        const link = dbInbound.genSpeedLink();
        if (link) vmessLink = link;
        else warning = "链接生成返回空";
      } else {
        warning = `协议 ${protocol || "未知"} 不支持链接生成`;
      }
    } catch (e) {
      warning = `链接生成异常：${e instanceof Error ? e.message : "未知错误"}`;
    }

    const clashLink = `${panelUrl}/clash/${inboundId}`;
    const resultIndex = results.length;
    results.push({
      ...base,
      inboundId,
      protocol,
      status: "success",
      vmessLink,
      clashLink,
      ...(warning ? { warning } : {}),
    });
    toUpsert.push({
      resultIndex,
      data: {
        panelId: f.panelIp,
        inboundId,
        remark: f.name,
        accelerateIp: f.accelerateIp,
        acceleratePort: f.acceleratePort,
        vmessLink: vmessLink ?? undefined,
        clashLink,
        protocol: protocol || "vmess",
        batchId,
        status: "success",
        note: warning ? `云端同步：${warning}` : "云端同步",
      },
    });
  }

  // 批量写库（按 accelerateIp+acceleratePort 去重 upsert）
  if (toUpsert.length > 0) {
    const ids = await insertRecordsBatch(toUpsert.map((t) => t.data));
    toUpsert.forEach((t, i) => {
      if (ids[i] !== undefined) results[t.resultIndex].recordId = ids[i];
    });
  }

  const summary = {
    total: results.length,
    success: results.filter((r) => r.status === "success").length,
    failed: results.filter((r) => r.status === "failed").length,
    skipped: results.filter((r) => r.status === "skipped").length,
  };
  return { batchId, results, summary };
}

// ─── 连接测试 ─────────────────────────────────────────────────────────────────

export type ConnectionTestResult = {
  flux: { ok: boolean; ms: number; error?: string; forwardCount?: number };
  xui: { ok: boolean; ms: number; error?: string; inboundCount?: number; skipped?: boolean; panelIp?: string };
};

/**
 * 测试连接：flux-panel 登录 + 拉取转发数；x-ui 面板登录 + 拉取入站数。
 * x-ui 默认测转发列表里的第一个面板；也可指定 panelIp。
 */
export async function testConnections(
  settings: SyncSettings,
  panelIp?: string
): Promise<ConnectionTestResult> {
  const fluxClient = new FluxPanelClient(settings.fluxBaseUrl, settings.fluxUsername, settings.fluxPassword);
  const fluxLogin = await fluxClient.login();
  let flux: ConnectionTestResult["flux"] = fluxLogin.ok
    ? { ok: true, ms: fluxLogin.ms }
    : { ok: false, ms: fluxLogin.ms, error: fluxLogin.error };

  let testPanelIp = (panelIp || "").trim();
  let forwards: FluxForward[] = [];
  if (flux.ok) {
    try {
      forwards = await fluxClient.listForwards();
      flux = { ...flux, forwardCount: forwards.length };
      if (!testPanelIp && forwards.length > 0) {
        const parsed = parseRemoteAddr(forwards[0].remoteAddr);
        if (!("error" in parsed)) testPanelIp = parsed.panelIp;
      }
    } catch (e) {
      flux = { ok: false, ms: flux.ms, error: e instanceof Error ? e.message : "拉取转发列表失败" };
    }
  }

  if (!testPanelIp) {
    return {
      flux,
      xui: { ok: false, ms: 0, skipped: true, error: "没有可测试的面板：请先在下方填写面板 IP，或先拉取转发列表" },
    };
  }

  const panelUrl = `http://${testPanelIp}:${settings.xuiPanelPort}`;
  const session = await xuiLogin(panelUrl, settings.xuiUsername, settings.xuiPassword);
  if (!session.ok) {
    return { flux, xui: { ok: false, ms: session.ms, panelIp: testPanelIp, error: session.error } };
  }
  const list = await xuiListInbounds(panelUrl, session.cookie || "");
  if (!list.ok) {
    return { flux, xui: { ok: false, ms: session.ms, panelIp: testPanelIp, error: list.error } };
  }
  return {
    flux,
    xui: { ok: true, ms: session.ms, panelIp: testPanelIp, inboundCount: list.inbounds?.length ?? 0 },
  };
}
