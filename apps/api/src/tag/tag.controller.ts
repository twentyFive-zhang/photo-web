import { Controller, Delete, Get, Param } from "@nestjs/common";
import type { Tag } from "@photo/shared";
import { CurrentUser, type RequestUser } from "../auth/current-user.js";
// biome-ignore lint/style/useImportType: NestJS DI needs the runtime import for constructor metadata
import { TagService } from "./tag.service.js";

@Controller("admin/tags")
export class TagController {
  constructor(private readonly tagService: TagService) {}

  @Get()
  list(@CurrentUser() user: RequestUser): Promise<Tag[]> {
    return this.tagService.list(user);
  }

  @Delete(":id")
  async remove(
    @CurrentUser() user: RequestUser,
    @Param("id") id: string,
  ): Promise<void> {
    await this.tagService.remove(user, id);
  }
}
