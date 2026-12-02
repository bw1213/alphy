import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setPassword } from "@/lib/settings/auth";
import { updateSettings } from "@/lib/settings/store";
import { getUser } from "@/lib/settings/users";
import { acctFile, OWNER_ID } from "@/lib/settings/userdir";
import { applyKisAccountOp } from "@/lib/kis/kisAccounts";
import { checkTradeReady } from "@/lib/kis/access";
import { kisAccountIds, kisEnvFor, tossAccountFor } from "@/lib/kis/userkeys";
import { hasKisAccount } from "@/lib/manual/kis";
import { TossClient } from "@/lib/toss/client";
import { parseHoldings, parseTossOrders, tossBalance, tossDayOrders, tossOrderBody, tossPlace } from "@/lib/toss/trading";
import { tossRaw } from "@/lib/toss/reader";

const primary = { real: { account: "11112222-01" }, mock: { account: "50011111-01" } };

describe("토스증권 계좌 붙이기", () => {
  const add = (list: any[], x: Record<string, string>) => applyKisAccountOp(list, { action: "add", broker: "toss", appKey: "tsck_live_id", appSecret: "sec", ...x } as any, primary, () => false);
  it("toss- id, 늘 실전, 새로 넣으면 2단계 인증", () => {
    const r = add([], { name: "토스", env: "mock" });
    expect(r.id).toMatch(/^toss-[a-f0-9]{6}$/);
    expect(r.list[0]).toMatchObject({ broker: "toss", env: "real" });
    expect(r.list[0].account).toBeUndefined();
    expect(r.toReal).toBe(true);
    const e = applyKisAccountOp(r.list, { action: "edit", id: r.id, name: "토스 종합", appKey: "", appSecret: "" }, primary, () => false);
    expect(e.toReal).toBe(false);
    expect(e.list[0]).toMatchObject({ name: "토스 종합", appKey: "tsck_live_id", appSecret: "sec" });
  });
  it("Client ID·Secret 필수, 계좌번호는 숫자, 같은 계좌 두 번 안 됨", () => {
    expect(() => applyKisAccountOp([], { action: "add", broker: "toss", name: "A" }, primary, () => false)).toThrow(/Client ID/);
    const r = add([], { name: "A", account: "123-4567-8901" });
    expect(r.list[0].account).toBe("12345678901");
    expect(() => add(r.list, { name: "B", account: "12345678901" })).toThrow(/이미/);
  });
});

describe("토스 계좌 설정 읽기", () => {
  let dir: string; let env: Record<string, string | undefined>;
  beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), "alphy-toss-")); env = { ALPHY_CONFIG_DIR: dir }; setPassword("owner-password", env); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("계좌 목록·파일 이름·실전 잠금", () => {
    updateSettings((s) => { s.kis.accounts = [{ id: "toss-abc123", name: "토스", env: "real", broker: "toss", appKey: "id", appSecret: "sec" }]; }, env);
    const u = getUser(OWNER_ID, env)!;
    expect(kisAccountIds(OWNER_ID, env)).toEqual(["kis", "toss-abc123"]);
    expect(acctFile("auto.json", "toss-abc123")).toBe("auto.toss-abc123.json");
    expect(tossAccountFor(OWNER_ID, "toss-abc123", env)).toEqual({ clientId: "id", clientSecret: "sec", account: "" });
    expect(tossAccountFor(OWNER_ID, "kis", env)).toBeNull();
    expect(hasKisAccount(u, env, "toss-abc123")).toBe(true);
    expect(kisEnvFor(u, env, "toss-abc123").KIS_TRADE_ENV).toBe("real");
    expect(() => checkTradeReady(u, env, "toss-abc123")).toThrow(/잠겨/);
  });
});

type Call = { url: string; init: RequestInit };
function fake(routes: Record<string, (c: Call) => { status?: number; body: unknown; headers?: Record<string, string> }>) {
  const calls: Call[] = [];
  const f = (async (url: string, init: RequestInit) => {
    const c = { url: String(url), init }; calls.push(c);
    const u = new URL(c.url);
    const key = `${init.method ?? "GET"} ${u.pathname}`;
    const h = routes[key];
    if (!h) return new Response(JSON.stringify({ error: { code: "not-found", message: key } }), { status: 404 });
    const r = h(c);
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: r.headers });
  }) as unknown as typeof fetch;
  return { f, calls };
}

const holdings = {
  result: {
    items: [
      { symbol: "005930", name: "삼성전자", marketCountry: "KR", currency: "KRW", quantity: "10", lastPrice: "72000", averagePurchasePrice: "65000", marketValue: { amount: "720000" }, profitLoss: { amount: "70000", rate: "0.1077" } },
      { symbol: "UPRO", name: "ProShares UltraPro S&P500", marketCountry: "US", currency: "USD", quantity: "3", lastPrice: "90.5", averagePurchasePrice: "80", marketValue: { amount: "271.5" }, profitLoss: { amount: "31.5", rate: "0.13" } },
    ],
  },
};

