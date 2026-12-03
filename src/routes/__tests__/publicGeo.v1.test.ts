// BI_SERVER_SITE_GEO_v1 - the country of a visitor's address, and the two private review links.
import { describe, expect, it } from "vitest";
import express from "express";
import request from "supertest";
import geoRouter, { clientIp, countryOf, reviewSide } from "../publicGeoRoutes";

function app() {
  const a = express();
  a.set("trust proxy", 1);
  a.use("/api/v1", geoRouter);
  return a;
}

describe("site geo", () => {
  it("looks up a country from the address, offline", () => {
    expect(countryOf("8.8.8.8")).toBe("US");
    expect(countryOf("142.165.1.1")).toBe("CA");
    expect(countryOf("not an ip")).toBeNull();
  });
  it("uses the forwarded client address and strips ports and IPv6 prefixes", async () => {
    const r = await request(app()).get("/api/v1/public/geo").set("X-Forwarded-For", "142.165.1.1");
    expect(r.body).toEqual({ ok: true, country: "CA", review: null });
    expect(r.headers["cache-control"]).toBe("no-store");
    expect(clientIp({ ip: "::ffff:8.8.8.8" } as express.Request)).toBe("8.8.8.8");
  });
  it("review links only work with the right token", () => {
    expect(reviewSide("")).toBeNull();
    expect(reviewSide("guess")).toBeNull();
    expect(reviewSide("x".repeat(500))).toBeNull();
  });
});
