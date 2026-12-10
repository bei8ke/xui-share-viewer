// 云端同步（Route B）：直读 flux-panel 转发列表，勾选后一键同步到云端。
// 全程手动触发，没有定时任务；对 x-ui 面板只读，不改任何入站配置。
import { useEffect, useMemo, useRef, useState } from "react";
import { trpc } from "@/lib/trpc";
import { copyTextToClipboard } from "@/lib/clipboard";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "sonner";
import {
  Check,
  ChevronDown,
  CloudUpload,
  Copy,
  Loader2,
  RefreshCw,
  Settings2,
  X,
} from "lucide-react";

type GroupingMode = "auto" | "manual";

export default function CloudSync() {
  const utils = trpc.useUtils();

  // ─── 同步设置 ──────────────────────────────────────────────────────────
  const { data: savedSettings, isLoading: settingsLoading } = trpc.admin.getSyncSettings.useQuery();
  const [fluxBaseUrl, setFluxBaseUrl] = useState("");
  const [fluxUsername, setFluxUsername] = useState("");
  const [fluxPassword, setFluxPassword] = useState("");
  const [xuiUsername, setXuiUsername] = useState("");
  const [xuiPassword, setXuiPassword] = useState("");
  const [xuiPanelPort, setXuiPanelPort] = useState("");
  const [settingsTouched, setSettingsTouched] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInit, setSettingsInit] = useState(false);
  const [testPanelIp, setTestPanelIp] = useState("");

  // 设置加载完成后填入表单（只填一次，避免覆盖用户正在编辑的内容）
  useEffect(() => {
    if (savedSettings && !settingsInit) {
      setFluxBaseUrl(savedSettings["flux_base_url"] || "");
      setFluxUsername(savedSettings["flux_username"] || "");
      setFluxPassword(savedSettings["flux_password"] || "");
      setXuiUsername(savedSettings["xui_username"] || "");
      setXuiPassword(savedSettings["xui_password"] || "");
      setXuiPanelPort(savedSettings["xui_panel_port"] || "");
      setSettingsInit(true);
    }
  }, [savedSettings, settingsInit]);

  const saveSettings = trpc.admin.updateSyncSettings.useMutation({
    onSuccess: () => {
      toast.success("同步设置已保存");
      setSettingsTouched(false);
      utils.admin.getSyncSettings.invalidate();
    },
    onError: (err) => toast.error(`保存失败：${err.message}`),
  });

  const testConn = trpc.admin.testSyncConnections.useMutation({
    onError: (err) => toast.error(`测试失败：${err.message}`),
  });

  // ─── 转发列表 ──────────────────────────────────────────────────────────
  const forwardsQuery = trpc.admin.listCloudForwards.useQuery(undefined, { enabled: false });
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [collapsedTunnels, setCollapsedTunnels] = useState<Set<string>>(new Set());

  const forwards = forwardsQuery.data?.forwards ?? [];
  const groupedForwards = useMemo(() => {
    const map = new Map<string, typeof forwards>();
    for (const f of forwards) {
      const key = f.tunnelName || "未分组";
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(f);
    }
    return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0], "zh-CN"));
  }, [forwards]);

  const selectableIds = useMemo(
    () => forwards.filter((f) => !f.mappingError).map((f) => f.id),
    [forwards]
  );

  const toggleOne = (id: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleTunnel = (tunnelName: string) => {
    const ids = (groupedForwards.find(([k]) => k === tunnelName)?.[1] ?? [])
      .filter((f) => !f.mappingError)
      .map((f) => f.id);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      const allSelected = ids.length > 0 && ids.every((id) => next.has(id));
      if (allSelected) ids.forEach((id) => next.delete(id));
      else ids.forEach((id) => next.add(id));
      return next;
    });
  };

  const toggleAll = () => {
    setSelectedIds((prev) =>
      prev.size === selectableIds.length ? new Set() : new Set(selectableIds)
    );
  };

  // ─── 执行同步（后台任务 + 轮询进度） ─────────────────────────────────────
  // 点「开始同步」只创建任务并立即返回，服务端逐条执行、进度写库；
  // 前端每 2 秒轮询一次。切换页面/关闭浏览器不会中断任务，回来继续看进度。
  // 免费服务器没有后台 worker，任务跑在 Web 进程内；实例休眠/重启导致中断时，
  // 任务会变「已中断」，点「继续同步」从断点重跑（已成功的条目不再重跑）。
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [pollJob, setPollJob] = useState(false);
  const activeJobQuery = trpc.admin.getSyncJob.useQuery(
    { jobId: activeJobId ?? "" },
    {
      enabled: !!activeJobId,
      refetchInterval: pollJob ? 2000 : false,
    }
  );
  const activeJob = activeJobQuery.data ?? null;
  const activeJobRunning = activeJob?.status === "running";

  const startSync = trpc.admin.startCloudSync.useMutation({
    onSuccess: (data) => {
      setActiveJobId(data.jobId);
      setPollJob(true);
      setGroupingDone(null);
      utils.admin.listSyncJobs.invalidate();
      if (data.resumed) toast("已有同步任务在进行中，已为你打开该任务");
    },
    onError: (err) => toast.error(`同步启动失败：${err.message}`),
  });

  const resumeSync = trpc.admin.resumeSyncJob.useMutation({
    onSuccess: (data) => {
      setActiveJobId(data.jobId);
      setPollJob(true);
      setGroupingDone(null);
      utils.admin.listSyncJobs.invalidate();
      toast("已从断点继续同步");
    },
    onError: (err) => toast.error(`继续同步失败：${err.message}`),
  });

  const recentJobsQuery = trpc.admin.listSyncJobs.useQuery({ limit: 5 });
  const recentJobs = recentJobsQuery.data ?? [];

  // ─── 冲突处理 ──────────────────────────────────────────────────────────
  // 同步撞键的条目先不写库，等用户在这里选覆盖/跳过。
  // 勾选框“本次同步全部记录”定范围（本次同步的全部冲突），覆盖/跳过定动作；
  // 不勾时批量按钮禁用，只能逐条处理。
  const [applyAllConflicts, setApplyAllConflicts] = useState(false);
  const resolveConflicts = trpc.admin.resolveSyncConflicts.useMutation({
    onSuccess: (data) => {
      toast.success(`冲突已处理 ${data.resolved} 条：覆盖 ${data.overwritten} 条，跳过 ${data.skipped} 条`);
      setApplyAllConflicts(false);
      utils.admin.getSyncJob.invalidate();
      utils.admin.getStats.invalidate();
      utils.admin.getRecords.invalidate();
      utils.admin.listSyncJobs.invalidate();
    },
    onError: (err) => toast.error(`处理失败：${err.message}`),
  });

  // 回到页面时自动接上正在跑的任务
  useEffect(() => {
    if (!activeJobId && recentJobs.length > 0) {
      const running = recentJobs.find((j) => j.status === "running");
      if (running) {
        setActiveJobId(running.jobId);
        setPollJob(true);
      }
    }
  }, [recentJobs, activeJobId]);

  // 任务完成/失败/中断时刷新统计并提示（同一任务同一状态只提示一次）
  const handledJobRef = useRef("");
  useEffect(() => {
    if (!activeJob) return;
    const key = `${activeJob.jobId}:${activeJob.status}`;
    if (handledJobRef.current === key) return;
    if (activeJob.status === "done" || activeJob.status === "failed") {
      handledJobRef.current = key;
      setPollJob(false);
      utils.admin.getStats.invalidate();
      utils.admin.getRecords.invalidate();
      utils.admin.listSyncJobs.invalidate();
      if (activeJob.status === "done") {
        toast.success(
          `同步完成：成功 ${activeJob.summary.success} / 失败 ${activeJob.summary.failed} / 跳过 ${activeJob.summary.skipped}${
            activeJob.summary.conflict > 0 ? ` / 冲突 ${activeJob.summary.conflict}（待处理）` : ""
          }`
        );
      } else {
        toast.error(`同步失败：${activeJob.error || "任务异常终止"}`);
      }
    } else if (activeJob.status === "interrupted") {
      handledJobRef.current = key;
      setPollJob(false);
      utils.admin.listSyncJobs.invalidate();
      toast.error("同步任务已中断：服务器休眠或重启，可点「继续同步」从断点重跑");
    }
  }, [activeJob, utils]);

  // 任务完成后的结果（供下方「同步结果」与「分组」复用）
  const syncResult = useMemo(() => {
    if (!activeJob || (activeJob.status !== "done" && activeJob.status !== "failed")) return null;
    return { batchId: activeJob.batchId, results: activeJob.results, summary: activeJob.summary };
  }, [activeJob]);

  const syncedRecordIds = useMemo(
    () =>
      (syncResult?.results ?? [])
        .filter((r) => r.status === "success" && r.recordId)
        .map((r) => r.recordId as number),
    [syncResult]
  );

  // 当前任务里待处理的冲突条目
  const conflictResults = useMemo(
    () => (syncResult?.results ?? []).filter((r) => r.status === "conflict"),
    [syncResult]
  );

  const resolveOneConflict = (itemId: number, action: "overwrite" | "skip") => {
    if (!activeJob) return;
    resolveConflicts.mutate({ jobId: activeJob.jobId, resolutions: [{ itemId, action }] });
  };

  const resolveAllConflicts = (action: "overwrite" | "skip") => {
    if (!activeJob || conflictResults.length === 0) return;
    resolveConflicts.mutate({
      jobId: activeJob.jobId,
      resolutions: conflictResults.map((r) => ({ itemId: r.itemId, action })),
    });
  };

  // ─── 分组步骤 ──────────────────────────────────────────────────────────
  const [groupingMode, setGroupingMode] = useState<GroupingMode>("auto");
  const [manualGroupId, setManualGroupId] = useState<string>("new");
  const [newCustomerName, setNewCustomerName] = useState("");
  const [groupingDone, setGroupingDone] = useState<{
    groups: Array<{ groupId: number; customerName: string; groupToken: string; count: number }>;
    unmatchedRecordIds: number[];
  } | null>(null);

  const { data: groups = [] } = trpc.admin.getGroups.useQuery();
  const applyGrouping = trpc.admin.applySyncGrouping.useMutation({
    onSuccess: (data) => {
      setGroupingDone(data);
      utils.admin.getGroups.invalidate();
      utils.admin.getStats.invalidate();
      utils.admin.getRecords.invalidate();
      toast.success("分组完成");
    },
    onError: (err) => toast.error(`分组失败：${err.message}`),
  });

  const copyText = async (text: string) => {
    if (await copyTextToClipboard(text)) toast.success("已复制");
    else toast.error("复制失败");
  };

  const statusBadge = (status: string) => {
    if (status === "success") return <Badge>成功</Badge>;
    if (status === "failed") return <Badge variant="destructive">失败</Badge>;
    if (status === "conflict")
      return (
        <Badge variant="outline" className="border-amber-300 bg-amber-50 text-amber-700">
          冲突
        </Badge>
      );
    return <Badge variant="secondary">跳过</Badge>;
  };

  return (
    <div className="p-6 space-y-4 max-w-5xl">
      <div>
        <h2 className="text-2xl font-bold">云端同步</h2>
        <p className="text-muted-foreground mt-1 text-sm">
          直接读取 flux-panel 转发列表，勾选后一键同步到云端。对 x-ui 面板只读，不修改任何入站配置；全程手动触发，没有定时任务。
        </p>
      </div>

      {/* ── 同步设置 ── */}
      <Card className="border-zinc-200 bg-zinc-100">
        <CardHeader
          className="cursor-pointer select-none"
          onClick={() => setSettingsOpen((v) => !v)}
        >
          <CardTitle className="flex items-center gap-2 text-base">
            <Settings2 className="w-4 h-4" />
            同步设置
            <span className="text-xs font-normal text-muted-foreground">
              {settingsLoading ? "加载中..." : "面板账号密码只存放在数据库中"}
            </span>
            <ChevronDown className={`w-4 h-4 ml-auto transition-transform ${settingsOpen ? "rotate-180" : ""}`} />
          </CardTitle>
        </CardHeader>
        {settingsOpen && (
          <CardContent className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5 sm:col-span-2">
                <Label>flux-panel 地址</Label>
                <Input
                  value={fluxBaseUrl}
                  onChange={(e) => { setFluxBaseUrl(e.target.value); setSettingsTouched(true); }}
                  placeholder="https://panel.trunion.cc"
                />
              </div>
              <div className="space-y-1.5">
                <Label>flux-panel 账号</Label>
                <Input
                  value={fluxUsername}
                  onChange={(e) => { setFluxUsername(e.target.value); setSettingsTouched(true); }}
                  placeholder="beike"
                  autoComplete="off"
                />
              </div>
              <div className="space-y-1.5">
                <Label>flux-panel 密码</Label>
                <Input
                  type="password"
                  value={fluxPassword}
                  onChange={(e) => { setFluxPassword(e.target.value); setSettingsTouched(true); }}
                  autoComplete="new-password"
                />
              </div>
              <div className="space-y-1.5">
                <Label>x-ui 面板账号（统一）</Label>
                <Input
                  value={xuiUsername}
                  onChange={(e) => { setXuiUsername(e.target.value); setSettingsTouched(true); }}
                  autoComplete="off"
                />
              </div>
              <div className="space-y-1.5">
                <Label>x-ui 面板密码（统一）</Label>
                <Input
                  type="password"
                  value={xuiPassword}
                  onChange={(e) => { setXuiPassword(e.target.value); setSettingsTouched(true); }}
                  autoComplete="new-password"
                />
              </div>
              <div className="space-y-1.5">
                <Label>x-ui 面板访问端口</Label>
                <Input
                  value={xuiPanelPort}
                  onChange={(e) => { setXuiPanelPort(e.target.value); setSettingsTouched(true); }}
                  placeholder="43210（留空默认 43210）"
                  inputMode="numeric"
                  autoComplete="off"
                />
              </div>
              <div className="space-y-1.5">
                <Label>测试面板 IP（可选，留空测第一个转发）</Label>
                <Input
                  value={testPanelIp}
                  onChange={(e) => setTestPanelIp(e.target.value)}
                  placeholder="例如：92.38.167.24"
                  autoComplete="off"
                />
              </div>
            </div>

            <div className="flex gap-2 flex-wrap">
              <Button
                size="sm"
                disabled={!settingsTouched || saveSettings.isPending}
                onClick={() =>
                  saveSettings.mutate({
                    flux_base_url: fluxBaseUrl,
                    flux_username: fluxUsername,
                    flux_password: fluxPassword,
                    xui_username: xuiUsername,
                    xui_password: xuiPassword,
                    xui_panel_port: xuiPanelPort,
                  })
                }
              >
                {saveSettings.isPending ? "保存中..." : "保存设置"}
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={testConn.isPending}
                onClick={() => testConn.mutate({ panelIp: testPanelIp.trim() || undefined })}
              >
                {testConn.isPending ? (
                  <>
                    <Loader2 className="w-4 h-4 mr-1.5 animate-spin" />
                    测试中...
                  </>
                ) : (
                  "测试连接"
                )}
              </Button>
            </div>

            {testConn.data && (
              <div className="space-y-2 text-sm">
                <div className={`flex items-start gap-2 p-3 rounded-lg ${testConn.data.flux.ok ? "bg-emerald-50" : "bg-red-50"}`}>
                  {testConn.data.flux.ok ? (
                    <Check className="w-4 h-4 text-emerald-600 flex-shrink-0 mt-0.5" />
                  ) : (
                    <X className="w-4 h-4 text-red-600 flex-shrink-0 mt-0.5" />
                  )}
                  <div>
                    <p className="font-medium">flux-panel：{testConn.data.flux.ok ? "登录成功" : `失败：${testConn.data.flux.error}`}</p>
                    <p className="text-muted-foreground text-xs mt-0.5">
                      耗时 {testConn.data.flux.ms}ms
                      {testConn.data.flux.forwardCount !== undefined && ` · 转发 ${testConn.data.flux.forwardCount} 条`}
                    </p>
                  </div>
                </div>
                <div className={`flex items-start gap-2 p-3 rounded-lg ${testConn.data.xui.ok ? "bg-emerald-50" : testConn.data.xui.skipped ? "bg-zinc-100" : "bg-red-50"}`}>
                  {testConn.data.xui.ok ? (
                    <Check className="w-4 h-4 text-emerald-600 flex-shrink-0 mt-0.5" />
                  ) : (
                    <X className="w-4 h-4 text-red-600 flex-shrink-0 mt-0.5" />
                  )}
                  <div>
                    <p className="font-medium">
                      x-ui 面板{testConn.data.xui.panelIp ? `（${testConn.data.xui.panelIp}）` : ""}：
                      {testConn.data.xui.ok ? "登录成功" : testConn.data.xui.error}
                    </p>
                    <p className="text-muted-foreground text-xs mt-0.5">
                      耗时 {testConn.data.xui.ms}ms
                      {testConn.data.xui.inboundCount !== undefined && ` · 入站 ${testConn.data.xui.inboundCount} 个`}
                      {testConn.data.xui.ok && " · 已证明 Render 可直连该面板"}
                    </p>
                  </div>
                </div>
              </div>
            )}
          </CardContent>
        )}
      </Card>

      {/* ── 转发列表 ── */}
      <Card className="border-zinc-200 bg-zinc-100">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <CloudUpload className="w-4 h-4" />
            转发列表
            <span className="text-xs font-normal text-muted-foreground">
              {forwards.length > 0 ? `共 ${forwards.length} 条，已选 ${selectedIds.size} 条` : "从 flux-panel 拉取"}
            </span>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex gap-2 flex-wrap">
            <Button
              size="sm"
              variant="outline"
              disabled={forwardsQuery.isFetching}
              onClick={() => {
                setGroupingDone(null);
                setSelectedIds(new Set());
                forwardsQuery.refetch();
              }}
            >
              {forwardsQuery.isFetching ? (
                <>
                  <Loader2 className="w-4 h-4 mr-1.5 animate-spin" />
                  拉取中...
                </>
              ) : (
                <>
                  <RefreshCw className="w-4 h-4 mr-1.5" />
                  拉取转发列表
                </>
              )}
            </Button>
            {forwards.length > 0 && (
              <>
                <Button size="sm" variant="outline" onClick={toggleAll}>
                  {selectedIds.size === selectableIds.length && selectableIds.length > 0 ? "取消全选" : "全选"}
                </Button>
                <Button
                  size="sm"
                  disabled={selectedIds.size === 0 || startSync.isPending || activeJobRunning}
                  onClick={() => startSync.mutate({ forwardIds: Array.from(selectedIds) })}
                >
                  {startSync.isPending ? (
                    <>
                      <Loader2 className="w-4 h-4 mr-1.5 animate-spin" />
                      启动中...
                    </>
                  ) : activeJobRunning ? (
                    <>
                      <Loader2 className="w-4 h-4 mr-1.5 animate-spin" />
                      同步进行中...
                    </>
                  ) : (
                    `开始同步（${selectedIds.size}）`
                  )}
                </Button>
              </>
            )}
          </div>

          {forwardsQuery.isError && (
            <p className="text-sm text-red-600">
              拉取失败：{forwardsQuery.error.message}（请先检查同步设置中的 flux-panel 账号密码）
            </p>
          )}

          {forwards.length === 0 && !forwardsQuery.isFetching && !forwardsQuery.isError && (
            <p className="text-sm text-muted-foreground">点击「拉取转发列表」，从 flux-panel 读取转发数据。</p>
          )}

          {groupedForwards.map(([tunnelName, items]) => {
            const selectable = items.filter((f) => !f.mappingError);
            const allChecked = selectable.length > 0 && selectable.every((f) => selectedIds.has(f.id));
            const collapsed = collapsedTunnels.has(tunnelName);
            return (
              <div key={tunnelName} className="rounded-xl border border-zinc-200 overflow-hidden">
                <div className="flex items-center gap-3 px-4 py-3 bg-zinc-100 border-b border-zinc-200">
                  <Checkbox
                    checked={allChecked}
                    onCheckedChange={() => toggleTunnel(tunnelName)}
                  />
                  <button
                    className="font-semibold text-sm flex-1 text-left"
                    onClick={() =>
                      setCollapsedTunnels((prev) => {
                        const next = new Set(prev);
                        if (next.has(tunnelName)) next.delete(tunnelName);
                        else next.add(tunnelName);
                        return next;
                      })
                    }
                  >
                    {tunnelName}
                  </button>
                  <span className="text-xs text-muted-foreground">{items.length} 条转发</span>
                  <ChevronDown className={`w-4 h-4 transition-transform ${collapsed ? "" : "rotate-180"}`} />
                </div>
                {!collapsed && (
                  <div className="divide-y divide-zinc-100">
                    {items.map((f) => (
                      <label
                        key={f.id}
                        className={`flex items-start gap-3 px-4 py-3 cursor-pointer hover:bg-zinc-100 ${
                          f.mappingError ? "opacity-60" : ""
                        }`}
                      >
                        <Checkbox
                          checked={selectedIds.has(f.id)}
                          disabled={!!f.mappingError}
                          onCheckedChange={() => toggleOne(f.id)}
                          className="mt-0.5"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-medium text-sm">{f.name}</span>
                            <span className="text-xs font-mono text-muted-foreground">
                              {f.accelerateIp ? `${f.accelerateIp}:${f.acceleratePort}` : `:${f.acceleratePort}`}
                              {f.accelerateIps && f.accelerateIps.length > 1 && ` · 共 ${f.accelerateIps.length} 个 IP`}
                            </span>
                            {f.status !== 1 && (
                              <Badge variant="outline" className="text-xs">已暂停</Badge>
                            )}
                          </div>
                          <div className="text-xs text-muted-foreground mt-0.5 font-mono">
                            面板 {f.panelIp || "-"}:{f.inboundPort || "-"} · 入站端口 {f.inPort}
                          </div>
                          {f.mappingError && (
                            <div className="text-xs text-red-600 mt-1">{f.mappingError}</div>
                          )}
                        </div>
                      </label>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </CardContent>
      </Card>

      {/* ── 同步进度（后台任务） ── */}
      {activeJob && (
        <Card className="border-zinc-200 bg-zinc-100">
          <CardHeader>
            <CardTitle className="text-base">
              同步进度
              <span className="text-xs font-normal text-muted-foreground ml-2">
                {activeJob.doneCount} / {activeJob.total} 条
                {activeJob.status === "running" && activeJob.currentName
                  ? ` · 正在处理：${activeJob.currentName}`
                  : ""}
              </span>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="h-2 rounded-full bg-zinc-200 overflow-hidden">
              <div
                className="h-full bg-primary transition-all"
                style={{
                  width: `${activeJob.total > 0 ? Math.round((activeJob.doneCount / activeJob.total) * 100) : 0}%`,
                }}
              />
            </div>
            <p className="text-xs text-muted-foreground">
              成功 {activeJob.successCount} · 失败 {activeJob.failedCount} · 跳过 {activeJob.skippedCount}
              {activeJob.conflictCount > 0 ? ` · 冲突 ${activeJob.conflictCount}` : ""}
              {activeJob.status === "running" ? " · 切换页面或关闭浏览器不会中断任务，回来继续看进度" : ""}
            </p>
            {activeJob.status === "interrupted" && (
              <div className="flex items-center gap-2 flex-wrap">
                <p className="text-sm text-amber-600 flex-1">{activeJob.error || "任务已中断"}</p>
                <Button
                  size="sm"
                  disabled={resumeSync.isPending}
                  onClick={() => resumeSync.mutate({ jobId: activeJob.jobId })}
                >
                  {resumeSync.isPending ? "继续中..." : "继续同步"}
                </Button>
              </div>
            )}
            {activeJob.status === "running" && (
              <div className="space-y-2 max-h-64 overflow-y-auto">
                {activeJob.results.map((r) => (
                  <div key={r.forwardId} className="flex items-center gap-2 text-sm">
                    <span className="flex-1 min-w-0 truncate">{r.name || `转发 #${r.forwardId}`}</span>
                    {r.status === "pending" ? (
                      <span className="text-xs text-muted-foreground">等待中</span>
                    ) : (
                      statusBadge(r.status)
                    )}
                    {r.error && (
                      <span className="text-xs text-red-600 truncate max-w-[50%]">{r.error}</span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* ── 最近的同步任务 ── */}
      {recentJobs.length > 0 && (
        <Card className="border-zinc-200 bg-zinc-100">
          <CardHeader>
            <CardTitle className="text-base">最近的同步任务</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {recentJobs.map((j) => (
              <div key={j.jobId} className="flex items-center gap-2 text-sm flex-wrap">
                <span className="text-xs text-muted-foreground">
                  {new Date(j.createdAt).toLocaleString("zh-CN")}
                </span>
                <span className="flex-1 min-w-0">
                  {j.doneCount} / {j.total} 条 · 成功 {j.successCount} · 失败 {j.failedCount} · 跳过 {j.skippedCount}
                  {j.conflictCount > 0 ? ` · 冲突 ${j.conflictCount}` : ""}
                </span>
                {j.status === "running" && <Badge>进行中</Badge>}
                {j.status === "done" && <Badge>已完成</Badge>}
                {j.status === "failed" && <Badge variant="destructive">失败</Badge>}
                {j.status === "interrupted" && <Badge variant="secondary">已中断</Badge>}
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setActiveJobId(j.jobId);
                    if (j.status === "running") setPollJob(true);
                  }}
                >
                  查看
                </Button>
                {(j.status === "interrupted" || j.status === "failed") && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={resumeSync.isPending}
                    onClick={() => resumeSync.mutate({ jobId: j.jobId })}
                  >
                    继续同步
                  </Button>
                )}
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {/* ── 同步冲突处理 ── */}
      {conflictResults.length > 0 && activeJob && (
        <Card className="border-amber-300 bg-amber-50">
          <CardHeader>
            <CardTitle className="text-base">
              同步冲突（{conflictResults.length} 条）
            </CardTitle>
            <p className="text-sm text-muted-foreground">
              以下转发占用的位置（x-ui 服务器 IP + 加速端口）已被另一条转发占用，请选择覆盖或跳过；未处理前旧记录保持不变。
            </p>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex items-center gap-2 flex-wrap">
              <label className="flex items-center gap-2 text-sm cursor-pointer select-none">
                <Checkbox
                  checked={applyAllConflicts}
                  onCheckedChange={(v) => setApplyAllConflicts(v === true)}
                />
                本次同步全部记录
              </label>
              <Button
                size="sm"
                disabled={!applyAllConflicts || resolveConflicts.isPending}
                onClick={() => resolveAllConflicts("overwrite")}
              >
                覆盖全部
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={!applyAllConflicts || resolveConflicts.isPending}
                onClick={() => resolveAllConflicts("skip")}
              >
                跳过全部
              </Button>
            </div>
            {conflictResults.map((r) => (
              <div key={r.itemId} className="p-3 rounded-lg bg-white border border-amber-200 text-sm space-y-2">
                <div className="font-medium">{r.name || `转发 #${r.forwardId}`}</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                  <div className="p-2 rounded-md bg-zinc-100">
                    <div className="text-muted-foreground">旧记录</div>
                    <div className="font-medium mt-0.5">{r.conflictRecord?.remark || "（未知）"}</div>
                    <div className="font-mono mt-0.5">
                      {r.conflictRecord ? `${r.conflictRecord.panelId}:${r.conflictRecord.acceleratePort}` : "-"}
                      {r.conflictRecord?.accelerateIp ? ` · 加速 IP ${r.conflictRecord.accelerateIp}` : ""}
                    </div>
                  </div>
                  <div className="p-2 rounded-md bg-amber-100/60">
                    <div className="text-muted-foreground">新转发</div>
                    <div className="font-medium mt-0.5">{r.name || `转发 #${r.forwardId}`}</div>
                    <div className="font-mono mt-0.5">
                      {r.panelIp}:{r.acceleratePort}
                      {r.accelerateIp ? ` · 加速 IP ${r.accelerateIp}` : ""}
                      {r.accelerateIps && r.accelerateIps.length > 1 ? `（共 ${r.accelerateIps.length} 个 IP）` : ""}
                    </div>
                  </div>
                </div>
                {r.error && <div className="text-xs text-amber-700">{r.error}</div>}
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    disabled={resolveConflicts.isPending}
                    onClick={() => resolveOneConflict(r.itemId, "overwrite")}
                  >
                    覆盖
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={resolveConflicts.isPending}
                    onClick={() => resolveOneConflict(r.itemId, "skip")}
                  >
                    跳过
                  </Button>
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {/* ── 同步结果 ── */}
      {syncResult && (
        <Card className="border-zinc-200 bg-zinc-100">
          <CardHeader>
            <CardTitle className="text-base">
              同步结果
              <span className="text-xs font-normal text-muted-foreground ml-2">
                共 {syncResult.summary.total} 条 · 成功 {syncResult.summary.success} · 失败 {syncResult.summary.failed} · 跳过 {syncResult.summary.skipped}
                {syncResult.summary.conflict > 0 ? ` · 冲突 ${syncResult.summary.conflict}` : ""}
              </span>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-2">
              {syncResult.results.map((r) => (
                <div key={r.forwardId} className="flex items-start gap-3 p-3 rounded-lg bg-zinc-100 text-sm">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-medium">{r.name || `转发 #${r.forwardId}`}</span>
                      <span className="text-xs font-mono text-muted-foreground">
                        {r.accelerateIp ? `${r.accelerateIp}:${r.acceleratePort}` : "-"}
                        {r.accelerateIps && r.accelerateIps.length > 1 && ` · 共 ${r.accelerateIps.length} 个 IP`}
                      </span>
                      {statusBadge(r.status)}
                    </div>
                    {r.error && <div className="text-xs text-red-600 mt-1">{r.error}</div>}
                    {r.warning && <div className="text-xs text-amber-600 mt-1">{r.warning}</div>}
                    {r.status === "success" && (
                      <div className="text-xs text-muted-foreground mt-1">
                        入站 ID {r.inboundId} · {r.protocol?.toUpperCase() || "-"}
                        {r.vmessLinks && r.vmessLinks.length > 0
                          ? ` · 已生成 ${r.vmessLinks.length} 个二维码`
                          : r.vmessLink ? " · 链接已生成" : " · 未生成链接"}
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* ── 分组步骤 ── */}
      {syncResult && syncedRecordIds.length > 0 && !groupingDone && (
        <Card className="border-zinc-200 bg-zinc-100">
          <CardHeader>
            <CardTitle className="text-base">分组（{syncedRecordIds.length} 条已同步记录）</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex rounded-lg border border-zinc-200 overflow-hidden w-fit">
              <button
                onClick={() => setGroupingMode("auto")}
                className={`px-4 py-2 text-sm transition-colors ${
                  groupingMode === "auto" ? "bg-primary text-primary-foreground font-medium" : "hover:bg-zinc-100 text-muted-foreground"
                }`}
              >
                自动匹配
              </button>
              <button
                onClick={() => setGroupingMode("manual")}
                className={`px-4 py-2 text-sm transition-colors ${
                  groupingMode === "manual" ? "bg-primary text-primary-foreground font-medium" : "hover:bg-zinc-100 text-muted-foreground"
                }`}
              >
                手动选择分组
              </button>
            </div>

            {groupingMode === "auto" ? (
              <p className="text-sm text-muted-foreground">
                按加速 IP:端口自动匹配已有分组；未匹配到的记录进入「未分配」，稍后可在「所有记录」页手动分配。
              </p>
            ) : (
              <div className="space-y-3">
                <div className="space-y-1.5 max-w-sm">
                  <Label>选择分组</Label>
                  <Select value={manualGroupId} onValueChange={setManualGroupId}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="new">新建分组...</SelectItem>
                      {groups.map((g) => (
                        <SelectItem key={g.id} value={String(g.id)}>
                          {g.customerName}（{g.recordCount} 条）
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                {manualGroupId === "new" && (
                  <div className="space-y-1.5 max-w-sm">
                    <Label>新客户名称</Label>
                    <Input
                      value={newCustomerName}
                      onChange={(e) => setNewCustomerName(e.target.value)}
                      placeholder="例如：客户A-首尔节点"
                    />
                  </div>
                )}
              </div>
            )}

            <Button
              disabled={
                applyGrouping.isPending ||
                (groupingMode === "manual" && manualGroupId === "new" && !newCustomerName.trim())
              }
              onClick={() =>
                applyGrouping.mutate({
                  recordIds: syncedRecordIds,
                  mode: groupingMode,
                  ...(groupingMode === "manual"
                    ? manualGroupId === "new"
                      ? { customerName: newCustomerName.trim() }
                      : { groupId: Number(manualGroupId) }
                    : {}),
                })
              }
            >
              {applyGrouping.isPending ? "处理中..." : "确认分组"}
            </Button>
          </CardContent>
        </Card>
      )}

      {/* ── 分组完成：客户链接 ── */}
      {groupingDone && (
        <Card className="border-zinc-200 bg-zinc-100">
          <CardHeader>
            <CardTitle className="text-base">分组完成</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {groupingDone.groups.map((g) => {
              const link = `${window.location.origin}/s/${g.groupToken}`;
              return (
                <div key={g.groupId} className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 space-y-2">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-sm">{g.customerName}</span>
                    <span className="text-xs text-muted-foreground">{g.count} 条记录</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="flex-1 text-xs font-mono break-all text-muted-foreground">{link}</span>
                    <Button variant="outline" size="sm" onClick={() => copyText(link)}>
                      <Copy className="w-3.5 h-3.5 mr-1.5" />
                      复制链接
                    </Button>
                  </div>
                </div>
              );
            })}
            {groupingDone.unmatchedRecordIds.length > 0 && (
              <p className="text-sm text-amber-600">
                {groupingDone.unmatchedRecordIds.length} 条记录未匹配到已有分组，已进入「未分配」，请在「所有记录」页手动分配。
              </p>
            )}
            {groupingDone.groups.length === 0 && groupingDone.unmatchedRecordIds.length > 0 && (
              <p className="text-sm text-muted-foreground">没有记录被分入已有分组。</p>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
