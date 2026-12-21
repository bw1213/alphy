import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, existsSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadSettings, runtimeEnv, saveSettings, updateSettings, ensureSetupCode, settingsPath } from "@/lib/settings/store";
import { checkPassword, hashPassword, issueSession, requireAdmin, setPassword, verifyHash, verifySession, SESSION_COOKIE } from "@/lib/settings/auth";
import { applyPatch, settingsView } from "@/lib/settings/view";
import { tradeCredentials, quoteCredentials } from "@/lib/kis/config";
import { kisEnvFor } from "@/lib/kis/userkeys";

let dir: string;
let env: Record<string, string | undefined>;
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), "alphy-")); env = { ALPHY_CONFIG_DIR: dir }; });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const withCookie = (v?: string) => new Request("http://nas:3000/api/settings", { headers: v ? { cookie: `x=1; ${SESSION_COOKIE}=${encodeURIComponent(v)}` } : {} });

const writeRaw = (o: unknown) => { mkdirSync(dir, { recursive: true }); writeFileSync(settingsPath(env), JSON.stringify(o)); };

describe("settings store", () => {
  it("파일이 없으면 계좌 없음, 저장하면 권한 600", () => {
    expect(loadSettings(env).kis.accounts).toEqual([]);
    updateSettings((s) => { s.kis.orderLimit.perOrder = 5; }, env);
    expect(loadSettings(env).kis.orderLimit.perOrder).toBe(5);
    expect(statSync(settingsPath(env)).mode & 0o777).toBe(0o600);
  });
  it("예전 기본 계좌는 계좌 목록으로 옮김: 주문 대상이던 쪽이 id kis, 다른 쪽은 kis-<env>", () => {
    writeRaw({ kis: {
      real: { appKey: "rk", appSecret: "rs", account: "12345678-01" },
      mock: { appKey: "mk", appSecret: "ms", account: "50012345-01" },
      tradeEnv: "real",
      accounts: [{ id: "kis-abc123", name: "연금저축", env: "real", appKey: "a", appSecret: "b", account: "11112222-22" }],
    } });
    const s = loadSettings(env);
    expect(s.kis.accounts!.map((a) => [a.id, a.env, a.account])).toEqual([["kis", "real", "12345678-01"], ["kis-mock", "mock", "50012345-01"], ["kis-abc123", "real", "11112222-22"]]);
    saveSettings(s, env);
    const raw = JSON.parse(readFileSync(settingsPath(env), "utf8"));
    expect(raw.kis.real).toBeUndefined();
    expect(raw.kis.tradeEnv).toBeUndefined();
    expect(loadSettings(env).kis.accounts!.map((a) => a.id)).toEqual(["kis", "kis-mock", "kis-abc123"]);
  });
  it("주문 대상 쪽 키가 비었으면 키가 있는 쪽이 kis", () => {
    writeRaw({ kis: { real: {}, mock: { appKey: "mk", appSecret: "ms", account: "50012345-01" }, tradeEnv: "real" } });
    expect(loadSettings(env).kis.accounts).toEqual([{ id: "kis", name: "한국투자증권", env: "mock", appKey: "mk", appSecret: "ms", account: "50012345-01" }]);
  });
  it("runtimeEnv 는 실전 잠금만, 환경변수는 읽지 않음", () => {
    expect(runtimeEnv({ ...env, KIS_MOCK_APP_KEY: "env-key", KIS_ALLOW_REAL_ORDERS: "yes" })).toEqual({ KIS_ALLOW_REAL_ORDERS: undefined });
  });
  it("실전 계좌라도 잠금이 안 풀렸으면 실전 주문 불가", () => {
    writeRaw({ kis: { real: { appKey: "rk", appSecret: "rs", account: "12345678-01" }, tradeEnv: "real" } });
    const ke = kisEnvFor({ id: "owner" }, env);
    expect(() => tradeCredentials(ke)).toThrow(/실전 주문이 잠겨/);
    expect(quoteCredentials(ke)?.env).toBe("real");
  });
});

