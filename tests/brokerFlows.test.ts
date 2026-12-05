import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mergeEvents, tossEvent, unexplained, type TossTransaction } from "@/lib/accounts/brokerFlows";
import { accountReturns } from "@/lib/manual/returns";
import { loadHistory, refreshHistory, resolvePending, type KisRaw } from "@/lib/manual/value";
import { tossEvents } from "@/lib/toss/reader";
import type { TossClient } from "@/lib/toss/client";

let dir: string;
let env: Record<string, string | undefined>;
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), "alphy-bflow-")); env = { ALPHY_CONFIG_DIR: dir }; });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const at = (date: string, hm: string) => Date.parse(`${date}T${hm}:00+09:00`);
const tx = (over: Partial<TossTransaction>): TossTransaction => ({ transactionType: "DEPOSIT", currency: "KRW", amount: "1000000", netAmount: "1000000", settlementDate: "2026-11-20", settled: true, transactionTime: "2026-11-20T10:00:00+09:00", ...over });
const noPx = async () => { throw new Error("x"); };

describe("토스 거래내역", () => {
  it("입출금·배당·수수료 부호와 달러 환산, 취소는 반대", () => {
    expect(tossEvent(tx({}), 0)!.amount).toBe(1_000_000);
    expect(tossEvent(tx({ transactionType: "WITHDRAWAL" }), 0)!.amount).toBe(-1_000_000);
    expect(tossEvent(tx({ transactionType: "DEPOSIT", isCancellation: true }), 0)!.amount).toBe(-1_000_000);
    const d = tossEvent(tx({ transactionType: "DIVIDEND", currency: "USD", amount: "12.5", netAmount: "10.5", exchangeRate: "1400", symbol: "UPRO" }), 1300)!;
    expect(d).toMatchObject({ type: "DIVIDEND", amount: 14_700, raw: 10.5, symbol: "UPRO" });
    expect(tossEvent(tx({ transactionType: "FEE", currency: "USD", amount: "1", netAmount: "1", exchangeRate: null }), 1300)!.amount).toBe(-1300);
    expect(tossEvent(tx({ transactionType: "BUY" }), 0)).toBeNull();
    expect(tossEvent(tx({ settled: false }), 0)).toBeNull();
  });

  it("입출금만 수익률 입출금으로, 같은 기록은 한 번만, 직접 넣은 같은 입금은 겹치지 않음", () => {
    let n = 0;
    const id = () => `f${++n}`;
    const dep = tossEvent(tx({}), 0)!;
    const div = tossEvent(tx({ transactionType: "DIVIDEND", amount: "5000", netAmount: "5000", transactionTime: "2026-11-21T09:00:00+09:00", settlementDate: "2026-11-21" }), 0)!;
    const old = tossEvent(tx({ settlementDate: "2026-10-01", transactionTime: "2026-10-01T10:00:00+09:00" }), 0)!;
    const r = mergeEvents([], [], [dep, div, old], "2026-11-01", id);
    expect(r.flows).toHaveLength(1);
    expect(r.flows[0]).toMatchObject({ amount: 1_000_000, date: "2026-11-20", src: dep.key });
    expect(r.events.map((e) => e.type)).toEqual(["DEPOSIT", "DIVIDEND"]);
    const again = mergeEvents(r.events, r.flows, [dep, div], "2026-11-01", id);
    expect(again.added).toHaveLength(0);
    const manual = [{ id: "m", date: "2026-11-20", amount: 1_000_000, at: "2026-11-20T03:00:00.000Z" }];
    const m = mergeEvents([], manual, [dep], "2026-11-01", id);
    expect(m.flows).toHaveLength(1);
    expect(m.events[0].matched).toBe(true);
  });

  it("거래내역을 페이지로 받음", async () => {
    const pages = [{ transactions: [tx({})], nextCursor: "c", hasNext: true }, { transactions: [tx({ transactionType: "INTEREST", amount: "30", netAmount: "30" })], nextCursor: null, hasNext: false }];
    const calls: any[] = [];
    const c = { call: async (o: any) => { calls.push(o); return pages[calls.length - 1]; } } as unknown as TossClient;
    const ev = await tossEvents(c, "123", 0, at("2026-11-25", "12:00"));
    expect(ev.map((e) => e.type)).toEqual(["DEPOSIT", "INTEREST"]);
    expect(calls[0].query.from).toBe("2026-10-25");
    expect(calls[1].query.cursor).toBe("c");
  });

  it("저장 뒤 누적 수익률에서 입금을 뺌", async () => {
    const raw = (cash: number, events?: KisRaw["events"]): KisRaw => ({ env: "real", kr: { cash, total: cash, holdings: [] }, ...(events ? { events } : {}) });
    await refreshHistory("owner", { e: env, load: noPx, now: at("2026-11-19", "19:00"), kis: { "toss-abcd": async () => raw(1_000_000) } });
    const dep = tossEvent(tx({}), 0)!;
    await refreshHistory("owner", { e: env, load: noPx, now: at("2026-11-20", "19:00"), kis: { "toss-abcd": async () => raw(2_000_000, [dep]) } });
    await refreshHistory("owner", { e: env, load: noPx, now: at("2026-11-21", "19:00"), kis: { "toss-abcd": async () => raw(2_000_000, [dep]) } });
    const h = loadHistory("owner", env);
    expect(h.flows!["toss-abcd"]).toHaveLength(1);
    expect(h.pending?.["toss-abcd"] ?? []).toHaveLength(0);
    expect(accountReturns(h.points["toss-abcd"], h.flows!["toss-abcd"]).at(-1)!.ret).toBeCloseTo(0);
  });
});

