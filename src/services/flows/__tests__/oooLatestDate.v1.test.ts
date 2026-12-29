// BI_SERVER_OOO_LATEST_DATE_v1 - out-of-office replies from 2026-12-29.
import { describe, expect, it } from "vitest";
import { returnDate } from "../autoReplies";

const now = new Date("2026-12-29T18:00:00Z");
const day = (t: string) => returnDate(t, now)?.toISOString().slice(0, 10) ?? null;

describe("out-of-office return dates", () => {
  it("reads 1-4-27 and ignores the phone numbers next to it", () => {
    expect(day("I am currently out of the office with limited access until 1-4-27. Please contact Celeste Estrada at 509-465-4210")).toBe("2027-01-04");
  });
  it("takes the return day, not the last day away", () => {
    expect(day("out of the office from Thursday, December 24th at 1pm through Wednesday, December 30th, and will return Thursday, December 31st.")).toBe("2026-12-31");
    expect(day("I will be out of the office December 24th, 2026 until January 1st, 2027. I will be returning to normal business hours starting on Monday, January 4th 2027.")).toBe("2027-01-04");
  });
  it("still reads the simple ones", () => {
    expect(day("I will be out of the office on vacation until 1/4/27.")).toBe("2027-01-04");
    expect(day("I am out of the office and will be returning on Monday, January 4th.")).toBe("2027-01-04");
  });
});
