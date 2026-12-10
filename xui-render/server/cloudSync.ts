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
  /** 全部加速 IP（保序去重）；accelerateIp 恒为其中第一个（主链接用）。
   *  记录身份键为 panelId + acceleratePort，加速 IP 不再用于去重。 */
  accelerateIps: string[];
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

/** 从可能包含多个地址的字符串中取全部可用地址（逗号/分号/空白/换行分隔，保序去重） */
export function allUsableIps(raw: string | undefined | null): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  const parts = raw.split(/[,;\s\n]+/).map((p) => p.trim()).filter(Boolean);
  for (const p of parts) {
    // 形如 [ipv6]:port 或 host:port 时只取主机部分
    const host = p.startsWith("[") ? p.slice(1, p.indexOf("]")) : p.split(":")[0];
    if (isUsableIp(host) && !seen.has(host)) {
      seen.add(host);
      out.push(host);
    }
  }
  return out;
}

/** 从可能包含多个地址的字符串中取第一个可用地址（逗号/分号/空白/换行分隔） */
function firstUsableIp(raw: string | undefined | null): string {
  return allUsableIps(raw)[0] ?? "";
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

/** 解析一个转发对应的全部加速 IP（保序去重），与 resolveAccelerateIp 同一套回退链 */
export function resolveAccelerateIps(
  forward: FluxForward,
  tunnelsById: Map<number, FluxTunnel>,
  nodesById: Map<number, FluxNode>
): { ips: string[] } | { error: string } {
  // 1) 优先用转发自身的 inIp（可能多个地址，全部取用）
  const fromForward = allUsableIps(forward.inIp);
  if (fromForward.length > 0) return { ips: fromForward };

  // 2) 通过隧道全部入口节点解析
  const tunnel = tunnelsById.get(forward.tunnelId);
  if (tunnel) {
    const entryNodeIds = (tunnel.inNodeId || []).map((n) => n.nodeId);
    const fromNodes: string[] = [];
    for (const nodeId of entryNodeIds) {
      const node = nodesById.get(nodeId);
      if (!node) continue;
      for (const ip of [...allUsableIps(node.serverIp), ...allUsableIps(node.ip)]) {
        if (!fromNodes.includes(ip)) fromNodes.push(ip);
      }
    }
    if (fromNodes.length > 0) return { ips: fromNodes };
    // 3) 隧道自身的 inIp
    const fromTunnel = allUsableIps(tunnel.inIp);
    if (fromTunnel.length > 0) return { ips: fromTunnel };
  }

  return { error: "无法确定加速 IP（转发 inIp 为空或 0.0.0.0，且隧道入口节点也无可用 IP）" };
}

export function resolveAccelerateIp(
  forward: FluxForward,
  tunnelsById: Map<number, FluxTunnel>,
  nodesById: Map<number, FluxNode>
): { ip: string } | { error: string } {
  const all = resolveAccelerateIps(forward, tunnelsById, nodesById);
  if ("error" in all) return all;
  return { ip: all.ips[0] };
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
    accelerateIps: [],
    acceleratePort: forward.inPort,
  };

  const remote = parseRemoteAddr(forward.remoteAddr);
  if ("error" in remote) {
    base.mappingError = remote.error;
    return base;
  }
  base.panelIp = remote.panelIp;
  base.inboundPort = remote.inboundPort;

  const acc = resolveAccelerateIps(forward, tunnelsById, nodesById);
  if ("error" in acc) {
    base.mappingError = acc.error;
    return base;
  }
  base.accelerateIps = acc.ips;
  base.accelerateIp = acc.ips[0];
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

// ─── 同步执行（逐条处理，供后台任务调用） ──────────────────────────────────────
// 原来的 runCloudSync 是单次长 HTTP 请求：几十上百条转发时要跑几分钟，
// 前端只能转圈看不到进度，切换页面还会丢结果。改成后台任务后，逐条处理
// 逻辑抽到 processSyncItem，任务编排见 server/syncJobs.ts。

export type SyncItemStatus = "success" | "failed" | "skipped";

export type SyncItemResult = {
  forwardId: number;
  name: string;
  tunnelName: string;
  panelIp: string;
  inboundPort: number;
  accelerateIp: string;
  /** 全部加速 IP（保序去重）；accelerateIp 恒为其中第一个 */
  accelerateIps?: string[];
  acceleratePort: number;
  inboundId?: number;
  protocol?: string;
  status: SyncItemStatus;
  vmessLink?: string | null;
  /** 每个加速 IP 一个链接：{ip, link}，与 vmessLinks 字段同构 */
  vmessLinks?: Array<{ ip: string; link: string }>;
  clashLink?: string | null;
  recordId?: number;
  error?: string;
  warning?: string;
};

export type SyncRunResult = {
  batchId: string;
  results: SyncItemResult[];
  summary: { total: number; success: number; failed: number; skipped: number; conflict: number };
};

/** 单个 x-ui 面板的登录会话 + 入站列表缓存：同一面板只登录一次 */
export type SyncPanelCacheEntry = {
  session: XuiPanelSession;
  inbounds?: Array<Record<string, unknown>>;
  listError?: string;
};
export type SyncPanelCache = Map<string, SyncPanelCacheEntry>;

/** 取面板会话（带缓存）：首次登录并拉取入站列表，失败结果也缓存，避免重复尝试 */
export async function getSyncPanel(
  cache: SyncPanelCache,
  panelUrl: string,
  settings: SyncSettings
): Promise<SyncPanelCacheEntry> {
  let panel = cache.get(panelUrl);
  if (panel) return panel;
  const session = await xuiLogin(panelUrl, settings.xuiUsername, settings.xuiPassword);
  panel = { session };
  cache.set(panelUrl, panel);
  if (session.ok && session.cookie) {
    const list = await xuiListInbounds(panelUrl, session.cookie);
    if (list.ok) panel.inbounds = list.inbounds;
    else panel.listError = list.error;
  }
  return panel;
}

/** 逐条同步记录的写库数据（与 insertRecordsBatch 的单条输入一致） */
export type SyncUpsertData = Parameters<typeof insertRecordsBatch>[0][number];

/**
 * 处理一条转发：只读面板，生成协议链接（每个加速 IP 一个）。
 * 不写库、不抛错：所有失败都以 result.status 表达，由调用方负责落库与进度。
 */
export async function processSyncItem(
  f: ForwardInventoryItem,
  panel: SyncPanelCacheEntry,
  panelUrl: string,
  batchId: string
): Promise<{ result: SyncItemResult; upsert?: SyncUpsertData }> {
  // 空 IP 绝不能进入链接生成：否则 vmess 的 add 为空、扫码后地址栏空白。
  // （任务快照曾把 IP 存成字符串数组，旧解析按 {ip,link} 对象取 .ip 得到
  // undefined，生成过一批空地址链接；这里过滤后若无可用 IP 直接跳过。）
  const accelerateIps = (f.accelerateIps?.length ? f.accelerateIps : f.accelerateIp ? [f.accelerateIp] : []).filter(
    (ip): ip is string => typeof ip === "string" && ip.length > 0
  );
  const base: Omit<SyncItemResult, "status"> = {
    forwardId: f.id,
    name: f.name,
    tunnelName: f.tunnelName || "",
    panelIp: f.panelIp,
    inboundPort: f.inboundPort,
    accelerateIp: f.accelerateIp,
    accelerateIps,
    acceleratePort: f.acceleratePort,
  };

  // 映射失败（无远程地址 / 无加速 IP / 过滤后无可用 IP）
  if (f.mappingError || !f.panelIp || !f.accelerateIp || accelerateIps.length === 0) {
    return { result: { ...base, status: "skipped", error: f.mappingError || "映射信息不完整（无可用加速 IP）" } };
  }

  if (!panel.session.ok) {
    return { result: { ...base, status: "failed", error: panel.session.error || "面板登录失败" } };
  }
  if (panel.listError || !panel.inbounds) {
    return { result: { ...base, status: "failed", error: panel.listError || "获取入站列表失败" } };
  }

  const matched = panel.inbounds.find((ib) => (ib as { port?: number }).port === f.inboundPort) as
    | Record<string, unknown>
    | undefined;
  if (!matched) {
    return { result: { ...base, status: "skipped", error: `面板上未找到端口 ${f.inboundPort} 的入站` } };
  }

  const protocol = String((matched as { protocol?: unknown }).protocol || "");
  const inboundId = Number((matched as { id?: unknown }).id || 0);

  // 生成协议链接（x-ui 原生逻辑，服务端运行）：每个加速 IP 各生成一个链接，
  // 一条记录里放多个链接/二维码；单个 IP 生成失败只跳过该 IP，不让整个转发失败
  const vmessLinks: Array<{ ip: string; link: string }> = [];
  const failedIps: string[] = [];
  let warning: string | undefined;
  for (const ip of accelerateIps) {
    try {
      const dbInbound = new DBInbound(matched);
      dbInbound.speedIp = ip;
      dbInbound.speedPort = f.acceleratePort;
      dbInbound.remark = f.name;
      if (!dbInbound.hasLink()) {
        warning = `协议 ${protocol || "未知"} 不支持链接生成`;
        failedIps.push(ip);
        continue;
      }
      const link = dbInbound.genSpeedLink();
      if (link) vmessLinks.push({ ip, link });
      else {
        warning = "链接生成返回空";
        failedIps.push(ip);
      }
    } catch (e) {
      warning = `链接生成异常：${e instanceof Error ? e.message : "未知错误"}`;
      failedIps.push(ip);
    }
  }
  if (failedIps.length > 0 && vmessLinks.length > 0) {
    warning = `${warning || "部分 IP 链接生成失败"}（${failedIps.join("、")}）`;
  }
  const vmessLink = vmessLinks[0]?.link ?? null;
  const clashLink = `${panelUrl}/clash/${inboundId}`;

  return {
    result: {
      ...base,
      inboundId,
      protocol,
      status: "success",
      vmessLink,
      vmessLinks,
      clashLink,
      ...(warning ? { warning } : {}),
    },
    upsert: {
      panelId: f.panelIp,
      inboundId,
      /** 面板转发编号：守卫 upsert 靠它区分“同一条转发”与“不同转发撞键” */
      panelForwardId: f.id,
      remark: f.name,
      accelerateIp: f.accelerateIp,
      acceleratePort: f.acceleratePort,
      vmessLink: vmessLink ?? undefined,
      vmessLinks: vmessLinks.length > 0 ? JSON.stringify(vmessLinks) : undefined,
      clashLink,
      protocol: protocol || "vmess",
      batchId,
      status: "success",
      note: warning ? `云端同步：${warning}` : "云端同步",
    },
  };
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
