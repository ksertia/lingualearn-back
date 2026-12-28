-- AlterTable
ALTER TABLE `users`
  ADD COLUMN `termsAcceptedVersion` VARCHAR(20) NULL,
  ADD COLUMN `termsAcceptedAt` DATETIME(3) NULL,
  ADD COLUMN `deletedAt` DATETIME(3) NULL;
