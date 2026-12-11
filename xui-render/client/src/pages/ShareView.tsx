import { trpc } from "@/lib/trpc";
import { copyTextToClipboard } from "@/lib/clipboard";
import { useParams } from "wouter";
import { useState, useCallback, useRef, useEffect } from "react";
import { createPortal } from "react-dom";
import {
  Copy, Check, Shield, AlertTriangle, Wifi, Server,
  Link2, QrCode, LayoutGrid, List, Zap, Info, ChevronDown,
  MessageSquarePlus, X, Pencil
} from "lucide-react";
import { toast } from "sonner";
import { QRCodeSVG } from "qrcode.react";
import { getShopLinkIcon } from "@/lib/shopLinks";

type ViewMode = "card" | "list";

// ─── 复制按钮 ─────────────────────────────────────────────────────────────────
function CopyButton({ text, label, size = "sm", className = "" }: { text: string; label?: string; size?: "sm" | "lg"; className?: string }) {
  const [copied, setCopied] = useState(false);
  const handleCopy = useCallback(async () => {
    if (await copyTextToClipboard(text)) {
      setCopied(true);
      toast.success("已复制到剪贴板");
      setTimeout(() => setCopied(false), 2000);
    } else {
      toast.error("复制失败，请手动复制");
    }
  }, [text]);
  const iconCls = size === "lg" ? "w-4 h-4" : "w-3.5 h-3.5";
  return (
    <button
      onClick={handleCopy}
      className={`inline-flex items-center justify-center gap-1.5 rounded-lg font-medium transition-all duration-150 active:scale-95 border
        ${size === "lg" ? "px-4 py-3 text-sm" : "px-3 py-1.5 text-xs"}
        ${copied
          ? "bg-emerald-50 text-emerald-700 border-emerald-200"
          : "bg-white hover:bg-zinc-50 text-zinc-700 border-zinc-200 hover:border-zinc-300"
        } ${className}`}
      title={label || "复制"}
    >
      {copied ? <Check className={`${iconCls} text-emerald-600`} /> : <Copy className={iconCls} />}
      {copied ? "已复制" : (label || "复制")}
    </button>
  );
}

// Clash 客户端列表
const CLASH_CLIENTS = [
  { label: "Clash for Windows",      scheme: "clash" },
  { label: "Clash Verge / Nyanpasu", scheme: "clash-verge" },
  { label: "ClashX (Mac)",           scheme: "clashx" },
  { label: "ClashX Pro (Mac)",       scheme: "clashx-pro" },
];

