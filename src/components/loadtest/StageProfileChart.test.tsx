import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { StageProfileChart } from "./StageProfileChart";
import type { LoadStage } from "../../types/loadtest";

function stage(
  duration_secs: number,
  target_vus: number,
  ramp_secs = 0,
): LoadStage {
  return { duration_secs, target_vus, ramp_secs };
}

describe("StageProfileChart", () => {
  it("渲染瞬时阶梯标签", () => {
    const { container } = render(
      <StageProfileChart
        stages={[stage(60, 5), stage(60, 10)]}
        height={80}
      />,
    );
    expect(screen.getByTestId("stage-profile-chart")).toBeInTheDocument();
    expect(screen.getByText("负载曲线")).toBeInTheDocument();
    expect(screen.getByText("S1 · 5 VU")).toBeInTheDocument();
    expect(screen.getByText("S2 · 10 VU")).toBeInTheDocument();
    expect(container.querySelector("polyline")).not.toBeNull();
    expect(screen.getByText("2m")).toBeInTheDocument();
  });

  it("渲染爬坡标签与斜线", () => {
    const { container } = render(
      <StageProfileChart
        stages={[stage(60, 5), stage(60, 10, 10)]}
        height={80}
      />,
    );
    expect(screen.getByText("S2 · 5→10 VU")).toBeInTheDocument();
    const points = container.querySelector("polyline")?.getAttribute("points");
    expect(points).toBeTruthy();
    expect(points?.split(" ").length).toBeGreaterThan(3);
  });

  it("总时长为 0 时显示空态", () => {
    render(<StageProfileChart stages={[stage(0, 5)]} />);
    expect(screen.getByText("暂无阶段")).toBeInTheDocument();
  });
});
