// ─── 复制到剪贴板 ────────────────────────────────────────────────────────────
// navigator.clipboard 只在安全上下文（HTTPS / localhost）下可用；
// 测试端是纯 HTTP + IP 访问，clipboard 为 undefined，直接调 writeText 会抛错，
// 表现为点「复制链接」一直提示失败。先试 Clipboard API，不可用时降级到
// 传统 textarea + execCommand，在 HTTP 下也能复制。正式站是 HTTPS，不受影响。

/** 复制文本到剪贴板，成功返回 true，失败返回 false（不抛错） */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Clipboard API 拒绝时降级到传统方式
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "0";
    ta.style.left = "0";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}
