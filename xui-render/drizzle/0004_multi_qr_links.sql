-- Migration: add vmessLinks column for multi-IP records (one record, one QR per accelerate IP)
ALTER TABLE `records` ADD COLUMN `vmessLinks` text;
