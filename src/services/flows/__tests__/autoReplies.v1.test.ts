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

// BI_SERVER_OOO_DATES_v1
describe("out-of-office ranges and re-opening", () => {
  const now = new Date("2026-12-24T19:30:00Z");
  it("takes the end of a range, in the next year when it wraps", () => {
    expect(returnDate("I will be out of the office Dec 24-Jan 4 2026 I will be checking emails", now)?.toISOString().slice(0, 10)).toBe("2027-01-04");
    expect(returnDate("I will be out the office the week of December 21st through the 25th.", now)?.toISOString().slice(0, 10)).toBe("2026-12-25");
  });
  it("reads a bank re-opening date", () => {
    expect(returnDate("The Bank is currently closed, and will re-open on Monday, December 28th.", now)?.toISOString().slice(0, 10)).toBe("2026-12-28");
  });
});
