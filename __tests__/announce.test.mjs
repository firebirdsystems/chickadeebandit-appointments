import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import { describe, it, expect } from "vitest";
import * as logic from "../src/logic.js";

// Runs the page's own publishing code, cut out of index.html, against a fake
// database and event endpoint. What matters is exactly what it would send.
const html = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../src/index.html"), "utf-8");
function slice(from, to) {
  const start = html.indexOf(from);
  const end = html.indexOf(to, start);
  if (start === -1 || end === -1) throw new Error(`index.html no longer has "${from}" before "${to}"`);
  return html.slice(start, end);
}
const source = slice("const NOT_NOTIFIED =", "/* ── State")
  + slice("const bookRef =", "/* ── Mutations")
  + slice("async function announceVisit(", "/* ── Rendering");

const shared = {
  id: "a1", person_id: "kid", kind: "therapy", title: "Check-up", provider_name: "Dr. Lee", provider_phone: "", provider_url: "",
  interval_months: 1, next_due_date: "2030-06-15", scheduled_date: "2030-06-10", scheduled_time: "10:30",
  lead_days: 7, remind: 1, remind_scope: "household", visibility: "household", adults_share: 0, status: "active",
  notes: "", created_by: "parent-a",
};

/** The page, holding `row`, over a database whose read answers `read()`.
 *  `refuse` names the event types whose request fails. */
function page(row, read, refuse = []) {
  const sent = [];
  const deps = {
    ...logic,
    DB: "https://hub.example/db",
    db: async () => read(),
    publishEvent: async (type, id, payload) => {
      if (refuse.includes(type)) throw new Error("offline");
      sent.push({ type, ...payload });
    },
    memberName: () => "Sam",
    hubDay: () => new Date(2030, 0, 1),
    render: () => {},
  };
  const run = new Function(...Object.keys(deps), "row", `
    let appointments = [row];
    let error = "";
    ${source}
    return { syncAnnouncements, announceVisit, NOT_NOTIFIED, NOT_REMOVED, state: () => ({ appointments, error }) };
  `)(...Object.values(deps), row);
  return { ...run, sent };
}
const found = (audience) => () => ({ rows: [logic.audienceColumns(audience)] });
const gone = () => ({ rows: [] });
const failed = () => { throw new Error("offline"); };

const rebooked = { ...shared, scheduled_date: "2030-06-12" };
const unbooked = { ...shared, scheduled_date: "", scheduled_time: "" };
const rolled = { ...unbooked, next_due_date: "2030-07-10" };
const visit = { visitDate: "2030-06-10", outcome: "Going well" };

describe("a page that still shows an appointment as shared", () => {
  const actions = {
    "books a new time": (p) => p.syncAnnouncements(shared, rebooked),
    "clears the booking": (p) => p.syncAnnouncements(shared, unbooked),
    "logs a visit": (p) => p.announceVisit(shared, rolled, visit),
  };
  for (const [name, act] of Object.entries(actions)) {
    it(`publishes nothing when it ${name} on one that is now adults only`, async () => {
      const p = page(shared, found("adults"));
      await act(p);
      expect(p.sent).toEqual([]);
      expect(logic.audienceOf(p.state().appointments[0])).toBe("adults");
    });

    it(`publishes nothing when it ${name} on one it can no longer see`, async () => {
      const p = page(shared, gone);
      await act(p);
      expect(p.sent).toEqual([]);
      expect(p.state().appointments).toEqual([]);
    });

    it(`publishes nothing, retractions included, when it ${name} and the check fails`, async () => {
      const p = page(shared, failed);
      await act(p);
      expect(p.sent).toEqual([]);
      expect(p.state()).toEqual({ appointments: [shared], error: p.NOT_NOTIFIED });
    });

    it(`still publishes when it ${name} on one that is still shared`, async () => {
      const p = page(shared, found("household"));
      await act(p);
      expect(p.sent.length).toBeGreaterThan(0);
    });
  }
});

describe("making an appointment private", () => {
  for (const audience of ["adults", "private"]) {
    it(`takes its entries down without the title or person (${audience})`, async () => {
      const next = { ...shared, ...logic.audienceColumns(audience), title: "Psychiatric evaluation", person_id: "someone-else" };
      const p = page(shared, failed); // it isn't shared any more, so there is nothing to check
      await p.syncAnnouncements(shared, next);
      expect(p.sent).toEqual([{ type: "appointment.cancelled", source_ref_id: "appointments:a1:booked", reason: "private" }]);

      const due = page(unbooked, failed);
      await due.syncAnnouncements(unbooked, { ...next, scheduled_date: "", scheduled_time: "" });
      expect(due.sent).toEqual([{ type: "appointment.cancelled", source_ref_id: "appointments:a1", reason: "private" }]);
    });
  }
});

describe("a due date moved into the past", () => {
  const overdue = { ...unbooked, next_due_date: "2029-12-01" };
  it("takes down the entry for the earlier date", async () => {
    const p = page(unbooked, found("household"));
    await p.syncAnnouncements(unbooked, overdue);
    expect(p.sent).toMatchObject([{ type: "appointment.cancelled", source_ref_id: "appointments:a1", reason: "past_due" }]);
  });

  it("does the same when an old visit is logged", async () => {
    const p = page(unbooked, found("household"));
    await p.announceVisit(unbooked, overdue, visit);
    expect(p.sent.filter((e) => e.type === "appointment.cancelled"))
      .toMatchObject([{ source_ref_id: "appointments:a1", reason: "past_due" }]);
  });

  it("sends nothing for a new appointment, which has no entry yet", async () => {
    const p = page(overdue, found("household"));
    await p.syncAnnouncements(null, overdue);
    expect(p.sent).toEqual([]);
  });
});

describe("a failed request", () => {
  it("says the old entry may still be there when it couldn't be taken down", async () => {
    const p = page(shared, failed, ["appointment.cancelled"]);
    await p.syncAnnouncements(shared, { ...shared, ...logic.audienceColumns("adults") });
    expect(p.state().error).toBe(p.NOT_REMOVED);
  });

  it("keeps that message when a later request fails too", async () => {
    const p = page(shared, found("household"), ["appointment.cancelled", "appointment.due_soon"]);
    await p.announceVisit(shared, rolled, visit);
    expect(p.state().error).toBe(p.NOT_REMOVED);
  });

  it("says an entry may be missing when one couldn't be added", async () => {
    const p = page(shared, found("household"), ["appointment.booked"]);
    await p.syncAnnouncements(shared, rebooked);
    expect(p.state().error).toBe(p.NOT_NOTIFIED);
  });
});
