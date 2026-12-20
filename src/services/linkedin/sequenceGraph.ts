// BI_SERVER_LI_IF_THEN_v1 (Todd 2026-12-13) - the if/then sequence: a graph of steps with Yes/No paths.
// Actions are done by a person in the session screen (each with a link that opens the page to do it on); waits and
// if/then checks move people along by themselves. Example: invitation -> if accepted within 4 days -> Yes: wait 2 hours,
// message 2 ... / No: InMail -> if has email -> email, else a task -> end.
// BI_SERVER_UNIPILE_v1 - "video": a LinkedIn message with a short video attached (connections only, like a message).
export const ACTION_KINDS = ["visit", "follow", "invite", "message", "video", "inmail", "email", "task"] as const;
export const CHECK_KINDS = ["if_accepted", "if_replied", "if_has_email"] as const;
export type ActionKind = (typeof ACTION_KINDS)[number];
export type CheckKind = (typeof CHECK_KINDS)[number];
export type NodeKind = ActionKind | CheckKind | "wait" | "end";
export type Unit = "minutes" | "hours" | "days";
export type GNode = {
  kind: NodeKind; text?: string; subject?: string; value?: number; unit?: Unit; timeout_days?: number; video_id?: string | null;
  next?: string | null; yes?: string | null; no?: string | null;
};
export type Graph = { start: string; nodes: Record<string, GNode>; connected_only?: boolean };

const ALL: string[] = [...ACTION_KINDS, ...CHECK_KINDS, "wait", "end"];
const NOTE_MAX = 200;
export const isAction = (k: string): k is ActionKind => (ACTION_KINDS as readonly string[]).includes(k);
export const isCheck = (k: string): k is CheckKind => (CHECK_KINDS as readonly string[]).includes(k);
export const LABEL: Record<NodeKind, string> = {
  visit: "View profile", follow: "Follow", invite: "Connection invitation", message: "Message", video: "Video message", inmail: "InMail",
  email: "Email", task: "Task", wait: "Wait", if_accepted: "If accepted invitation", if_replied: "If they replied",
  if_has_email: "If has email", end: "End",
};

export function waitMs(n: GNode): number {
  const v = Math.max(0, Number(n.value) || 0);
  return v * (n.unit === "minutes" ? 60_000 : n.unit === "hours" ? 3_600_000 : 86_400_000);
}
export const timeoutMs = (n: GNode) => Math.max(0, Number(n.timeout_days ?? (n.kind === "if_accepted" ? 4 : 5))) * 86_400_000;

/** Checks and tidies a graph from the builder. LinkedIn's rules: one connection invitation, which can only go to someone
 *  not yet connected; normal messages only after "If accepted -> Yes" (InMail and email can go anywhere). */
