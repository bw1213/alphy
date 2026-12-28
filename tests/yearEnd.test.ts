import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { formatReport, runEvening, type EveningDeps } from "@/lib/auto/evening";
import { morningStart, type Broker } from "@/lib/auto/morning";
import { summarize } from "@/lib/auto/perf";
import { clearOldRecords } from "@/lib/auto/clear";
import { appendLog, loadOwned, saveOwned, savePlan, type AutoPlan } from "@/lib/auto/store";
import { closedAround } from "@/lib/auto/calendar";
import type { DataRequest, DataResponse } from "@/lib/data/server";
import type { Bar } from "@/lib/engine/types";
import { tradingDay, type Market } from "@/lib/market/holidays";

let dir: string;
let env: Record<string, string | undefined>;
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), "alphy-ye-")); env = { ALPHY_CONFIG_DIR: dir }; });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const at = (d: string, hm: string) => Date.parse(`${d}T${hm}:00+09:00`);
const bars = (m: Market, end: string, px: number): Bar[] => {
  const out: Bar[] = [];
  for (let t = Date.parse("2026-01-02"); t <= Date.parse(end); t += 864e5) {
    const date = new Date(t).toISOString().slice(0, 10);
    if (tradingDay(m, date, env).open) out.push({ date, open: px, high: px, low: px, close: px, volume: 1000 });
  }
  return out;
};
const plan = (tickers: string[], code: string): AutoPlan => ({
  strategy: { name: "월말", code, params: "{}", rebalance: "M", stopLoss: "", takeProfit: "", warmup: 1 },
  label: "월말", tickers, startDate: "2026-12-02", enabled: true, realConfirmedAt: "2026-12-02", updatedAt: "",
});
const hold = (code: string, qty: number): EveningDeps["holdings"] => async () => ({
  env: "real", cash: 100_000, total: 100_000 + qty * 100, stock: qty * 100,
  holdings: [{ code, name: code, qty, avgPrice: 100, price: 100, value: qty * 100, pnl: 0, pnlRate: 0 }],
});
const res = (data: Record<string, Bar[]>): DataResponse => ({ data, names: {}, benchmark: null, warnings: [], fx: [{ date: "2026-12-30", close: 1400 }] });
const orders = (r: { orders: { side: string; ticker: string }[] }) => r.orders.map((o) => `${o.side} ${o.ticker}`);

const kr = plan(["000001", "000002"], "return { '000002': 1 }");
const krRun = (d: string, deps: EveningDeps = {}) => runEvening(kr, "schedule", {
  load: async (q: DataRequest) => res({ "000001": bars("KR", q.end!, 100), "000002": bars("KR", q.end!, 100) }),
  now: at(d, "18:00"), env, holdings: hold("000001", 10_000), ...deps,
});

describe("월말이 휴장일인 달의 리밸런싱", () => {
  it("한국 종목: 12-30 저녁에 한 번만 계산하고 1-4 아침에 주문", async () => {
    expect(orders(await krRun("2026-12-29"))).toEqual([]);
    const r = await krRun("2026-12-30");
    expect(orders(r)).toEqual(["sell 000001", "buy 000002"]);
    expect(formatReport(r)).toContain("01/04 아침 주문 2건");
    expect((await krRun("2026-12-31")).status).toBe("holiday");
    expect((await krRun("2027-01-01")).status).toBe("holiday");
    const placed: string[] = [];
    const b: Broker = {
      env: "real", openDay: async () => true, orders: async () => [], cancel: async () => "",
      balance: async () => ({ env: "real", holdings: [{ code: "000001", name: "", qty: 10_000, avgPrice: 100, price: 100, value: 0, pnl: 0, pnlRate: 0 }], cash: 0, stockValue: 0, totalValue: 0, pnl: 0 }),
      buyable: async () => 0, place: async (o) => { placed.push(`${o.side} ${o.code}`); return { env: "real", orderNo: "1", orderTime: "", message: "" }; },
    };
    const d = await morningStart(kr, [r], b, at("2027-01-04", "09:40"));
    expect(d.reason).toBeUndefined();
    expect(placed).toEqual(["sell 000001"]);
    expect(orders(await krRun("2027-01-04"))).toEqual([]);
  });

  it("한·미를 섞으면 12-31 미국 종가가 나온 1-1 아침에 한 번만 계산", async () => {
    const mix = plan(["000001", "SPY"], "return { SPY: 1 }");
    const run = (d: string, y: string) => runEvening(mix, "schedule", { load: async () => res({ "000001": bars("KR", y, 100), SPY: bars("US", y, 100) }), now: at(d, "07:00"), env, holdings: hold("000001", 10_000) });
    expect(orders(await run("2026-12-31", "2026-12-30"))).toEqual([]);
    expect(orders(await run("2027-01-01", "2026-12-31"))).toEqual(["sell 000001", "buy SPY"]);
    expect(orders(await run("2027-01-05", "2027-01-04"))).toEqual([]);
  });

  it("closedAround: 운용하는 시장이 모두 쉬는 평일만", () => {
    expect(closedAround(["KR"], "2026-12-30", env)).toEqual(["2026-12-25", "2026-12-31", "2027-01-01"]);
    expect(closedAround(["KR", "US"], "2026-12-30", env)).toEqual(["2026-12-25", "2027-01-01"]);
  });
});

