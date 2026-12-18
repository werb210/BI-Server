// BI_SERVER_EMAIL_FLOWS_v1 - the rules of an email flow, with no database or network in them.
//
// Everyone gets "e1". After that the person's own behaviour picks the next email:
//   never opened            -> n2, n3, n4, one a week, then rested
//   opened (no click)       -> o1 two business days after the open, then o2 a week later, then rested
//   clicked a link          -> c1 straight away (in sending hours) and a digital follow-up task for the owner, then done
// A person only moves up (none -> opened -> clicked), never back.
import { nextSendableAt, type SendWindow } from "../sequenceSchedule";

export const FLOW_KEYS = ["e1", "n2", "n3", "n4", "o1", "o2", "c1"] as const;
export type FlowKey = (typeof FLOW_KEYS)[number];
export type Track = "none" | "opened" | "clicked";
export const FLOW_KEY_LABEL: Record<FlowKey, string> = {
  e1: "First email (everyone)", n2: "Not opened, week 1", n3: "Not opened, week 2", n4: "Not opened, week 3 (last)",
  o1: "Opened: more details", o2: "Opened: example", c1: "Clicked: let's talk",
};
export const isFlowKey = (v: unknown): v is FlowKey => typeof v === "string" && (FLOW_KEYS as readonly string[]).includes(v);

export const FLOW_WINDOW: SendWindow = { startHour: 9, endHour: 17, weekdaysOnly: true };
const DAY = 86_400_000;
export const NO_OPEN_GAP_DAYS = 7;
export const OPEN_FOLLOW_UP_BUSINESS_DAYS = 2;
/** A click this soon after the email left is a mail filter scanning the link, not a person. BI_SERVER_ROBOT_CLICKS_v2: was 60s. */
export const ROBOT_CLICK_SECONDS = 300;
/** A click with no open before it, this soon after the email left, is a scanner too (BI_SERVER_ROBOT_CLICKS_v2). People whose
 *  Outlook blocks images never "open", so a later click with no open still counts. */
export const NO_OPEN_ROBOT_MINUTES = 60;
/** This many different links clicked at the same moment is a scanner too. */
export const ROBOT_CLICK_LINKS = 3;

export type Next = { key: FlowKey; at: Date } | null;

/** Weekdays only; the result keeps the time of day. */
export function addBusinessDays(from: Date, days: number): Date {
  const d = new Date(from);
  let left = Math.max(0, Math.trunc(days));
  while (left > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) left -= 1;
  }
  return d;
}
const inHours = (at: Date): Date => nextSendableAt(at, FLOW_WINDOW);

/** What comes after `key` has just gone out, for a person on `track`. null = the flow is finished for them. */
export function nextAfterSend(key: FlowKey, track: Track, sentAt: Date): Next {
  if (track === "clicked") return null; // c1 is the last email; a click during o1/n2 is handled by onClick
  if (track === "opened") {
    if (key === "o1") return { key: "o2", at: inHours(new Date(sentAt.getTime() + NO_OPEN_GAP_DAYS * DAY)) };
    if (key === "o2") return null;
    return null;
  }
  const order: FlowKey[] = ["e1", "n2", "n3", "n4"];
  const i = order.indexOf(key);
  const nextKey = i >= 0 ? order[i + 1] : undefined;
  return nextKey ? { key: nextKey, at: inHours(new Date(sentAt.getTime() + NO_OPEN_GAP_DAYS * DAY)) } : null;
}

/** BI_SERVER_FLOW_SECOND_ADDRESS_v1 - after the last never-opened email (n4) the person rests this long; then, if they have a
 *  second email address, the flow starts again at "e1" on that address. Four weeks from e1 to the restart. */
export const SECOND_ADDRESS_WAIT_DAYS = 7;
export function secondAddressStartAt(lastSentAt: Date): Date {
  return inHours(new Date(lastSentAt.getTime() + SECOND_ADDRESS_WAIT_DAYS * DAY));
}
/** True when this send closes the first round for someone who never opened: the moment to try their second address. */
export function endsFirstRoundUnopened(key: FlowKey, track: Track, round: number): boolean {
  return key === "n4" && track === "none" && round < 2;
}

