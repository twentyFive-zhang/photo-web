import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import {
  ChatModerationController,
  ChatUserController,
} from "./chat.controller.js";
import { ChatGateway } from "./chat.gateway.js";
import { ChatService } from "./chat.service.js";
import { ChatBotService } from "./chat-bot.service.js";

/**
 * 聊天室（JIANGLIUER-567）：WS 网关（/api/chat/ws）+ 数据层 + 超管管理接口
 * + 后台房间撤回接口。在线态在进程内维护（单进程、小规模）；消息落库 Prisma。
 * JIANGLIUER-570 追加：聊天室「常在客服」Dify Service API 集成（ChatBotService）。
 */
@Module({
  imports: [AuthModule],
  controllers: [ChatModerationController, ChatUserController],
  providers: [ChatService, ChatGateway, ChatBotService],
})
export class ChatModule {}