describe("토스 클라이언트", () => {
  const base = () => fake({
    "POST /oauth2/token": () => ({ body: { access_token: "T1", token_type: "Bearer", expires_in: 86400 } }),
    "GET /api/v1/accounts": () => ({ body: { result: [{ accountNo: "99988877766", accountSeq: 7, accountType: "BROKERAGE" }] } }),
    "GET /api/v1/holdings": () => ({ body: holdings }),
    "GET /api/v1/buying-power": (c) => ({ body: { result: { currency: new URL(c.url).searchParams.get("currency"), cashBuyingPower: new URL(c.url).searchParams.get("currency") === "USD" ? "100.25" : "500000" } } }),
    "GET /api/v1/exchange-rate": () => ({ body: { result: { rate: "1380", midRate: "1375" } } }),
    "POST /api/v1/orders": () => ({ body: { result: { orderId: "ord-1", clientOrderId: "x" } } }),
  });

  it("토큰은 form 으로 한 번 받고, 계좌 헤더에 accountSeq", async () => {
    const { f, calls } = base();
    const c = new TossClient({ clientId: "id", clientSecret: "sec" }, { fetch: f, cacheDir: null, minIntervalMs: 0 });
    const b = await tossBalance(c, "", "KR");
    expect(b).toMatchObject({ env: "real", cash: 500000, stockValue: 720000, totalValue: 1220000 });
    expect(b.holdings.map((h) => h.code)).toEqual(["005930"]);
    await tossBalance(c, "", "US");
    expect(calls.filter((x) => x.url.endsWith("/oauth2/token"))).toHaveLength(1);
    const tok = calls.find((x) => x.url.endsWith("/oauth2/token"))!;
    expect(String(tok.init.body)).toContain("grant_type=client_credentials");
    const h = calls.find((x) => x.url.includes("/holdings"))!.init.headers as Record<string, string>;
    expect(h["x-tossinvest-account"]).toBe("7");
    expect(h.authorization).toBe("Bearer T1");
    expect(calls.filter((x) => x.url.endsWith("/accounts"))).toHaveLength(1);
  });

  it("없는 계좌번호면 알아듣게 에러", async () => {
    const { f } = base();
    const c = new TossClient({ clientId: "id", clientSecret: "sec" }, { fetch: f, cacheDir: null, minIntervalMs: 0 });
    await expect(tossBalance(c, "11111111111", "KR")).rejects.toThrow(/계좌번호/);
  });

  it("허용 IP 오류에 안내를 붙이고, 끊긴 토큰은 한 번 다시 받는다", async () => {
    let n = 0;
    const { f, calls } = fake({
      "POST /oauth2/token": () => ({ body: { access_token: `T${++n}`, expires_in: 86400 } }),
      "GET /api/v1/prices": (c) => ((c.init.headers as any).authorization === "Bearer T1"
        ? { status: 401, body: { error: { code: "token-revoked", message: "revoked" } } }
        : { body: { result: [{ symbol: "005930", lastPrice: "70000", currency: "KRW" }] } }),
      "GET /api/v1/stocks": () => ({ status: 403, body: { error: { code: "ip-not-allowed", message: "허용되지 않은 IP" } } }),
    });
    const c = new TossClient({ clientId: "id", clientSecret: "sec" }, { fetch: f, cacheDir: null, minIntervalMs: 0 });
    expect(await c.call<any[]>({ method: "GET", path: "/api/v1/prices", query: { symbols: "005930" } })).toHaveLength(1);
    expect(calls.filter((x) => x.url.endsWith("/oauth2/token"))).toHaveLength(2);
    await expect(c.call({ method: "GET", path: "/api/v1/stocks" })).rejects.toThrow(/허용 IP/);
  });

  it("429 는 Retry-After 만큼 쉬고 다시", async () => {
    let n = 0; const slept: number[] = [];
    const { f } = fake({
      "POST /oauth2/token": () => ({ body: { access_token: "T", expires_in: 86400 } }),
      "GET /api/v1/prices": () => (++n === 1 ? { status: 429, body: { error: { code: "rate-limit-exceeded", message: "x" } }, headers: { "retry-after": "2" } } : { body: { result: [] } }),
    });
    const c = new TossClient({ clientId: "id", clientSecret: "sec" }, { fetch: f, cacheDir: null, minIntervalMs: 0, sleep: async (ms) => { slept.push(ms); } });
    await c.call({ method: "GET", path: "/api/v1/prices" });
    expect(slept).toEqual([2000]);
  });

  it("주문 본문: 국내 시장가, 미국 지정가 가격 단위", async () => {
    expect(tossOrderBody({ code: "005930", side: "buy", qty: 3, type: "market" }, "KR")).toEqual({ symbol: "005930", side: "BUY", orderType: "MARKET", quantity: "3" });
    expect(tossOrderBody({ code: "UPRO", side: "sell", qty: 2, type: "limit", price: 90.456 }, "US")).toMatchObject({ side: "SELL", orderType: "LIMIT", price: "90.46" });
    expect(() => tossOrderBody({ code: "UPRO", side: "sell", qty: 0.5, type: "market" }, "US")).toThrow(/정수/);
    const { f, calls } = base();
    const c = new TossClient({ clientId: "id", clientSecret: "sec" }, { fetch: f, cacheDir: null, minIntervalMs: 0 });
    const r = await tossPlace(c, "", { code: "005930", side: "buy", qty: 1, type: "market" }, "KR");
    expect(r).toMatchObject({ env: "real", orderNo: "ord-1" });
    const body = JSON.parse(String(calls.find((x) => x.url.endsWith("/api/v1/orders"))!.init.body));
    expect(body.clientOrderId).toMatch(/^alphy-/);
  });

  it("잔고 읽기: 원화·달러 예수금과 환율", async () => {
    const { f } = base();
    const c = new TossClient({ clientId: "id", clientSecret: "sec" }, { fetch: f, cacheDir: null, minIntervalMs: 0 });
    const raw = await tossRaw(c, "");
    expect(raw.kr).toMatchObject({ cash: 500000, total: 1220000 });
    expect(raw.us).toMatchObject({ cashUsd: 100.25, fx: 1375 });
    expect(raw.us!.holdings[0]).toMatchObject({ code: "UPRO", qty: 3, price: 90.5, avgPrice: 80 });
  });
});

