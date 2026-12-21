import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setPassword } from "@/lib/settings/auth";
import { updateSettings } from "@/lib/settings/store";
import { firstOk, longestDaily, type MarketData } from "@/lib/market/provider";
import { marketSources } from "@/lib/market/sources";
import { marketDate, parseCandles, parseListed, toMarketDay, tossMarket } from "@/lib/toss/market";
import { refreshCalendar, resetCalendarRetry, resetProbe, tradingDay, detectLateOpen } from "@/lib/market/holidays";
import { loadStore, refreshStocks, type Provider } from "@/lib/stocks/master";
import { brokerOf } from "@/lib/brokers";

const bar = (date: string, close = 100) => ({ date, open: close, high: close, low: close, close, volume: 1 });

describe("출처 순서·대체", () => {
  it("앞 출처가 실패하면 다음 출처, 다 실패하면 이유를 모아 에러", async () => {
    const toss: MarketData = { id: "toss", label: "토스증권", quote: async () => { throw new Error("ip-not-allowed"); } };
    const kis: MarketData = { id: "kis", label: "한국투자증권", quote: async () => 71000 };
    const r = await firstOk([toss, kis], "quote", (fn) => fn("005930"));
    expect(r).toMatchObject({ value: 71000, by: { id: "kis" } });
    const bad: MarketData = { ...kis, quote: async () => { throw new Error("토큰"); } };
    await expect(firstOk([toss, bad], "quote", (fn) => fn("005930"))).rejects.toThrow(/토스증권: ip-not-allowed \/ 한국투자증권: 토큰/);
    await expect(firstOk([{ id: "x", label: "X" }], "quote", (fn) => fn("005930"))).rejects.toThrow(/API 키가 없습니다/);
  });
  it("일봉: 첫 출처 이력이 짧으면 더 긴 다음 출처", async () => {
    const short: MarketData = { id: "toss", label: "토스증권", daily: async () => [bar("2015-01-02"), bar("2015-01-05")] };
    const long: MarketData = { id: "kis", label: "한국투자증권", daily: async () => [bar("2000-01-04"), bar("2015-01-05")] };
    expect((await longestDaily([short, long], "daily", "005930", "2000-01-01", "2015-01-05")).by.id).toBe("kis");
    const ok: MarketData = { id: "toss", label: "토스증권", daily: async () => [bar("2000-01-04")] };
    let asked = false;
    const spy: MarketData = { id: "kis", label: "한국투자증권", daily: async () => { asked = true; return []; } };
    expect((await longestDaily([ok, spy], "daily", "005930", "2000-01-01", "2000-01-05")).by.id).toBe("toss");
    expect(asked).toBe(false);
  });
});

describe("설정에서 출처 고르기", () => {
  let dir: string; let env: Record<string, string | undefined>;
  beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), "alphy-msrc-")); env = { ALPHY_CONFIG_DIR: dir }; setPassword("owner-password", env); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("토스 키가 있으면 토스증권 먼저, 없으면 한국투자증권만", () => {
    expect(marketSources(env)).toEqual([]);
    updateSettings((s) => { s.kis.accounts = [{ id: "kis", name: "한투", env: "real", appKey: "kis-key", appSecret: "kis-sec" }]; }, env);
    expect(marketSources(env).map((s) => s.id)).toEqual(["kis"]);
    updateSettings((s) => { s.kis.accounts = [...s.kis.accounts!, { id: "toss-abc123", name: "토스", env: "real", broker: "toss", appKey: "tid", appSecret: "tsec" }]; }, env);
    expect(marketSources(env).map((s) => s.id)).toEqual(["toss", "kis"]);
  });
  it("계좌 id 로 증권사 연결 고르기", () => {
    expect(brokerOf("toss-abc123").label).toBe("토스증권");
    expect(brokerOf("kis").label).toBe("한국투자증권");
    expect(brokerOf("kis-a1b2c3").id).toBe("kis");
    expect(brokerOf(undefined).id).toBe("kis");
  });
});

