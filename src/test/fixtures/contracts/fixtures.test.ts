import { describe, expect, it } from "vitest";

import callRecordJson from "./call_record.json";
import callRecordSummaryJson from "./call_record_summary.json";
import serverConfigJson from "./server_config.json";
import serverSummaryJson from "./server_summary.json";
import {
  callRecordFixture,
  callRecordSummaryFixture,
  serverConfigFixture,
  serverSummaryFixture,
} from "./fixtures";

describe("DTO 契约夹具", () => {
  it("ServerSummary 与 Rust 快照一致", () => {
    expect(serverSummaryFixture).toEqual(serverSummaryJson);
  });

  it("ServerConfig 与 Rust 快照一致", () => {
    expect(serverConfigFixture).toEqual(serverConfigJson);
  });

  it("CallRecord 与 Rust 快照一致", () => {
    expect(callRecordFixture).toEqual(callRecordJson);
  });

  it("CallRecordSummary 与 Rust 快照一致", () => {
    expect(callRecordSummaryFixture).toEqual(callRecordSummaryJson);
  });
});