describe("한국투자증권 평가액 차이", () => {
  const view = (total: number, positions: { ticker: string; qty: number; price: number }[], when: string, usd?: { cash: number; fx: number }) => ({ env: "real", total, at: when, positions, ...(usd ? { usd } : {}) });

  it("시세 변화는 빼고 남는 돈만", () => {
    const a = view(10_000_000, [{ ticker: "069500", qty: 100, price: 50_000 }], "2026-11-20T10:00:00Z");
    expect(unexplained(a, view(10_500_000, [{ ticker: "069500", qty: 100, price: 55_000 }], "2026-11-21T10:00:00Z"))!.amount).toBe(0);
    const dep = unexplained(a, view(13_500_000, [{ ticker: "069500", qty: 100, price: 55_000 }], "2026-11-21T10:00:00Z"))!;
    expect(dep.amount).toBe(3_000_000);
    expect(Math.abs(dep.amount)).toBeGreaterThan(dep.tolerance);
    const fx = unexplained(view(1_400_000, [], "2026-11-20T10:00:00Z", { cash: 1000, fx: 1400 }), view(1_450_000, [], "2026-11-21T10:00:00Z", { cash: 1000, fx: 1450 }))!;
    expect(fx.amount).toBe(0);
  });

  it("매매로 생긴 작은 차이는 허용폭 안", () => {
    const a = view(10_000_000, [{ ticker: "069500", qty: 100, price: 50_000 }], "2026-11-20T10:00:00Z");
    const b = view(10_030_000, [{ ticker: "069500", qty: 50, price: 50_000 }, { ticker: "360750", qty: 100, price: 25_000 }], "2026-11-21T10:00:00Z");
    const u = unexplained(a, b)!;
    expect(Math.abs(u.amount)).toBeLessThanOrEqual(u.tolerance);
  });

  it("후보를 남기고 확인하면 입출금으로", async () => {
    const raw = (cash: number): KisRaw => ({ env: "real", kr: { cash, total: cash, holdings: [] } });
    await refreshHistory("owner", { e: env, load: noPx, now: at("2026-11-19", "19:00"), kis: { kis: async () => raw(5_000_000) } });
    await refreshHistory("owner", { e: env, load: noPx, now: at("2026-11-20", "19:00"), kis: { kis: async () => raw(7_000_000) } });
    let h = loadHistory("owner", env);
    expect(h.pending!.kis).toHaveLength(1);
    expect(h.pending!.kis[0].amount).toBe(2_000_000);
    resolvePending("owner", "kis", h.pending!.kis[0].id, "flow", env);
    h = loadHistory("owner", env);
    expect(h.pending!.kis).toHaveLength(0);
    expect(accountReturns(h.points.kis, h.flows!.kis).at(-1)!.ret).toBeCloseTo(0);
  });

  it("배당·이자로 확인하면 기록만 남기고 수익률엔 그대로", async () => {
    const raw = (cash: number): KisRaw => ({ env: "real", kr: { cash, total: cash, holdings: [] } });
    await refreshHistory("owner", { e: env, load: noPx, now: at("2026-11-19", "19:00"), kis: { kis: async () => raw(5_000_000) } });
    await refreshHistory("owner", { e: env, load: noPx, now: at("2026-11-20", "19:00"), kis: { kis: async () => raw(5_100_000) } });
    let h = loadHistory("owner", env);
    resolvePending("owner", "kis", h.pending!.kis[0].id, "income", env);
    h = loadHistory("owner", env);
    expect(h.events!.kis[0]).toMatchObject({ type: "INCOME", amount: 100_000 });
    expect(h.flows?.kis ?? []).toHaveLength(0);
  });
  it("잔고를 못 읽은 경고에 그 계좌의 증권사 이름", async () => {
    const fail = async (): Promise<KisRaw | null> => { throw new Error("허용 IP 아님"); };
    const r = await refreshHistory("owner", { e: env, load: noPx, now: at("2026-11-22", "19:00"), kis: { "toss-abcd": fail } });
    expect(r.warnings.some((w) => w.startsWith("토스증권 잔고를 읽지 못했습니다"))).toBe(true);
    expect(r.warnings.some((w) => w.includes("한국투자증권"))).toBe(false);
  });
});