describe("토스증권 시세 해석", () => {
  it("일봉 시각을 그 시장 날짜로", () => {
    expect(marketDate("2026-03-25T00:00:00+09:00", "KR")).toBe("2026-03-25");
    expect(marketDate("2026-03-24T15:00:00Z", "KR")).toBe("2026-03-25");
    expect(marketDate("2026-03-25T00:00:00-04:00", "US")).toBe("2026-03-25");
    const bars = parseCandles([
      { timestamp: "2026-03-25T00:00:00+09:00", openPrice: "100", highPrice: "110", lowPrice: "90", closePrice: "105", volume: "10" },
      { timestamp: "2026-03-24T00:00:00+09:00", openPrice: "", highPrice: "", lowPrice: "", closePrice: "99", volume: "5" },
    ], "KR");
    expect(bars).toEqual([{ date: "2026-03-24", open: 99, high: 99, low: 99, close: 99, volume: 5 }, { date: "2026-03-25", open: 100, high: 110, low: 90, close: 105, volume: 10 }]);
  });
  it("장 운영: 평소와 다른 시각만, 휴장은 닫힘", () => {
    expect(toMarketDay("KR", { date: "2026-11-19", integrated: { regularMarket: { startTime: "2026-11-19T10:00:00+09:00", endTime: "2026-11-19T16:30:00+09:00" } } }))
      .toEqual({ date: "2026-11-19", open: true, timed: true, openAt: "10:00", closeAt: "16:30" });
    expect(toMarketDay("KR", { date: "2026-11-20", integrated: { regularMarket: { startTime: "2026-11-20T09:00:00+09:00", endTime: "2026-11-20T15:30:00+09:00" } } }))
      .toEqual({ date: "2026-11-20", open: true, timed: true });
    expect(toMarketDay("KR", { date: "2026-12-25", integrated: null })).toEqual({ date: "2026-12-25", open: false });
    expect(toMarketDay("US", { date: "2026-11-27", regularMarket: { startTime: "2026-11-27T23:30:00+09:00", endTime: "2026-11-28T03:00:00+09:00" } }))
      .toEqual({ date: "2026-11-27", open: true, timed: true, closeAt: "13:00" });
  });
  it("종목 목록: 종류 이름, 미국은 주식·ETF 로", () => {
    expect(parseListed([{ symbol: "069500", name: "KODEX 200", securityType: "ETF" }, { symbol: "X", name: "워런트", securityType: "STOCK_WARRANTS" }], "KOSPI"))
      .toEqual([{ code: "069500", name: "KODEX 200", market: "KOSPI", type: "ETF" }]);
    expect(parseListed([{ symbol: "brk.b", name: "버크셔", securityType: "STOCK" }, { symbol: "TSM", name: "TSMC", securityType: "DEPOSITARY_RECEIPT" }], "NYSE").map((x) => [x.code, x.type]))
      .toEqual([["BRK.B", "주식"], ["TSM", "주식"]]);
  });
  it("일봉은 200개씩 과거로 넘기며 시작일까지", async () => {
    const calls: Record<string, string | undefined>[] = [];
    const pages = [
      { candles: [{ timestamp: "2026-03-25T00:00:00+09:00", closePrice: "3" }, { timestamp: "2026-03-24T00:00:00+09:00", closePrice: "2" }], nextBefore: "2026-03-23T00:00:00+09:00" },
      { candles: [{ timestamp: "2026-03-23T00:00:00+09:00", closePrice: "1" }, { timestamp: "2026-03-20T00:00:00+09:00", closePrice: "0.5" }], nextBefore: "2026-03-19T00:00:00+09:00" },
    ];
    const c: any = { call: async (o: any) => { calls.push(o.query); return pages[calls.length - 1]; } };
    const bars = await tossMarket(c).daily!("005930", "2026-03-23", "2026-03-25");
    expect(bars.map((b) => b.close)).toEqual([1, 2, 3]);
    expect(calls).toHaveLength(2);
    expect(calls[1].before).toBe("2026-03-23T00:00:00+09:00");
    expect(calls[0]).toMatchObject({ symbol: "005930", interval: "1d", adjusted: "true", count: "200" });
  });
  it("장 운영은 평일마다 묻고, 그날이 아니라 다른 영업일을 주면 휴장", async () => {
    const asked: string[] = [];
    const c: any = { call: async (o: any) => {
      const d = o.query.date; asked.push(d);
      const today = d === "2026-12-25" ? { date: "2026-12-28", integrated: { regularMarket: { startTime: "2026-12-28T09:00:00+09:00", endTime: "2026-12-28T15:30:00+09:00" } } }
        : { date: d, integrated: { regularMarket: { startTime: `${d}T09:00:00+09:00`, endTime: `${d}T15:30:00+09:00` } } };
      return { today, previousBusinessDay: today, nextBusinessDay: today };
    } };
    const days = await tossMarket(c).calendar!("KR", "2026-12-21");
    expect(asked).not.toContain("2026-12-26");
    expect(days.find((d) => d.date === "2026-12-25")).toEqual({ date: "2026-12-25", open: false });
    expect(days.find((d) => d.date === "2026-12-24")).toMatchObject({ open: true, timed: true });
  });
});

