import { Module } from "@nestjs/common";
import { SettingsController } from "./settings.controller.js";
import { SettingsService } from "./settings.service.js";
import { SettingsPublicController } from "./settings-public.controller.js";

@Module({
  controllers: [SettingsController, SettingsPublicController],
  providers: [SettingsService],
})
export class SettingsModule {}
