import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import type { DataResponse } from "@/lib/data/server";
import type { Bar } from "@/lib/engine/types";
import type { DayOrder } from "@/lib/kis/orders";
import { runEvening, type EveningReport } from "@/lib/auto/evening";
import { morningFollow, morningStart, unfinishedItems, type Broker, type MorningDay } from "@/lib/auto/morning";
import { krwShort } from "@/lib/auto/scheduler";
import type { AutoPlan } from "@/lib/auto/store";

let dir: string;
let env: Record<string, string | undefined>;
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), "alphy-fx-")); env = { ALPHY_CONFIG_DIR: dir }; });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const PX: Record<string, number> = { "069500": 50_000, SPY: 100_000 };
const at = (date: string, hm: string, m: "KR" | "US") => Date.parse(`${date}T${hm}:00${m === "US" ? "-05:00" : "+09:00"}`);
const bars = (end: string, px: number): Bar[] => {
  const out: Bar[] = [];
  for (let t = Date.parse(end); out.length < 60; t -= 864e5) {
    const d = new Date(t);
    if (d.getUTCDay() % 6) out.unshift({ date: d.toISOString().slice(0, 10), open: px, high: px, low: px, close: px, volume: 1000 });
  }
  return out;
};
const plan: AutoPlan = {
  strategy: { name: "섞기", code: "return { SPY: 1 }", params: "{}", rebalance: "M", stopLoss: "", takeProfit: "", warmup: 1 },
  label: "섞기", tickers: ["069500", "SPY"], startDate: "2026-12-01", enabled: true, updatedAt: "",
};

/** 주문하면 바로 체결되는 증권사 */
function broker(cash: number) {
  const orders: DayOrder[] = [];
  const calls: string[] = [];
  const b: Broker & { calls: string[] } = {
    env: "mock", calls,
    balance: async () => ({ env: "mock", holdings: [], cash, stockValue: 0, totalValue: 0, pnl: 0 }),
    buyable: async () => cash,
    place: async (o) => {
      calls.push(`${o.side} ${o.code} ${o.qty}`);
      const no = String(orders.length + 1);
      orders.push({ orderNo: no, orgNo: "1", code: o.code, name: o.code, side: o.side, qty: o.qty, filledQty: o.qty, openQty: 0, avgPrice: PX[o.code], price: 0, time: "", cancelled: false });
      return { env: "mock", orderNo: no, orderTime: "", message: "ok", orgNo: "1" };
    },
    orders: async () => orders,
    cancel: async () => "",
    openDay: async () => true,
    quote: async () => 0,
  };
  return b;
}
const NEXT: Record<string, string> = { "2027-01-05": "2027-01-04", "2027-01-06": "2027-01-05", "2027-01-07": "2027-01-06", "2027-01-08": "2027-01-07" };

async function run(m: "KR" | "US", ticker: string, cashBy: Record<string, number>) {
  const days: MorningDay[] = [];
  const calls: Record<string, string[]> = {};
  let r: EveningReport = {
    runDate: "2027-01-04", ranAt: "2027-01-03T22:00:00Z", trigger: "schedule", status: "ok", label: "섞기", markets: ["KR", "US"], dataDate: "2026-12-31", sellLevels: [], warnings: [],
    orders: [{ ticker, name: ticker, side: "buy", qty: 10, price: PX[ticker], amount: 10 * PX[ticker], curQty: 0, targetQty: 10 }],
  };
  let held = 0;
  for (const [date, cash] of Object.entries(cashBy)) {
    if (NEXT[date]) {
      const end = NEXT[date];
      const load = async (): Promise<DataResponse> => ({ data: { "069500": bars(end, PX["069500"]), SPY: bars(end, PX.SPY) }, names: {}, benchmark: null, warnings: [], fx: [{ date: end, close: 1400 }] });
      const holdings = async () => ({ env: "mock" as const, holdings: held ? [{ code: ticker, name: ticker, qty: held, avgPrice: 0, price: PX[ticker], value: 0, pnl: 0, pnlRate: 0 }] : [], total: 1_100_000, cash: 1_100_000 - held * PX[ticker], stock: held * PX[ticker] });
      r = await runEvening(plan, "schedule", { load, now: at(date, "07:00", "KR"), env, user: "owner", holdings, unfinished: unfinishedItems(days, "섞기", m, date) });
      expect(r.status).toBe("ok");
    }
    const b = broker(cash);
    const [t0, t1, cutoff] = m === "US" ? ["09:32", "09:45", "10:30"] : ["09:40", "10:15", "11:00"]; // 새해 첫 거래일은 10시 개장
    let d = await morningStart(plan, [r], b, at(date, t0, m), {}, m, days);
    d = await morningFollow(d, b, at(date, t1, m), cutoff);
    d = await morningFollow(d, b, at(date, cutoff, m), cutoff);
    days.push(d);
    held += d.items.reduce((a, x) => a + x.filledQty, 0);
    calls[date] = b.calls;
  }
  return { calls, held };
}

