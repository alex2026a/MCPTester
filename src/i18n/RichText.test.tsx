import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { RichText } from "./RichText";

describe("RichText", () => {
  it("把参数作为 React 节点插入，不执行 HTML", () => {
    const { container } = render(
      <RichText
        id="common.richTextSample"
        values={{ value: "<script>alert(1)</script>" }}
      />,
    );

    expect(container.textContent).toContain("<script>alert(1)</script>");
    expect(container.querySelector("script")).toBeNull();
  });
});
