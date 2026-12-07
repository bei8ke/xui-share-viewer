import { useState, useRef, useEffect } from "react";
import { createPortal } from "react-dom";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Copy, Download, FolderPlus, FolderSymlink, RefreshCw, QrCode, Zap, Trash2, ChevronDown, LayoutList, Layers, PlusCircle } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "sonner";
import { QRCodeSVG } from "qrcode.react";
import CreateGroupDialog from "./CreateGroupDialog";
import AddToGroupDialog from "./AddToGroupDialog";
import AddManualRecordDialog from "./AddManualRecordDialog";
import { trpc } from "@/lib/trpc";
import { copyTextToClipboard } from "@/lib/clipboard";

type FilterType = "all" | "assigned" | "unassigned";
type ViewMode = "flat" | "grouped";

// Clash 客户端列表
const CLASH_CLIENTS = [
  { label: "Clash for Windows",      scheme: "clash" },
  { label: "Clash Verge / Nyanpasu", scheme: "clash-verge" },
  { label: "ClashX (Mac)",           scheme: "clashx" },
  { label: "ClashX Pro (Mac)",       scheme: "clashx-pro" },
];

// Clash 导入下拉按钮
// 菜单用 portal + fixed 定位挂到 #portal-root，避免被表格的 overflow-x-auto 容器截断
function ClashImportDropdown({ clashLink, onStopPropagation }: { clashLink: string; onStopPropagation?: (e: React.MouseEvent) => void }) {
  const [open, setOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (
        menuRef.current && !menuRef.current.contains(e.target as Node) &&
        btnRef.current && !btnRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    };
    // 滚动/缩放时关闭菜单（fixed 定位会随滚动错位）
    const closeOnScroll = () => setOpen(false);
    document.addEventListener("mousedown", handler);
    window.addEventListener("scroll", closeOnScroll, true);
    window.addEventListener("resize", closeOnScroll);
    return () => {
      document.removeEventListener("mousedown", handler);
      window.removeEventListener("scroll", closeOnScroll, true);
      window.removeEventListener("resize", closeOnScroll);
    };
  }, [open]);

  const toggle = () => {
    if (!open && btnRef.current) {
      const rect = btnRef.current.getBoundingClientRect();
      setMenuPos({
        top: rect.bottom + 6,
        left: Math.max(8, Math.min(rect.left, window.innerWidth - 190)),
      });
    }
    setOpen((v) => !v);
  };

  const handleImport = (scheme: string) => {
    const url = `${scheme}://install-config?url=${encodeURIComponent(clashLink)}`;
    window.location.href = url;
    setOpen(false);
  };

  return (
    <div className="relative inline-block" onClick={(e) => { e.stopPropagation(); onStopPropagation?.(e); }}>
      <button
        ref={btnRef}
        onClick={toggle}
        className="flex items-center gap-1 text-xs text-emerald-400 hover:text-emerald-300 transition-colors"
        title="一键导入 Clash"
      >
        <Zap className="w-3 h-3" />
        导入
        <ChevronDown className="w-3 h-3" />
      </button>
      {open && menuPos && typeof document !== "undefined" && createPortal(
        <div
          ref={menuRef}
          style={{ position: "fixed", top: menuPos.top, left: menuPos.left, zIndex: 9999 }}
          className="min-w-[180px] rounded-lg border border-border bg-popover shadow-lg py-1"
        >
          {CLASH_CLIENTS.map((c) => (
            <button
              key={c.scheme}
              onClick={() => handleImport(c.scheme)}
              className="w-full text-left px-3 py-1.5 text-xs hover:bg-accent transition-colors"
            >
              {c.label}
            </button>
          ))}
        </div>,
        document.getElementById("portal-root") ?? document.body
      )}
    </div>
  );
}