export function cleanGraph(raw: any): { ok: true; graph: Graph } | { ok: false; message: string; node?: string } {
  const src = raw && typeof raw === "object" ? raw : {};
  const ids = Object.keys(src.nodes ?? {}).filter((k) => /^[\w-]{1,40}$/.test(k)).slice(0, 60);
  if (!ids.length) return { ok: false, message: "Add some steps first." };
  const nodes: Record<string, GNode> = {};
  const ref = (v: unknown) => (typeof v === "string" && ids.includes(v) ? v : null);
  for (const id of ids) {
    const n = src.nodes[id] ?? {};
    const kind = String(n.kind);
    if (!ALL.includes(kind)) return { ok: false, message: `Unknown step "${kind}".`, node: id };
    const g: GNode = { kind: kind as NodeKind };
    if (isAction(kind) && !["visit", "follow"].includes(kind)) g.text = String(n.text ?? "").replace(/\r\n/g, "\n").trim().slice(0, 3000);
    if (kind === "email" || kind === "inmail") g.subject = String(n.subject ?? "").trim().slice(0, 200);
    if (kind === "video") g.video_id = /^[0-9a-f-]{36}$/i.test(String(n.video_id ?? "")) ? String(n.video_id) : null;
    if (kind === "wait") { g.value = Math.max(1, Math.min(10_000, Math.floor(Number(n.value) || 1))); g.unit = (["minutes", "hours", "days"] as Unit[]).includes(n.unit) ? n.unit : "days"; }
    if (kind === "if_accepted" || kind === "if_replied") g.timeout_days = Math.max(0, Math.min(60, Math.floor(Number(n.timeout_days ?? (kind === "if_accepted" ? 4 : 5)))));
    if (isCheck(kind)) { g.yes = ref(n.yes); g.no = ref(n.no); } else if (kind !== "end") g.next = ref(n.next);
    nodes[id] = g;
  }
  const start = ref(src.start) ?? ids[0]!;
  const invites = Object.values(nodes).filter((n) => n.kind === "invite").length;
  if (invites > 1) return { ok: false, message: "A sequence can have one connection invitation." };
  for (const [id, n] of Object.entries(nodes)) {
    if (n.kind === "invite" && (n.text ?? "").length > NOTE_MAX) return { ok: false, message: `LinkedIn allows ${NOTE_MAX} characters in a connection note.`, node: id };
    if (["message", "inmail", "email"].includes(n.kind) && !n.text) return { ok: false, message: `${LABEL[n.kind]} needs its wording.`, node: id };
    if (n.kind === "task" && !n.text) return { ok: false, message: "Say what the task is.", node: id };
    if (n.kind === "video" && !n.video_id) return { ok: false, message: "Choose the video to send.", node: id };
  }
  // Walk every path: no loops, and the LinkedIn rules on each path.
  type St = { invited: boolean; connected: boolean };
  const err: { message: string; node: string }[] = [];
  const walk = (id: string | null | undefined, st: St, seen: Set<string>) => {
    if (!id || err.length) return;
    if (seen.has(id)) { err.push({ message: "A path loops back on itself.", node: id }); return; }
    const n = nodes[id]!; const s2 = new Set(seen).add(id);
    if (n.kind === "invite" && st.connected) { err.push({ message: "The invitation is on a path where they're already connected.", node: id }); return; }
    if ((n.kind === "message" || n.kind === "video") && !st.connected) { err.push({ message: `${LABEL[n.kind]}s only reach connections: put this after "If accepted invitation" -> Yes, or use InMail or email.`, node: id }); return; }
    if (n.kind === "if_accepted" && !st.invited) { err.push({ message: "\"If accepted invitation\" needs the invitation before it.", node: id }); return; }
    if (n.kind === "invite") return walk(n.next, { invited: true, connected: false }, s2);
    if (n.kind === "if_accepted") { walk(n.yes, { invited: true, connected: true }, s2); walk(n.no, st, s2); return; }
    if (isCheck(n.kind)) { walk(n.yes, st, s2); walk(n.no, st, s2); return; }
    walk(n.next, st, s2);
  };
  // BI_SERVER_LI_CONNECTIONS_v1 - a sequence for people already connected starts with them connected (no invitation).
  const connectedOnly = src.connected_only === true;
  if (connectedOnly && invites) return { ok: false, message: "A sequence for people you're already connected with has no invitation step." };
  walk(start, connectedOnly ? { invited: true, connected: true } : { invited: false, connected: false }, new Set());
  if (err.length) return { ok: false, ...err[0]! };
  return { ok: true, graph: { start, nodes, ...(connectedOnly ? { connected_only: true } : {}) } };
}

/** The earlier straight-line sequences (steps with "days after") as a graph, so they keep running. Step i is node s<i>,
 *  its wait w<i>; after the invitation an "if accepted" (30 days) leads on. */
export function graphFromSteps(steps: any[], inviteStep: number): Graph {
  const nodes: Record<string, GNode> = {};
  const list = Array.isArray(steps) ? steps : [];
  const entry = (i: number) => (i >= list.length ? "end" : Number(list[i]?.after_days) > 0 ? `w${i}` : `s${i}`);
  nodes.end = { kind: "end" };
  list.forEach((s, i) => {
    const kind: NodeKind = ["visit", "follow", "invite", "message"].includes(s?.kind) ? s.kind : i === inviteStep ? "invite" : "message";
    if (Number(s?.after_days) > 0) nodes[`w${i}`] = { kind: "wait", value: Number(s.after_days), unit: "days", next: `s${i}` };
    const after = i === inviteStep ? "acc" : entry(i + 1);
    nodes[`s${i}`] = { kind, text: s?.text ?? "", next: after };
  });
  if (list.length) nodes.acc = { kind: "if_accepted", timeout_days: 30, yes: entry(inviteStep + 1), no: "end" };
  return { start: list.length ? entry(0) : "end", nodes };
}
/** Where a person in an earlier straight-line sequence now stands in its graph. */
export function nodeForStep(steps: any[], inviteStep: number, step: number): string {
  const list = Array.isArray(steps) ? steps : [];
  if (step >= list.length) return "end";
  if (step === inviteStep + 1) return "acc";
  return Number(list[step]?.after_days) > 0 ? `w${step}` : `s${step}`;
}