// ─── Clash 导入按钮 ───────────────────────────────────────────────────────────
// 菜单用 portal + fixed 定位挂到 #portal-root，避免被卡片的 overflow-hidden 截断
// placement="up"：菜单从按钮上方弹出（手机底部 sticky 栏用）
function ClashImportButton({ clashLink, size = "sm", className = "", placement = "down" }: { clashLink: string; size?: "sm" | "lg"; className?: string; placement?: "down" | "up" }) {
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
  }, [open ]);

  const toggle = () => {
    if (!open && btnRef.current) {
      const rect = btnRef.current.getBoundingClientRect();
      setMenuPos({
        top: placement === "up"
          ? Math.max(8, rect.top - 158)
          : rect.bottom + 6,
        left: Math.max(8, Math.min(rect.left, window.innerWidth - 200)),
      });
    }
    setOpen((v) => !v);
  };

  const handleSelect = (scheme: string) => {
    setOpen(false);
    const encoded = encodeURIComponent(clashLink);
    window.location.href = `${scheme}://install-config?url=${encoded}`;
    toast.info(`正在唤醒 Clash 客户端导入订阅...`, { duration: 3000 });
  };

  const iconCls = size === "lg" ? "w-4 h-4" : "w-3.5 h-3.5";
  return (
    <div className="relative inline-block">
      <button
        ref={btnRef}
        onClick={toggle}
        className={`inline-flex items-center justify-center gap-1.5 rounded-lg font-medium transition-all duration-150 active:scale-95
          bg-zinc-900 hover:bg-zinc-800 text-white
          ${size === "lg" ? "px-4 py-3 text-sm" : "px-3 py-1.5 text-xs"} ${className}`}
        title="一键导入到 Clash 客户端"
      >
        <Zap className={iconCls} />
        导入 Clash
        <ChevronDown className={`w-3 h-3 transition-transform duration-150 ${open ? "rotate-180" : ""}`} />
      </button>
      {open && menuPos && typeof document !== "undefined" && createPortal(
        <div
          ref={menuRef}
          style={{ position: "fixed", top: menuPos.top, left: menuPos.left, zIndex: 9999 }}
          className="min-w-[190px] rounded-xl border border-zinc-200 bg-white shadow-xl overflow-hidden"
        >
          {CLASH_CLIENTS.map(c => (
            <button
              key={c.scheme}
              onClick={() => handleSelect(c.scheme)}
              className="w-full text-left px-4 py-2.5 text-xs text-zinc-700 hover:bg-zinc-50 transition-colors duration-100"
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

// ─── 记录类型 ─────────────────────────────────────────────────────────────────
type RecordData = {
  id: number;
  remark?: string | null;
  accelerateIp: string;
  acceleratePort: number;
  vmessLink?: string | null;
  /** 全部加速 IP 的链接 JSON（[{ip, link}]）；为空时回退到单条 vmessLink */
  vmessLinks?: string | null;
  clashLink?: string | null;
  protocol?: string | null;
  status: string;
};

// ─── 多链接解析 ───────────────────────────────────────────────────────────────
type RecordLink = { ip: string; link: string };

/** 安全解析 vmessLinks JSON；解析失败或为空时回退到主链接（单条） */
function getRecordLinks(record: RecordData): RecordLink[] {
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

/** 客户页面二维码标签：不显示真实 IP，只显示 主码 / 备用1 / 备用2… */
const linkLabel = (i: number) => (i === 0 ? "主码" : `备用${i}`);

/**
 * 节点名模糊匹配国家国旗。命名规则：国家[客户名称]随机编码（如 美国[钰博]12/2-A），
 * 先认中括号前那段（国家），括号里是客户名不参与匹配；前缀无匹配时全名只认双字以上
 * 国家词（如 SC[美国A]），再不行按英文代码（单词边界）查；都无匹配返回空（不显示旗）。
 * 关键词按顺序查（长词/多字优先，单字放最后，避免误判）。
 * 注意：Windows 桌面浏览器上国旗表情可能显示为两位字母代码，手机上正常显示国旗。
 */
const COUNTRY_FLAG_KEYWORDS: Array<[string, string]> = [
  ["美国", "🇺🇸"], ["日本", "🇯🇵"], ["韩国", "🇰🇷"], ["首尔", "🇰🇷"],
  ["香港", "🇭🇰"], ["台湾", "🇹🇼"], ["澳门", "🇲🇴"],
  ["新加坡", "🇸🇬"], ["马来西亚", "🇲🇾"], ["印度尼西亚", "🇮🇩"],
  ["印度", "🇮🇳"], ["印尼", "🇮🇩"], ["越南", "🇻🇳"],
  ["泰国", "🇹🇭"], ["菲律宾", "🇵🇭"], ["柬埔寨", "🇰🇭"],
  ["缅甸", "🇲🇲"], ["老挝", "🇱🇦"], ["蒙古", "🇲🇳"],
  ["英国", "🇬🇧"], ["德国", "🇩🇪"], ["法国", "🇫🇷"],
  ["俄罗斯", "🇷🇺"], ["乌克兰", "🇺🇦"], ["波兰", "🇵🇱"],
  ["荷兰", "🇳🇱"], ["意大利", "🇮🇹"], ["西班牙", "🇪🇸"],
  ["瑞士", "🇨🇭"], ["瑞典", "🇸🇪"], ["挪威", "🇳🇴"],
  ["芬兰", "🇫🇮"], ["丹麦", "🇩🇰"], ["爱尔兰", "🇮🇪"],
  ["奥地利", "🇦🇹"], ["比利时", "🇧🇪"], ["希腊", "🇬🇷"],
  ["葡萄牙", "🇵🇹"], ["捷克", "🇨🇿"], ["匈牙利", "🇭🇺"],
  ["罗马尼亚", "🇷🇴"], ["土耳其", "🇹🇷"], ["以色列", "🇮🇱"],
  ["阿联酋", "🇦🇪"], ["迪拜", "🇦🇪"], ["沙特", "🇸🇦"],
  ["伊朗", "🇮🇷"], ["伊拉克", "🇮🇶"], ["巴基斯坦", "🇵🇰"],
  ["孟加拉", "🇧🇩"], ["斯里兰卡", "🇱🇰"], ["尼泊尔", "🇳🇵"],
  ["哈萨克斯坦", "🇰🇿"], ["南非", "🇿🇦"], ["埃及", "🇪🇬"],
  ["加拿大", "🇨🇦"], ["墨西哥", "🇲🇽"], ["巴西", "🇧🇷"],
  ["阿根廷", "🇦🇷"], ["智利", "🇨🇱"], ["哥伦比亚", "🇨🇴"],
  ["秘鲁", "🇵🇪"], ["澳大利亚", "🇦🇺"], ["澳洲", "🇦🇺"],
  ["新西兰", "🇳🇿"], ["马来", "🇲🇾"],
  ["美", "🇺🇸"], ["日", "🇯🇵"], ["韩", "🇰🇷"],
  ["港", "🇭🇰"], ["台", "🇹🇼"], ["新", "🇸🇬"],
  ["越", "🇻🇳"], ["泰", "🇹🇭"], ["菲", "🇵🇭"],
  ["英", "🇬🇧"], ["德", "🇩🇪"], ["法", "🇫🇷"],
  ["俄", "🇷🇺"], ["印", "🇮🇳"], ["墨", "🇲🇽"],
  ["加", "🇨🇦"], ["澳", "🇦🇺"], ["土", "🇹🇷"],
];
const COUNTRY_FLAG_EN: Array<[RegExp, string]> = [
  [/\bUSA?\b/, "🇺🇸"], [/\bJP\b|\bJAPAN\b/, "🇯🇵"], [/\bKR\b|\bKOREA\b/, "🇰🇷"],
  [/\bHK\b/, "🇭🇰"], [/\bTW\b/, "🇹🇼"], [/\bMO\b|\bMACAU\b/, "🇲🇴"],
  [/\bSG\b|\bSINGAPORE\b/, "🇸🇬"], [/\bMY\b|\bMALAYSIA\b/, "🇲🇾"],
  [/\bID\b|\bINDONESIA\b/, "🇮🇩"], [/\bIN\b|\bINDIA\b/, "🇮🇳"],
  [/\bVN\b|\bVIETNAM\b/, "🇻🇳"], [/\bTH\b|\bTHAILAND\b/, "🇹🇭"],
  [/\bPH\b|\bPHILIPPINES\b/, "🇵🇭"], [/\bUK\b|\bGB\b/, "🇬🇧"],
  [/\bDE\b|\bGERMANY\b/, "🇩🇪"], [/\bFR\b|\bFRANCE\b/, "🇫🇷"],
  [/\bRU\b|\bRUSSIA\b/, "🇷🇺"], [/\bCA\b|\bCANADA\b/, "🇨🇦"],
  [/\bMX\b|\bMEXICO\b/, "🇲🇽"], [/\bBR\b|\bBRAZIL\b/, "🇧🇷"],
  [/\bAU\b|\bAUSTRALIA\b/, "🇦🇺"], [/\bNZ\b/, "🇳🇿"],
];
function countryFlag(name: string): string {
  // 命名规则：国家[客户名称]随机编码——国家在中括号前面，括号里是客户名不能拿来认国家
  const prefix = name.split(/[[\【]/)[0];
  for (const [kw, flag] of COUNTRY_FLAG_KEYWORDS) {
    if (prefix.includes(kw)) return flag;
  }
  // 前缀无匹配时，全名只认双字以上国家词（如 SC[美国A]），避免客户名里的单字误判
  for (const [kw, flag] of COUNTRY_FLAG_KEYWORDS) {
    if (kw.length >= 2 && name.includes(kw)) return flag;
  }
  const upper = name.toUpperCase();
  for (const [re, flag] of COUNTRY_FLAG_EN) {
    if (re.test(upper)) return flag;
  }
  return "";
}

/** 协议徽标：柔和 pastel 配色 */
function protocolBadgeClass(protocol?: string | null) {
  switch ((protocol || "vmess").toLowerCase()) {
    case "vmess": return "bg-emerald-50 text-emerald-700 border-emerald-200";
    case "vless": return "bg-sky-50 text-sky-700 border-sky-200";
    case "trojan": return "bg-violet-50 text-violet-700 border-violet-200";
    case "shadowsocks":
    case "ss": return "bg-blue-50 text-blue-700 border-blue-200";
    default: return "bg-zinc-100 text-zinc-600 border-zinc-200";
  }
}

// ─── 节点备注钩子（存储在 localStorage） ─────────────────────────────────────
function useLocalRemark(token: string, recordId: number) {
  const key = `remark_${token}_${recordId}`;
  const [remark, setRemark] = useState<string>(() => {
    try { return localStorage.getItem(key) || ""; } catch { return ""; }
  });
  const save = useCallback((val: string) => {
    setRemark(val);
    try {
      if (val) localStorage.setItem(key, val);
      else localStorage.removeItem(key);
    } catch { /* ignore */ }
  }, [key]);
  return [remark, save] as const;
}

// ─── 备注编辑弹窗 ─────────────────────────────────────────────────────────────
// mode="card"：备注文字显示在按钮后面（行内）
// mode="list"：备注文字显示在节点名称上方（由父组件渲染），弹窗用 fixed 定位避免被截断
function RemarkPopover({
  token,
  recordId,
  nodeName,
  mode = "card",
  onSaved,
}: {
  token: string;
  recordId: number;
  nodeName: string;
  mode?: "card" | "list";
  onSaved?: () => void;
}) {
  const [remark, saveRemark] = useLocalRemark(token, recordId);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(remark);
  const [popupPos, setPopupPos] = useState<{ top: number; left: number } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  // 点击外部关闭
  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (
        popoverRef.current && !popoverRef.current.contains(e.target as Node) &&
        btnRef.current && !btnRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
        setDraft(remark);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open, remark]);

  // 打开时聚焦 + 计算 fixed 位置（列表模式）
  useEffect(() => {
    if (open) {
      setDraft(remark);
      if (mode === "list" && btnRef.current) {
        const rect = btnRef.current.getBoundingClientRect();
        setPopupPos({
          top: rect.bottom + 6 + window.scrollY,
          left: Math.min(rect.right - 288, window.innerWidth - 296),
        });
      }
      setTimeout(() => inputRef.current?.focus(), 50);
    }
  }, [open, remark, mode]);

  const handleSave = () => {
    saveRemark(draft.trim());
    setOpen(false);
    toast.success(draft.trim() ? "备注已保存" : "备注已清除");
    onSaved?.();
  };

  const popupContent = open && (
    <div
      ref={popoverRef}
      style={mode === "list" && popupPos ? { position: "fixed", top: popupPos.top, left: popupPos.left, zIndex: 9999 } : {}}
      className={mode === "card" ? "absolute z-50 right-0 mt-2 w-72 rounded-2xl border border-zinc-200 bg-white shadow-xl p-4" : "w-72 rounded-2xl border border-zinc-200 bg-white shadow-xl p-4"}
    >
      <div className="flex items-center justify-between mb-3">
        <div className="text-xs font-semibold text-zinc-800">我的备注</div>
        <button onClick={() => { setOpen(false); setDraft(remark); }} className="text-zinc-400 hover:text-zinc-600 transition-colors">
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
      <div className="text-xs text-zinc-400 mb-2 truncate">{nodeName}</div>
      <input
        ref={inputRef}
        type="text"
        value={draft}
        onChange={e => setDraft(e.target.value)}
        onKeyDown={e => { if (e.key === "Enter") handleSave(); if (e.key === "Escape") { setOpen(false); setDraft(remark); } }}
        placeholder="输入备注（仅本设备可见）"
        className="w-full bg-zinc-50 border border-zinc-200 rounded-xl px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 outline-none focus:border-zinc-400 focus:bg-white transition-all"
        maxLength={100}
      />
      <div className="flex items-center justify-between mt-3 gap-2">
        <span className="text-xs text-zinc-400">{draft.length}/100 · 仅存本设备</span>
        <div className="flex gap-2">
          {remark && (
            <button
              onClick={() => { saveRemark(""); setDraft(""); setOpen(false); toast.success("备注已清除"); onSaved?.(); }}
              className="px-3 py-1.5 rounded-lg text-xs text-red-600 hover:text-red-500 border border-red-200 hover:bg-red-50 transition-all"
            >
              清除
            </button>
          )}
          <button
            onClick={handleSave}
            className="px-3 py-1.5 rounded-lg text-xs font-medium bg-zinc-900 hover:bg-zinc-800 text-white transition-all"
          >
            保存
          </button>
        </div>
      </div>
    </div>
  );

  const triggerCls = `inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all duration-150 active:scale-95 border
    ${remark
      ? "bg-amber-50 hover:bg-amber-100 text-amber-700 border-amber-200"
      : "bg-white hover:bg-zinc-50 text-zinc-600 hover:text-zinc-900 border-zinc-200 hover:border-zinc-300"
    }`;

  if (mode === "card") {
    return (
      <div className="relative inline-block">
        <button
          ref={btnRef}
          onClick={() => setOpen(v => !v)}
          className={triggerCls}
          title={remark ? `我的备注：${remark}` : "添加我的备注"}
        >
          {remark ? <Pencil className="w-3.5 h-3.5" /> : <MessageSquarePlus className="w-3.5 h-3.5" />}
          {remark ? "编辑备注" : "备注"}
        </button>
        {popupContent}
      </div>
    );
  }

  // 列表模式：只渲染按钮，弹窗用 fixed 定位挂到 body 层
  return (
    <>
      <button
        ref={btnRef}
        onClick={() => setOpen(v => !v)}
        className={triggerCls}
        title={remark ? `我的备注：${remark}` : "添加我的备注"}
      >
        {remark ? <Pencil className="w-3.5 h-3.5" /> : <MessageSquarePlus className="w-3.5 h-3.5" />}
        {remark ? "编辑备注" : "备注"}
      </button>
      {/* 列表模式弹窗用 portal 挂到 #portal-root，避免被 overflow:hidden 截断 */}
      {open && typeof document !== "undefined" && (() => {
        const container = document.getElementById("portal-root");
        if (!container) return popupContent;
        return createPortal(popupContent, container);
      })()}
    </>
  );
}

// ─── 二维码区：主码默认展开，备用码用小按钮切换 ─────────────────────────────
function QrSection({ links, name }: { links: RecordLink[]; name: string }) {
  const [active, setActive] = useState(0);
  if (links.length === 0) return null;
  const current = links[Math.min(active, links.length - 1)];
  return (
    <div className="rounded-2xl border border-zinc-100 bg-zinc-50/70 p-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2 text-sm font-medium text-zinc-700">
          <QrCode className="w-4 h-4 text-zinc-400" />
          <span>二维码 · {linkLabel(Math.min(active, links.length - 1))}</span>
        </div>
        {links.length > 1 && (
          <div className="flex items-center gap-1 p-1 rounded-full bg-zinc-100">
            {links.map((_, i) => (
              <button
                key={i}
                onClick={() => setActive(i)}
                className={`px-3 py-1 rounded-full text-xs font-medium transition-all duration-150 ${
                  i === active ? "bg-zinc-900 text-white shadow-sm" : "text-zinc-500 hover:text-zinc-800"
                }`}
              >
                {linkLabel(i)}
              </button>
            ))}
          </div>
        )}
      </div>
      {/* 节点名：国旗 + 名称 + 主/备，二维码截图发给客户时能认出是哪个节点 */}
      <p className="text-center text-base font-semibold text-zinc-800 break-words pt-3">
        {countryFlag(name) ? `${countryFlag(name)} ` : ""}{name} · {linkLabel(Math.min(active, links.length - 1))}
      </p>
      <div className="flex justify-center pt-2">
        <div className="p-3 bg-white rounded-2xl border border-zinc-200 inline-block shadow-sm">
          <QRCodeSVG value={current.link} size={176} />
        </div>
      </div>
      <p className="text-center text-xs text-zinc-400 mt-3">用手机客户端扫码导入</p>
    </div>
  );
}

// ─── 卡片模式 ─────────────────────────────────────────────────────────────────
function RecordCard({ record, index, token }: { record: RecordData; index: number; token: string }) {
  const links = getRecordLinks(record);
  const nodeName = record.remark || `节点 ${index + 1}`;
  // 卡片模式下独立读取备注，用于在节点名称后面显示
  const cardRemarkKey = `remark_${token}_${record.id}`;
  const [cardRemark, setCardRemark] = useState<string>(() => {
    try { return localStorage.getItem(cardRemarkKey) || ""; } catch { return ""; }
  });
  const refreshCardRemark = useCallback(() => {
    try { setCardRemark(localStorage.getItem(cardRemarkKey) || ""); } catch { /* ignore */ }
  }, [cardRemarkKey]);

  return (
    <div className="h-full rounded-3xl border border-zinc-200 bg-white shadow-[0_1px_2px_rgba(0,0,0,0.04)] overflow-hidden">
      {/* 卡片头部 */}
      <div className="flex items-center justify-between px-5 py-4 border-b border-zinc-100">
        <div className="flex items-center gap-3 min-w-0 flex-1">
          <div className="w-9 h-9 rounded-full bg-zinc-900 flex items-center justify-center text-white text-sm font-bold flex-shrink-0">
            {index + 1}
          </div>
          <div className="min-w-0">
            {/* 节点名称 + 备注文字（显示在名称后面，同一行） */}
            <div className="flex items-center gap-2 flex-wrap">
              <div className="text-zinc-900 font-semibold text-[15px] truncate">{nodeName}</div>
              {cardRemark && (
                <div className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-full px-2 py-0.5 max-w-[160px] truncate">
                  {cardRemark}
                </div>
              )}
            </div>
            <div className="text-zinc-400 text-xs mt-0.5 font-mono">
              {record.accelerateIp}:{record.acceleratePort}
              {links.length > 1 && <span> · 共 {links.length} 个 IP</span>}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          <span className={`text-xs px-2.5 py-1 rounded-full border font-medium ${protocolBadgeClass(record.protocol)}`}>
            {record.protocol?.toUpperCase() || "VMESS"}
          </span>
          <RemarkPopover token={token} recordId={record.id} nodeName={nodeName} onSaved={refreshCardRemark} />
        </div>
      </div>

      {/* 卡片内容 */}
      <div className="p-5 flex flex-col gap-3">
        {/* 加速节点信息 */}
        <div className="flex items-center gap-3 p-3 rounded-2xl bg-blue-50/70 border border-blue-100">
          <Wifi className="w-4 h-4 text-blue-600 flex-shrink-0" />
          <div className="flex-1 min-w-0">
            <div className="text-xs text-zinc-500 mb-0.5">加速节点</div>
            <div className="text-sm text-zinc-900 font-mono font-medium">{record.accelerateIp}:{record.acceleratePort}</div>
          </div>
          <CopyButton text={`${record.accelerateIp}:${record.acceleratePort}`} label="复制" />
        </div>

        {/* VMess 链接（每个加速 IP 一条，只显示标签 + 复制按钮，不贴全文） */}
        {links.length > 0 && (
          <div className="flex flex-col gap-2">
            {links.map((l, i) => (
              <div key={l.ip} className="flex items-center justify-between gap-3 p-3.5 rounded-2xl bg-zinc-50 border border-zinc-100">
                <div className="flex items-center gap-2 text-zinc-700 text-sm font-medium min-w-0">
                  <Link2 className="w-4 h-4 text-zinc-400 flex-shrink-0" />
                  <span className="truncate">VMess 链接 · {linkLabel(i)}</span>
                </div>
                <CopyButton text={l.link} label="复制链接" />
              </div>
            ))}
          </div>
        )}

        {/* Clash 订阅链接（只显示标签 + 按钮，不贴 URL） */}
        {record.clashLink && (
          <div className="flex items-center justify-between gap-3 p-3.5 rounded-2xl bg-zinc-50 border border-zinc-100">
            <div className="flex items-center gap-2 text-zinc-700 text-sm font-medium min-w-0">
              <Server className="w-4 h-4 text-zinc-400 flex-shrink-0" />
              <span className="truncate">Clash 订阅</span>
            </div>
            <div className="flex items-center gap-2 flex-wrap justify-end flex-shrink-0">
              <CopyButton text={record.clashLink} label="复制订阅" />
              <ClashImportButton clashLink={record.clashLink} />
            </div>
          </div>
        )}

        {/* 二维码（主码默认展开，备用码用小按钮切换） */}
        <QrSection links={links} name={nodeName} />
      </div>
    </div>
  );
}

// ─── 列表模式（表格行） ───────────────────────────────────────────────────────
function RecordListRow({ record, index, token }: { record: RecordData; index: number; token: string }) {
  const [qrOpen, setQrOpen] = useState(false);
  const links = getRecordLinks(record);
  const nodeName = record.remark || `节点 ${index + 1}`;
  // 列表模式下独立读取备注，用于在节点名称上方显示
  const remarkKey = `remark_${token}_${record.id}`;
  const [localRemark, setLocalRemark] = useState<string>(() => {
    try { return localStorage.getItem(remarkKey) || ""; } catch { return ""; }
  });
  // 备注保存后同步显示（监听 storage 事件）
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === remarkKey) {
        try { setLocalRemark(localStorage.getItem(remarkKey) || ""); } catch { /* ignore */ }
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [remarkKey]);
  // 备注弹窗关闭后也刷新（同页内不触发 storage 事件）
  const handleRemarkChange = useCallback(() => {
    try { setLocalRemark(localStorage.getItem(remarkKey) || ""); } catch { /* ignore */ }
  }, [remarkKey]);

  return (
    <div className="rounded-2xl border border-zinc-200 bg-white shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
      <div className="px-4 py-3.5 space-y-2.5">
        {/* 第一行：序号 + 名称区域 + 协议标签 */}
        <div className="flex items-start gap-2 min-w-0">
          <span className="w-6 h-6 rounded-full bg-zinc-100 text-zinc-500 text-xs flex items-center justify-center flex-shrink-0 font-medium mt-0.5">
            {index + 1}
          </span>
          <div className="min-w-0 flex-1">
            {/* 备注内容显示在节点名称上方（小字体） */}
            {localRemark && (
              <div className="text-xs text-amber-700 mb-0.5 truncate">{localRemark}</div>
            )}
            <div className="text-zinc-900 text-sm font-medium truncate">{nodeName}</div>
            <div className="text-zinc-400 text-xs font-mono mt-0.5">
              {record.accelerateIp}:{record.acceleratePort}
              {links.length > 1 && <span> · 共 {links.length} 个 IP</span>}
            </div>
          </div>
          <span className={`text-xs px-2 py-0.5 rounded-full border font-medium flex-shrink-0 mt-0.5 ${protocolBadgeClass(record.protocol)}`}>
            {record.protocol?.toUpperCase() || "VMESS"}
          </span>
        </div>

        {/* 第二行：操作按钮组（自动换行） */}
        <div className="flex items-center gap-2 flex-wrap pl-8">
          {links.map((l, i) => (
            <CopyButton
              key={l.ip}
              text={l.link}
              label={links.length > 1 ? `VMess ${linkLabel(i)}` : "VMess"}
            />
          ))}
          {record.clashLink && (
            <>
              <CopyButton text={record.clashLink} label="Clash" />
              <ClashImportButton clashLink={record.clashLink} />
            </>
          )}
          {links.length > 0 && (
            <button
              onClick={() => setQrOpen(!qrOpen)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all duration-150 active:scale-95
                bg-white hover:bg-zinc-50 text-zinc-700 border border-zinc-200 hover:border-zinc-300"
            >
              <QrCode className="w-3.5 h-3.5" />
              {qrOpen ? "收起" : `二维码${links.length > 1 ? `（${links.length} 个）` : ""}`}
            </button>
          )}
          {/* 备注按钮：传入 mode="list"，弹窗用 fixed 定位，备注保存后回调刷新显示 */}
          <RemarkPopover
            token={token}
            recordId={record.id}
            nodeName={nodeName}
            mode="list"
            onSaved={handleRemarkChange}
          />
        </div>
      </div>

      {/* 展开的二维码（主码默认显示，备用码用小按钮切换） */}
      {qrOpen && links.length > 0 && (
        <div className="border-t border-zinc-100 px-4 py-4">
          <QrSection links={links} name={nodeName} />
        </div>
      )}
    </div>
  );
}

// ─── 状态页：链接无效 ─────────────────────────────────────────────────────────
function InvalidPage() {
  return (
    <div className="min-h-screen bg-[#f8f7f5] flex items-center justify-center p-4">
      <div className="text-center max-w-sm">
        <div className="w-20 h-20 rounded-full bg-red-50 border border-red-100 flex items-center justify-center mx-auto mb-6">
          <AlertTriangle className="w-10 h-10 text-red-500" />
        </div>
        <h1 className="text-2xl font-bold text-zinc-900 mb-3">链接无效</h1>
        <p className="text-zinc-500 text-sm leading-relaxed">
          您访问的链接不存在或已被删除，请联系您的服务提供商获取正确的访问链接。
        </p>
      </div>
    </div>
  );
}

// ─── 状态页：链接已失效 ───────────────────────────────────────────────────────
function DisabledPage() {
  return (
    <div className="min-h-screen bg-[#f8f7f5] flex items-center justify-center p-4">
      <div className="text-center max-w-sm">
        <div className="w-20 h-20 rounded-full bg-amber-50 border border-amber-100 flex items-center justify-center mx-auto mb-6">
          <Shield className="w-10 h-10 text-amber-500" />
        </div>
        <h1 className="text-2xl font-bold text-zinc-900 mb-3">链接已失效</h1>
        <p className="text-zinc-500 text-sm leading-relaxed">
          您的访问链接已被停用，请联系您的服务提供商重新获取有效链接。
        </p>
      </div>
    </div>
  );
}

// ─── 加载骨架屏 ───────────────────────────────────────────────────────────────
function LoadingSkeleton() {
  return (
    <div className="min-h-screen bg-[#f8f7f5] p-4">
      <div className="max-w-5xl mx-auto pt-8">
        <div className="animate-pulse space-y-4">
          <div className="h-8 bg-zinc-200/70 rounded-xl w-48" />
          <div className="h-4 bg-zinc-200/50 rounded-lg w-64" />
          <div className="grid gap-4 md:grid-cols-2 mt-8">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="h-64 bg-zinc-200/50 rounded-3xl" />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── 手机 sticky 底栏（只在手机显示） ────────────────────────────────────────
// 1 个节点：[复制订阅] [导入 Clash]；多个节点：[复制全部链接]（全部主链接，每行一条）
function MobileActionBar({ records }: { records: RecordData[] }) {
  if (records.length === 0) return null;

  const handleCopyAll = async () => {
    const primary = records
      .map((r) => getRecordLinks(r)[0]?.link)
      .filter((x): x is string => Boolean(x));
    if (primary.length === 0) {
      toast.error("没有可复制的链接");
      return;
    }
    if (await copyTextToClipboard(primary.join("\n"))) {
      toast.success(`已复制 ${primary.length} 条链接`);
    } else {
      toast.error("复制失败，请手动复制");
    }
  };

  const single = records.length === 1 ? records[0] : null;
  return (
    <div className="md:hidden fixed bottom-0 inset-x-0 z-40 border-t border-zinc-200 bg-white/95 backdrop-blur px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] flex gap-2.5">
      {single && single.clashLink ? (
        <>
          <CopyButton text={single.clashLink} label="复制订阅" size="lg" className="flex-1" />
          <ClashImportButton clashLink={single.clashLink} placement="up" size="lg" className="flex-1" />
        </>
      ) : (
        <button
          onClick={handleCopyAll}
          className="flex-1 h-11 inline-flex items-center justify-center gap-2 rounded-xl bg-zinc-900 text-white text-sm font-medium active:scale-[0.98] transition"
        >
          <Copy className="w-4 h-4" />
          复制全部链接
        </button>
      )}
    </div>
  );
}

// ─── 主页面 ───────────────────────────────────────────────────────────────────
export default function ShareView() {
  const params = useParams<{ token: string }>();
  const token = params.token || "";
  // 默认列表模式
  const [viewMode, setViewMode] = useState<ViewMode>("card");
  // 使用说明默认收起
  const [guideOpen, setGuideOpen] = useState(false);

  const { data, isLoading, error } = trpc.share.getByToken.useQuery(
    { token },
    { enabled: !!token, retry: false }
  );

  // 前端菜单（公开跳转链接；无启用菜单时返回空数组，不显示该区域）
  const { data: shopLinks = [] } = trpc.share.getShopLinks.useQuery(undefined, {
    retry: false,
  });

  if (!token) return <InvalidPage />;
  if (isLoading) return <LoadingSkeleton />;
  if (error || !data) return <InvalidPage />;
  if (data.status === "not_found") return <InvalidPage />;
  if (data.status === "disabled") return <DisabledPage />;

  const { group, records } = data;

  return (
    <div className="min-h-screen bg-[#f8f7f5] text-zinc-800">
      <div className="max-w-5xl mx-auto px-4 py-6 md:py-8 pb-28 md:pb-16">
        {/* 页面头部 */}
        <div className="mb-5">
          <div className="flex items-center gap-3 mb-4">
            <div className="w-11 h-11 rounded-2xl bg-blue-600 flex items-center justify-center flex-shrink-0 shadow-sm">
              <Shield className="w-5 h-5 text-white" />
            </div>
            <div className="min-w-0">
              <h1 className="text-xl font-bold text-zinc-900 truncate">{group?.customerName || "配置信息"}</h1>
              <p className="text-zinc-500 text-xs mt-0.5">专属访问链接 · 仅供本人使用</p>
            </div>
          </div>

          {/* 统计信息 */}
          <div className="flex items-center gap-4 p-4 rounded-3xl bg-white border border-zinc-200 shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
            <div className="text-center flex-1">
              <div className="text-2xl font-bold text-zinc-900">{records.length}</div>
              <div className="text-xs text-zinc-400 mt-0.5">节点数量</div>
            </div>
            <div className="w-px h-10 bg-zinc-200" />
            <div className="text-center flex-1">
              <div className="text-2xl font-bold text-emerald-600">
                {records.filter((r) => r.status === "success").length}
              </div>
              <div className="text-xs text-zinc-400 mt-0.5">可用节点</div>
            </div>
            <div className="w-px h-10 bg-zinc-200" />
            <div className="text-center flex-1">
              <div className="text-sm font-medium text-zinc-600">
                {group?.createdAt ? new Date(group.createdAt).toLocaleDateString("zh-CN") : "-"}
              </div>
              <div className="text-xs text-zinc-400 mt-0.5">创建日期</div>
            </div>
          </div>

          {/* 前端菜单：后台配置的跳转按钮（无启用菜单时不显示） */}
          {shopLinks.length > 0 && (
            <div className="flex items-center gap-2 flex-wrap mt-4">
              {shopLinks.map((link) => {
                const Icon = getShopLinkIcon(link.icon);
                return (
                  <a
                    key={link.id}
                    href={link.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-medium transition-all duration-150
                      bg-white hover:bg-zinc-50 text-zinc-700 border border-zinc-200 hover:border-zinc-300 active:scale-95"
                  >
                    <Icon className="w-3.5 h-3.5" />
                    {link.name}
                  </a>
                );
              })}
            </div>
          )}
        </div>

        {/* 视图模式切换 */}
        {records.length > 0 && (
          <div className="flex items-center justify-between mb-4">
            <span className="text-zinc-500 text-sm">{records.length} 个节点</span>
            <div className="flex items-center gap-1 p-1 rounded-full bg-zinc-100">
              <button
                onClick={() => setViewMode("card")}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium transition-all duration-150 ${
                  viewMode === "card"
                    ? "bg-zinc-900 text-white shadow-sm"
                    : "text-zinc-500 hover:text-zinc-800"
                }`}
              >
                <LayoutGrid className="w-3.5 h-3.5" />
                卡片
              </button>
              <button
                onClick={() => setViewMode("list")}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium transition-all duration-150 ${
                  viewMode === "list"
                    ? "bg-zinc-900 text-white shadow-sm"
                    : "text-zinc-500 hover:text-zinc-800"
                }`}
              >
                <List className="w-3.5 h-3.5" />
                列表
              </button>
            </div>
          </div>
        )}

        {/* 记录列表 */}
        {records.length === 0 ? (
          <div className="text-center py-16 text-zinc-400">
            <Server className="w-12 h-12 mx-auto mb-4 opacity-30" />
            <p className="text-sm">暂无配置数据</p>
          </div>
        ) : viewMode === "card" ? (
          <div className="grid gap-4 md:grid-cols-2">
            {records.map((record, index) => (
              <div key={record.id} className={records.length === 1 ? "md:col-span-2" : ""}>
                <RecordCard record={record} index={index} token={token} />
              </div>
            ))}
          </div>
        ) : (
          <div className="flex flex-col gap-2.5">
            {records.map((record, index) => (
              <RecordListRow key={record.id} record={record} index={index} token={token} />
            ))}
          </div>
        )}

        {/* 使用说明（默认收起，点击展开） */}
        {records.length > 0 && (
          <div className="mt-6 rounded-3xl bg-white border border-zinc-200 overflow-hidden">
            <button
              onClick={() => setGuideOpen((v) => !v)}
              className="w-full flex items-center gap-2 px-5 py-4 text-left"
            >
              <Info className="w-4 h-4 text-zinc-400 flex-shrink-0" />
              <span className="text-sm font-medium text-zinc-700 flex-1">使用说明</span>
              <ChevronDown className={`w-4 h-4 text-zinc-400 transition-transform duration-200 ${guideOpen ? "rotate-180" : ""}`} />
            </button>
            {guideOpen && (
              <div className="border-t border-zinc-100 px-5 py-4 text-xs text-zinc-500 leading-relaxed space-y-1.5">
                <p><span className="text-zinc-700 font-medium">VMess 链接：</span>可复制后在 v2rayN、Shadowrocket 等客户端中手动添加节点。</p>
                <p><span className="text-zinc-700 font-medium">导入 Clash：</span>点击「导入 Clash」按钮可直接唤醒 Clash / ClashX / ClashVerge 等客户端并自动导入节点。</p>
                <p><span className="text-zinc-700 font-medium">二维码：</span>可使用手机客户端（如 Shadowrocket）扫码导入。</p>
                <p><span className="text-zinc-700 font-medium">备注：</span>点击「备注」可为节点添加个人标注，仅保存在本设备浏览器中。</p>
              </div>
            )}
          </div>
        )}

        {/* 底部提示 */}
        <div className="mt-4 flex items-center justify-center gap-2 rounded-2xl bg-amber-50 border border-amber-200 px-4 py-3 text-xs text-amber-700 text-center">
          <Shield className="w-4 h-4 flex-shrink-0" />
          请妥善保管您的专属链接，切勿分享给他人
        </div>

        {/* 手机 sticky 底栏 */}
        <MobileActionBar records={records} />
      </div>
    </div>
  );
}