describe("휴장일·장 시간 받기", () => {
  let dir: string; let env: Record<string, string | undefined>;
  beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), "alphy-mcal-")); env = { ALPHY_CONFIG_DIR: dir }; resetCalendarRetry(); resetProbe(); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const toss = (fail = false): MarketData => ({
    id: "toss", label: "토스증권",
    calendar: async (m) => {
      if (fail) throw new Error("ip-not-allowed");
      return m === "KR"
        ? [{ date: "2027-01-04", open: true, timed: true, openAt: "10:00" }, { date: "2027-01-05", open: true, timed: true }, { date: "2026-12-31", open: false }]
        : [{ date: "2026-11-27", open: true, timed: true, closeAt: "13:00" }, { date: "2026-11-26", open: false }];
    },
  });
  const kis: MarketData = { id: "kis", label: "한국투자증권", calendar: async (m) => { if (m !== "KR") throw new Error("미국 없음"); return [{ date: "2027-01-04", open: true }]; } };

  it("토스증권에서 한국·미국 장 시간까지", async () => {
    const c = await refreshCalendar(env, { now: Date.parse("2026-11-25T00:00:00Z"), sources: [toss(), kis] });
    expect(c).toMatchObject({ krBy: "토스증권", usBy: "토스증권" });
    expect(tradingDay("KR", "2027-01-04", env)).toMatchObject({ open: true, source: "api", openAt: "10:00" });
    expect(tradingDay("KR", "2027-01-05", env)).toEqual({ date: "2027-01-05", open: true, source: "api" });
    expect(tradingDay("US", "2026-11-27", env)).toMatchObject({ open: true, source: "api", closeAt: "13:00" });
    expect(tradingDay("US", "2026-11-26", env)).toMatchObject({ open: false, source: "api" });
  });
  it("토스가 안 되면 한국투자증권(장 시간 없음 → 규칙으로 새해 첫날 10시)", async () => {
    const c = await refreshCalendar(env, { now: Date.parse("2026-11-25T00:00:00Z"), sources: [toss(true), kis] });
    expect(c.krBy).toBe("한국투자증권");
    expect(c.usError).toMatch(/ip-not-allowed/);
    expect(tradingDay("KR", "2027-01-04", env)).toMatchObject({ open: true, source: "api", openAt: "10:00", name: "새해 첫 거래일" });
    expect(tradingDay("US", "2026-11-27", env)).toMatchObject({ source: "rule", closeAt: "13:00" });
  });
  it("늦은 개장 감지는 토스 일봉 거래량 먼저", async () => {
    const vol: MarketData = { id: "toss", label: "토스증권", dayVolume: async () => 0 };
    expect(await detectLateOpen(env, { now: Date.parse("2026-11-19T09:01:00+09:00"), sources: [vol] })).toBe(true);
  });
});

describe("종목 목록", () => {
  let dir: string; let env: Record<string, string | undefined>;
  beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), "alphy-mstk-")); env = { ALPHY_CONFIG_DIR: dir }; });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("토스증권 먼저, 안 되는 시장은 마스터 파일", async () => {
    const providers: Provider[] = [
      { label: "KOSPI", load: async () => [{ code: "000001", name: "파일", market: "KOSPI" }] },
      { label: "NASDAQ", load: async () => [{ code: "AAPL", name: "애플(파일)", market: "NASDAQ" }] },
    ];
    const t: MarketData = { id: "toss", label: "토스증권", stocks: async (m) => { if (m !== "KOSPI") throw new Error("x"); return [{ code: "005930", name: "삼성전자", market: "KOSPI", type: "주식" }]; } };
    await refreshStocks(env, fetch, providers, [t]);
    const s = loadStore(env);
    expect(s.entries.map((x) => x.code)).toEqual(["005930", "AAPL"]);
    expect(s.by).toEqual({ KOSPI: "토스증권", NASDAQ: "한국투자증권" });
  });
});
