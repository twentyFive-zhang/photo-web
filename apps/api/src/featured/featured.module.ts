import { Module } from "@nestjs/common";
import { FeaturedController } from "./featured.controller.js";
import { FeaturedService } from "./featured.service.js";
import { FeaturedPublicController } from "./featured-public.controller.js";

@Module({
  controllers: [FeaturedController, FeaturedPublicController],
  providers: [FeaturedService],
})
export class FeaturedModule {}
