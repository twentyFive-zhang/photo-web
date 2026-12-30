-- 聊天室「常在客服」（JIANGLIUER-570）：ChatSenderKind 加 bot、会话映射表、SiteSetting 客服开关/每日上限

-- AlterEnum
ALTER TYPE "ChatSenderKind" ADD VALUE 'bot';

-- CreateTable
CREATE TABLE "ChatBotConversation" (
    "id" TEXT NOT NULL,
    "room" TEXT NOT NULL,
    "principalKey" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChatBotConversation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ChatBotConversation_room_principalKey_key" ON "ChatBotConversation"("room", "principalKey");

-- AlterTable
ALTER TABLE "SiteSetting" ADD COLUMN "chatBotEnabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "chatBotDailyLimit" INTEGER NOT NULL DEFAULT 200;