export type MemberState = { track: Track; sentKeys: string[]; lastSentAt: Date | null };

/** An open moves a never-opened person to the "more details" email, two business days later. */
export function onOpen(m: MemberState, at: Date): { track: Track; next: Next } | null {
  if (m.track !== "none" || m.sentKeys.length === 0) return null;
  if (m.sentKeys.includes("o1")) return { track: "opened", next: null };
  return { track: "opened", next: { key: "o1", at: inHours(addBusinessDays(at, OPEN_FOLLOW_UP_BUSINESS_DAYS)) } };
}

export type Click = { at: Date; url: string };
/** True when the click looks like a security filter and not a person. `nearby` = this person's clicks around it. */
export function isRobotClick(click: Click, lastSentAt: Date | null, nearby: Click[] = [], openedBefore = true): boolean {
  const since = lastSentAt ? click.at.getTime() - lastSentAt.getTime() : Infinity;
  if (since < ROBOT_CLICK_SECONDS * 1000) return true;
  if (!openedBefore && since < NO_OPEN_ROBOT_MINUTES * 60_000) return true;
  const sameMoment = new Set(nearby.filter((c) => Math.abs(c.at.getTime() - click.at.getTime()) <= 5000).map((c) => c.url));
  sameMoment.add(click.url);
  return sameMoment.size >= ROBOT_CLICK_LINKS;
}
export const isUnsubscribeUrl = (url: string): boolean => /unsubscribe|asm\/|\/wf\/unsubscribe|preferences/i.test(url);

/** A real click sends the "let's talk" email and offers a booking link. */
export function onClick(m: MemberState, click: Click, nearby: Click[] = []): { track: Track; next: Next } | null {
  if (m.track === "clicked" || m.sentKeys.length === 0) return null;
  if (isUnsubscribeUrl(click.url) || isRobotClick(click, m.lastSentAt, nearby, m.track !== "none")) return null;
  if (m.sentKeys.includes("c1")) return { track: "clicked", next: null };
  return { track: "clicked", next: { key: "c1", at: inHours(click.at) } };
}

/** New people started per day: the starting number, doubling each full week the flow has run, 1,000 at most. */
export function dailyNewCap(dailyNew: number, startedAt: Date | null, now: Date): number {
  const base = Math.max(1, Math.min(1000, Math.trunc(Number(dailyNew) || 100)));
  if (!startedAt) return base;
  const weeks = Math.max(0, Math.floor((now.getTime() - startedAt.getTime()) / (7 * DAY)));
  return Math.min(1000, base * 2 ** Math.min(weeks, 10));
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
export const POSTAL_LINE = "Boreal Risk Management, 450 Sparling Crt SW, Edmonton, Alberta T6X 1G9, Canada";
/** The email as sent: the written body plus who it is from and the postal address the law asks for. */
export function withFooter(bodyHtml: string, fromName: string): string {
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#111827">${bodyHtml}`
    + `<p style="font-size:12px;color:#6b7280;margin-top:28px;border-top:1px solid #e5e7eb;padding-top:10px">${esc(fromName)} &middot; ${esc(POSTAL_LINE)}</p></div>`;
}
export function htmlToText(html: string): string {
  return html.replace(/<a [^>]*href="([^"]+)"[^>]*>(.*?)<\/a>/gi, "$2: $1").replace(/<\/(p|li|h\d)>/gi, "\n\n").replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li>/gi, "- ").replace(/<[^>]+>/g, "").replace(/&middot;/g, "-").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/\n{3,}/g, "\n\n").trim();
}
/** job id carried on every flow email so its opens and clicks come back to the right flow and email. */
export const flowJobId = (flowId: string, key: FlowKey): string => `flow:${flowId}:${key}`;
export function parseFlowJobId(v: unknown): { flowId: string; key: FlowKey } | null {
  const m = /^flow:([0-9a-f-]{36}):([a-z0-9]+)$/i.exec(String(v ?? ""));
  return m && isFlowKey(m[2]) ? { flowId: m[1]!, key: m[2] } : null;
}
