// BI_SERVER_CRM_REACH_FILTER_v1
import { describe, expect, it } from "vitest";
import { reachFilterSql } from "../reachFilter";

describe("reach filter", () => {
  it("builds a clause per choice and nothing for an unknown one", () => {
    expect(reachFilterSql("neither", "c.email", "c.phone_e164")).toContain("AND NOT");
    expect(reachFilterSql("phone_only", "c.email", "c.phone_e164")).toContain("c.phone_e164");
    expect(reachFilterSql("x", "c.email", "c.phone_e164")).toBeNull();
  });
});
