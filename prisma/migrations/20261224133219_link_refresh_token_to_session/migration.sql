-- AlterTable
ALTER TABLE `refresh_tokens` ADD COLUMN `sessionId` VARCHAR(191) NULL;

-- CreateIndex
CREATE INDEX `refresh_tokens_sessionId_idx` ON `refresh_tokens`(`sessionId`);

-- AddForeignKey
ALTER TABLE `refresh_tokens` ADD CONSTRAINT `refresh_tokens_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `sessions`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
