/**
 * 자동 매매 점검 (서버 전용, 조회만): 관리자(owner) 계정의 운용 상태·성과 기준·최근 계산·주문 기록과
 * 지금 한국투자증권 잔고 합계(국내 총평가·총자산 조회값)를 보여 준다. 주문은 내지 않는다.
 * 키·계좌번호는 보여 주지 않는다. 금액은 owner 가 점검 키를 발급해 직접 요청한 것이라 보여 준다.
 */
import { getUser } from "../settings/users";
import { KIS_ID, OWNER_ID } from "../settings/userdir";
import { loadLog, loadOwned, loadPlan, planKind } from "../auto/store";
import { loadPerf, perfFor, summarize } from "../auto/perf";
import { loadDays } from "../auto/morning";
import { loadIntradayDays } from "../auto/intraday";
import { eveningFor, loadState } from "../auto/scheduler";
import { BUY_GAP } from "../auto/morning";
import { brokerFor } from "../auto/broker";
import { marketOf } from "../auto/session";
import { planMarket } from "../auto/session";
import { credentialsFor, tradeEnv } from "../kis/config";
import { kisAccounts, kisAccountIds, kisEnvFor } from "../kis/userkeys";
import { kisReader } from "../manual/kis";
import { kisViewOf, loadHistory } from "../manual/value";
import { getClient, type KisClient } from "../kis/client";
import { isTossId } from "../settings/userdir";

/** acct: 자동 매매 계좌 id */

/** 오늘을 리밸런싱 날로 보고 계산한 주문과 미국 종목별 지금 살 수 있는 수량 (주문·기록·알림 없음) */
export async function autoPreview(acct: string = KIS_ID) {
  const u = getUser(OWNER_ID);
  const plan = u && kisAccountIds(u.id).includes(acct) ? loadPlan(u.id, process.env, acct) : null;
  if (!u || !plan) return { error: "운용 중인 계좌가 아닙니다" };
  const r = await eveningFor(u, "manual", { acct, preview: true, notify: false });
  const usBuyable: Record<string, number | string> = {};
  for (const t of plan.tickers.filter((x) => marketOf(x) === "US")) {
    try { usBuyable[t] = Math.round(await brokerFor(u, process.env, "US", acct).buyable(t, 1 / (1 + BUY_GAP))); }
    catch (e) { usBuyable[t] = (e as Error).message; }
  }
  return { acct, realConfirmed: !!plan.realConfirmedAt, owned: loadOwned(u.id, process.env, acct), sellOthers: !!plan.sellOthers, report: r, usBuyable };
}

export async function autoReport(acct: string = KIS_ID, withRaw = false) {
  const u = getUser(OWNER_ID);
  if (!u) return { error: "관리자 계정이 없습니다" };
  if (!kisAccountIds(u.id).includes(acct)) return { error: "그 계좌가 없습니다", accounts: kisAccountIds(u.id) };
  const plan = loadPlan(u.id, process.env, acct);
  const env = tradeEnv(kisEnvFor(u, process.env, acct));
  const perf = plan ? perfFor(loadPerf(u.id, process.env, acct), plan, env) : null;
  const days = Object.values(loadDays(u.id, process.env, acct)).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 3);
  const intra = Object.values(loadIntradayDays(u.id, process.env, acct)).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 3);
  let account: unknown = null;
  try {
    const raw = await kisReader(u, process.env, acct)();
    if (raw) {
      const v = kisViewOf(raw, loadHistory(u.id).prices, Date.now());
      account = {
        env: raw.env, krTotal: raw.kr.total, krCash: raw.kr.cash, krHoldings: raw.kr.holdings.map((h) => ({ code: h.code, qty: h.qty, value: h.value })),
        usHoldings: (raw.us?.holdings ?? []).map((h) => ({ code: h.code, qty: h.qty, valueUsd: h.value })), usTotalAsset: raw.us?.totalAsset ?? null, usCashUsd: raw.us?.cashUsd ?? null, usFx: raw.us?.fx ?? null, cashNote: raw.cashNote ?? null,
        viewTotal: v.total, viewCash: v.cash, note: v.note ?? raw.note ?? null,
      };
    }
  } catch (e) { account = { error: (e as Error).message }; }
  let raw: unknown;
  if (withRaw && !isTossId(acct)) {
    try {
      const c = credentialsFor(tradeEnv(kisEnvFor(u, process.env, acct)), kisEnvFor(u, process.env, acct));
      raw = c?.cano ? await kisRawPrices(getClient(c)) : { error: "계좌번호가 없습니다" };
    } catch (e) { raw = { error: (e as Error).message }; }
  }
  return {
    acct,
    accounts: [...kisAccounts(u.id).map((a) => ({ id: a.id, name: a.name, env: a.env }))],
    plan: plan ? { label: plan.label, kind: planKind(plan), market: planMarket(plan), tickers: plan.tickers, startDate: plan.startDate, enabled: plan.enabled, intraday: plan.intraday, updatedAt: plan.updatedAt } : null,
    env,
    scheduler: loadState().evening ?? null,
    perf: perf ? { key: perf.key, base: perf.base ?? null, points: perf.points.slice(-7), summary: summarize(perf) } : null,
    evenings: loadLog(u.id, process.env, acct).slice(0, 4).map((r) => ({ runDate: r.runDate, ranAt: r.ranAt, trigger: r.trigger, status: r.status, label: r.label, market: r.market, dataDate: r.dataDate,
      base: r.base, accountTotal: r.accountTotal, accountCash: r.accountCash, accountStock: r.accountStock, accountPnl: r.accountPnl, lossStop: r.lossStop ?? null,
      orders: r.orders.map((o) => ({ side: o.side, ticker: o.ticker, qty: o.qty, cur: o.curQty, target: o.targetQty })), warnings: r.warnings, error: r.error })),
    morning: days.map((d) => ({ date: d.date, market: d.market, env: d.env, phase: d.phase, reason: d.reason, items: d.items.map((i) => ({ side: i.side, ticker: i.ticker, qty: i.qty, status: i.status, filled: i.filledQty, avg: i.avgPrice, error: i.error })), log: d.log.slice(-10) })),
    intraday: intra.map((d) => ({ date: d.date, market: d.market, done: d.done, reason: d.reason, levels: d.levels.length, sells: d.sells.length, log: d.log.slice(-6) })),
    account,
    ...(raw !== undefined ? { raw } : {}),
  };
}

