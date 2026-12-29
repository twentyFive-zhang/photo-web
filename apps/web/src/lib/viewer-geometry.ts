/** 视口坐标系中的矩形（getBoundingClientRect 形状子集）。 */
export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** 视口坐标系中的点（clientX/clientY）。 */
export interface Point {
  x: number;
  y: number;
}

/** 主键按下到抬起允许的最大位移（px）；超过视为拖拽/滑动，不触发空白关闭。 */
export const CLICK_MOVE_THRESHOLD_PX = 6;

/** 交互控件选择器：点击落在这些元素（含子树）上不触发空白关闭。 */
export const INTERACTIVE_SELECTOR =
  'button,a,input,textarea,select,[role="button"],[role="slider"]';

function isPositive(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/**
 * 按 object-contain 计算图片在容器内的实际渲染矩形（居中、等比缩放）。
 * 图片或容器尺寸任一无效时退化为容器矩形本身：仅外圈 padding/背景可关闭。
 */
export function containedPhotoRect(
  container: Rect,
  imageWidth?: number | null,
  imageHeight?: number | null,
): Rect {
  if (
    !isPositive(container.width) ||
    !isPositive(container.height) ||
    !isPositive(imageWidth) ||
    !isPositive(imageHeight)
  ) {
    return { ...container };
  }
  const scale = Math.min(
    container.width / imageWidth,
    container.height / imageHeight,
  );
  const width = imageWidth * scale;
  const height = imageHeight * scale;
  return {
    left: container.left + (container.width - width) / 2,
    top: container.top + (container.height - height) / 2,
    width,
    height,
  };
}

/** 点是否在矩形内（含边界）。 */
export function isPointInRect(point: Point, rect: Rect): boolean {
  return (
    point.x >= rect.left &&
    point.x <= rect.left + rect.width &&
    point.y >= rect.top &&
    point.y <= rect.top + rect.height
  );
}

/** 点击点是否落在实际渲染的照片矩形内（照片本体不触发关闭）。 */
export function isClickOnPhoto(
  container: Rect,
  point: Point,
  imageWidth?: number | null,
  imageHeight?: number | null,
): boolean {
  return isPointInRect(
    point,
    containedPhotoRect(container, imageWidth, imageHeight),
  );
}

/**
 * 目标是否落在交互控件（或其子树）内。
 * 只依赖 closest 方法，不直接引用 DOM 全局，便于在无 DOM 环境下单测。
 */
export function isInteractiveTarget(
  target: EventTarget | null,
  extraSelector?: string,
): boolean {
  if (target === null || typeof target !== "object") return false;
  const closest = (target as { closest?: (selector: string) => unknown })
    .closest;
  if (typeof closest !== "function") return false;
  const selector = extraSelector
    ? `${INTERACTIVE_SELECTOR},${extraSelector}`
    : INTERACTIVE_SELECTOR;
  return Boolean(closest.call(target, selector));
}

/** 指针位移是否仍在点击阈值内（未记录起点或位移过大都视为非点击）。 */
export function isClickWithinThreshold(
  start: Point | null,
  end: Point,
  threshold = CLICK_MOVE_THRESHOLD_PX,
): boolean {
  if (!start) return false;
  return Math.hypot(end.x - start.x, end.y - start.y) <= threshold;
}

export interface BlankClickInput {
  /** click 事件目标（用于排除交互控件）。 */
  target: EventTarget | null;
  /** 主键 pointerdown 起点；null 表示没有有效起点（不关闭）。 */
  pointerStart: Point | null;
  /** click 事件坐标。 */
  point: Point;
  /** 当前激活照片的容器（通常是 object-contain 图片元素/内容盒）rect。 */
  containerRect: Rect | null;
  imageWidth?: number | null;
  imageHeight?: number | null;
  button?: number;
  defaultPrevented?: boolean;
  extraInteractiveSelector?: string;
}

/**
 * 是否应把这次点击当作「点击空白」关闭查看器：
 * 主键、未被默认阻止、位移在阈值内、起点与点击点都在渲染照片矩形外、
 * 且不在交互控件上。尺寸缺失时退化为仅容器外圈（padding/背景）可关闭。
 */
export function shouldCloseOnBlankClick(input: BlankClickInput): boolean {
  if (input.defaultPrevented) return false;
  if ((input.button ?? 0) !== 0) return false;
  if (isInteractiveTarget(input.target, input.extraInteractiveSelector)) {
    return false;
  }
  if (!isClickWithinThreshold(input.pointerStart, input.point)) return false;
  if (!input.containerRect || !input.pointerStart) return false;
  const photoRect = containedPhotoRect(
    input.containerRect,
    input.imageWidth,
    input.imageHeight,
  );
  return (
    !isPointInRect(input.pointerStart, photoRect) &&
    !isPointInRect(input.point, photoRect)
  );
}
