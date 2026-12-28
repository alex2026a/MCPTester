import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { SeriesChart } from "./SeriesChart";
import { buildStageBands } from "./chart";
import type { LoadStage } from "../../types/loadtest";

const stages: LoadStage[] = [
  { duration_secs: 60, target_vus: 5, ramp_secs: 0 },
  { duration_secs: 60, target_vus: 10, ramp_secs: 10 },
];

describe("SeriesChart", () => {
  it("渲染 X/Y 轴、阶段带与阶段标签", () => {
    const { container } = render(
      <SeriesChart
        series={[{ label: "RPS", color: "#0284c7", values: [10, 20, 30] }]}
        times={[0, 60_000, 120_000]}
        xMaxMs={120_000}
        stages={buildStageBands(stages)}
        showStageLabels
        unit="req/s"
      />,
    );

    expect(screen.getByText("0s")).toBeInTheDocument();
    expect(screen.getByText("2m")).toBeInTheDocument();
    expect(screen.getByText("30")).toBeInTheDocument();
    expect(screen.getAllByText("S1 · 5 VU").length).toBeGreaterThan(0);
    expect(screen.getAllByText("S2 · 10 VU").length).toBeGreaterThan(0);
    expect(container.querySelectorAll("rect").length).toBeGreaterThan(0);
    expect(container.querySelector("polyline")).not.toBeNull();
  });

  it("点数超过上限时提示采样", () => {
    const values = Array.from({ length: 400 }, (_, index) => index);
    const times = values.map((_, index) => index * 1000);
    render(
      <SeriesChart
        series={[{ label: "RPS", color: "#0284c7", values }]}
        times={times}
        xMaxMs={400_000}
        unit="req/s"
      />,
    );
    expect(screen.getByText("采样 300 点")).toBeInTheDocument();
  });

  it("超出 X 域的时间被 clamp", () => {
    const { container } = render(
      <SeriesChart
        series={[{ label: "RPS", color: "#0284c7", values: [10, 20, 30] }]}
        times={[0, 3000, 5000]}
        xMaxMs={3000}
        unit="req/s"
      />,
    );
    const points = container.querySelector("polyline")?.getAttribute("points");
    const xs = (points ?? "")
      .split(" ")
      .map((point) => Number(point.split(",")[0]));
    expect(Math.max(...xs)).toBeLessThanOrEqual(100);
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(0);
  });

  it("无数据时显示空态", () => {
    render(
      <SeriesChart series={[{ label: "RPS", color: "#0284c7", values: [] }]} />,
    );
    expect(screen.getByText("暂无数据")).toBeInTheDocument();
  });

  it("VU 单位使用整数刻度并支持虚线目标序列", () => {
    const { container } = render(
      <SeriesChart
        series={[
          {
            label: "目标 VU",
            color: "#94a3b8",
            values: [5, 10],
            dashed: true,
          },
          { label: "活动 VU", color: "#0284c7", values: [3, 8] },
        ]}
        times={[0, 60_000]}
        xMaxMs={60_000}
        unit="VU"
      />,
    );

    const polyline = container.querySelector("polyline");
    expect(polyline).not.toBeNull();
    expect(polyline?.getAttribute("stroke-dasharray")).toBe("4 2");
    expect(container.querySelector(".border-dashed")).not.toBeNull();
    expect(screen.queryByText("2.5")).toBeNull();
    expect(screen.getByText("10")).toBeInTheDocument();
  });

  it("hover 显示时间、序列值与爬坡瞬时目标", () => {
    render(
      <SeriesChart
        series={[{ label: "RPS", color: "#0284c7", values: [10, 20, 30] }]}
        times={[0, 60_000, 120_000]}
        xMaxMs={120_000}
        stages={buildStageBands(stages)}
        showStageLabels
        unit="req/s"
      />,
    );
    const plot = screen.getByTestId("series-chart-plot");
    vi.spyOn(plot, "getBoundingClientRect").mockReturnValue({
      width: 100,
      height: 110,
      left: 0,
      top: 0,
      right: 100,
      bottom: 110,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);

    fireEvent.pointerMove(plot, { clientX: 50 });

    expect(screen.getByText("阶段 2 · 爬坡中 5/10 VU")).toBeInTheDocument();
    expect(screen.getByText("爬坡 10s（5→10 VU）")).toBeInTheDocument();
    expect(screen.getByText("20 req/s")).toBeInTheDocument();

    fireEvent.pointerMove(plot, { clientX: 100 });
    expect(screen.getByText("阶段 2 · 保持 10 VU")).toBeInTheDocument();

    fireEvent.pointerLeave(plot);
    expect(screen.queryByText("20 req/s")).not.toBeInTheDocument();
  });
});
