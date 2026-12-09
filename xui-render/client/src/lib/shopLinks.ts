import { ExternalLink, Gift, Link2, MessageCircle, ShoppingBag, Store, type LucideIcon } from "lucide-react";

/** 店铺菜单图标 key（与服务端 shop_links.icon 对应） */
export type ShopLinkIconKey = "store" | "shopping-bag" | "message" | "link" | "external" | "gift";

export const SHOP_LINK_ICONS: Record<ShopLinkIconKey, LucideIcon> = {
  store: Store,
  "shopping-bag": ShoppingBag,
  message: MessageCircle,
  link: Link2,
  external: ExternalLink,
  gift: Gift,
};

export const SHOP_LINK_ICON_OPTIONS: Array<{ key: ShopLinkIconKey; label: string }> = [
  { key: "store", label: "店铺" },
  { key: "shopping-bag", label: "购物袋" },
  { key: "message", label: "消息" },
  { key: "link", label: "链接" },
  { key: "external", label: "外链" },
  { key: "gift", label: "礼物" },
];

export function getShopLinkIcon(key: string): LucideIcon {
  return (SHOP_LINK_ICONS as Record<string, LucideIcon>)[key] ?? Store;
}
