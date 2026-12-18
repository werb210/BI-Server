import { Router } from "express";

// This server serves the BI silo. No caller (including service accounts) may
// start a customer conversation, generate a draft or trigger a confirmation.
const router = Router();
router.all(["/maya-chat", "/bi/maya-chat", "/bi/maya/:channel", "/maya-voice"], (_req, res) =>
  res.status(403).json({ ok: false, error: "external_ai_disabled" })
);
export default router;
