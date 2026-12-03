/**
 * KIS REST 클라이언트 (서버 전용).
 * - 접근토큰: 하루(24h) 유효, 1분에 1회만 발급 가능 → 메모리 + .cache/kis/ 파일에 저장해 재사용
 * - 호출 간격 제한(실전 20건/초, 모의 2건/초) → 앱키별 직렬 대기열, 같은 계좌는 앱키가 달라도 한 줄로
 * - "초당 거래건수 초과"(EGW00201·EGW00215)는 점점 길게 쉬며 재시도, 토큰 만료(EGW00123)는 재발급 후 1회 재시도
 */
import { createHash } from "crypto";
import { promises as fs } from "fs";
import path from "path";
import { KIS_BASE_URL, KIS_MIN_INTERVAL_MS, type KisCredentials, type KisEnv } from "./config";

export class KisError extends Error {
  constructor(message: string, public code?: string, public status?: number) { super(message); }
}

export interface KisResponse {
  rt_cd?: string;
  msg_cd?: string;
  msg1?: string;
  [k: string]: unknown;
}

export interface KisCallResult<T extends KisResponse = KisResponse> {
  body: T;
  /** 다음 페이지가 있으면 "M" 또는 "F" */
  trCont: string;
}

interface Token { token: string; expiresAt: number; keyHash: string }

export interface KisClientOptions {
  fetch?: typeof fetch;
  cacheDir?: string | null;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  minIntervalMs?: number;
  accountIntervalMs?: number;
}

const RATE_LIMIT = new Set(["EGW00201", "EGW00215"]);
const RATE_RETRIES = 6;
const ACCOUNT_INTERVAL_MS: Record<KisEnv, number> = { real: 250, mock: 520 };
const TOKEN_EXPIRED = new Set(["EGW00123", "EGW00121"]);

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

class Lane {
  private queue: Promise<unknown> = Promise.resolve();
  private last = 0;
  constructor(private readonly interval: number) {}

  run<T>(fn: () => Promise<T>, sleep: (ms: number) => Promise<void>, now: () => number): Promise<T> {
    const go = this.queue.then(async () => {
      const wait = this.last + this.interval - now();
      if (wait > 0) await sleep(wait);
      this.last = now();
      return fn();
    });
    this.queue = go.catch(() => undefined);
    return go;
  }

  hold(until: number) { this.last = Math.max(this.last, until - this.interval); }
}

// Next.js 는 예약 실행기와 화면 API 를 따로 묶어 모듈이 둘 이상 생길 수 있어 프로세스 전체에서 하나로
const shared = globalThis as typeof globalThis & { __alphyKisLanes?: Map<string, Lane>; __alphyKisClients?: Map<string, KisClient> };
const accountLanes = (shared.__alphyKisLanes ??= new Map<string, Lane>());
const accountLane = (key: string, interval: number) => {
  let l = accountLanes.get(key);
  if (!l) { l = new Lane(interval); accountLanes.set(key, l); }
  return l;
};

export class KisClient {
  private token: Token | null = null;
  private tokenPromise: Promise<string> | null = null;
  private readonly lane: Lane;
  private readonly accountInterval: number;
  private readonly f: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly cacheDir: string | null;
  readonly base: string;

  constructor(readonly cred: KisCredentials, opt: KisClientOptions = {}) {
    this.f = opt.fetch ?? fetch;
    this.sleep = opt.sleep ?? realSleep;
    this.now = opt.now ?? Date.now;
    this.cacheDir = opt.cacheDir === undefined ? path.join(process.cwd(), ".cache", "kis") : opt.cacheDir;
    this.lane = new Lane(opt.minIntervalMs ?? KIS_MIN_INTERVAL_MS[cred.env]);
    this.accountInterval = opt.accountIntervalMs ?? ACCOUNT_INTERVAL_MS[cred.env];
    this.base = KIS_BASE_URL[cred.env];
  }

  get env(): KisEnv { return this.cred.env; }

  private get keyHash() {
    return createHash("sha256").update(this.cred.appKey).digest("hex").slice(0, 16);
  }
  private get tokenFile() { return this.cacheDir ? path.join(this.cacheDir, `token-${this.cred.env}-${this.keyHash}.json`) : null; }

  /** 만료 1시간 전부터는 새로 발급 */
  private valid(t: Token | null): t is Token {
    return !!t && t.keyHash === this.keyHash && t.expiresAt - this.now() > 3600_000;
  }