describe("리밸런싱 날 계좌", () => {
  it("전략 목록에서 빠진 종목은 예전에 이 운용이 담은 것만 팖", async () => {
    const holdings = hold("000009", 10_000);
    expect(orders(await krRun("2026-12-30", { holdings }))).toEqual(["buy 000002"]);
    const r = await krRun("2026-12-30", { holdings, former: ["000009"] });
    expect(orders(r)).toEqual(["sell 000009", "buy 000002"]);
    expect(r.orders[1].qty).toBeGreaterThan(9_000);
    expect(orders(await krRun("2026-12-29", { holdings, former: ["000009"] }))).toEqual([]);
  });

  it("다른 종목도 팔기를 켜면 직접 산 종목도 팖", async () => {
    const r = await runEvening({ ...kr, sellOthers: true }, "schedule", { load: async (q: DataRequest) => res({ "000001": bars("KR", q.end!, 100), "000002": bars("KR", q.end!, 100) }), now: at("2026-12-30", "18:00"), env, holdings: hold("000009", 10_000) });
    expect(orders(r)).toEqual(["sell 000009", "buy 000002"]);
  });

  it("전략이 담은 종목은 지난 기록을 지워도 기억하고, 다 팔거나 운용을 그만두면 잊음", async () => {
    savePlan(kr, "owner", env);
    appendLog(await krRun("2026-12-30", { holdings: hold("000009", 10_000), former: ["000009"] }), "owner", env);
    saveOwned(["000002", "000009"], "owner", env);
    clearOldRecords("2027-12-31", "owner", env);
    savePlan({ ...kr, tickers: ["000001"] }, "owner", env);
    expect(loadOwned("owner", env).sort()).toEqual(["000001", "000002"]);
    saveOwned(["000001"], "owner", env);
    expect(loadOwned("owner", env)).toEqual(["000001"]);
    savePlan(null, "owner", env);
    expect(loadOwned("owner", env)).toEqual([]);
  });

  it("계좌를 못 읽으면 실패로 남겨 다시 시도하게 함", async () => {
    const holdings = async () => { throw new Error("조회 오류"); };
    expect(await krRun("2026-12-30", { holdings })).toMatchObject({ status: "error", error: expect.stringContaining("조회 오류") });
    expect((await krRun("2026-12-29", { holdings })).status).toBe("ok");
  });

  it("미리 보기는 리밸런싱 날이 아니어도 주문을 계산", async () => {
    expect(orders(await krRun("2026-12-29", { forceDue: true }))).toEqual(["sell 000001", "buy 000002"]);
  });
});

it("운용을 0원으로 시작해 입금한 계좌의 수익률은 입금액 기준", () => {
  const s = summarize({ key: "", base: { date: "2026-12-21", total: 0 }, points: [{ date: "2026-12-28", total: 1_000_500, pnl: 500 }] });
  expect(s!.pnlPct).toBeCloseTo(0.05, 3);
});