describe("환전이 늦어 못 산 주문", () => {
  for (const [m, t] of [["US", "SPY"], ["KR", "069500"]] as const) {
    it(`${m}: 돈이 없던 날들을 지나 환전한 날 삼`, async () => {
      const { calls, held } = await run(m, t, { "2027-01-04": 0, "2027-01-05": 0, "2027-01-06": 0, "2027-01-07": 5_000_000 });
      expect(calls).toEqual({ "2027-01-04": [], "2027-01-05": [], "2027-01-06": [], "2027-01-07": [`buy ${t} 10`] });
      expect(held).toBe(10);
    });
    it(`${m}: 있던 돈으로 일부만 사도 나머지를 환전한 뒤 삼`, async () => {
      const { calls, held } = await run(m, t, { "2027-01-04": PX[t] * 2.5, "2027-01-05": 0, "2027-01-06": 5_000_000, "2027-01-07": 5_000_000 });
      expect(calls).toEqual({ "2027-01-04": [`buy ${t} 2`], "2027-01-05": [], "2027-01-06": [`buy ${t} 8`], "2027-01-07": [] });
      expect(held).toBe(10);
    });
  }

  it("며칠이 지나면 계좌 현금으로 살 수 있는 만큼만 다시", async () => {
    const load = async (): Promise<DataResponse> => ({ data: { "069500": bars("2027-01-13", 50_000), SPY: bars("2027-01-13", 100_000) }, names: {}, benchmark: null, warnings: [], fx: [{ date: "2027-01-13", close: 1400 }] });
    const go = async (cash: number, retry: number) => (await runEvening(plan, "schedule", { load, now: at("2027-01-14", "07:00", "KR"), env, user: "owner",
      holdings: async () => ({ env: "mock" as const, holdings: [], total: 1_000_000, cash, stock: 0 }), unfinished: [{ ticker: "SPY", side: "buy", qty: 3, retry }] })).orders;
    expect((await go(50_000, 2))[0]).toMatchObject({ qty: 3 });
    expect((await go(250_000, 5))[0]).toMatchObject({ qty: 2 });
    expect(await go(50_000, 5)).toEqual([]);
  });

  it("미국을 팔아 한국을 살 때 모자란 원화", () => {
    const o = (ticker: string, side: "buy" | "sell", amount: number) => ({ ticker, name: ticker, side, qty: 1, price: amount, amount, curQty: 0, targetQty: 0 });
    const r = { accountCash: 50_000, orders: [o("SPY", "sell", 1_000_000), o("069500", "buy", 1_000_000)] } as unknown as EveningReport;
    expect(krwShort(r, 0)).toBeCloseTo(960_000);
    expect(krwShort({ ...r, accountCash: 1_200_000 } as EveningReport, 0)).toBe(0);
    expect(krwShort({ ...r, orders: [r.orders[1]] } as EveningReport, 0)).toBe(0);
  });
});