export type Facts = { now: number; nodeAt: number; connected: boolean; connectedAt: number | null; replied: boolean; repliedAt: number | null; hasEmail: boolean };
/** Moves a person through waits and checks until they reach an action (done in the session), are still waiting, or
 *  finish. Returns the node they are on, when they got there, and whether they finished. */
export function advance(g: Graph, nodeId: string, f: Facts): { node: string; at: number; done: boolean } {
  let id = nodeId, at = f.nodeAt;
  for (let i = 0; i < 80; i++) {
    const n = g.nodes[id];
    if (!n || n.kind === "end") return { node: id, at, done: true };
    if (isAction(n.kind)) return { node: id, at, done: false };
    let to: string | null | undefined, when = at;
    if (n.kind === "wait") { if (f.now < at + waitMs(n)) return { node: id, at, done: false }; to = n.next; when = at + waitMs(n); }
    else if (n.kind === "if_has_email") to = f.hasEmail ? n.yes : n.no;
    else if (n.kind === "if_accepted") {
      if (f.connected) { to = n.yes; when = Math.max(at, f.connectedAt ?? f.now); }
      else if (f.now >= at + timeoutMs(n)) { to = n.no; when = at + timeoutMs(n); }
      else return { node: id, at, done: false };
    } else if (n.kind === "if_replied") {
      if (f.replied) { to = n.yes; when = Math.max(at, f.repliedAt ?? f.now); }
      else if (f.now >= at + timeoutMs(n)) { to = n.no; when = at + timeoutMs(n); }
      else return { node: id, at, done: false };
    }
    if (!to) return { node: id, at, done: true };
    id = to; at = when;
  }
  return { node: id, at, done: false };
}
/** After an action is done: the step that follows it. */
export const nextOf = (g: Graph, id: string) => g.nodes[id]?.next ?? null;
/** When someone replies: the nearest "If they replied" ahead of them (it then takes Yes), or null to end it for them. */
export function replyTarget(g: Graph, from: string): string | null {
  const q = [from], seen = new Set<string>();
  while (q.length) {
    const id = q.shift()!; if (seen.has(id)) continue; seen.add(id);
    const n = g.nodes[id]; if (!n) continue;
    if (n.kind === "if_replied") return id;
    for (const k of [n.next, n.yes, n.no]) if (k) q.push(k);
  }
  return null;
}

/** The ready-made sequence from Todd's example. */
export function defaultGraph(): Graph {
  return {
    start: "visit",
    nodes: {
      visit: { kind: "visit", next: "w1" },
      w1: { kind: "wait", value: 1, unit: "days", next: "invite" },
      invite: { kind: "invite", text: "Hi {first_name}, I'm with Boreal Risk Management. We help lenders close more guaranteed loans with personal guarantee insurance. I'd be glad to connect.", next: "acc" },
      acc: { kind: "if_accepted", timeout_days: 4, yes: "w2", no: "inmail" },
      w2: { kind: "wait", value: 2, unit: "hours", next: "m2" },
      m2: { kind: "message", text: "Thanks for connecting, {first_name}. Personal guarantee insurance helps hesitant business owners say yes to the guarantee, so {company} can close more loans. Happy to send the one-page summary if it's useful.\n\n{my_name}", next: "rep" },
      rep: { kind: "if_replied", timeout_days: 5, yes: "end", no: "m4" },
      m4: { kind: "message", text: "{first_name}, following up in case this is useful: happy to send the one-page summary and walk you through how lenders are using it. Would a 15-minute call next week work?\n\n{my_name}", next: "end" },
      inmail: { kind: "inmail", subject: "Personal guarantee insurance for {company}'s borrowers", text: "Hi {first_name}, I sent a connection request a few days ago. We work with US lenders on personal guarantee insurance, which helps owners who hesitate at the guarantee say yes. Worth a short call?\n\n{my_name}", next: "hasEmail" },
      hasEmail: { kind: "if_has_email", yes: "email", no: "task" },
      email: { kind: "email", subject: "Personal guarantee insurance for {company}", text: "Hi {first_name},\n\nI tried to reach you on LinkedIn. We work with US lenders on personal guarantee insurance, which helps business owners who hesitate at the guarantee say yes. Would a short call be useful?\n\n{my_name}", next: "end" },
      task: { kind: "task", text: "Find another way to reach {first_name} at {company} (phone or a colleague).", next: "end" },
      end: { kind: "end" },
    },
  };
}
