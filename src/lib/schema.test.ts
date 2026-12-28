import { describe, expect, it } from "vitest";
import {
  buildArgumentsSkeleton,
  buildOptionalArgumentsSkeleton,
  filterKnownTopLevel,
  isCompactField,
  mergeMissingFields,
  normalizeFormLayout,
  parseJsonErrorInfo,
  skeletonForField,
} from "./schema";

describe("filterKnownTopLevel", () => {
  it("无 properties / null Schema 保留全部且不提示", () => {
    expect(filterKnownTopLevel(null, { a: 1 })).toEqual({
      value: { a: 1 },
      dropped: 0,
      unknown: 0,
      disallowsAdditional: false,
    });
    expect(filterKnownTopLevel({ type: "object" }, { a: 1 })).toEqual({
      value: { a: 1 },
      dropped: 0,
      unknown: 0,
      disallowsAdditional: false,
    });
  });

  it("空 properties + 开放 Schema 保留且不提示", () => {
    expect(
      filterKnownTopLevel(
        { type: "object", properties: {}, additionalProperties: true },
        { a: 1 },
      ),
    ).toEqual({
      value: { a: 1 },
      dropped: 0,
      unknown: 0,
      disallowsAdditional: false,
    });
  });

  it("空 properties + additionalProperties:false 保留但标记风险", () => {
    expect(
      filterKnownTopLevel(
        { type: "object", properties: {}, additionalProperties: false },
        { a: 1 },
      ),
    ).toEqual({
      value: { a: 1 },
      dropped: 0,
      unknown: 1,
      disallowsAdditional: true,
    });
  });

  it("非空 properties + additionalProperties:false 丢弃未知字段", () => {
    expect(
      filterKnownTopLevel(
        {
          type: "object",
          properties: { text: { type: "string" } },
          additionalProperties: false,
        },
        { text: "hi", extra: 1 },
      ),
    ).toEqual({
      value: { text: "hi" },
      dropped: 1,
      unknown: 0,
      disallowsAdditional: false,
    });
  });

  it("非空 properties + 开放 Schema 保留并统计未声明字段", () => {
    expect(
      filterKnownTopLevel(
        { type: "object", properties: { text: { type: "string" } } },
        { text: "hi", extra: 1 },
      ),
    ).toEqual({
      value: { text: "hi", extra: 1 },
      dropped: 0,
      unknown: 1,
      disallowsAdditional: false,
    });
  });
});

describe("buildArgumentsSkeleton", () => {
  const schema = {
    type: "object",
    properties: {
      text: { type: "string" },
      count: { type: "number" },
      flag: { type: "boolean" },
      tags: { type: "array", items: { type: "string" } },
      filter: {
        type: "object",
        properties: { name: { type: "string" } },
        required: ["name"],
      },
      mode: { type: "string", enum: ["fast", "slow"] },
      level: { type: "integer", enum: [1, 2] },
      fixed: { const: "only" },
      note: { type: "string" },
    },
    required: [
      "text",
      "count",
      "flag",
      "tags",
      "filter",
      "mode",
      "level",
      "fixed",
    ],
  };

  it("只生成必填字段，按 JSON 类型占位", () => {
    expect(buildArgumentsSkeleton(schema)).toEqual({
      text: "",
      count: null,
      flag: null,
      tags: null,
      filter: null,
      mode: "",
      level: null,
      fixed: "only",
    });
  });

  it("includeOptional 追加可选字段", () => {
    expect(buildArgumentsSkeleton(schema, { includeOptional: true })).toEqual({
      text: "",
      count: null,
      flag: null,
      tags: null,
      filter: null,
      mode: "",
      level: null,
      fixed: "only",
      note: "",
    });
  });

  it("兼容字段级 required:true", () => {
    expect(
      buildArgumentsSkeleton({
        type: "object",
        properties: { query: { type: "string", required: true } },
      }),
    ).toEqual({ query: "" });
  });

  it("default / examples / example 不进入骨架", () => {
    expect(
      buildArgumentsSkeleton({
        type: "object",
        properties: {
          text: { type: "string", default: "hello", examples: ["world"] },
          count: { type: "number", default: 3, example: 4 },
        },
        required: ["text", "count"],
      }),
    ).toEqual({ text: "", count: null });
  });

  it("const 深拷贝，不污染 Schema", () => {
    const value = { nested: [1, 2] };
    const skeleton = buildArgumentsSkeleton({
      type: "object",
      properties: { fixed: { const: value } },
      required: ["fixed"],
    });
    expect(skeleton.fixed).toEqual({ nested: [1, 2] });
    (skeleton.fixed as { nested: number[] }).nested.push(3);
    expect(value.nested).toEqual([1, 2]);
  });

  it("可选骨架只含可选字段", () => {
    expect(buildOptionalArgumentsSkeleton(schema)).toEqual({ note: "" });
    expect(skeletonForField({ type: "boolean" })).toBeNull();
  });

  it("空 / 非对象 Schema 返回空对象", () => {
    expect(buildArgumentsSkeleton(null)).toEqual({});
    expect(buildArgumentsSkeleton("bad")).toEqual({});
    expect(buildArgumentsSkeleton({ type: "object" })).toEqual({});
  });

  it("__proto__ / constructor 字段名安全", () => {
    const protoSchema = JSON.parse(
      '{"type":"object","properties":{"__proto__":{"type":"string"},"constructor":{"type":"number"}},"required":["__proto__","constructor"]}',
    ) as unknown;
    const skeleton = buildArgumentsSkeleton(protoSchema);
    expect(Object.prototype.hasOwnProperty.call(skeleton, "__proto__")).toBe(
      true,
    );
    expect(Object.getOwnPropertyDescriptor(skeleton, "__proto__")?.value).toBe(
      "",
    );
    expect(skeleton.constructor).toBeNull();
  });
});

