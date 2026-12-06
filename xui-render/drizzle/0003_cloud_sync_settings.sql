-- Migration: add settings table for cloud sync (flux-panel + x-ui panel credentials)
-- 部署后初始值全部为空，由管理员在管理后台「云端同步」页填写。
-- 密码只存放在数据库中，不进入代码、日志或 git。

CREATE TABLE IF NOT EXISTS `settings` (
  `key` varchar(128) NOT NULL,
  `value` text,
  `updatedAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`key`)
);
--> statement-breakpoint

-- 预置配置项（值为空，部署后由管理员填写）
INSERT INTO `settings` (`key`, `value`) VALUES
  ('flux_base_url', 'https://panel.trunion.cc'),
  ('flux_username', ''),
  ('flux_password', ''),
  ('xui_username', ''),
  ('xui_password', ''),
  ('xui_panel_port', '')
ON DUPLICATE KEY UPDATE `key` = `key`;
