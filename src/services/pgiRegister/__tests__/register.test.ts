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
    // BI_SERVER_REP_STAGES_v1 - the rep's own record counts; the further of the two wins.
    const none = { intake_sent: null, intake_opened: null, first_demo: null, first_call: null, first_replied: null, first_clicked: null };
    expect(stageOf({ ...none, rep_stage: "contacted" })).toBe("Contacted");
    expect(stageOf({ ...none, first_replied: "x", rep_stage: "contacted" })).toBe("Replied");
    expect(stageOf({ ...none, first_replied: "x", rep_stage: "meeting_booked" })).toBe("Meeting booked");
    expect(stageOf({ ...none, first_call: "x", rep_stage: "meeting_held" })).toBe("Meeting held");
    expect(stageOf({ ...none, intake_opened: "x", rep_stage: "intake_sent" })).toBe("Partner intake sent");
    expect(stageOf({ ...none, intake_sent: "x", rep_stage: "signed_up" })).toBe("Partner signed up");
    expect(stageOf({ ...none, rep_stage: "not_interested" })).toBe("Not interested");
  });
});