describe("mergeMissingFields", () => {
  it("只追加缺失字段，保留已有值和顺序", () => {
    const current = { b: false, a: 0, note: null };
    const next = mergeMissingFields(current, {
      a: "",
      c: "",
      b: null,
    });
    expect(Object.keys(next)).toEqual(["b", "a", "note", "c"]);
    expect(next).toEqual({ b: false, a: 0, note: null, c: "" });
  });

  it("undefined 视为缺失并补回", () => {
    expect(mergeMissingFields({ count: undefined }, { count: null })).toEqual({
      count: null,
    });
  });

  it("__proto__ 缺失时安全写入", () => {
    const next = mergeMissingFields(
      JSON.parse('{"__proto__":"kept"}') as Record<string, unknown>,
      JSON.parse('{"__proto__":"added","constructor":null}') as Record<
        string,
        unknown
      >,
    );
    expect(Object.getOwnPropertyDescriptor(next, "__proto__")?.value).toBe(
      "kept",
    );
    expect(next.constructor).toBeNull();
  });
});

describe("parseJsonErrorInfo", () => {
  it("解析 at position", () => {
    expect(
      parseJsonErrorInfo(
        '{"a": 1,}',
        "Unexpected token } in JSON at position 8",
      ),
    ).toEqual({ line: 1, column: 9, offset: 8 });
  });

  it("解析 line/column", () => {
    expect(
      parseJsonErrorInfo(
        '{\n  "a": 1,\n}',
        "Expected double-quoted property name in JSON at line 3 column 1",
      ),
    ).toEqual({ line: 3, column: 1, offset: 12 });
  });

  it("无 position 的 Unexpected token 使用最后一个非空白字符", () => {
    const text = '{"a":}';
    expect(
      parseJsonErrorInfo(
        text,
        `Unexpected token '}', "${text}" is not valid JSON`,
      ),
    ).toEqual({ line: 1, column: 6, offset: 5 });
  });

  it("Unexpected end of JSON input 使用末尾", () => {
    expect(parseJsonErrorInfo('{"a":', "Unexpected end of JSON input")).toEqual(
      { line: 1, column: 6, offset: 5 },
    );
  });

  it("CRLF 行列", () => {
    expect(
      parseJsonErrorInfo(
        '{\r\n  "a":\r\n}',
        "Unexpected token '}' at position 11",
      ),
    ).toEqual({ line: 3, column: 1, offset: 11 });
  });

  it("无法定位返回 null", () => {
    expect(parseJsonErrorInfo("x", "something broke")).toBeNull();
  });
});

describe("isCompactField / normalizeFormLayout", () => {
  it("数字/开关/枚举始终视为短字段", () => {
    expect(isCompactField({ type: "integer" })).toBe(true);
    expect(isCompactField({ type: "number" })).toBe(true);
    expect(isCompactField({ type: "boolean" })).toBe(true);
    expect(isCompactField({ type: "string", enum: ["a", "b"] })).toBe(true);
  });

  it("string 仅在短 maxLength 或日期格式时并排", () => {
    expect(isCompactField({ type: "string" })).toBe(false);
    expect(isCompactField({ type: "string", maxLength: 64 })).toBe(true);
    expect(isCompactField({ type: "string", maxLength: 65 })).toBe(false);
    expect(isCompactField({ type: "string", maxLength: -1 })).toBe(false);
    expect(isCompactField({ type: "string", format: "date" })).toBe(true);
    expect(isCompactField({ type: "string", format: "date-time" })).toBe(true);
    expect(isCompactField({ type: "string", format: "uri" })).toBe(false);
  });

  it("复杂类型占整行", () => {
    expect(isCompactField({ type: "array", items: { type: "string" } })).toBe(
      false,
    );
    expect(isCompactField({ type: "object", properties: {} })).toBe(false);
    expect(isCompactField({})).toBe(false);
  });

  it("normalizeFormLayout 未知值回退单列", () => {
    expect(normalizeFormLayout("double")).toBe("double");
    expect(normalizeFormLayout("single")).toBe("single");
    expect(normalizeFormLayout(undefined)).toBe("single");
    expect(normalizeFormLayout("triple")).toBe("single");
  });
});
