// BI_SERVER_SITE_GEO_v1 (Todd 2026-12-03) - which side of boreal.insure a visitor may see. Canadian visitors see only the
// Canadian side, US visitors only the US side, and visitors from anywhere else are told the product is only available
// in the United States and Canada. The country comes from the visitor's internet address, looked up on this server in
// a bundled copy of the GeoLite2 country list: nothing is sent to an outside service.
// Two private review links (one per side, printed only in the PDF for PGicover) let a reviewer in one country see the
// other side. Only the SHA-256 of each token is kept here.
import express from "express";
import crypto from "node:crypto";
import geoip from "geoip-country";

const router = express.Router();
export const REVIEW_TOKEN_HASHES: Record<string, "US" | "CA"> = {
  "15754bfdcfdc7eac288abeea9caba3ddaa22aa2ab0d37600b0d4bcf960e3dcae": "US",
  e065b6ec47f3ae2af94acb6640ec53fbb509eead71b1466dacc85e65b8d6c07a: "CA",
};
export function reviewSide(token: unknown): "US" | "CA" | null {
  const t = String(token ?? "").trim();
  if (!t || t.length > 100) return null;
  return REVIEW_TOKEN_HASHES[crypto.createHash("sha256").update(t).digest("hex")] ?? null;
}
/** The visitor's address: Express's req.ip (trust proxy is set), without an IPv6-mapped prefix or a port. */
export function clientIp(req: express.Request): string {
  let ip = String(req.ip ?? req.socket?.remoteAddress ?? "").trim();
  if (ip.startsWith("::ffff:")) ip = ip.slice(7);
  if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(ip)) ip = ip.replace(/:\d+$/, "");
  return ip;
}
export function countryOf(ip: string): string | null {
  try { return geoip.lookup(ip)?.country ?? null; } catch { return null; }
}

router.get("/public/geo", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const country = countryOf(clientIp(req));
  res.json({ ok: true, country, review: reviewSide(req.query.review) });
});

export default router;
