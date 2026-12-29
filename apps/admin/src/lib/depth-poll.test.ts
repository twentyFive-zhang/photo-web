import { describe, expect, test } from "bun:test";
import type { DepthStatus } from "@photo/shared";
import {
  ACTIVE_POLL_INTERVAL_MS,
  PROBE_INTERVAL_MS,
} from "../features/albums/import-poll";
import {
  createDepthPollTimer,
  type DepthPhotoLike,
  hasActiveDepth,
  nextDepthPollInterval,
  summarizeDepths,
} from "./depth-poll";

/**
 * 专辑深度图进度轮询单测（JIANGLIUER-528 M4）：
 * 汇总计数（含 depth=null 未生成）、在途判定、2s 活跃轮询 / 连续失败 3 次退避
 * 60s 探测 / 终态停止（与导入横幅 import-poll 同一节奏）。
 */

function makePhoto(depth: DepthStatus | null): DepthPhotoLike {
  return { depth: depth === null ? null : { status: depth } };
}

describe("summarizeDepths", () => {
  test("空列表全零", () => {
    expect(summarizeDepths([])).toEqual({
      total: 0,
      ready: 0,
      queued: 0,
      processing: 0,
      failed: 0,
      missing: 0,
    });
  });

  test("混合状态与 null（未生成）正确计数", () => {
    const photos = [
      makePhoto(null),
      makePhoto("READY"),
      makePhoto("READY"),
      makePhoto("QUEUED"),
      makePhoto("PROCESSING"),
      makePhoto("FAILED"),
    ];
    expect(summarizeDepths(photos)).toEqual({
      total: 6,
      ready: 2,
      queued: 1,
      processing: 1,
      failed: 1,
      missing: 1,
    });
  });

  test("全部就绪", () => {
    expect(summarizeDepths([makePhoto("READY"), makePhoto("READY")])).toEqual({
      total: 2,
      ready: 2,
      queued: 0,
      processing: 0,
      failed: 0,
      missing: 0,
    });
  });
});

describe("hasActiveDepth", () => {
  test("QUEUED / PROCESSING 视为在途", () => {
    expect(hasActiveDepth([makePhoto("QUEUED")])).toBe(true);
    expect(hasActiveDepth([makePhoto("PROCESSING")])).toBe(true);
    expect(hasActiveDepth([makePhoto("READY"), makePhoto("PROCESSING")])).toBe(
      true,
    );
  });

  test("READY / FAILED / null / 空列表无在途任务", () => {
    expect(hasActiveDepth([])).toBe(false);
    expect(hasActiveDepth([makePhoto("READY")])).toBe(false);
    expect(hasActiveDepth([makePhoto("FAILED")])).toBe(false);
    expect(hasActiveDepth([makePhoto(null)])).toBe(false);
  });
});

describe("nextDepthPollInterval", () => {
  test("有在途任务正常 2s 轮询", () => {
    expect(nextDepthPollInterval([makePhoto("QUEUED")], 0)).toBe(
      ACTIVE_POLL_INTERVAL_MS,
    );
    expect(nextDepthPollInterval([makePhoto("PROCESSING")], 0)).toBe(
      ACTIVE_POLL_INTERVAL_MS,
    );
  });

  test("连续失败未达阈值仍保持 2s", () => {
    expect(nextDepthPollInterval([makePhoto("PROCESSING")], 1)).toBe(
      ACTIVE_POLL_INTERVAL_MS,
    );
    expect(nextDepthPollInterval([makePhoto("PROCESSING")], 2)).toBe(
      ACTIVE_POLL_INTERVAL_MS,
    );
  });

  test("连续失败达阈值退避为 60s 探测", () => {
    expect(nextDepthPollInterval([makePhoto("PROCESSING")], 3)).toBe(
      PROBE_INTERVAL_MS,
    );
    expect(nextDepthPollInterval([makePhoto("QUEUED")], 10)).toBe(
      PROBE_INTERVAL_MS,
    );
  });

  test("无在途任务停止轮询——即使此前连续失败", () => {
    for (const status of ["READY", "FAILED", null] as const) {
      expect(nextDepthPollInterval([makePhoto(status)], 0)).toBe(false);
      expect(nextDepthPollInterval([makePhoto(status)], 10)).toBe(false);
    }
  });

  test("无数据或空列表不轮询（含首次加载即失败）", () => {
    expect(nextDepthPollInterval(undefined, 0)).toBe(false);
    expect(nextDepthPollInterval(undefined, 10)).toBe(false);
    expect(nextDepthPollInterval([], 10)).toBe(false);
  });

  test("列表中任一在途即维持轮询", () => {
    const photos = [
      makePhoto("READY"),
      makePhoto("FAILED"),
      makePhoto("QUEUED"),
    ];
    expect(nextDepthPollInterval(photos, 0)).toBe(ACTIVE_POLL_INTERVAL_MS);
    expect(nextDepthPollInterval(photos, 3)).toBe(PROBE_INTERVAL_MS);
  });
});