  async getToken(force = false): Promise<string> {
    if (!force && this.valid(this.token)) return this.token.token;
    if (this.tokenPromise) return this.tokenPromise;
    this.tokenPromise = (async () => {
      if (!force && this.tokenFile) {
        try {
          const t = JSON.parse(await fs.readFile(this.tokenFile, "utf8")) as Token;
          if (this.valid(t)) { this.token = t; return t.token; }
        } catch { /* 없음 */ }
      }
      const res = await this.f(`${this.base}/oauth2/tokenP`, {
        method: "POST",
        headers: { "content-type": "application/json; charset=utf-8" },
        body: JSON.stringify({ grant_type: "client_credentials", appkey: this.cred.appKey, appsecret: this.cred.appSecret }),
        cache: "no-store",
      });
      const j = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok || typeof j.access_token !== "string") {
        const msg = String(j.error_description ?? j.msg1 ?? `HTTP ${res.status}`);
        throw new KisError(`한국투자증권 접근토큰 발급 실패: ${msg} (앱키·시크릿과 실전/모의 구분을 확인하세요. 토큰은 1분에 한 번만 발급됩니다)`,
          String(j.error_code ?? j.msg_cd ?? ""), res.status);
      }
      const expiresIn = Number(j.expires_in) || 86400;
      const t: Token = { token: j.access_token, expiresAt: this.now() + expiresIn * 1000, keyHash: this.keyHash };
      this.token = t;
      if (this.tokenFile) {
        try {
          await fs.mkdir(path.dirname(this.tokenFile), { recursive: true });
          await fs.writeFile(this.tokenFile, JSON.stringify(t), { mode: 0o600 });
        } catch { /* 캐시 실패는 무시 */ }
      }
      return t.token;
    })();
    try { return await this.tokenPromise; } finally { this.tokenPromise = null; }
  }

  private throttle<T>(account: string | undefined, fn: () => Promise<T>): Promise<T> {
    const app = () => this.lane.run(fn, this.sleep, this.now);
    if (!account) return app();
    return accountLane(`${this.env}:${account}`, this.accountInterval).run(app, this.sleep, this.now);
  }

  async call<T extends KisResponse = KisResponse>(opts: {
    method: "GET" | "POST";
    path: string;
    trId: string;
    query?: Record<string, string>;
    body?: Record<string, string>;
    trCont?: string;
  }): Promise<KisCallResult<T>> {
    let retriedToken = false;
    const p = opts.query ?? opts.body ?? {};
    const account = p.CANO ? `${p.CANO}-${p.ACNT_PRDT_CD ?? ""}` : undefined;
    for (let attempt = 0; ; attempt++) {
      const token = await this.getToken();
      const url = new URL(this.base + opts.path);
      for (const [k, v] of Object.entries(opts.query ?? {})) url.searchParams.set(k, v);
      const res = await this.throttle(account, () => this.f(url.toString(), {
        method: opts.method,
        headers: {
          "content-type": "application/json; charset=utf-8",
          authorization: `Bearer ${token}`,
          appkey: this.cred.appKey,
          appsecret: this.cred.appSecret,
          tr_id: opts.trId,
          tr_cont: opts.trCont ?? "",
          custtype: "P",
        },
        body: opts.body ? JSON.stringify(opts.body) : undefined,
        cache: "no-store",
      }));
      const body = (await res.json().catch(() => ({}))) as T;
      const code = String(body.msg_cd ?? "");
      if (RATE_LIMIT.has(code) && attempt < RATE_RETRIES) {
        const wait = Math.min(500 * 2 ** attempt, 4000) + Math.floor(Math.random() * 200);
        this.lane.hold(this.now() + wait);
        if (account) accountLane(`${this.env}:${account}`, this.accountInterval).hold(this.now() + wait);
        continue;
      }
      if (TOKEN_EXPIRED.has(code) && !retriedToken) { retriedToken = true; await this.getToken(true); continue; }
      if (!res.ok || (body.rt_cd !== undefined && body.rt_cd !== "0")) {
        throw new KisError(`${opts.trId}: ${body.msg1?.trim() || `HTTP ${res.status}`}${code ? ` (${code})` : ""}`, code, res.status);
      }
      return { body, trCont: res.headers.get("tr_cont") ?? "" };
    }
  }
}

const clients = (shared.__alphyKisClients ??= new Map<string, KisClient>());

/** 같은 앱키면 토큰·호출 간격을 함께 쓰고, 계좌번호는 부른 쪽 것을 씀 (앱키 하나로 여러 계좌를 넣은 경우) */
export function getClient(cred: KisCredentials): KisClient {
  const key = `${cred.env}:${cred.appKey}`;
  let c = clients.get(key);
  if (!c) { c = new KisClient(cred); clients.set(key, c); }
  if (c.cred.cano === cred.cano && c.cred.acntPrdtCd === cred.acntPrdtCd) return c;
  const own = { ...c.cred, cano: cred.cano, acntPrdtCd: cred.acntPrdtCd };
  return new Proxy(c, { get: (t, p) => (p === "cred" ? own : Reflect.get(t, p, t)) });
}
