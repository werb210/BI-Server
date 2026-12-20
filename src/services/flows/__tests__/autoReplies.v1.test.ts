import { describe, expect, it } from "vitest";
import { isHelpDeskReply, isRoleAddress, resumeAt, returnDate } from "../autoReplies";

describe("BI_SERVER_AUTO_REPLY_RULES_v1", () => {
  const now = new Date("2026-12-18T16:00:00Z");
  it("spots help desk tickets", () => {
    expect(isHelpDeskReply({ from: "support@bangor.com", subject: "Re: PGI", snippet: "Thanks" })).toBe(true);
    expect(isHelpDeskReply({ from: "x@bank.com", subject: "[#48213] Request received", snippet: "" })).toBe(true);
    expect(isHelpDeskReply({ from: "jane@bank.com", subject: "Out of office", snippet: "I am away until Jan 4." })).toBe(false);
  });
  it("spots shared inboxes", () => {
    expect(isRoleAddress("lending@businessimpactnw.org")).toBe(true);
    expect(isRoleAddress("info@bank.com")).toBe(true);
    expect(isRoleAddress("cstone@bank.com")).toBe(false);
  });
  it("reads a return date and rolls to next year when needed", () => {
    expect(returnDate("I am out of the office until January 4", now)?.toISOString().slice(0, 10)).toBe("2027-01-04");
    expect(returnDate("I will return on 12/28/2026.", now)?.toISOString().slice(0, 10)).toBe("2026-12-28");
    expect(returnDate("Back 5 Jan", now)?.toISOString().slice(0, 10)).toBe("2027-01-05");
    expect(returnDate("Thanks for your email", now)).toBeNull();
  });
  it("resumes the weekday after", () => {
    expect(resumeAt(new Date("2027-01-01T15:00:00Z")).toISOString()).toBe("2027-01-04T15:00:00.000Z");
  });
});