describe("createDepthPollTimer", () => {
  test("连续失败 3 次后退避，退避中仍失败维持 60s，任一次成功恢复 2s", () => {
    const tick = createDepthPollTimer();
    const active = [makePhoto("PROCESSING")];
    expect(tick({ data: active, errorUpdatedAt: 0, dataUpdatedAt: 100 })).toBe(
      ACTIVE_POLL_INTERVAL_MS,
    );
    expect(
      tick({ data: active, errorUpdatedAt: 200, dataUpdatedAt: 100 }),
    ).toBe(ACTIVE_POLL_INTERVAL_MS);
    expect(
      tick({ data: active, errorUpdatedAt: 300, dataUpdatedAt: 100 }),
    ).toBe(ACTIVE_POLL_INTERVAL_MS);
    // 第 3 次失败 → 退避
    expect(
      tick({ data: active, errorUpdatedAt: 400, dataUpdatedAt: 100 }),
    ).toBe(PROBE_INTERVAL_MS);
    // 退避探测仍失败 → 维持 60s
    expect(
      tick({ data: active, errorUpdatedAt: 500, dataUpdatedAt: 100 }),
    ).toBe(PROBE_INTERVAL_MS);
    // 成功一次 → 计数归零 → 恢复 2s
    expect(
      tick({ data: active, errorUpdatedAt: 500, dataUpdatedAt: 600 }),
    ).toBe(ACTIVE_POLL_INTERVAL_MS);
  });

  test("退避中探测成功且全部到达终态 → 停止轮询", () => {
    const tick = createDepthPollTimer();
    const active = [makePhoto("QUEUED")];
    expect(tick({ data: active, errorUpdatedAt: 0, dataUpdatedAt: 100 })).toBe(
      ACTIVE_POLL_INTERVAL_MS,
    );
    expect(
      tick({ data: active, errorUpdatedAt: 200, dataUpdatedAt: 100 }),
    ).toBe(ACTIVE_POLL_INTERVAL_MS);
    expect(
      tick({ data: active, errorUpdatedAt: 300, dataUpdatedAt: 100 }),
    ).toBe(ACTIVE_POLL_INTERVAL_MS);
    expect(
      tick({ data: active, errorUpdatedAt: 400, dataUpdatedAt: 100 }),
    ).toBe(PROBE_INTERVAL_MS);
    expect(
      tick({
        data: [makePhoto("READY"), makePhoto("FAILED")],
        errorUpdatedAt: 400,
        dataUpdatedAt: 500,
      }),
    ).toBe(false);
  });

  test("状态未推进的重复回调不重复计数", () => {
    const tick = createDepthPollTimer();
    const active = [makePhoto("PROCESSING")];
    expect(tick({ data: active, errorUpdatedAt: 0, dataUpdatedAt: 100 })).toBe(
      ACTIVE_POLL_INTERVAL_MS,
    );
    expect(
      tick({ data: active, errorUpdatedAt: 200, dataUpdatedAt: 100 }),
    ).toBe(ACTIVE_POLL_INTERVAL_MS);
    // 同一 errorUpdatedAt 重复回调不累计
    expect(
      tick({ data: active, errorUpdatedAt: 200, dataUpdatedAt: 100 }),
    ).toBe(ACTIVE_POLL_INTERVAL_MS);
    expect(
      tick({ data: active, errorUpdatedAt: 300, dataUpdatedAt: 100 }),
    ).toBe(ACTIVE_POLL_INTERVAL_MS);
    expect(
      tick({ data: active, errorUpdatedAt: 400, dataUpdatedAt: 100 }),
    ).toBe(PROBE_INTERVAL_MS);
  });
});