describe("settings view / patch", () => {
  it("보기에는 비밀값이 들어가지 않음", () => {
    updateSettings((s) => { s.kis.accounts = [{ id: "kis", name: "한투", env: "mock", appKey: "PSabcdefgh1234", appSecret: "SUPERSECRET", account: "50012345-01" }]; }, env);
    const v = settingsView(loadSettings(env), env);
    expect(JSON.stringify(v)).not.toMatch(/SUPERSECRET|PSabcdefgh|50012345/);
    expect(v.kisAccounts[0].appKey).toEqual({ set: true, hint: "…1234" });
    expect(v.kisAccounts[0].account.hint).toBe("5001****-01");
  });
  it("잘못된 값은 거부, 원본은 그대로", () => {
    const s0 = loadSettings(env);
    expect(() => applyPatch(s0, { backtest: { commission: -1 } })).toThrow(/수수료/);
    expect(applyPatch(s0, { backtest: { commission: 0.0140527, sellTax: null, source: "kis" } }).backtest).toMatchObject({ commission: 0.0140527, sellTax: null, source: "kis" });
    expect(applyPatch(s0, { kis: { orderLimit: { perDay: 7 } } }).kis.orderLimit.perDay).toBe(7);
    expect(s0.kis.orderLimit.perDay).not.toBe(7);
  });
});

describe("admin auth", () => {
  it("scrypt 해시", () => {
    const h = hashPassword("correct horse");
    expect(h).not.toContain("correct");
    expect(verifyHash("correct horse", h)).toBe(true);
    expect(verifyHash("wrong", h)).toBe(false);
  });
  it("처음엔 설정 코드가 생기고, 비밀번호를 만들면 사라짐", () => {
    expect(requireAdmin(withCookie(), env)?.[0]).toBe(403);
    const code = ensureSetupCode(env);
    expect(code).toMatch(/^[0-9A-F]{8}$/);
    expect(ensureSetupCode(env)).toBe(code); // 다시 불러도 같은 코드
    expect(readFileSync(path.join(dir, "setup-code.txt"), "utf8").trim()).toBe(code);
    expect(() => setPassword("short", env)).toThrow(/8자/);
    setPassword("long-password", env);
    expect(existsSync(path.join(dir, "setup-code.txt"))).toBe(false);
    expect(loadSettings(env).auth.setupCode).toBeUndefined();
    expect(checkPassword("long-password", env)).toBe(true);
    expect(checkPassword("nope-nope", env)).toBe(false);
  });
  it("세션 쿠키: 서명 확인, 만료, 비밀번호 바꾸면 무효", () => {
    setPassword("long-password", env);
    const s = issueSession(env);
    expect(requireAdmin(withCookie(s.value), env)).toBeNull();
    expect(requireAdmin(withCookie(), env)?.[0]).toBe(401);
    const [exp] = s.value.split(".");
    expect(verifySession(`${Number(exp) + 1000}.${s.value.split(".")[1]}`, env)).toBe(false); // 만료 시각 조작
    expect(verifySession(s.value, env, Number(exp) + 1)).toBe(false); // 만료
    setPassword("another-password", env);
    expect(verifySession(s.value, env)).toBe(false);
  });
  it("환경변수 ADMIN_PASSWORD·TRADE_API_TOKEN 은 읽지 않음", () => {
    const e2 = { ...env, ADMIN_PASSWORD: "admin-pass", TRADE_API_TOKEN: "legacy-token" };
    expect(ensureSetupCode(e2)).toMatch(/^[0-9A-F]{8}$/);
    expect(checkPassword("admin-pass", e2)).toBe(false);
    expect(checkPassword("legacy-token", e2)).toBe(false);
  });
  it("깨진 설정 파일이면 기본값으로 동작", () => {
    saveSettings(loadSettings(env), env);
    require("fs").writeFileSync(settingsPath(env), "{not json");
    expect(loadSettings(env).kis.accounts).toEqual([]);
  });
});

import { clientIp, loginBlockedFor, recordFail, resetFails } from "@/lib/settings/auth";
import { addUsage, checkOrderLimit, kstDate, usedToday } from "@/lib/kis/limits";

