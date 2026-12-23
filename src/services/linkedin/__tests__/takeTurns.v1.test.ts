import { describe, it, expect } from "vitest";
import { takeTurns } from "../sequences";

const it_ = (seq: string, kind: string, id: string) => ({ r: { sequence_id: seq, id }, n: { kind } });

describe("LinkedIn steps take turns between sequences", () => {
  it("keeps invitations before visits and alternates the sequences within each", () => {
    const out = takeTurns([
      it_("crm", "visit", "c1"), it_("crm", "visit", "c2"), it_("crm", "visit", "c3"),
      it_("lenders", "visit", "l1"), it_("lenders", "visit", "l2"),
      it_("crm", "invite", "c4"), it_("lenders", "invite", "l3"),
    ]);
    expect(out.map((x) => x.r.id)).toEqual(["c4", "l3", "c1", "l1", "c2", "l2", "c3"]);
  });
});
