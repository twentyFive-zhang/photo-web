import { z } from "zod";
import { tagSchema } from "./tag.js";

// 两档展示变体（ADR 0005）：large(2560) 档已移除，展示上限为 display(1600)
export const photoVariantSchema = z.enum(["THUMB", "DISPLAY"]);
export type PhotoVariant = z.infer<typeof photoVariantSchema>;

export const imageFormatSchema = z.enum(["WEBP", "JPEG"]);
export type ImageFormat = z.infer<typeof imageFormatSchema>;

export const photoRenditionSchema = z.object({
  id: z.string(),
  variant: photoVariantSchema,
  format: imageFormatSchema,
  key: z.string(),
  width: z.number().int(),
  height: z.number().int(),
  bytes: z.number().int(),
});
export type PhotoRendition = z.infer<typeof photoRenditionSchema>;

/** 深度图预计算状态（img-auto-parallax 方案 E M1）。 */
export const depthStatusSchema = z.enum([
  "QUEUED",
  "PROCESSING",
  "READY",
  "FAILED",
]);
export type DepthStatus = z.infer<typeof depthStatusSchema>;

/** 后台照片深度图状态与产物元数据（列表仅用于进度展示，GET 详情含完整记录）。 */
export const photoDepthSchema = z.object({
  id: z.string(),
  photoId: z.string(),
  status: depthStatusSchema,
  /** 代际（每次重新入队自增；防旧 active 任务覆盖新结果）。 */
  revision: z.number().int(),
  key: z.string().nullable(),
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  bytes: z.number().int().nullable(),
  model: z.string().nullable(),
  levels: z.number().int(),
  resolution: z.number().int(),
  error: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type PhotoDepth = z.infer<typeof photoDepthSchema>;

/** 深度图存量统计（按状态计数 + READY 产物总字节）。 */
export const parallaxDepthStatsSchema = z.object({
  total: z.number().int().min(0),
  queued: z.number().int().min(0),
  processing: z.number().int().min(0),
  ready: z.number().int().min(0),
  failed: z.number().int().min(0),
  bytes: z.number().int().min(0),
});
export type ParallaxDepthStats = z.infer<typeof parallaxDepthStatsSchema>;

/** 深度任务队列实时计数（队列不可用时整体为 null）。 */
export const parallaxQueueStatsSchema = z.object({
  waiting: z.number().int().min(0),
  active: z.number().int().min(0),
  delayed: z.number().int().min(0),
  failed: z.number().int().min(0),
});
export type ParallaxQueueStats = z.infer<typeof parallaxQueueStatsSchema>;

/** 单次深度任务执行记录（内存环形缓冲窗口内的一项）。 */
export const parallaxRecentJobSchema = z.object({
  at: z.string(),
  photoId: z.string(),
  ok: z.boolean(),
  durationMs: z.number().int().min(0),
  error: z.string().nullable(),
});
export type ParallaxRecentJob = z.infer<typeof parallaxRecentJobSchema>;

/** 深度任务可观测性汇总（GET /api/admin/photos/parallax/stats）。 */
export const parallaxStatsSchema = z.object({
  depth: parallaxDepthStatsSchema,
  /** 队列不可用（Redis 离线/超时）时为 null，其余统计照常返回。 */
  queue: parallaxQueueStatsSchema.nullable(),
  recent: z.object({
    /** 环形缓冲窗口大小（最近 N 次执行尝试，重启清零）。 */
    window: z.number().int().min(0),
    total: z.number().int().min(0),
    succeeded: z.number().int().min(0),
    failed: z.number().int().min(0),
    /** 成功率 0..1；无执行记录为 null。 */
    successRate: z.number().min(0).max(1).nullable(),
    /** 仅成功执行的均值（ms，四舍五入）；无成功记录为 null。 */
    avgDurationMs: z.number().int().min(0).nullable(),
    /** 仅成功执行的 nearest-rank P95（ms，四舍五入）；无成功记录为 null。 */
    p95DurationMs: z.number().int().min(0).nullable(),
    /** 最近一次失败（无失败为 null）。 */
    lastFailure: z
      .object({
        at: z.string(),
        photoId: z.string(),
        error: z.string(),
      })
      .nullable(),
  }),
});
export type ParallaxStats = z.infer<typeof parallaxStatsSchema>;

/** 触发方式词序（规范顺序：hover → gyro → scroll；全不选 = auto）。 */
const PARALLAX_TRIGGER_MODES = ["hover", "gyro", "scroll"] as const;

/** 触发方式：`auto`，或 hover/gyro/scroll 的规范顺序空格组合（无重复）。 */
export const parallaxTriggerSchema = z.string().refine((value) => {
  if (value === "auto") {
    return true;
  }
  const tokens = value.split(" ");
  if (
    tokens.some(
      (token) => !(PARALLAX_TRIGGER_MODES as readonly string[]).includes(token),
    )
  ) {
    return false;
  }
  const canonical = PARALLAX_TRIGGER_MODES.filter((mode) =>
    tokens.includes(mode),
  ).join(" ");
  return canonical === value;
}, "trigger 只能是 auto 或 hover/gyro/scroll 规范顺序组合");

const parallaxTriggerTargetSchema = z.enum(["self", "document"]);
const parallaxIdleSchema = z.enum(["none", "sway"]);
const parallaxZoomSchema = z.enum(["auto", "fixed", "none"]);
const parallaxFocusBlurOnSchema = z.enum(["always", "hover"]);
const parallaxLayerSchema = z.enum([
  "image",
  "foreground",
  "flat",
  "background",
]);
export type ParallaxLayer = z.infer<typeof parallaxLayerSchema>;
/** `<img-auto-parallax>` 实际生效的渲染后端（data-renderer / stats.renderer）。 */
export type ParallaxActiveRenderer = "webgpu" | "webgl" | "static";

/** 照片视差可调参数（null = 取应用默认 DEFAULT_PARALLAX_PARAMS）。 */
export const photoParallaxSchema = z.object({
  strength: z.number().nullable(),
  focusDepth: z.number().nullable(),
  smoothing: z.number().nullable(),
  trigger: parallaxTriggerSchema.nullable(),
  triggerTarget: parallaxTriggerTargetSchema.nullable(),
  idle: parallaxIdleSchema.nullable(),
  multiplierX: z.number().nullable(),
  multiplierY: z.number().nullable(),
  zoom: parallaxZoomSchema.nullable(),
  focusBlur: z.number().nullable(),
  focusBlurOn: parallaxFocusBlurOnSchema.nullable(),
  disabled: z.boolean().nullable(),
  cutoff: z.number().min(0).max(1).nullable().optional(),
  layer: parallaxLayerSchema.nullable().optional(),
  layered: z.boolean().nullable().optional(),
});
export type PhotoParallax = z.infer<typeof photoParallaxSchema>;

/** PATCH 内部形状：15 键全部可选可 null（值域校验带范围提示）。 */
export const photoParallaxUpdateSchema = z.object({
  strength: z
    .number()
    .min(0, "strength 范围 0–0.3")
    .max(0.3, "strength 范围 0–0.3")
    .nullable()
    .optional(),
  focusDepth: z
    .number()
    .min(0, "focusDepth 范围 0–1")
    .max(1, "focusDepth 范围 0–1")
    .nullable()
    .optional(),
  smoothing: z
    .number()
    .min(0, "smoothing 范围 0–800")
    .max(800, "smoothing 范围 0–800")
    .nullable()
    .optional(),
  trigger: parallaxTriggerSchema.nullable().optional(),
  triggerTarget: parallaxTriggerTargetSchema.nullable().optional(),
  idle: parallaxIdleSchema.nullable().optional(),
  multiplierX: z
    .number()
    .min(-2, "multiplierX 范围 -2–2")
    .max(2, "multiplierX 范围 -2–2")
    .nullable()
    .optional(),
  multiplierY: z
    .number()
    .min(-2, "multiplierY 范围 -2–2")
    .max(2, "multiplierY 范围 -2–2")
    .nullable()
    .optional(),
  zoom: parallaxZoomSchema.nullable().optional(),
  focusBlur: z
    .number()
    .min(0, "focusBlur 范围 0–1")
    .max(1, "focusBlur 范围 0–1")
    .nullable()
    .optional(),
  focusBlurOn: parallaxFocusBlurOnSchema.nullable().optional(),
  disabled: z.boolean().nullable().optional(),
  cutoff: z
    .number()
    .min(0, "cutoff 范围 0–1")
    .max(1, "cutoff 范围 0–1")
    .nullable()
    .optional(),
  layer: parallaxLayerSchema.nullable().optional(),
  layered: z.boolean().nullable().optional(),
});
export type PhotoParallaxUpdate = z.infer<typeof photoParallaxUpdateSchema>;

/** 逐键取默认值后的 15 项实际生效参数。 */
export type ResolvedPhotoParallax = {
  [K in keyof PhotoParallax]-?: NonNullable<PhotoParallax[K]>;
};

/** 应用默认（组件 0.3.3 DEFAULTS；用户指定 idle 默认 sway）。 */
export const DEFAULT_PARALLAX_PARAMS: ResolvedPhotoParallax = {
  strength: 0.03,
  focusDepth: 0.5,
  smoothing: 150,
  trigger: "auto",
  triggerTarget: "self",
  idle: "sway",
  multiplierX: 1,
  multiplierY: 1,
  zoom: "auto",
  focusBlur: 0,
  focusBlurOn: "always",
  disabled: false,
  cutoff: 0.6,
  layer: "image",
  layered: false,
};

/** 稀疏参数逐键 `??` 合并默认值（0 / false 是合法值，不能用 `||`）。 */
export function resolvePhotoParallax(
  params?: Partial<PhotoParallax> | null,
): ResolvedPhotoParallax {
  return {
    strength: params?.strength ?? DEFAULT_PARALLAX_PARAMS.strength,
    focusDepth: params?.focusDepth ?? DEFAULT_PARALLAX_PARAMS.focusDepth,
    smoothing: params?.smoothing ?? DEFAULT_PARALLAX_PARAMS.smoothing,
    trigger: params?.trigger ?? DEFAULT_PARALLAX_PARAMS.trigger,
    triggerTarget:
      params?.triggerTarget ?? DEFAULT_PARALLAX_PARAMS.triggerTarget,
    idle: params?.idle ?? DEFAULT_PARALLAX_PARAMS.idle,
    multiplierX: params?.multiplierX ?? DEFAULT_PARALLAX_PARAMS.multiplierX,
    multiplierY: params?.multiplierY ?? DEFAULT_PARALLAX_PARAMS.multiplierY,
    zoom: params?.zoom ?? DEFAULT_PARALLAX_PARAMS.zoom,
    focusBlur: params?.focusBlur ?? DEFAULT_PARALLAX_PARAMS.focusBlur,
    focusBlurOn: params?.focusBlurOn ?? DEFAULT_PARALLAX_PARAMS.focusBlurOn,
    disabled: params?.disabled ?? DEFAULT_PARALLAX_PARAMS.disabled,
    cutoff: params?.cutoff ?? 0.6,
    layer: params?.layer ?? "image",
    layered: params?.layered ?? false,
  };
}

/**
 * 非 image 图层仅在 WebGPU 实际就绪且未禁用时生效；无 WebGPU / WebGL 回退 /
 * 未就绪 / disabled / foreground 无独立静态回退时一律回退 image 层，保证照片正常显示。
 */
export function effectiveParallaxLayer(
  desired: ParallaxLayer | null | undefined,
  activeRenderer: ParallaxActiveRenderer | null | undefined,
  disabled = false,
): ParallaxLayer {
  const layer = desired ?? "image";
  if (disabled || layer === "image") {
    return "image";
  }
  return activeRenderer === "webgpu" ? layer : "image";
}

/**
 * 从组件 data-state 与 data-renderer（或 stats.renderer）判定当前渲染后端；
 * 非 ready（loading/static/error/unsupported）或禁用时均回落 static。
 */
export function parallaxActiveRenderer(
  state: string | null | undefined,
  renderer: string | null | undefined,
  disabled = false,
): ParallaxActiveRenderer {
  if (disabled || state !== "ready") {
    return "static";
  }
  if (renderer === "webgpu") {
    return "webgpu";
  }
  if (renderer === "webgl") {
    return "webgl";
  }
  return "static";
}

/** 锁屏叠层底层可选值：background 按各自深度移动，flat 与前景同步移动。 */
export type ParallaxStackBase = "background" | "flat";

/** 叠层模式底层：flat 保留，其余（image/foreground/缺省）归一为 background。 */
export function parallaxStackBase(
  layer: ParallaxLayer | null | undefined,
): ParallaxStackBase {
  return layer === "flat" ? "flat" : "background";
}

/** 渲染图层计划：单元素单层，或锁屏叠层（底层 + 内容 + 前景）。 */
export type ParallaxLayerPlan =
  | { mode: "single"; layer: ParallaxLayer }
  | { mode: "stack"; base: ParallaxStackBase };

/**
 * 解析渲染图层计划：
 * - `layered` 开启且已确认 WebGPU 就绪（未禁用）→ 锁屏叠层（底层 background/flat）；
 * - 叠层未确认（loading/WebGL/static/无 WebGPU）或未开启 → 单元素，
 *   非 image 层按 `effectiveParallaxLayer` 门控，叠层未就绪一律回退 image 层。
 */
export function resolveParallaxLayerPlan(
  params:
    | Partial<Pick<PhotoParallax, "layered" | "layer" | "disabled">>
    | null
    | undefined,
  renderer: {
    activeRenderer?: ParallaxActiveRenderer | null;
    webgpuConfirmed?: boolean;
  } = {},
): ParallaxLayerPlan {
  const layer = params?.layer ?? "image";
  const disabled = params?.disabled === true;
  if (params?.layered === true) {
    if (!disabled && renderer.webgpuConfirmed === true) {
      return { mode: "stack", base: parallaxStackBase(layer) };
    }
    return { mode: "single", layer: "image" };
  }
  return {
    mode: "single",
    layer: effectiveParallaxLayer(layer, renderer.activeRenderer, disabled),
  };
}

/**
 * EXIF 摘要行（相机 · 镜头 · 焦距 · 光圈 · 快门 · ISO）；
 * 无有效字段返回 null。公开端与后台视差内容层共用。
 */
export function formatExifLine(
  exif: Record<string, unknown> | null | undefined,
): string | null {
  if (!exif) {
    return null;
  }
  const parts = [
    exif.camera,
    exif.lens,
    exif.focalLength,
    exif.aperture,
    exif.shutter,
    typeof exif.iso === "number" ? `ISO ${exif.iso}` : null,
  ].filter((part): part is string => typeof part === "string" && part !== "");
  return parts.join(" · ") || null;
}

/** 解析 DB JSONB 稀疏参数：非对象 → {}；逐键校验，合法键保留，非法 / 未知键丢弃。 */
export function parseStoredParallax(value: unknown): PhotoParallaxUpdate {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  const record = value as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const [key, schema] of Object.entries(photoParallaxUpdateSchema.shape)) {
    if (!Object.hasOwn(record, key)) {
      continue;
    }
    const parsed = schema.safeParse(record[key]);
    if (parsed.success && parsed.data !== undefined) {
      result[key] = parsed.data;
    }
  }
  return result as PhotoParallaxUpdate;
}

/**
 * 合并存储的稀疏参数与 PATCH：
 * null → null（全部恢复默认）；对象逐键 undefined 跳过 / null 删除 / 值写入；
 * 结果空对象 → null。
 */
export function mergeStoredParallax(
  current: unknown,
  patch: PhotoParallaxUpdate | null,
): PhotoParallaxUpdate | null {
  if (patch === null) {
    return null;
  }
  const next: Record<string, unknown> = { ...parseStoredParallax(current) };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) {
      continue;
    }
    if (value === null) {
      delete next[key];
    } else {
      next[key] = value;
    }
  }
  return Object.keys(next).length === 0 ? null : (next as PhotoParallaxUpdate);
}