describe("로그인 잠금", () => {
  beforeEach(() => resetFails());
  it("틀린 주소만 잠기고 다른 주소는 로그인 가능", () => {
    const now = 1_000_000;
    for (let k = 0; k < 5; k++) recordFail("1.1.1.1", now + k);
    expect(loginBlockedFor("1.1.1.1", now + 10)).toBeGreaterThan(0);
    expect(loginBlockedFor("2.2.2.2", now + 10)).toBe(0);
    expect(loginBlockedFor("1.1.1.1", now + 11 * 60_000)).toBe(0); // 10분 뒤 풀림
  });
  it("주소를 바꿔 가며 틀려도 전체 30번이면 모두 잠김", () => {
    for (let k = 0; k < 30; k++) recordFail(`10.0.0.${k}`, 1000 + k);
    expect(loginBlockedFor("9.9.9.9", 2000)).toBeGreaterThan(0);
  });
  it("성공하면 그 주소 기록만 지움", () => {
    for (let k = 0; k < 5; k++) { recordFail("1.1.1.1", 1000); recordFail("2.2.2.2", 1000); }
    resetFails("1.1.1.1");
    expect(loginBlockedFor("1.1.1.1", 2000)).toBe(0);
    expect(loginBlockedFor("2.2.2.2", 2000)).toBeGreaterThan(0);
  });
  it("접속 주소: 프록시가 쓰는 x-real-ip, 없으면 x-forwarded-for 마지막 값 (앞쪽은 접속자가 속일 수 있음)", () => {
    expect(clientIp(new Request("http://nas/", { headers: { "x-forwarded-for": "1.2.3.4, 203.0.113.7" } }))).toBe("203.0.113.7");
    expect(clientIp(new Request("http://nas/", { headers: { "x-forwarded-for": "1.2.3.4, 203.0.113.7", "x-real-ip": "203.0.113.7" } }))).toBe("203.0.113.7");
    expect(clientIp(new Request("http://nas/"))).toBe("unknown");
  });
});

describe("실전 주문 금액 상한", () => {
  it("기본값이 있고 화면에서 바꿀 수 있음", () => {
    const s0 = loadSettings(env);
    expect(s0.kis.orderLimit).toEqual({ perOrder: 1_000_000, perDay: 5_000_000 });
    expect(applyPatch(s0, { kis: { orderLimit: { perOrder: 300000 } } }).kis.orderLimit).toEqual({ perOrder: 300000, perDay: 5_000_000 });
    expect(() => applyPatch(s0, { kis: { orderLimit: { perDay: -1 } } })).toThrow(/상한/);
    expect(settingsView(s0, env).orderLimit.perOrder).toBe(1_000_000);
  });
  it("1회·하루 상한을 넘으면 거부, 0 은 제한 없음", () => {
    const limit = { perOrder: 1_000_000, perDay: 2_000_000 };
    expect(() => checkOrderLimit(900_000, limit, 0)).not.toThrow();
    expect(() => checkOrderLimit(1_000_001, limit, 0)).toThrow(/1회 상한/);
    expect(() => checkOrderLimit(900_000, limit, 1_500_000)).toThrow(/하루 상한/);
    expect(() => checkOrderLimit(9e9, { perOrder: 0, perDay: 0 }, 9e9)).not.toThrow();
    expect(() => checkOrderLimit(0, limit, 0)).toThrow(/계산하지 못해/);
    expect(() => checkOrderLimit(NaN, limit, 0)).toThrow();
  });
  it("하루 합계는 한국 날짜가 바뀌면 0부터", () => {
    const t = Date.parse("2026-11-10T05:00:00Z"); // 한국 14시
    expect(kstDate(Date.parse("2026-11-10T15:30:00Z"))).toBe("2026-11-11");
    expect(addUsage(400_000, env, t)).toBe(400_000);
    expect(addUsage(100_000, env, t)).toBe(500_000);
    expect(usedToday(env, t)).toBe(500_000);
    expect(usedToday(env, t + 24 * 3600_000)).toBe(0);
  });
});

import { cleanStrategy, deleteStrategy, loadStrategies, upsertStrategy } from "@/lib/strategies/library";
import { summarize } from "@/lib/engine/metrics";
import { STRATEGIES } from "@/lib/strategies";
import { runBacktest } from "@/lib/engine/engine";
import { syntheticData } from "@/lib/data/synthetic";

