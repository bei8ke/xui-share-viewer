-- Migration: 店铺菜单（方案 A 跳转菜单）
-- 客户页显示的跳转按钮配置：后台配名称/链接/图标/排序/开关，点开跳到站外店铺（闲鱼店、微信、发卡平台等）。
-- 本系统不经手钱、不存订单；菜单无记录时客户页不显示该区域。

CREATE TABLE IF NOT EXISTS `shop_links` (
  `id` int AUTO_INCREMENT NOT NULL,
  `name` varchar(64) NOT NULL,
  `url` text NOT NULL,
  `icon` varchar(32) NOT NULL DEFAULT 'store',
  `sortOrder` int NOT NULL DEFAULT 0,
  `enabled` boolean NOT NULL DEFAULT true,
  `createdAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updatedAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT `shop_links_id` PRIMARY KEY (`id`),
  INDEX `idx_shop_links_sort` (`sortOrder`)
);
