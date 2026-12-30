import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
} from "@nestjs/common";
import type {
  ChatAdminMessagePage,
  ChatAdminMessagesQuery,
  ChatBan,
  ChatBanInput,
  ChatBannedWords,
  ChatBannedWordsInput,
  ChatBotSettings,
  ChatBotSettingsInput,
  ChatRoom,
} from "@photo/shared";
import {
  chatAdminMessagesQuerySchema,
  chatBanInputSchema,
  chatBannedWordsInputSchema,
  chatBotSettingsInputSchema,
} from "@photo/shared";
import {
  CurrentUser,
  type RequestUser,
  SuperAdmin,
} from "../auth/current-user.js";
import { ZodValidationPipe } from "../common/zod-validation.pipe.js";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { ChatGateway } from "./chat.gateway.js";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { ChatService } from "./chat.service.js";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { ChatBotService } from "./chat-bot.service.js";

/**
 * 超管聊天管理（JIANGLIUER-567）：看/删公开（及后台）房间消息、清空公开房间、
 * 封禁/解封访客（guestId 黑名单）、维护敏感词表。全部仅超管（@SuperAdmin）。
 * JIANGLIUER-570 追加：客服设置（开关 + 每日上限）读写。
 */
@SuperAdmin()
@Controller("admin/chat")
export class ChatModerationController {
  constructor(
    private readonly chat: ChatService,
    private readonly gateway: ChatGateway,
    private readonly chatBot: ChatBotService,
  ) {}

  /** 房间消息列表（含已删除状态与发送者 guestId/userId），按时间倒序分页。 */
  @Get("messages")
  listMessages(
    @Query(new ZodValidationPipe(chatAdminMessagesQuerySchema))
    query: ChatAdminMessagesQuery,
  ): Promise<ChatAdminMessagePage> {
    return this.chat.listAdminMessages(query.room, query.before, query.limit);
  }

  /** 删除任意消息（软删，广播 deleted）。 */
  @Delete("messages/:id")
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteMessage(
    @CurrentUser() user: RequestUser,
    @Param("id") id: string,
  ): Promise<void> {
    const result = await this.chat.deleteMessage(id, user.id);
    if (result.changed) {
      this.gateway.broadcastDeleted(
        result.message.id,
        result.message.room as ChatRoom,
      );
    }
  }

  /** 清空公开房间（软删房间内全部未删除消息，广播 cleared）。 */
  @Delete("rooms/public/messages")
  @HttpCode(HttpStatus.NO_CONTENT)
  async clearPublicRoom(@CurrentUser() user: RequestUser): Promise<void> {
    await this.chat.clearRoom("public", user.id);
    this.gateway.broadcastCleared("public");
  }

  @Get("bans")
  listBans(): Promise<ChatBan[]> {
    return this.chat.listBans();
  }

  /** 封禁访客（guestId 黑名单）：立即断开其公开房间在线连接。 */
  @Post("bans")
  @HttpCode(HttpStatus.OK)
  async banGuest(
    @Body(new ZodValidationPipe(chatBanInputSchema)) body: ChatBanInput,
  ): Promise<ChatBan> {
    const ban = await this.chat.banGuest(body.guestId);
    this.gateway.disconnectGuest(body.guestId);
    return ban;
  }

  @Delete("bans/:guestId")
  @HttpCode(HttpStatus.NO_CONTENT)
  async unbanGuest(@Param("guestId") guestId: string): Promise<void> {
    await this.chat.unbanGuest(guestId);
  }

  @Get("banned-words")
  async getBannedWords(): Promise<ChatBannedWords> {
    return { words: await this.chat.getBannedWords() };
  }

  /** 全量替换敏感词表（规范化去重后落库）。 */
  @Put("banned-words")
  setBannedWords(
    @Body(new ZodValidationPipe(chatBannedWordsInputSchema))
    body: ChatBannedWordsInput,
  ): Promise<ChatBannedWords> {
    return this.chat.setBannedWords(body.words).then((words) => ({ words }));
  }

  /** 客服设置（开关 + 全站每日上限）。 */
  @Get("bot-settings")
  getBotSettings(): Promise<ChatBotSettings> {
    return this.chatBot.getSettings();
  }

  /** 保存客服设置（开关 + 全站每日上限）。 */
  @Put("bot-settings")
  updateBotSettings(
    @Body(new ZodValidationPipe(chatBotSettingsInputSchema))
    body: ChatBotSettingsInput,
  ): Promise<ChatBotSettings> {
    return this.chatBot.updateSettings(body);
  }
}

/**
 * 已登录用户（含普通租户）的后台房间操作：撤回自己的消息（软删，广播 deleted）。
 * 其他管理操作仅超管（见 ChatModerationController）。
 */
@Controller("admin/chat")
export class ChatUserController {
  constructor(
    private readonly chat: ChatService,
    private readonly gateway: ChatGateway,
  ) {}

  @Post("messages/:id/recall")
  @HttpCode(HttpStatus.NO_CONTENT)
  async recallMessage(
    @CurrentUser() user: RequestUser,
    @Param("id") id: string,
  ): Promise<void> {
    const result = await this.chat.recallMessage(id, user.id);
    if (result.changed) {
      this.gateway.broadcastDeleted(
        result.message.id,
        result.message.room as ChatRoom,
      );
    }
  }
}