const BALANCE_KEYS = ["pdno", "prdt_name", "hldg_qty", "pchs_avg_pric", "pchs_amt", "prpr", "evlu_amt", "evlu_pfls_amt", "evlu_pfls_rt", "fltt_rt", "bfdy_cprs_icdc", "bfdy_buy_qty", "thdt_buyqty", "bfdy_sll_qty", "thdt_sll_qty", "ord_psbl_qty"];
const SUMMARY_KEYS = ["dnca_tot_amt", "scts_evlu_amt", "tot_evlu_amt", "nass_amt", "pchs_amt_smtl_amt", "evlu_amt_smtl_amt", "evlu_pfls_smtl_amt", "bfdy_tot_asst_evlu_amt", "asst_icdc_amt"];
const pick = (o: Record<string, unknown> | undefined, keys: string[]) => Object.fromEntries(keys.filter((k) => o?.[k] !== undefined).map((k) => [k, o![k]]));

/** 증권사 잔고 응답의 가격 필드 원본과 같은 종목의 시세·시간외 시세 원본 (계좌번호 등은 빼고) */
async function kisRawPrices(client: KisClient) {
  const { cano, acntPrdtCd } = client.cred;
  const { body } = await client.call({
    method: "GET", path: "/uapi/domestic-stock/v1/trading/inquire-balance", trId: client.env === "mock" ? "VTTC8434R" : "TTTC8434R",
    query: { CANO: cano!, ACNT_PRDT_CD: acntPrdtCd!, AFHR_FLPR_YN: "N", OFL_YN: "", INQR_DVSN: "02", UNPR_DVSN: "01", FUND_STTL_ICLD_YN: "N", FNCG_AMT_AUTO_RDPT_YN: "N", PRCS_DVSN: "00", CTX_AREA_FK100: "", CTX_AREA_NK100: "" },
  });
  const rows = ((body.output1 as Record<string, unknown>[]) ?? []).map((r) => pick(r, BALANCE_KEYS));
  const quotes: Record<string, unknown> = {};
  for (const code of rows.map((r) => String(r.pdno ?? "")).filter(Boolean).slice(0, 10)) {
    const q = async (path: string, trId: string) => {
      try { return (await client.call({ method: "GET", path, trId, query: { FID_COND_MRKT_DIV_CODE: "J", FID_INPUT_ISCD: code } })).body.output ?? null; }
      catch (e) { return { error: (e as Error).message }; }
    };
    quotes[code] = {
      price: await q("/uapi/domestic-stock/v1/quotations/inquire-price", "FHKST01010100"),
      overtime: await q("/uapi/domestic-stock/v1/quotations/inquire-overtime-price", "FHPST02300000"),
    };
  }
  return { balance: rows, summary: pick(((body.output2 as Record<string, unknown>[]) ?? [])[0], SUMMARY_KEYS), quotes };
}
