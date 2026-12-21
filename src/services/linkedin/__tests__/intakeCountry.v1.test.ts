// BI_SERVER_INTAKE_EMAIL_STATUS_v1
import { describe, expect, it } from "vitest";
import { countryFrom } from "../autopilot";

describe("countryFrom", () => {
  it("reads the country at the end of a LinkedIn location", () => {
    expect(countryFrom("Tampa, Florida, United States")).toBe("United States");
    expect(countryFrom("Calgary, Alberta, Canada")).toBe("Canada");
    expect(countryFrom("Greater Miami Area")).toBeNull();
    expect(countryFrom(null)).toBeNull();
  });
});
