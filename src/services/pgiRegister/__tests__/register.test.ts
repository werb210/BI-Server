// BI_SERVER_PGI_REGISTER_v1
import { describe, expect, it } from "vitest";
import { cleanAnswers, contactFromIntakeToken, intakeProblems, intakeToken, stageOf } from "../register";

describe("PGI register helpers", () => {
  it("signs intake links so a contact id cannot be guessed", () => {
    const id = "0b9f2c1e-1111-4222-8333-444455556666";
    expect(contactFromIntakeToken(intakeToken(id))).toBe(id);
    expect(contactFromIntakeToken(`${id}.abc`)).toBeNull();
    expect(contactFromIntakeToken("nonsense")).toBeNull();
  });
  it("lists what is missing and keeps only known fields", () => {
    const a = cleanAnswers({ institution: { legal_name: "X" }, extra: "drop", existing: { has_agreement: "yes" } });
    expect((a as any).extra).toBeUndefined();
    expect(intakeProblems(a)).toEqual(expect.arrayContaining(["Type of institution", "Who that agreement is with", "Your email"]));
  });
  it("names the furthest stage", () => {
    expect(stageOf({ intake_sent: null, intake_opened: null, first_demo: null, first_call: "x", first_replied: "x", first_clicked: "x" })).toBe("Call or meeting");
  });
});
