import { describe, expect, test } from "bun:test";
import {
  CLICK_MOVE_THRESHOLD_PX,
  containedPhotoRect,
  isClickOnPhoto,
  isClickWithinThreshold,
  isInteractiveTarget,
  isPointInRect,
  shouldCloseOnBlankClick,
} from "./viewer-geometry";

/**
 * 查看器空白点击关闭几何单测（JIANGLIUER-545 M5）：
 * object-contain 实际渲染矩形（letterbox/pillarbox）、交互控件排除、
 * 主键与位移阈值保护、取不到图片尺寸时退化为仅容器外圈可关闭。
 */

const CONTAINER = { left: 100, top: 50, width: 400, height: 400 };

function fakeTarget(parts: string[]): EventTarget {
  return {
    closest: (selector: string) =>
      parts.some((part) => selector.includes(part)) ? {} : null,
  } as unknown as EventTarget;
}

describe("containedPhotoRect", () => {
  test("宽图在方形容器内上下留黑边（letterbox）", () => {
    // 2:1 图放进 400x400 容器 → 400x200，垂直居中 top=150
    expect(containedPhotoRect(CONTAINER, 1600, 800)).toEqual({
      left: 100,
      top: 150,
      width: 400,
      height: 200,
    });
  });

  test("竖图在方形容器内左右留黑边（pillarbox）", () => {
    // 1:2 图放进 400x400 容器 → 200x400，水平居中 left=200
    expect(containedPhotoRect(CONTAINER, 800, 1600)).toEqual({
      left: 200,
      top: 50,
      width: 200,
      height: 400,
    });
  });

  test("与容器同比例铺满容器", () => {
    expect(containedPhotoRect(CONTAINER, 1200, 1200)).toEqual(CONTAINER);
  });

  test("图片宽高缺失/无效时退化为容器矩形", () => {
    for (const [width, height] of [
      [undefined, undefined],
      [0, 100],
      [100, 0],
      [-5, 100],
      [Number.NaN, 100],
    ] as const) {
      expect(containedPhotoRect(CONTAINER, width, height)).toEqual(CONTAINER);
    }
  });
});

describe("isPointInRect / isClickOnPhoto", () => {
  test("含边界判定", () => {
    const rect = { left: 10, top: 20, width: 100, height: 50 };
    expect(isPointInRect({ x: 10, y: 20 }, rect)).toBe(true);
    expect(isPointInRect({ x: 110, y: 70 }, rect)).toBe(true);
    expect(isPointInRect({ x: 9.9, y: 20 }, rect)).toBe(false);
    expect(isPointInRect({ x: 110.1, y: 70 }, rect)).toBe(false);
  });

  test("letterbox 黑边不算照片本体，照片内算", () => {
    // 2:1 图：渲染区域 y 150..350
    expect(isClickOnPhoto(CONTAINER, { x: 300, y: 250 }, 1600, 800)).toBe(true);
    expect(isClickOnPhoto(CONTAINER, { x: 300, y: 120 }, 1600, 800)).toBe(
      false,
    );
    expect(isClickOnPhoto(CONTAINER, { x: 300, y: 380 }, 1600, 800)).toBe(
      false,
    );
    // 无尺寸：容器内都视为照片
    expect(isClickOnPhoto(CONTAINER, { x: 300, y: 120 })).toBe(true);
  });
});

