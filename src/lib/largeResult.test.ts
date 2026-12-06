import { afterEach, describe, expect, it, vi } from "vitest";
import { ask } from "@tauri-apps/plugin-dialog";
import { LARGE_COPY_BYTES, confirmLargeResultRead } from "./largeResult";

vi.mock("@tauri-apps/plugin-dialog", async () => {
  const actual = await vi.importActual<typeof import("@tauri-apps/plugin-dialog")>(
    "@tauri-apps/plugin-dialog",
  );
  return { ...actual, ask: vi.fn().mockResolvedValue(true) };
});

afterEach(() => {
  vi.mocked(ask).mockReset();
  vi.mocked(ask).mockResolvedValue(true);
});

describe("confirmLargeResultRead", () => {
  it("非截断或小于阈值时直接允许", async () => {
    await expect(
      confirmLargeResultRead({
        truncated: false,
        size_bytes: 20 * 1024 * 1024,
      }),
    ).resolves.toBe(true);
    await expect(
      confirmLargeResultRead({
        truncated: true,
        size_bytes: LARGE_COPY_BYTES - 1,
      }),
    ).resolves.toBe(true);
    expect(ask).not.toHaveBeenCalled();
  });

  it("大于等于阈值时由用户确认", async () => {
    vi.mocked(ask)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    const record = { truncated: true, size_bytes: LARGE_COPY_BYTES };
    await expect(confirmLargeResultRead(record)).resolves.toBe(false);
    await expect(confirmLargeResultRead(record)).resolves.toBe(true);
    expect(ask).toHaveBeenCalledTimes(2);
  });
});
