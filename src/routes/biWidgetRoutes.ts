// BI_SERVER_MARKETING_WIDGET_v1 - GET /api/v1/bi/widget/marketing for the iPad "Boreal Marketing" widget.
import express, { type Request } from "express";
import { pool } from "../db";
import { logger } from "../platform/logger";
import { marketingWidget } from "../services/widgetMarketing";

const userKey = (req: Request) => { const u = (req as any).user ?? {}; const v = String(u.id ?? u.userId ?? u.sub ?? u.email ?? "").slice(0, 120); return v || null; };
const myName = (req: Request) => { const u = (req as any).user ?? {}; return String(u.name ?? "").trim().slice(0, 120) || null; };

export const biWidgetRouter = express.Router();
biWidgetRouter.get("/widget/marketing", async (req, res) => {
  try {
    res.set("Cache-Control", "no-store");
    res.json(await marketingWidget(pool as any, { id: userKey(req), name: myName(req) }));
  } catch (err) {
    logger.warn({ err: (err as Error)?.message }, "bi.widget.marketing_failed");
    res.status(500).json({ ok: false, error: "widget_failed" });
  }
});
