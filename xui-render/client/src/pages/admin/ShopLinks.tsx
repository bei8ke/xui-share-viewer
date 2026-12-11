import { trpc } from "@/lib/trpc";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ExternalLink, Pencil, Plus, RefreshCw, Store, Trash2 } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { toast } from "sonner";
import { SHOP_LINK_ICON_OPTIONS, getShopLinkIcon, type ShopLinkIconKey } from "@/lib/shopLinks";

type ShopLinkForm = {
  name: string;
  url: string;
  icon: ShopLinkIconKey;
  sortOrder: string;
  enabled: boolean;
};

const emptyForm: ShopLinkForm = {
  name: "",
  url: "",
  icon: "store",
  sortOrder: "0",
  enabled: true,
};

export default function ShopLinks() {
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [form, setForm] = useState<ShopLinkForm>(emptyForm);
  const [deleteTarget, setDeleteTarget] = useState<number | null>(null);

  const utils = trpc.useUtils();
  const { data: links = [], isLoading, refetch } = trpc.admin.listShopLinks.useQuery();

  // 前端菜单总开关：是否在客户页显示菜单入口（默认显示）
  const menuVisibleQuery = trpc.admin.getFrontendMenuVisible.useQuery();
  const menuVisible = menuVisibleQuery.data?.visible ?? true;
  const setMenuVisible = trpc.admin.setFrontendMenuVisible.useMutation({
    onSuccess: () => {
      utils.admin.getFrontendMenuVisible.invalidate();
      toast.success("已更新");
    },
    onError: (err) => toast.error(`更新失败：${err.message}`),
  });

  const invalidate = () => utils.admin.listShopLinks.invalidate();

  const createLink = trpc.admin.createShopLink.useMutation({
    onSuccess: () => {
      invalidate();
      setShowForm(false);
      setForm(emptyForm);
      toast.success("菜单已添加");
    },
    onError: (err) => toast.error(`添加失败：${err.message}`),
  });

  const updateLink = trpc.admin.updateShopLink.useMutation({
    onSuccess: () => {
      invalidate();
      setShowForm(false);
      setEditingId(null);
      setForm(emptyForm);
      toast.success("菜单已更新");
    },
    onError: (err) => toast.error(`更新失败：${err.message}`),
  });

  const deleteLink = trpc.admin.deleteShopLink.useMutation({
    onSuccess: () => {
      invalidate();
      setDeleteTarget(null);
      toast.success("菜单已删除");
    },
    onError: (err) => toast.error(`删除失败：${err.message}`),
  });

  const openCreate = () => {
    setEditingId(null);
    setForm(emptyForm);
    setShowForm(true);
  };

  const openEdit = (link: (typeof links)[number]) => {
    setEditingId(link.id);
    setForm({
      name: link.name,
      url: link.url,
      icon: (link.icon as ShopLinkIconKey) || "store",
      sortOrder: String(link.sortOrder ?? 0),
      enabled: link.enabled,
    });
    setShowForm(true);
  };

  const handleSubmit = () => {
    if (!form.name.trim()) {
      toast.error("请输入按钮名称");
      return;
    }
    if (!form.url.trim()) {
      toast.error("请输入跳转链接");
      return;
    }
    if (!/^https?:\/\//.test(form.url.trim())) {
      toast.error("链接必须以 http:// 或 https:// 开头");
      return;
    }
    const sortOrder = Math.max(0, Math.min(9999, Number(form.sortOrder) || 0));
    const payload = {
      name: form.name.trim(),
      url: form.url.trim(),
      icon: form.icon,
      sortOrder,
      enabled: form.enabled,
    };
    if (editingId !== null) {
      updateLink.mutate({ linkId: editingId, ...payload });
    } else {
      createLink.mutate(payload);
    }
  };

  const toggleEnabled = (link: (typeof links)[number]) => {
    updateLink.mutate({ linkId: link.id, enabled: !link.enabled });
  };

  return (
    <div className="p-6 space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h2 className="text-2xl font-bold">前端菜单</h2>
          <p className="text-muted-foreground mt-1 text-sm">
            客户页显示的跳转按钮，点开跳到站外店铺（闲鱼店、微信、发卡平台等）
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => refetch()}>
            <RefreshCw className="w-4 h-4 mr-1.5" />
            刷新
          </Button>
          <Button size="sm" onClick={openCreate}>
            <Plus className="w-4 h-4 mr-1.5" />
            添加菜单
          </Button>
        </div>
      </div>

      {/* 是否在客户页显示（总开关） */}
      <div className="flex items-center justify-between gap-4 p-4 rounded-xl bg-white border border-zinc-200">
        <div>
          <p className="font-medium text-sm">是否在客户页显示</p>
          <p className="text-xs text-muted-foreground mt-0.5">
            关闭后客户页不显示菜单入口，菜单配置保留，随时可以再打开。
          </p>
        </div>
        <Switch
          checked={menuVisible}
          onCheckedChange={(v) => setMenuVisible.mutate({ visible: v })}
          disabled={menuVisibleQuery.isLoading || setMenuVisible.isPending}
        />
      </div>

      {/* 使用说明 */}
      <div className="p-4 rounded-xl bg-blue-50 border border-blue-200 text-sm">
        <p className="font-medium text-blue-700 mb-1">说明</p>
        <p className="text-blue-700/70 text-xs leading-relaxed">
          这里只配跳转按钮，不经手钱、不存订单。客户在自己的专属链接页看到按钮，点一下在新标签页打开你填的链接。
          停用的菜单不会显示；总开关关闭、或没有启用任何菜单时，客户页不显示该区域。
        </p>
      </div>

      <div className="rounded-xl border border-zinc-200 overflow-hidden">
        <Table>
          <TableHeader>
            <TableRow className="border-zinc-200 hover:bg-transparent">
              <TableHead>按钮</TableHead>
              <TableHead>跳转链接</TableHead>
              <TableHead>排序</TableHead>
              <TableHead>状态</TableHead>
              <TableHead>创建时间</TableHead>
              <TableHead className="text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? (
              <TableRow>
                <TableCell colSpan={6} className="text-center py-12 text-muted-foreground">
                  加载中...
                </TableCell>
              </TableRow>
            ) : links.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="text-center py-12 text-muted-foreground">
                  暂无菜单，点击「添加菜单」开始
                </TableCell>
              </TableRow>
            ) : (
              links.map((link) => {
                const Icon = getShopLinkIcon(link.icon);
                return (
                  <TableRow key={link.id} className="border-zinc-200">
                    <TableCell>
                      <span className="inline-flex items-center gap-2 font-medium">
                        <Icon className="w-4 h-4 text-muted-foreground" />
                        {link.name}
                      </span>
                    </TableCell>
                    <TableCell className="max-w-[320px]">
                      <a
                        href={link.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-xs font-mono text-blue-600 hover:text-blue-800 truncate max-w-full"
                      >
                        <span className="truncate">{link.url}</span>
                        <ExternalLink className="w-3 h-3 flex-shrink-0" />
                      </a>
                    </TableCell>
                    <TableCell className="text-muted-foreground text-sm">{link.sortOrder}</TableCell>
                    <TableCell>
                      {link.enabled ? (
                        <Badge className="bg-emerald-50 text-emerald-600 border-emerald-200">
                          启用
                        </Badge>
                      ) : (
                        <Badge className="bg-red-50 text-red-600 border-red-200">
                          停用
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                      {new Date(link.createdAt).toLocaleString("zh-CN")}
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center justify-end gap-1.5">
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-8 text-xs"
                          onClick={() => toggleEnabled(link)}
                        >
                          {link.enabled ? "停用" : "启用"}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-8 w-8 p-0"
                          onClick={() => openEdit(link)}
                          title="编辑"
                        >
                          <Pencil className="w-4 h-4" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-8 w-8 p-0 text-destructive hover:text-destructive"
                          onClick={() => setDeleteTarget(link.id)}
                          title="删除"
                        >
                          <Trash2 className="w-4 h-4" />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </div>

      {/* 添加 / 编辑菜单弹窗 */}
      <Dialog open={showForm} onOpenChange={(v) => { if (!v) { setShowForm(false); setEditingId(null); setForm(emptyForm); } }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Store className="w-5 h-5" />
              {editingId !== null ? "编辑菜单" : "添加菜单"}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-2">
              <Label htmlFor="shopName">按钮名称</Label>
              <Input
                id="shopName"
                placeholder="例如：闲鱼店铺"
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                maxLength={64}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="shopUrl">跳转链接</Label>
              <Input
                id="shopUrl"
                placeholder="https:// 开头的完整链接"
                value={form.url}
                onChange={(e) => setForm((f) => ({ ...f, url: e.target.value }))}
              />
              <p className="text-xs text-muted-foreground">
                客户点击后在新标签页打开，请填完整链接。
              </p>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>图标</Label>
                <Select
                  value={form.icon}
                  onValueChange={(v) => setForm((f) => ({ ...f, icon: v as ShopLinkIconKey }))}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {SHOP_LINK_ICON_OPTIONS.map((o) => {
                      const Icon = getShopLinkIcon(o.key);
                      return (
                        <SelectItem key={o.key} value={o.key}>
                          <span className="inline-flex items-center gap-2">
                            <Icon className="w-3.5 h-3.5" />
                            {o.label}
                          </span>
                        </SelectItem>
                      );
                    })}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="shopSort">排序（越小越靠前）</Label>
                <Input
                  id="shopSort"
                  type="number"
                  min={0}
                  max={9999}
                  value={form.sortOrder}
                  onChange={(e) => setForm((f) => ({ ...f, sortOrder: e.target.value }))}
                />
              </div>
            </div>
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <input
                type="checkbox"
                checked={form.enabled}
                onChange={(e) => setForm((f) => ({ ...f, enabled: e.target.checked }))}
                className="w-4 h-4 accent-primary"
              />
              启用（停用后客户页不显示）
            </label>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => { setShowForm(false); setEditingId(null); setForm(emptyForm); }}
            >
              取消
            </Button>
            <Button
              onClick={handleSubmit}
              disabled={createLink.isPending || updateLink.isPending}
            >
              {(createLink.isPending || updateLink.isPending) ? "保存中..." : "保存"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 删除确认 */}
      <AlertDialog open={deleteTarget !== null} onOpenChange={() => setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认删除菜单？</AlertDialogTitle>
            <AlertDialogDescription>
              删除后客户页将不再显示这个按钮，且无法恢复。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive hover:bg-destructive/90"
              onClick={() => deleteTarget && deleteLink.mutate({ linkId: deleteTarget })}
            >
              确认删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
