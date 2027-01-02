import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveDaySettings, type Env } from "../src/db";
import { app } from "../src/index";

const E = env as unknown as Env;

async function req(path: string, method = "GET") {
  const ctx = createExecutionContext();
  const res = await app.request(`http://localhost${path}`, { method, headers: { Origin: "http://localhost" } }, E, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}
const html = async (path: string) => (await req(path)).text();

beforeEach(async () => {
  await E.DB.exec("DELETE FROM articles; DELETE FROM calendars; DELETE FROM started_years WHERE year <> 2026;");
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-02T00:00:00Z") });
});
afterEach(() => vi.useRealTimers());

describe("管理画面で年を指定しないときの年", () => {
  it("暦が 2027 年になっても、始めるまではどの画面も 2026 年", async () => {
    const top = await html("/admin");
    expect(top).toContain("<h2 class=\"m-0\">2026 年</h2>");
    expect(top).not.toContain('href="/admin?year=2027"');
    expect(top).toContain('action="/admin/calendars/2027/start"');
    for (const path of ["/admin/chart", "/admin/bulk", "/admin/markdown", "/admin/markdown?format=hatena", "/admin/chart?year=x", "/admin/bulk?year=x"]) {
      expect(await html(path), path).toContain('href="/admin?year=2026"');
    }
    expect(await html("/admin?year=2025")).toContain("<h2 class=\"m-0\">2025 年</h2>");
  });

  it("2027 年を始めると 2027 年になり、次の年は暦が進むまで始められない", async () => {
    const started = await req("/admin/calendars/2027/start", "POST");
    expect(started.status).toBe(303);
    expect((await req("/admin/calendars/2027/start", "POST")).status).toBe(303);
    const top = await html("/admin?m=year_started");
    expect(top).toContain("<h2 class=\"m-0\">2027 年</h2>");
    expect(top).toContain("新しい年を始めました");
    expect(top).not.toContain("/start\"");
    expect(await html("/admin/chart")).toContain('href="/admin?year=2027"');
    expect((await req("/admin/calendars/2028/start", "POST")).status).toBe(400);
  });

  it("始める前の年にネタだけを登録しても、始めた扱いにせず、切替には出す", async () => {
    await saveDaySettings(E.DB, 2027, { day: 1, idea: "来年のネタ", draft_url: "", preview_url: "" }, null, null);
    const top = await html("/admin");
    expect(top).toContain("<h2 class=\"m-0\">2026 年</h2>");
    expect(top).toContain('<a href="/admin?year=2027">2027</a>');
  });
});
