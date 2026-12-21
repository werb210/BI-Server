// BI_SERVER_LI_HAND_INVITES_v1 - LinkedIn's answers when Todd already invited or connected by hand.
import { describe, expect, it } from "vitest";
import { ALREADY_CONNECTED, ALREADY_INVITED } from "../autopilot";

describe("invited or connected by hand", () => {
  it("knows LinkedIn's 'already invited' and 'already connected' answers", () => {
    for (const m of ["errors/already_invited_recently", "errors/cannot_resend_yet", "An invitation is already pending for this user"]) expect(ALREADY_INVITED.test(m)).toBe(true);
    for (const m of ["errors/already_connected", "Recipient is a first-degree connection"]) expect(ALREADY_CONNECTED.test(m)).toBe(true);
    expect(ALREADY_INVITED.test("errors/invalid_recipient")).toBe(false);
    expect(ALREADY_CONNECTED.test("errors/invalid_recipient")).toBe(false);
  });
});
