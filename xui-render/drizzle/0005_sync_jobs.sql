-- Migration: sync jobs for background cloud sync with progress (free-tier safe).
-- 同步改成后台任务：进度落库，前端轮询；切换页面/关闭浏览器不中断任务；
-- 实例休眠或重启导致中断时可从断点继续。

CREATE TABLE IF NOT EXISTS `sync_jobs` (
  `id` int AUTO_INCREMENT NOT NULL,
  `jobId` varchar(32) NOT NULL,
  `batchId` varchar(64) NOT NULL,
  `status` enum('running','done','failed','interrupted') NOT NULL DEFAULT 'running',
  `total` int NOT NULL DEFAULT 0,
  `doneCount` int NOT NULL DEFAULT 0,
  `successCount` int NOT NULL DEFAULT 0,
  `failedCount` int NOT NULL DEFAULT 0,
  `skippedCount` int NOT NULL DEFAULT 0,
  `currentName` varchar(256),
  `error` text,
  `createdAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updatedAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT `sync_jobs_id` PRIMARY KEY (`id`),
  CONSTRAINT `sync_jobs_jobId_unique` UNIQUE (`jobId`),
  INDEX `idx_sync_jobs_status` (`status`)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `sync_job_items` (
  `id` int AUTO_INCREMENT NOT NULL,
  `jobId` varchar(32) NOT NULL,
  `forwardId` int NOT NULL,
  `name` varchar(256) DEFAULT '',
  `tunnelName` varchar(256) DEFAULT '',
  `panelIp` varchar(64) DEFAULT '',
  `inboundPort` int NOT NULL DEFAULT 0,
  `accelerateIp` varchar(64) DEFAULT '',
  `accelerateIps` text,
  `acceleratePort` int NOT NULL DEFAULT 0,
  `status` enum('pending','success','failed','skipped') NOT NULL DEFAULT 'pending',
  `inboundId` int,
  `protocol` varchar(32),
  `vmessLinks` text,
  `clashLink` text,
  `recordId` int,
  `error` text,
  `warning` text,
  `createdAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updatedAt` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT `sync_job_items_id` PRIMARY KEY (`id`),
  INDEX `idx_sync_job_items_jobId` (`jobId`),
  INDEX `idx_sync_job_items_status` (`jobId`, `status`)
);
