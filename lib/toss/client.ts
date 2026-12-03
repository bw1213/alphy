/**
 * 토스증권 Open API 클라이언트 (서버 전용). https://developers.tossinvest.com
 * - 토큰은 client_id 하나에 하나만 유효(새로 받으면 예전 것이 끊김) → 메모리 + .cache/toss/ 에 두고 같이 씀
 * - 허용 IP(토스증권 WTS 설정 → Open API)에 서버 IP가 없으면 403
 */
import { createHash } from "crypto";
import { promises as fs } from "fs";
import path from "path";

export const TOSS_BASE_URL = "https://openapi.tossinvest.com";
const MIN_INTERVAL_MS = 220;

export interface TossCredentials { clientId: string; clientSecret: string }

export class TossError extends Error {
  constructor(message: string, public code?: string, public status?: number) { super(message); }
}

interface Token { token: string; expiresAt: number; keyHash: string }

export interface TossClientOptions {
  fetch?: typeof fetch;
  cacheDir?: string | null;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  minIntervalMs?: number;
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const TOKEN_ERRORS = new Set(["invalid-token", "expired-token", "token-revoked"]);

const HINTS: Record<string, string> = {
  "ip-not-allowed": "토스증권 WTS 설정 → Open API → 허용 IP 관리에 알피 서버(NAS)의 공인 IP를 넣으세요.",
  access_denied: "토스증권 WTS 설정 → Open API → 허용 IP 관리에 알피 서버(NAS)의 공인 IP를 넣으세요.",
  invalid_client: "Client ID·Client Secret 을 확인하세요.",
  "investor-exchange-not-integrated": "토스증권 앱에서 투자자 지시 거래소를 '통합(SOR)'으로 바꾸세요.",
  "insufficient-buying-power": "주문 가능 금액이 모자랍니다(토스증권 API는 자동 환전을 하지 않습니다).",
};

export class TossClient {
  private token: Token | null = null;
  private tokenPromise: Promise<string> | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private lastCall = 0;
  private seq = new Map<string, number>();
  private readonly f: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly cacheDir: string | null;
  private readonly minInterval: number;

  constructor(readonly cred: TossCredentials, opt: TossClientOptions = {}) {
    this.f = opt.fetch ?? fetch;
    this.sleep = opt.sleep ?? realSleep;
    this.now = opt.now ?? Date.now;
    this.cacheDir = opt.cacheDir === undefined ? path.join(process.cwd(), ".cache", "toss") : opt.cacheDir;
    this.minInterval = opt.minIntervalMs ?? MIN_INTERVAL_MS;
  }

  readonly env = "real" as const;

  private get keyHash() { return createHash("sha256").update(this.cred.clientId).digest("hex").slice(0, 16); }
  private get tokenFile() { return this.cacheDir ? path.join(this.cacheDir, `token-${this.keyHash}.json`) : null; }
  private valid(t: Token | null): t is Token { return !!t && t.keyHash === this.keyHash && t.expiresAt - this.now() > 600_000; }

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
      const res = await this.f(`${TOSS_BASE_URL}/oauth2/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "client_credentials", client_id: this.cred.clientId, client_secret: this.cred.clientSecret }).toString(),
        cache: "no-store",
      });
      const j = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok || typeof j.access_token !== "string") {
        const code = String(j.error ?? "");
        const msg = String(j.error_description ?? code ?? "") || `HTTP ${res.status}`;
        throw new TossError(`토스증권 토큰 발급 실패: ${msg}${HINTS[code] ? ` · ${HINTS[code]}` : ""}`, code, res.status);
      }
      const t: Token = { token: j.access_token, expiresAt: this.now() + (Number(j.expires_in) || 86400) * 1000, keyHash: this.keyHash };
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

  private throttle<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(async () => {
      const wait = this.lastCall + this.minInterval - this.now();
      if (wait > 0) await this.sleep(wait);
      this.lastCall = this.now();
      return fn();
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  async call<T = unknown>(opts: { method: "GET" | "POST"; path: string; query?: Record<string, string | undefined>; body?: unknown; /** 계좌번호(숫자, "" 이면 첫 종합매매 계좌). 있으면 계좌 헤더를 붙임 */ account?: string }): Promise<T> {
    let retriedToken = false;
    const seq = opts.account !== undefined ? await this.accountSeq(opts.account) : undefined;
    for (let attempt = 0; ; attempt++) {
      const token = await this.getToken();
      const url = new URL(TOSS_BASE_URL + opts.path);
      for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined && v !== "") url.searchParams.set(k, v);
      const headers: Record<string, string> = { authorization: `Bearer ${token}` };
      if (seq !== undefined) headers["x-tossinvest-account"] = String(seq);
      if (opts.method === "POST") headers["content-type"] = "application/json";
      const res = await this.throttle(() => this.f(url.toString(), {
        method: opts.method, headers, cache: "no-store",
        body: opts.method === "POST" ? JSON.stringify(opts.body ?? {}) : undefined,
      }));
      const j = (await res.json().catch(() => ({}))) as { result?: T; error?: { code?: string; message?: string } };
      const code = String(j.error?.code ?? "");
      if (res.status === 429 && attempt < 4) {
        const after = Number(res.headers.get("retry-after"));
        await this.sleep(after > 0 ? Math.min(after, 10) * 1000 : 500 * 2 ** attempt);
        continue;
      }
      if (res.status === 401 && TOKEN_ERRORS.has(code) && !retriedToken) { retriedToken = true; await this.getToken(true); continue; }
      if (!res.ok || j.error) {
        const msg = j.error?.message?.trim() || `HTTP ${res.status}`;
        throw new TossError(`토스증권 ${opts.path}: ${msg}${code ? ` (${code})` : ""}${HINTS[code] ? ` · ${HINTS[code]}` : ""}`, code, res.status);
      }
      return j.result as T;
    }
  }

  /** 주문·잔고 호출에 쓰는 계좌 키. 계좌번호가 없으면 첫 종합매매 계좌 */
  async accountSeq(account: string): Promise<number> {
    const want = account.replace(/\D/g, "");
    const hit = this.seq.get(want);
    if (hit !== undefined) return hit;
    const list = await this.call<{ accountNo: string; accountSeq: number; accountType: string }[]>({ method: "GET", path: "/api/v1/accounts" });
    const a = want ? list.find((x) => String(x.accountNo).replace(/\D/g, "") === want) : list.find((x) => x.accountType === "BROKERAGE") ?? list[0];
    if (!a) throw new TossError(want ? "토스증권에서 그 계좌번호를 찾지 못했습니다. 설정의 계좌번호를 확인하세요 (Open API 는 지금 종합매매 계좌만 됩니다)." : "토스증권 계좌를 찾지 못했습니다.");
    this.seq.set(want, a.accountSeq);
    return a.accountSeq;
  }
}

/** 같은 client_id 는 토큰이 하나뿐이라 계좌가 달라도 클라이언트 하나를 같이 씀 */
const clients = ((globalThis as typeof globalThis & { __alphyTossClients?: Map<string, TossClient> }).__alphyTossClients ??= new Map<string, TossClient>());

export function getTossClient(cred: TossCredentials): TossClient {
  const key = `${cred.clientId}:${cred.clientSecret}`;
  let c = clients.get(key);
  if (!c) { c = new TossClient(cred); clients.set(key, c); }
  return c;
}
