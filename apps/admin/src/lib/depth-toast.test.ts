import { describe, expect, test } from "bun:test";
import { MAX_DEPTH_BATCH } from "@photo/shared";
import {
  batchSelectionAction,
  buildBatchDepthToast,
  sliceDepthBatch,
  withDepthBatchOverflow,
} from "./depth-toast";

/**
 * 批量深度入队结果文案与本地截断溢出单测（JIANGLIUER-545 M5）：
 * 照片库与专辑详情共用同一套 toast 语义；目标超过 500 张时截断前 500，
 * 溢出并入 remaining 以免误清空选择。
 */

function result(
  overrides: Partial<{
    queued: number;
    failed: number;
    skipped: number;
    remaining: number;
  }> = {},
) {
  return { queued: 0, failed: 0, skipped: 0, remaining: 0, ...overrides };
}

describe("buildBatchDepthToast", () => {
  test("全部入队成功 → success", () => {
    expect(buildBatchDepthToast(result({ queued: 3 }))).toEqual({
      level: "success",
      message: "已入队 3 张深度图",
    });
  });

  test("部分失败 + 剩余 → success 含失败与剩余提示", () => {
    expect(
      buildBatchDepthToast(result({ queued: 2, failed: 1, remaining: 4 })),
    ).toEqual({
      level: "success",
      message: "已入队 2 张深度图，1 张入队失败，还有 4 张未入队，可再次点击",
    });
  });

  test("全部失败 → error 含剩余提示", () => {
    expect(buildBatchDepthToast(result({ failed: 2, remaining: 1 }))).toEqual({
      level: "error",
      message: "2 张入队失败，还有 1 张未入队，可再次点击",
    });
  });

  test("仅剩余（无入队无失败）→ info", () => {
    expect(buildBatchDepthToast(result({ remaining: 5 }))).toEqual({
      level: "info",
      message: "还有 5 张未入队，可再次点击",
    });
  });

  test("空结果 → info 无需要处理", () => {
    expect(buildBatchDepthToast(result())).toEqual({
      level: "info",
      message: "没有需要处理的照片",
    });
  });
});

describe("sliceDepthBatch / withDepthBatchOverflow", () => {
  test("不超过上限原样返回，无溢出", () => {
    const ids = ["p1", "p2", "p3"];
    expect(sliceDepthBatch(ids)).toEqual({ photoIds: ids, overflow: 0 });
  });

  test("恰好 500 张无溢出，501 张截断前 500 张且 overflow=1", () => {
    const ids = Array.from({ length: MAX_DEPTH_BATCH }, (_, i) => `p-${i}`);
    expect(sliceDepthBatch(ids)).toEqual({ photoIds: ids, overflow: 0 });

    const more = [...ids, "p-extra"];
    const sliced = sliceDepthBatch(more);
    expect(sliced.photoIds).toEqual(ids);
    expect(sliced.overflow).toBe(1);
  });

  test("溢出并入服务端 remaining；无溢出保持原对象", () => {
    const base = result({ queued: 500, remaining: 2 });
    expect(withDepthBatchOverflow(base, 3)).toEqual({
      queued: 500,
      failed: 0,
      skipped: 0,
      remaining: 5,
    });
    expect(withDepthBatchOverflow(base, 0)).toBe(base);
  });

  test("溢出并入后 toast 文案包含总未入队数", () => {
    const merged = withDepthBatchOverflow(
      result({ queued: 500, remaining: 1 }),
      4,
    );
    expect(buildBatchDepthToast(merged)).toEqual({
      level: "success",
      message: "已入队 500 张深度图，还有 5 张未入队，可再次点击",
    });
  });
});

describe("batchSelectionAction", () => {
  const sent = ["p-0", "p-1"];

  test("全部成功且无溢出 → clear；有失败/服务端剩余 → keep", () => {
    expect(batchSelectionAction(sent, result({ queued: 2 }), 0)).toEqual({
      type: "clear",
    });
    expect(
      batchSelectionAction(sent, result({ queued: 1, failed: 1 }), 0),
    ).toEqual({ type: "keep" });
    expect(
      batchSelectionAction(sent, result({ queued: 2, remaining: 1 }), 0),
    ).toEqual({ type: "keep" });
    expect(batchSelectionAction(sent, result({ failed: 1 }), 3)).toEqual({
      type: "keep",
    });
  });

  test("无失败/剩余但本地溢出 → 移除已发送批次，保留尾部", () => {
    expect(batchSelectionAction(sent, result({ queued: 2 }), 3)).toEqual({
      type: "remove",
      ids: sent,
    });
  });

  test("连续点击 >500：每批移除已发送 500、保留尾部，最后一批清空", () => {
    const selectedIds = Array.from({ length: 1200 }, (_, i) => `p-${i}`);
    let selection = [...selectedIds];
    const batchSizes: number[] = [];
    const toastRemaining: number[] = [];
    let clicks = 0;

    while (selection.length > 0 && clicks < 5) {
      clicks += 1;
      const { photoIds, overflow } = sliceDepthBatch(selection);
      batchSizes.push(photoIds.length);
      const serviceResult = result({ queued: photoIds.length });
      const toastResult = withDepthBatchOverflow(serviceResult, overflow);
      if (toastResult.remaining > 0) {
        toastRemaining.push(toastResult.remaining);
      }
      const action = batchSelectionAction(photoIds, serviceResult, overflow);
      if (action.type === "clear") {
        selection = [];
      } else if (action.type === "remove") {
        const remove = new Set(action.ids);
        selection = selection.filter((id) => !remove.has(id));
        expect(selection[0]).toBe(`p-${clicks * MAX_DEPTH_BATCH}`);
      }
    }

    expect(clicks).toBe(3);
    expect(batchSizes).toEqual([500, 500, 200]);
    expect(toastRemaining).toEqual([700, 200]);
    expect(selection).toHaveLength(0);
  });
});
