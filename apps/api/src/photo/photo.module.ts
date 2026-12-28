import { Module } from "@nestjs/common";
import { BaiduModule } from "../baidu/baidu.module.js";
import { NetdiskModule } from "../netdisk/netdisk.module.js";
import { ParallaxModule } from "../parallax/parallax.module.js";
import { PhotoController } from "./photo.controller.js";
import { PhotoService } from "./photo.service.js";
import { PhotoProcessingService } from "./photo-processing.service.js";

@Module({
  imports: [BaiduModule, NetdiskModule, ParallaxModule],
  controllers: [PhotoController],
  providers: [PhotoService, PhotoProcessingService],
  exports: [PhotoService],
})
export class PhotoModule {}
