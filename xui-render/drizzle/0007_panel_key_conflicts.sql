-- Migration: 同步身份键改为 panelId + acceleratePort（x-ui 服务器 IP + 加速端口），并加冲突处理。
-- 背景：加速 IP 经常换，旧键（加速 IP + 加速端口）一换 IP 就认不出同一条转发，
-- 会留下僵尸记录又新增一行。新键只用面板 IP + 加速端口，加速 IP 只当内容更新。
-- 冲突判定靠新增的 panelForwardId（面板转发编号）：编号不同才算冲突；
-- 旧记录首次同步时编号为空，静默接纳并写入，不弹提示。

ALTER TABLE `records` ADD COLUMN `panelForwardId` int;
--> statement-breakpoint
ALTER TABLE `records` DROP INDEX `uq_records_node`;
--> statement-breakpoint
ALTER TABLE `records` ADD CONSTRAINT `uq_records_node` UNIQUE (`panelId`, `acceleratePort`);
--> statement-breakpoint
ALTER TABLE `sync_job_items` ADD COLUMN `conflictRecordId` int;
--> statement-breakpoint
ALTER TABLE `sync_job_items` MODIFY COLUMN `status` enum('pending','success','failed','skipped','conflict') NOT NULL DEFAULT 'pending';
--> statement-breakpoint
ALTER TABLE `sync_jobs` ADD COLUMN `conflictCount` int NOT NULL DEFAULT 0;
