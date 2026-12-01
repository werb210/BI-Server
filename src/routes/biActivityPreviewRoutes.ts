// BI_SERVER_ACTIVITY_PREVIEWS_v1 - POST /api/v1/bi/crm/activity-previews { ids: [bi_contact_activity id] }
//   -> { data: { "<id>": "one line" } }. Mounted behind requireAuth.
import { Router } from "express";
import { pool } from "../db";
import { logger } from "../platform/logger";
import { getActivityPreviews } from "../services/crm/activityPreviews";

const router = Router();

router.post("/crm/activity-previews", async (req, res) => {
  try {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
    return res.json({ data: await getActivityPreviews(pool, ids) });
  } catch (err) {
    logger.error({ err }, "bi.activity_previews.failed");
    return res.status(500).json({ error: "activity_previews_failed" });
  }
});

export default router;