/**
 * 后台照片视图。照片独立于专辑（ADR 0006）：albums 为成员关系摘要
 * （一张照片可属多个专辑，也可不属于任何专辑）；排序是成员关系的属性，
 * 不在照片上。exif 不含 GPS。
 */
export const photoSchema = z.object({
  id: z.string(),
  publicId: z.string(),
  albums: z.array(
    z.object({ id: z.string(), publicId: z.string(), title: z.string() }),
  ),
  title: z.string().nullable(),
  caption: z.string().nullable(),
  originalKey: z.string(),
  sha256: z.string(),
  width: z.number().int(),
  height: z.number().int(),
  exif: z.record(z.string(), z.unknown()).nullable(),
  renditions: z.array(photoRenditionSchema),
  /** 归属租户（ADR 0008：照片归属租户创建后不可变）。 */
  tenantId: z.string(),
  /** 归属租户名（= 所有者用户名；超管视图展示所有者标识用）。 */
  ownerUsername: z.string(),
  /** 归属租户昵称（ADR 0008 修订；null 表示未设置，展示回落用户名）。 */
  ownerNickname: z.string().nullable(),
  /** 深度图预计算状态（未入队/历史照片为 null）。 */
  depth: photoDepthSchema.nullable(),
  /** 视差可调参数（后台视图恒为对象，值可为 null = 组件默认）。 */
  parallax: photoParallaxSchema,
  tags: z.array(tagSchema),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Photo = z.infer<typeof photoSchema>;

export const updatePhotoInputSchema = z.object({
  title: z.string().max(200, "标题最长 200 字").nullable().optional(),
  caption: z.string().max(2000, "说明最长 2000 字").nullable().optional(),
  /** undefined 不改；null 全部重置为默认；对象里给出的键才改（值 null 表示重置该项）。 */
  parallax: photoParallaxUpdateSchema.nullable().optional(),
});
export type UpdatePhotoInput = z.infer<typeof updatePhotoInputSchema>;

export const setPhotoTagsInputSchema = z.object({
  names: z
    .array(z.string().min(1, "标签不能为空").max(50, "标签最长 50 字"))
    .max(50, "一张照片最多 50 个标签"),
});
export type SetPhotoTagsInput = z.infer<typeof setPhotoTagsInputSchema>;

export const batchDeletePhotosInputSchema = z.object({
  photoIds: z.array(z.string().min(1)).min(1, "至少选择一张照片"),
});
export type BatchDeletePhotosInput = z.infer<
  typeof batchDeletePhotosInputSchema
>;

/** 批量深度图入队模式：pending=缺失或失败；failed=仅失败；all=全部强制重算。 */
export const batchRebuildDepthModeSchema = z.enum(["pending", "failed", "all"]);
export type BatchRebuildDepthMode = z.infer<typeof batchRebuildDepthModeSchema>;

/** 单次批量重算深度图最多入队的照片数（API 与 schema 共用，避免多处字面量漂移）。 */
export const MAX_DEPTH_BATCH = 500;

/** 批量回填/重试/重算深度图（管理端 rebuild-depth/batch；albumId 与 photoIds 互斥，都不给 = 全库）。 */
export const batchRebuildDepthInputSchema = z
  .object({
    albumId: z.string().min(1, "专辑 ID 不能为空").optional(),
    photoIds: z
      .array(z.string().min(1, "照片 ID 不能为空"))
      .min(1, "至少选择一张照片")
      .max(MAX_DEPTH_BATCH, `单次最多 ${MAX_DEPTH_BATCH} 张照片`)
      .optional(),
    mode: batchRebuildDepthModeSchema.default("pending"),
  })
  .refine(
    (value) => !(value.albumId !== undefined && value.photoIds !== undefined),
    { message: "albumId 与 photoIds 不能同时提供" },
  );
export type BatchRebuildDepthInput = z.infer<
  typeof batchRebuildDepthInputSchema
>;

/** 批量重算深度图结果计数（允许部分失败，HTTP 200 返回计数）。 */
export const batchRebuildDepthResultSchema = z.object({
  queued: z.number().int().min(0),
  failed: z.number().int().min(0),
  skipped: z.number().int().min(0),
  remaining: z.number().int().min(0),
});
export type BatchRebuildDepthResult = z.infer<
  typeof batchRebuildDepthResultSchema
>;