// 分组标签
function GroupBadges({ groups }: { groups: { id: number; customerName: string; status: string }[] }) {
  if (!groups || groups.length === 0) {
    return <span className="text-muted-foreground text-xs">未分配</span>;
  }
  return (
    <div className="flex flex-wrap gap-1">
      {groups.map((g) => (
        <Badge
          key={g.id}
          variant="outline"
          className={`text-xs px-1.5 py-0 ${
            g.status === "active"
              ? "border-emerald-500/50 text-emerald-400 bg-emerald-500/10"
              : "border-orange-500/50 text-orange-400 bg-orange-500/10"
          }`}
        >
          {g.customerName}
        </Badge>
      ))}
    </div>
  );
}

// VMess 二维码弹窗：下拉选择要看哪一个码（主码 / 备用1 / 备用2…），只显示选中的一个。
// 只有单条链接的老记录不显示下拉，直接显示那个码。
function QrPreviewDialog({ links, onClose }: { links: Array<{ ip: string; link: string }>; onClose: () => void }) {
  const [selected, setSelected] = useState(0);
  // 换一条记录时回到主码
  useEffect(() => setSelected(0), [links]);
  const current = links[Math.min(selected, links.length - 1)];
  const labelOf = (index: number, ip: string) => (index === 0 ? `主码 ${ip}` : `备用${index} ${ip}`);
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-xs">
        <DialogHeader>
          <DialogTitle className="text-sm">VMess 二维码</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col items-center gap-3 p-4">
          {links.length > 1 && (
            <Select value={String(selected)} onValueChange={(v) => setSelected(Number(v))}>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {links.map((item, index) => (
                  <SelectItem key={item.ip} value={String(index)}>
                    {labelOf(index, item.ip)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {current && (
            <>
              <span className="text-xs font-mono text-muted-foreground">{current.ip}</span>
              <div className="p-3 bg-white rounded-xl">
                <QRCodeSVG value={current.link} size={192} />
              </div>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

type RecordWithGroups = {
  id: number;
  panelId: string;
  remark: string | null;
  accelerateIp: string;
  acceleratePort: number;
  protocol: string | null;
  status: string;
  vmessLink: string | null;
  /** 全部加速 IP 的链接 JSON（[{ip, link}]）；为空时回退到单条 vmessLink */
  vmessLinks?: string | null;
  clashLink: string | null;
  note: string | null;
  createdAt: Date;
  groups: { id: number; customerName: string; groupToken: string; status: string }[];
};

/** 安全解析 vmessLinks JSON；解析失败或为空时回退到主链接（单条） */
function getRecordLinks(record: RecordWithGroups): Array<{ ip: string; link: string }> {
  if (record.vmessLinks) {
    try {
      const parsed = JSON.parse(record.vmessLinks) as Array<{ ip?: unknown; link?: unknown }>;
      if (Array.isArray(parsed)) {
        const links = parsed
          .filter((e) => e && typeof e.link === "string" && e.link)
          .map((e) => ({
            ip: typeof e.ip === "string" && e.ip ? e.ip : record.accelerateIp,
            link: e.link as string,
          }));
        if (links.length > 0) return links;
      }
    } catch {
      // 解析失败则回退到主链接
    }
  }
  return record.vmessLink ? [{ ip: record.accelerateIp, link: record.vmessLink }] : [];
}

/** 该记录的二维码个数 */
function countVmessLinks(record: RecordWithGroups): number {
  return getRecordLinks(record).length;
}

// 单行记录渲染（供平铺和分组两种模式复用）
function RecordRow({
  record,
  selected,
  onToggle,
  onDelete,
  onShowQr,
  copyText,
  showGroupCol,
}: {
  record: RecordWithGroups;
  selected: boolean;
  onToggle: () => void;
  onDelete: () => void;
  onShowQr: () => void;
  copyText: (t: string) => void;
  showGroupCol: boolean;
}) {
  const statusBadge = (status: string) => {
    const map: Record<string, { label: string; variant: "default" | "secondary" | "destructive" | "outline" }> = {
      success: { label: "成功", variant: "default" },
      failed: { label: "失败", variant: "destructive" },
      skipped: { label: "跳过", variant: "secondary" },
    };
    const s = map[status] || { label: status, variant: "outline" as const };
    return <Badge variant={s.variant}>{s.label}</Badge>;
  };

  return (
    <TableRow
      className={`border-white/10 cursor-pointer transition-colors ${selected ? "bg-primary/10" : ""}`}
      onClick={onToggle}
    >
      <TableCell onClick={(e) => e.stopPropagation()}>
        <Checkbox checked={selected} onCheckedChange={onToggle} />
      </TableCell>
      <TableCell className="font-mono text-xs max-w-[140px] truncate">{record.panelId}</TableCell>
      <TableCell className="text-sm max-w-[100px] truncate">{record.remark || "-"}</TableCell>
      <TableCell className="font-mono text-xs whitespace-nowrap">
        <div>{record.accelerateIp}:{record.acceleratePort}</div>
        {countVmessLinks(record) > 1 && (
          <div className="text-[10px] text-muted-foreground">共 {countVmessLinks(record)} 个 IP</div>
        )}
      </TableCell>
      <TableCell>
        <Badge variant="outline" className="text-xs">
          {(record.protocol || "vmess").toUpperCase()}
        </Badge>
      </TableCell>
      <TableCell>{statusBadge(record.status)}</TableCell>
      {showGroupCol && (
        <TableCell>
          <GroupBadges groups={record.groups} />
        </TableCell>
      )}
      <TableCell>
        {record.vmessLink ? (
          <button
            onClick={(e) => { e.stopPropagation(); copyText(record.vmessLink!); }}
            className="flex items-center gap-1 text-xs text-blue-400 hover:text-blue-300 transition-colors"
          >
            <Copy className="w-3 h-3" />
            复制
          </button>
        ) : (
          <span className="text-muted-foreground text-xs">-</span>
        )}
      </TableCell>
      <TableCell>
        {record.clashLink ? (
          <div className="flex items-center gap-1.5">
            <button
              onClick={(e) => { e.stopPropagation(); copyText(record.clashLink!); }}
              className="flex items-center gap-1 text-xs text-blue-400 hover:text-blue-300 transition-colors"
            >
              <Copy className="w-3 h-3" />
              复制
            </button>
            <ClashImportDropdown
              clashLink={record.clashLink!}
              onStopPropagation={(e) => e.stopPropagation()}
            />
          </div>
        ) : (
          <span className="text-muted-foreground text-xs">-</span>
        )}
      </TableCell>
      <TableCell>
        {record.vmessLink ? (
          <button
            onClick={(e) => { e.stopPropagation(); onShowQr(); }}
            className="flex items-center gap-1 text-xs text-emerald-400 hover:text-emerald-300 transition-colors"
          >
            <QrCode className="w-3 h-3" />
            查看
          </button>
        ) : (
          <span className="text-muted-foreground text-xs">-</span>
        )}
      </TableCell>
      <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
        {new Date(record.createdAt).toLocaleString("zh-CN")}
      </TableCell>
      <TableCell onClick={(e) => e.stopPropagation()}>
        <button
          onClick={onDelete}
          className="text-red-400 hover:text-red-300 transition-colors p-1 rounded"
          title="删除"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      </TableCell>
    </TableRow>
  );
}

export default function Records() {
  const [filter, setFilter] = useState<FilterType>("all");
  const [viewMode, setViewMode] = useState<ViewMode>("flat");
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [showCreateGroup, setShowCreateGroup] = useState(false);
  const [showAddToGroup, setShowAddToGroup] = useState(false);
  const [showAddManual, setShowAddManual] = useState(false);
  const [qrLinks, setQrLinks] = useState<Array<{ ip: string; link: string }> | null>(null);
  const [deleteConfirmId, setDeleteConfirmId] = useState<number | null>(null);
  const [showBatchDeleteConfirm, setShowBatchDeleteConfirm] = useState(false);

  const utils = trpc.useUtils();
  const { data: records = [], isLoading, refetch } = trpc.admin.getRecords.useQuery({ filter });

  const deleteRecord = trpc.admin.deleteRecord.useMutation({
    onSuccess: () => {
      toast.success("记录已删除");
      refetch();
      setDeleteConfirmId(null);
    },
    onError: () => toast.error("删除失败"),
  });

  const deleteRecordsBatch = trpc.admin.deleteRecordsBatch.useMutation({
    onSuccess: (data) => {
      toast.success(`已删除 ${data.deleted} 条记录`);
      setSelectedIds(new Set());
      setShowBatchDeleteConfirm(false);
      refetch();
    },
    onError: () => toast.error("批量删除失败"),
  });

  const toggleSelect = (id: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (selectedIds.size === records.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(records.map((r) => r.id)));
    }
  };

  const copyText = async (text: string) => {
    if (await copyTextToClipboard(text)) toast.success("已复制");
    else toast.error("复制失败");
  };

  // 导出 CSV（与本地端工具相同的字段：序号,面板IP,名称,加速IP:端口,协议,协议链接,状态,错误信息）
  const exportCsv = () => {
    if (records.length === 0) {
      toast.error("没有记录可导出");
      return;
    }
    const statusText = (s: string) => (s === "success" ? "成功" : s === "failed" ? "失败" : "跳过");
    const esc = (v: string | number) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const lines = (records as RecordWithGroups[]).map((r, i) =>
      [
        i + 1,
        r.panelId,
        r.remark || "",
        `${r.accelerateIp}:${r.acceleratePort}`,
        r.protocol || "",
        r.vmessLink || "",
        statusText(r.status),
        r.note || "",
      ]
        .map(esc)
        .join(",")
    );
    const csv =
      `数据导出时间,${new Date().toLocaleString("zh-CN")}\n\n` +
      "序号,面板IP,名称,加速IP:端口,协议,协议链接,状态,错误信息\n" +
      lines.join("\n");
    const blob = new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `xui-records-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
    toast.success("CSV 已导出");
  };

  // 按分组聚合记录
  const groupedView = () => {
    const ungrouped: RecordWithGroups[] = [];
    const groupMap: Record<string, { groupId: number; groupName: string; status: string; records: RecordWithGroups[] }> = {};

    (records as RecordWithGroups[]).forEach((r) => {
      if (!r.groups || r.groups.length === 0) {
        ungrouped.push(r);
      } else {
        r.groups.forEach((g) => {
          const key = String(g.id);
          if (!groupMap[key]) {
            groupMap[key] = { groupId: g.id, groupName: g.customerName, status: g.status, records: [] };
          }
          groupMap[key].records.push(r);
        });
      }
    });

    return { groups: Object.values(groupMap).sort((a, b) => a.groupName.localeCompare(b.groupName)), ungrouped };
  };

  const tableColSpan = 12; // 含分组列时的总列数

  const tableHeader = (showGroupCol: boolean) => (
    <TableHeader>
      <TableRow className="border-white/10 hover:bg-transparent">
        <TableHead className="w-10">
          <Checkbox
            checked={records.length > 0 && selectedIds.size === records.length}
            onCheckedChange={toggleSelectAll}
          />
        </TableHead>
        <TableHead>面板 ID</TableHead>
        <TableHead>备注</TableHead>
        <TableHead>加速IP:端口</TableHead>
        <TableHead>协议</TableHead>
        <TableHead>状态</TableHead>
        {showGroupCol && <TableHead>所属分组</TableHead>}
        <TableHead>VMess 链接</TableHead>
        <TableHead>Clash 订阅</TableHead>
        <TableHead>二维码</TableHead>
        <TableHead>创建时间</TableHead>
        <TableHead className="w-16">操作</TableHead>
      </TableRow>
    </TableHeader>
  );

  return (
    <div className="p-6 space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h2 className="text-2xl font-bold">所有记录</h2>
          <p className="text-muted-foreground mt-1 text-sm">
            共 {records.length} 条记录
            {selectedIds.size > 0 && (
              <span className="ml-2 text-primary font-medium">已选 {selectedIds.size} 条</span>
            )}
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <Select value={filter} onValueChange={(v) => { setFilter(v as FilterType); setSelectedIds(new Set()); }}>
            <SelectTrigger className="w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部记录</SelectItem>
              <SelectItem value="unassigned">未分配</SelectItem>
              <SelectItem value="assigned">已分配</SelectItem>
            </SelectContent>
          </Select>

          {/* 视图切换 */}
          <div className="flex rounded-lg border border-white/10 overflow-hidden">
            <button
              onClick={() => setViewMode("flat")}
              className={`flex items-center gap-1.5 px-3 py-1.5 text-xs transition-colors ${
                viewMode === "flat" ? "bg-primary text-primary-foreground" : "hover:bg-white/5 text-muted-foreground"
              }`}
              title="平铺展示"
            >
              <LayoutList className="w-3.5 h-3.5" />
              平铺
            </button>
            <button
              onClick={() => setViewMode("grouped")}
              className={`flex items-center gap-1.5 px-3 py-1.5 text-xs transition-colors ${
                viewMode === "grouped" ? "bg-primary text-primary-foreground" : "hover:bg-white/5 text-muted-foreground"
              }`}
              title="按分组展示"
            >
              <Layers className="w-3.5 h-3.5" />
              按分组
            </button>
          </div>

          <Button variant="outline" size="sm" onClick={() => refetch()}>
            <RefreshCw className="w-4 h-4 mr-1.5" />
            刷新
          </Button>

          <Button variant="outline" size="sm" onClick={exportCsv}>
            <Download className="w-4 h-4 mr-1.5" />
            导出 CSV
          </Button>

          <Button size="sm" variant="outline" onClick={() => setShowAddManual(true)}>
            <PlusCircle className="w-4 h-4 mr-1.5" />
            手动录入节点
          </Button>

          {selectedIds.size > 0 && (
            <>
              <Button size="sm" onClick={() => setShowCreateGroup(true)}>
                <FolderPlus className="w-4 h-4 mr-1.5" />
                创建分组（{selectedIds.size}）
              </Button>
              <Button size="sm" variant="outline" onClick={() => setShowAddToGroup(true)}>
                <FolderSymlink className="w-4 h-4 mr-1.5" />
                添加到分组（{selectedIds.size}）
              </Button>
              <Button
                size="sm"
                variant="destructive"
                onClick={() => setShowBatchDeleteConfirm(true)}
              >
                <Trash2 className="w-4 h-4 mr-1.5" />
                批量删除（{selectedIds.size}）
              </Button>
            </>
          )}
        </div>
      </div>

      {/* 平铺模式 */}
      {viewMode === "flat" && (
        <div className="rounded-xl border border-white/10 overflow-hidden">
          <div className="overflow-x-auto">
            <Table>
              {tableHeader(true)}
              <TableBody>
                {isLoading ? (
                  <TableRow>
                    <TableCell colSpan={tableColSpan} className="text-center py-12 text-muted-foreground">
                      加载中...
                    </TableCell>
                  </TableRow>
                ) : records.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={tableColSpan} className="text-center py-12 text-muted-foreground">
                      暂无记录
                    </TableCell>
                  </TableRow>
                ) : (
                  (records as RecordWithGroups[]).map((record) => (
                    <RecordRow
                      key={record.id}
                      record={record}
                      selected={selectedIds.has(record.id)}
                      onToggle={() => toggleSelect(record.id)}
                      onDelete={() => setDeleteConfirmId(record.id)}
                      onShowQr={() => setQrLinks(getRecordLinks(record))}
                      copyText={copyText}
                      showGroupCol={true}
                    />
                  ))
                )}
              </TableBody>
            </Table>
          </div>
        </div>
      )}

      {/* 按分组模式 */}
      {viewMode === "grouped" && (
        <div className="space-y-6">
          {isLoading ? (
            <div className="text-center py-12 text-muted-foreground">加载中...</div>
          ) : records.length === 0 ? (
            <div className="text-center py-12 text-muted-foreground">暂无记录</div>
          ) : (() => {
            const { groups: grps, ungrouped } = groupedView();
            return (
              <>
                {grps.map((g) => (
                  <div key={g.groupId} className="rounded-xl border border-white/10 overflow-hidden">
                    <div className={`flex items-center gap-3 px-4 py-3 border-b border-white/10 ${
                      g.status === "active" ? "bg-emerald-500/10" : "bg-orange-500/10"
                    }`}>
                      <Layers className="w-4 h-4 text-muted-foreground" />
                      <span className="font-semibold text-sm">{g.groupName}</span>
                      <Badge
                        variant="outline"
                        className={`text-xs ${
                          g.status === "active"
                            ? "border-emerald-500/50 text-emerald-400"
                            : "border-orange-500/50 text-orange-400"
                        }`}
                      >
                        {g.status === "active" ? "启用" : "禁用"}
                      </Badge>
                      <span className="text-xs text-muted-foreground ml-auto">{g.records.length} 条记录</span>
                    </div>
                    <div className="overflow-x-auto">
                      <Table>
                        {tableHeader(false)}
                        <TableBody>
                          {g.records.map((record) => (
                            <RecordRow
                              key={record.id}
                              record={record}
                              selected={selectedIds.has(record.id)}
                              onToggle={() => toggleSelect(record.id)}
                              onDelete={() => setDeleteConfirmId(record.id)}
                              onShowQr={() => setQrLinks(getRecordLinks(record))}
                              copyText={copyText}
                              showGroupCol={false}
                            />
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  </div>
                ))}
                {ungrouped.length > 0 && (
                  <div className="rounded-xl border border-white/10 overflow-hidden">
                    <div className="flex items-center gap-3 px-4 py-3 border-b border-white/10 bg-white/5">
                      <Layers className="w-4 h-4 text-muted-foreground" />
                      <span className="font-semibold text-sm text-muted-foreground">未分配</span>
                      <span className="text-xs text-muted-foreground ml-auto">{ungrouped.length} 条记录</span>
                    </div>
                    <div className="overflow-x-auto">
                      <Table>
                        {tableHeader(false)}
                        <TableBody>
                          {ungrouped.map((record) => (
                            <RecordRow
                              key={record.id}
                              record={record}
                              selected={selectedIds.has(record.id)}
                              onToggle={() => toggleSelect(record.id)}
                              onDelete={() => setDeleteConfirmId(record.id)}
                              onShowQr={() => setQrLinks(getRecordLinks(record))}
                              copyText={copyText}
                              showGroupCol={false}
                            />
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  </div>
                )}
              </>
            );
          })()}
        </div>
      )}

      <CreateGroupDialog
        open={showCreateGroup}
        onClose={() => setShowCreateGroup(false)}
        selectedIds={Array.from(selectedIds)}
        onSuccess={() => {
          setSelectedIds(new Set());
          setShowCreateGroup(false);
          refetch();
        }}
      />

      <AddToGroupDialog
        open={showAddToGroup}
        onClose={() => setShowAddToGroup(false)}
        selectedIds={Array.from(selectedIds)}
        onSuccess={() => {
          setSelectedIds(new Set());
          setShowAddToGroup(false);
          refetch();
        }}
      />

      <AddManualRecordDialog
        open={showAddManual}
        onClose={() => setShowAddManual(false)}
        onSuccess={() => refetch()}
      />

      {qrLinks && (
        <QrPreviewDialog links={qrLinks} onClose={() => setQrLinks(null)} />
      )}

      {/* 单条删除确认 */}
      <AlertDialog open={deleteConfirmId !== null} onOpenChange={() => setDeleteConfirmId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认删除</AlertDialogTitle>
            <AlertDialogDescription>
              此操作将永久删除该记录，且无法恢复。确定要删除吗？
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => deleteConfirmId !== null && deleteRecord.mutate({ recordId: deleteConfirmId })}
            >
              确认删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 批量删除确认 */}
      <AlertDialog open={showBatchDeleteConfirm} onOpenChange={setShowBatchDeleteConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>批量删除确认</AlertDialogTitle>
            <AlertDialogDescription>
              即将删除 <strong>{selectedIds.size}</strong> 条记录，此操作不可恢复。确定继续吗？
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => deleteRecordsBatch.mutate({ recordIds: Array.from(selectedIds) })}
            >
              确认删除 {selectedIds.size} 条
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