describe("목표 설정", () => {
  it("기본 연 15%·낙폭 25%, 화면에서 변경, 예전 설정 파일에도 기본값이 채워짐", () => {
    updateSettings((s) => { delete (s.backtest as any).targetCagr; delete (s.backtest as any).maxDrawdown; }, env);
    const s0 = loadSettings(env);
    expect(s0.backtest).toMatchObject({ targetCagr: 15, maxDrawdown: 25 });
    expect(applyPatch(s0, { backtest: { targetCagr: 20, maxDrawdown: 30 } }).backtest).toMatchObject({ targetCagr: 20, maxDrawdown: 30 });
    expect(() => applyPatch(s0, { backtest: { targetCagr: 0 } })).toThrow(/목표 수익률/);
    expect(() => applyPatch(s0, { backtest: { maxDrawdown: 150 } })).toThrow(/낙폭/);
  });
  it("달성 판정이 넘겨준 기준을 따른다", () => {
    const eq = [100, 80, 120].map((v, k) => ({ date: `202${k}-01-02`, equity: v, cash: v, invested: 0, benchmark: null }));
    const res = { equity: eq, trades: [], finalPositions: [], signal: null };
    const a = summarize(res, 0.05, 0.25);
    expect(a.meetsTarget).toBe(true);       // CAGR 약 9.5%
    expect(a.withinDrawdown).toBe(true);    // MDD -20%
    const b = summarize(res, 0.15, 0.1);
    expect([b.meetsTarget, b.withinDrawdown, b.target, b.maxDrawdown]).toEqual([false, false, 0.15, 0.1]);
    expect(summarize(res).target).toBe(0.15);
  });
});

describe("내 전략 보관함", () => {
  const item = { name: "내 모멘텀", code: "return {};", params: '{ "k": 5 }', rebalance: "W", stopLoss: "10", takeProfit: "", warmup: 120 };
  it("저장·덮어쓰기·삭제, 파일 권한 600", () => {
    expect(loadStrategies(env)).toEqual([]);
    upsertStrategy(item, env);
    upsertStrategy({ ...item, name: "둘째" }, env);
    const list = upsertStrategy({ ...item, code: "return null;" }, env);
    expect(list.map((s) => s.name).sort()).toEqual(["내 모멘텀", "둘째"]);
    expect(loadStrategies(env).find((s) => s.name === "내 모멘텀")!.code).toBe("return null;");
    expect(statSync(path.join(dir, "users", "owner", "strategies.json")).mode & 0o777).toBe(0o600);
    expect(deleteStrategy("둘째", env).map((s) => s.name)).toEqual(["내 모멘텀"]);
  });
  it("잘못된 값은 거부하거나 안전한 값으로", () => {
    expect(() => cleanStrategy({ ...item, name: " " })).toThrow(/이름/);
    expect(() => cleanStrategy({ ...item, code: "" })).toThrow(/코드/);
    expect(() => cleanStrategy({ ...item, params: "[1]" })).toThrow(/JSON/);
    expect(() => cleanStrategy({ ...item, params: "{oops" })).toThrow(/JSON/);
    expect(cleanStrategy({ ...item, rebalance: "X", stopLoss: "abc", warmup: -5 })).toMatchObject({ rebalance: "M", stopLoss: "", warmup: 0 });
    expect(cleanStrategy({ ...item, rebalance: 5 }).rebalance).toBe(5);
  });
});

describe("기본 전략", () => {
  it("기본 전략 모두 가짜 데이터에서 오류 없이 돌고 추천을 낸다", () => {
    const d = syntheticData(30, "2021-01-01", "2023-12-29");
    for (const st of STRATEGIES) {
      const p = Object.fromEntries(st.params.map((x) => [x.key, x.default]));
      const res = runBacktest({ data: d.data, benchmark: d.benchmark, startDate: "2022-06-01",
        settings: { rebalance: st.rebalance, stopLoss: st.stopLoss, takeProfit: st.takeProfit, rebalanceBand: 0.02, warmup: st.warmup(p) },
        strategy: (c) => st.targetWeights(c, p) });
      expect(res.signal, st.id).not.toBeNull();
      expect(res.equity.length, st.id).toBeGreaterThan(100);
      expect(Number.isFinite(res.equity.at(-1)!.equity), st.id).toBe(true);
    }
    expect(STRATEGIES.map((s) => s.id)).toEqual(["momentum", "ma_cross", "rsi_reversal", "breakout", "low_vol", "lev_mix", "lev_guard", "rotation", "rotation_plus", "trend_parity", "cc_mix"]);
  });
});
