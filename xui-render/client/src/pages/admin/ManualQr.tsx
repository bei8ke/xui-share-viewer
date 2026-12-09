// 手动生成二维码（从本地端工具迁移而来，无需连接任何面板）
import { copyTextToClipboard } from "@/lib/clipboard";
// 链接生成公式与本地端 generateManualQR 完全一致。
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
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
import { Copy, Download, Dices, QrCode } from "lucide-react";
import { QRCodeCanvas } from "qrcode.react";

type Proto = "vmess" | "vless" | "trojan" | "ss";

const NET_OPTIONS = [
  { value: "tcp", label: "TCP" },
  { value: "ws", label: "WebSocket" },
  { value: "kcp", label: "mKCP" },
  { value: "http", label: "HTTP/2" },
  { value: "quic", label: "QUIC" },
  { value: "grpc", label: "gRPC" },
];

function b64(str: string): string {
  return btoa(unescape(encodeURIComponent(str)));
}

function safeB64(str: string): string {
  return b64(str).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
}

function randomUUID(): string {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      {children}
    </div>
  );
}

export default function ManualQr() {
  const [proto, setProto] = useState<Proto>("vmess");
  const [link, setLink] = useState("");
  const canvasWrapRef = useRef<HTMLDivElement>(null);

  // VMess
  const [vmHost, setVmHost] = useState("");
  const [vmPort, setVmPort] = useState("10086");
  const [vmUuid, setVmUuid] = useState("");
  const [vmAid, setVmAid] = useState("0");
  const [vmNet, setVmNet] = useState("tcp");
  const [vmType, setVmType] = useState("none");
  const [vmTls, setVmTls] = useState("none");
  const [vmPath, setVmPath] = useState("");
  const [vmHost2, setVmHost2] = useState("");
  const [vmRemark, setVmRemark] = useState("");

  // VLESS
  const [vlHost, setVlHost] = useState("");
  const [vlPort, setVlPort] = useState("443");
  const [vlUuid, setVlUuid] = useState("");
  const [vlFlow, setVlFlow] = useState("none");
  const [vlNet, setVlNet] = useState("tcp");
  const [vlSecurity, setVlSecurity] = useState("tls");
  const [vlSni, setVlSni] = useState("");
  const [vlPath, setVlPath] = useState("");
  const [vlRemark, setVlRemark] = useState("");

  // Trojan
  const [tjHost, setTjHost] = useState("");
  const [tjPort, setTjPort] = useState("443");
  const [tjPassword, setTjPassword] = useState("");
  const [tjSni, setTjSni] = useState("");
  const [tjRemark, setTjRemark] = useState("");

  // Shadowsocks
  const [ssHost, setSsHost] = useState("");
  const [ssPort, setSsPort] = useState("8388");
  const [ssMethod, setSsMethod] = useState("aes-256-gcm");
  const [ssPassword, setSsPassword] = useState("");
  const [ssRemark, setSsRemark] = useState("");

  const generate = () => {
    try {
      let result = "";
      if (proto === "vmess") {
        const host = vmHost.trim();
        const port = parseInt(vmPort, 10) || 0;
        const uuid = vmUuid.trim();
        if (!host || !uuid) {
          toast.error("请填写服务器地址和 UUID");
          return;
        }
        const obj = {
          v: "2",
          ps: vmRemark.trim(),
          add: host,
          port,
          id: uuid,
          aid: parseInt(vmAid, 10) || 0,
          net: vmNet,
          type: vmType,
          host: vmHost2.trim(),
          path: vmPath.trim(),
          tls: vmTls,
        };
        result = "vmess://" + b64(JSON.stringify(obj));
      } else if (proto === "vless") {
        const host = vlHost.trim();
        const port = parseInt(vlPort, 10) || 0;
        const uuid = vlUuid.trim();
        if (!host || !uuid) {
          toast.error("请填写服务器地址和 UUID");
          return;
        }
        const params = new URLSearchParams();
        params.set("type", vlNet);
        params.set("security", vlSecurity);
        if (vlPath.trim()) params.set("path", vlPath.trim());
        if (vlSni.trim()) params.set("sni", vlSni.trim());
        if (vlFlow && vlFlow !== "none") params.set("flow", vlFlow);
        result = `vless://${uuid}@${host}:${port}?${params.toString()}#${encodeURIComponent(vlRemark.trim())}`;
      } else if (proto === "trojan") {
        const host = tjHost.trim();
        const port = parseInt(tjPort, 10) || 0;
        const password = tjPassword.trim();
        if (!host || !password) {
          toast.error("请填写服务器地址和密码");
          return;
        }
        result = `trojan://${password}@${host}:${port}`;
        if (tjSni.trim()) result += `?sni=${encodeURIComponent(tjSni.trim())}`;
        result += `#${encodeURIComponent(tjRemark.trim())}`;
      } else {
        const host = ssHost.trim();
        const port = parseInt(ssPort, 10) || 0;
        const password = ssPassword.trim();
        if (!host || !password) {
          toast.error("请填写服务器地址和密码");
          return;
        }
        const encoded = safeB64(`${ssMethod}:${password}@${host}:${port}`);
        result = `ss://${encoded}#${encodeURIComponent(ssRemark.trim())}`;
      }
      setLink(result);
    } catch (e) {
      toast.error(`生成链接失败：${e instanceof Error ? e.message : "未知错误"}`);
    }
  };

  const copyLink = async () => {
    if (await copyTextToClipboard(link)) toast.success("链接已复制");
    else toast.error("复制失败");
  };

  const downloadPng = () => {
    const canvas = canvasWrapRef.current?.querySelector("canvas");
    if (!canvas) {
      toast.error("二维码未生成");
      return;
    }
    const a = document.createElement("a");
    a.href = canvas.toDataURL("image/png");
    a.download = `qrcode-${Date.now()}.png`;
    a.click();
  };

  const protoTabs: { value: Proto; label: string }[] = [
    { value: "vmess", label: "VMess" },
    { value: "vless", label: "VLESS" },
    { value: "trojan", label: "Trojan" },
    { value: "ss", label: "Shadowsocks" },
  ];

  return (
    <div className="p-6 space-y-4 max-w-3xl">
      <div>
        <h2 className="text-2xl font-bold">手动生成二维码</h2>
        <p className="text-muted-foreground mt-1 text-sm">
          无需连接面板，直接填入协议参数生成链接和二维码（与本地端工具一致）。
        </p>
      </div>

      <Card className="border-zinc-200 bg-zinc-100">
        <CardContent className="pt-6 space-y-4">
          {/* 协议切换 */}
          <div className="flex rounded-lg border border-zinc-200 overflow-hidden w-fit">
            {protoTabs.map((t) => (
              <button
                key={t.value}
                onClick={() => {
                  setProto(t.value);
                  setLink("");
                }}
                className={`px-4 py-2 text-sm transition-colors ${
                  proto === t.value
                    ? "bg-primary text-primary-foreground font-medium"
                    : "hover:bg-zinc-100 text-muted-foreground"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {proto === "vmess" && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field label="服务器地址">
                <Input value={vmHost} onChange={(e) => setVmHost(e.target.value)} placeholder="例如：1.2.3.4" />
              </Field>
              <Field label="端口">
                <Input value={vmPort} onChange={(e) => setVmPort(e.target.value)} inputMode="numeric" />
              </Field>
              <Field label="UUID">
                <div className="flex gap-2">
                  <Input value={vmUuid} onChange={(e) => setVmUuid(e.target.value)} placeholder="点击右侧生成" className="font-mono text-xs" />
                  <Button variant="outline" size="sm" onClick={() => setVmUuid(randomUUID())} title="随机生成 UUID">
                    <Dices className="w-4 h-4" />
                  </Button>
                </div>
              </Field>
              <Field label="AlterID">
                <Input value={vmAid} onChange={(e) => setVmAid(e.target.value)} inputMode="numeric" />
              </Field>
              <Field label="传输协议">
                <Select value={vmNet} onValueChange={setVmNet}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {NET_OPTIONS.map((o) => (
                      <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field label="伪装类型">
                <Select value={vmType} onValueChange={setVmType}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">none</SelectItem>
                    <SelectItem value="http">http</SelectItem>
                  </SelectContent>
                </Select>
              </Field>
              <Field label="安全层 (TLS)">
                <Select value={vmTls} onValueChange={setVmTls}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">none</SelectItem>
                    <SelectItem value="tls">tls</SelectItem>
                  </SelectContent>
                </Select>
              </Field>
              <Field label="路径 (Path)">
                <Input value={vmPath} onChange={(e) => setVmPath(e.target.value)} placeholder="例如：/ws" />
              </Field>
              <Field label="Host">
                <Input value={vmHost2} onChange={(e) => setVmHost2(e.target.value)} placeholder="例如：example.com" />
              </Field>
              <Field label="备注名称">
                <Input value={vmRemark} onChange={(e) => setVmRemark(e.target.value)} placeholder="例如：首尔节点" />
              </Field>
            </div>
          )}

          {proto === "vless" && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field label="服务器地址">
                <Input value={vlHost} onChange={(e) => setVlHost(e.target.value)} placeholder="例如：1.2.3.4" />
              </Field>
              <Field label="端口">
                <Input value={vlPort} onChange={(e) => setVlPort(e.target.value)} inputMode="numeric" />
              </Field>
              <Field label="UUID">
                <div className="flex gap-2">
                  <Input value={vlUuid} onChange={(e) => setVlUuid(e.target.value)} placeholder="点击右侧生成" className="font-mono text-xs" />
                  <Button variant="outline" size="sm" onClick={() => setVlUuid(randomUUID())} title="随机生成 UUID">
                    <Dices className="w-4 h-4" />
                  </Button>
                </div>
              </Field>
              <Field label="Flow">
                <Select value={vlFlow} onValueChange={setVlFlow}>
                  <SelectTrigger><SelectValue placeholder="无" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">无</SelectItem>
                    <SelectItem value="xtls-rprx-origin">xtls-rprx-origin</SelectItem>
                    <SelectItem value="xtls-rprx-direct">xtls-rprx-direct</SelectItem>
                  </SelectContent>
                </Select>
              </Field>
              <Field label="传输协议">
                <Select value={vlNet} onValueChange={setVlNet}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {NET_OPTIONS.map((o) => (
                      <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field label="安全层">
                <Select value={vlSecurity} onValueChange={setVlSecurity}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">none</SelectItem>
                    <SelectItem value="tls">tls</SelectItem>
                    <SelectItem value="xtls">xtls</SelectItem>
                  </SelectContent>
                </Select>
              </Field>
              <Field label="SNI">
                <Input value={vlSni} onChange={(e) => setVlSni(e.target.value)} placeholder="例如：example.com" />
              </Field>
              <Field label="路径 (Path)">
                <Input value={vlPath} onChange={(e) => setVlPath(e.target.value)} placeholder="例如：/vless" />
              </Field>
              <Field label="备注名称">
                <Input value={vlRemark} onChange={(e) => setVlRemark(e.target.value)} placeholder="例如：香港节点" />
              </Field>
            </div>
          )}

          {proto === "trojan" && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field label="服务器地址">
                <Input value={tjHost} onChange={(e) => setTjHost(e.target.value)} placeholder="例如：1.2.3.4" />
              </Field>
              <Field label="端口">
                <Input value={tjPort} onChange={(e) => setTjPort(e.target.value)} inputMode="numeric" />
              </Field>
              <Field label="密码">
                <Input value={tjPassword} onChange={(e) => setTjPassword(e.target.value)} />
              </Field>
              <Field label="SNI">
                <Input value={tjSni} onChange={(e) => setTjSni(e.target.value)} placeholder="例如：example.com" />
              </Field>
              <Field label="备注名称">
                <Input value={tjRemark} onChange={(e) => setTjRemark(e.target.value)} placeholder="例如：香港节点" />
              </Field>
            </div>
          )}

          {proto === "ss" && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field label="服务器地址">
                <Input value={ssHost} onChange={(e) => setSsHost(e.target.value)} placeholder="例如：1.2.3.4" />
              </Field>
              <Field label="端口">
                <Input value={ssPort} onChange={(e) => setSsPort(e.target.value)} inputMode="numeric" />
              </Field>
              <Field label="加密方式">
                <Select value={ssMethod} onValueChange={setSsMethod}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="aes-256-gcm">aes-256-gcm</SelectItem>
                    <SelectItem value="aes-128-gcm">aes-128-gcm</SelectItem>
                    <SelectItem value="chacha20-poly1305">chacha20-poly1305</SelectItem>
                  </SelectContent>
                </Select>
              </Field>
              <Field label="密码">
                <Input value={ssPassword} onChange={(e) => setSsPassword(e.target.value)} />
              </Field>
              <Field label="备注名称">
                <Input value={ssRemark} onChange={(e) => setSsRemark(e.target.value)} placeholder="例如：香港节点" />
              </Field>
            </div>
          )}

          <Button onClick={generate}>
            <QrCode className="w-4 h-4 mr-2" />
            生成二维码
          </Button>
        </CardContent>
      </Card>

      {link && (
        <Card className="border-zinc-200 bg-zinc-100">
          <CardHeader>
            <CardTitle className="text-base">生成结果</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex justify-center p-4 bg-white rounded-xl w-fit mx-auto" ref={canvasWrapRef}>
              <QRCodeCanvas value={link} size={220} />
            </div>
            <div className="p-3 rounded-lg bg-muted/50 border border-border break-all text-xs font-mono">
              {link}
            </div>
            <div className="flex gap-2 flex-wrap">
              <Button variant="outline" size="sm" onClick={copyLink}>
                <Copy className="w-4 h-4 mr-1.5" />
                复制链接
              </Button>
              <Button variant="outline" size="sm" onClick={downloadPng}>
                <Download className="w-4 h-4 mr-1.5" />
                下载二维码 PNG
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