describe("isInteractiveTarget / isClickWithinThreshold", () => {
  test("交互控件命中（含额外选择器 aside），普通元素不命中", () => {
    expect(isInteractiveTarget(fakeTarget(["button"]))).toBe(true);
    expect(isInteractiveTarget(fakeTarget(['[role="slider"]']))).toBe(true);
    expect(isInteractiveTarget(fakeTarget([]))).toBe(false);
    expect(isInteractiveTarget(null)).toBe(false);
    expect(isInteractiveTarget({} as EventTarget)).toBe(false);
    expect(isInteractiveTarget(fakeTarget(["aside"]))).toBe(false);
    expect(isInteractiveTarget(fakeTarget(["aside"]), "aside")).toBe(true);
  });

  test("位移阈值：<=6px 算点击，>6px 或缺少起点不算", () => {
    expect(CLICK_MOVE_THRESHOLD_PX).toBe(6);
    expect(isClickWithinThreshold({ x: 0, y: 0 }, { x: 6, y: 0 })).toBe(true);
    expect(isClickWithinThreshold({ x: 0, y: 0 }, { x: 3, y: 4 })).toBe(true);
    expect(isClickWithinThreshold({ x: 0, y: 0 }, { x: 7, y: 0 })).toBe(false);
    expect(isClickWithinThreshold(null, { x: 0, y: 0 })).toBe(false);
  });
});

describe("shouldCloseOnBlankClick", () => {
  const active = fakeTarget([]);
  const blankPoint = { x: 300, y: 120 }; // 2:1 图上方的 letterbox
  const photoPoint = { x: 300, y: 250 };
  const outerPoint = { x: 20, y: 20 }; // 容器（inset 内容盒）之外的 padding/背景

  function base(patch: Partial<Parameters<typeof shouldCloseOnBlankClick>[0]>) {
    return {
      target: active,
      pointerStart: blankPoint,
      point: blankPoint,
      containerRect: CONTAINER,
      imageWidth: 1600,
      imageHeight: 800,
      button: 0,
      defaultPrevented: false,
      ...patch,
    };
  }

  test("点击 letterbox 黑边 / 容器外 padding 关闭", () => {
    expect(shouldCloseOnBlankClick(base({}))).toBe(true);
    expect(
      shouldCloseOnBlankClick(
        base({
          pointerStart: outerPoint,
          point: outerPoint,
        }),
      ),
    ).toBe(true);
  });

  test("点击照片本体不关闭", () => {
    expect(
      shouldCloseOnBlankClick(
        base({ pointerStart: photoPoint, point: photoPoint }),
      ),
    ).toBe(false);
  });

  test("按下在照片上、抬起/点击在空白处也不关闭", () => {
    expect(
      shouldCloseOnBlankClick(
        base({ pointerStart: photoPoint, point: blankPoint }),
      ),
    ).toBe(false);
  });

  test("非主键 / 默认已阻止（拖拽抑制）/ 位移 > 6px 不关闭", () => {
    expect(shouldCloseOnBlankClick(base({ button: 2 }))).toBe(false);
    expect(shouldCloseOnBlankClick(base({ defaultPrevented: true }))).toBe(
      false,
    );
    expect(
      shouldCloseOnBlankClick(
        base({ pointerStart: { x: 300, y: 120 }, point: { x: 300, y: 130 } }),
      ),
    ).toBe(false);
  });

  test("交互控件（button/a/input/… 及额外 aside）不关闭", () => {
    expect(
      shouldCloseOnBlankClick(base({ target: fakeTarget(["button"]) })),
    ).toBe(false);
    expect(
      shouldCloseOnBlankClick(base({ target: fakeTarget(["aside"]) })),
    ).toBe(true);
    expect(
      shouldCloseOnBlankClick(
        base({
          target: fakeTarget(["aside"]),
          extraInteractiveSelector: "aside",
        }),
      ),
    ).toBe(false);
  });

  test("尺寸缺失时退化：容器内 letterbox 不关闭，容器外仍关闭", () => {
    expect(
      shouldCloseOnBlankClick(base({ imageWidth: null, imageHeight: null })),
    ).toBe(false);
    expect(
      shouldCloseOnBlankClick(
        base({
          imageWidth: null,
          imageHeight: null,
          pointerStart: outerPoint,
          point: outerPoint,
        }),
      ),
    ).toBe(true);
  });

  test("无容器或无 pointerdown 起点不关闭", () => {
    expect(shouldCloseOnBlankClick(base({ containerRect: null }))).toBe(false);
    expect(shouldCloseOnBlankClick(base({ pointerStart: null }))).toBe(false);
  });
});