describe("토스 주문 내역", () => {
  it("상태를 체결·미체결·취소로 바꾼다", () => {
    const o = parseTossOrders([
      { orderId: "a", symbol: "005930", side: "BUY", orderType: "MARKET", status: "PARTIAL_FILLED", price: null, quantity: "10", orderedAt: "2026-12-02T08:40:01+09:00", execution: { filledQuantity: "4", averageFilledPrice: "70000" } },
      { orderId: "b", symbol: "000660", side: "SELL", orderType: "LIMIT", status: "CANCELED", price: "200000", quantity: "5", orderedAt: "2026-12-02T08:40:02+09:00", execution: { filledQuantity: "1" } },
      { orderId: "c", symbol: "000660", side: "SELL", orderType: "LIMIT", status: "CANCEL_REJECTED", price: "200000", quantity: "5", orderedAt: "2026-12-02T08:41:00+09:00" },
    ]);
    expect(o).toHaveLength(2);
    expect(o[0]).toMatchObject({ orderNo: "a", side: "buy", qty: 10, filledQty: 4, openQty: 6, avgPrice: 70000, cancelled: false, time: "084001" });
    expect(o[1]).toMatchObject({ orderNo: "b", side: "sell", openQty: 0, cancelled: true });
  });
  it("시장별로 나누고 미국은 앞뒤 하루를 본다", async () => {
    const seen: string[] = [];
    const { f } = fake({
      "POST /oauth2/token": () => ({ body: { access_token: "T", expires_in: 86400 } }),
      "GET /api/v1/accounts": () => ({ body: { result: [{ accountNo: "1", accountSeq: 1, accountType: "BROKERAGE" }] } }),
      "GET /api/v1/orders": (c) => {
        const q = new URL(c.url).searchParams; seen.push(`${q.get("status")} ${q.get("from") ?? ""}~${q.get("to") ?? ""}`);
        const row = (id: string, symbol: string) => ({ orderId: id, symbol, side: "BUY", orderType: "LIMIT", status: "FILLED", price: "1", quantity: "1", orderedAt: "2026-12-02T00:00:00+09:00", execution: { filledQuantity: "1" } });
        return { body: { result: { orders: q.get("status") === "OPEN" ? [] : [row("k", "005930"), row("u", "UPRO")], nextCursor: null, hasNext: false } } };
      },
    });
    const c = new TossClient({ clientId: "id", clientSecret: "sec" }, { fetch: f, cacheDir: null, minIntervalMs: 0 });
    expect((await tossDayOrders(c, "", "2026-12-02", "KR")).map((x) => x.orderNo)).toEqual(["k"]);
    expect((await tossDayOrders(c, "", "2026-12-02", "US")).map((x) => x.orderNo)).toEqual(["u"]);
    expect(seen).toContain("CLOSED 2026-12-01~2026-12-03");
  });
  it("보유 종목을 시장별로", () => {
    expect(parseHoldings(holdings.result.items, "US").map((h) => h.code)).toEqual(["UPRO"]);
  });
});
