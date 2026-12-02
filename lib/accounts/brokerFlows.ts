/**
 * 자동 매매 계좌의 매매 외 돈 (입출금·배당·이자·수수료).
 *  - 토스증권: 거래내역 API 를 그대로 받아 입출금은 누적 수익률 입출금으로, 나머지는 기록으로만 남김
 *  - 한국투자증권: 입출금 조회 API 가 없어, 잔고를 새로 읽을 때마다 시세 변화로 설명되지 않는 평가액 차이를 후보로 남김
 */
import type { Flow } from "../manual/returns";

export type TxType = "DEPOSIT" | "WITHDRAWAL" | "SECURITIES_TRANSFER_IN" | "SECURITIES_TRANSFER_OUT" | "DIVIDEND" | "INTEREST" | "FEE" | "INCOME";

export interface BrokerEvent {
  key: string;
  date: string;
  at: string;
  type: TxType;
  /** 원화, 계좌로 들어오면 + */
  amount: number;
  currency: string;
  /** 원래 통화 금액 (부호 같음) */
  raw: number;
  symbol?: string;
  /** 같은 날·같은 금액으로 직접 넣은 입출금이 있어 새로 넣지 않음 */
  matched?: boolean;
}

/** 확인을 기다리는 한국투자증권 평가액 차이 */
export interface PendingFlow {
  id: string;
  date: string;
  at: string;
  /** 지난 잔고를 읽은 시각 (이 사이에 생긴 돈) */
  from: string;
  amount: number;
}

export const FLOW_TYPES = new Set<TxType>(["DEPOSIT", "WITHDRAWAL", "SECURITIES_TRANSFER_IN", "SECURITIES_TRANSFER_OUT"]);
const OUT_TYPES = new Set<TxType>(["WITHDRAWAL", "SECURITIES_TRANSFER_OUT", "FEE"]);
export const TX_LABEL: Record<TxType, string> = {
  DEPOSIT: "입금", WITHDRAWAL: "출금", SECURITIES_TRANSFER_IN: "입고", SECURITIES_TRANSFER_OUT: "출고",
  DIVIDEND: "배당", INTEREST: "이자", FEE: "수수료", INCOME: "배당·이자 (확인)",
};
export const MAX_EVENTS = 5_000;

export interface TossTransaction {
  transactionType: string;
  currency: string;
  symbol?: string | null;
  amount?: string | null;
  netAmount?: string | null;
  exchangeRate?: string | null;
  settlementDate: string;
  settled?: boolean;
  transactionTime: string;
  isCancellation?: boolean;
}

const num = (s: unknown) => Number(String(s ?? "").replace(/,/g, "")) || 0;

/** 토스 거래 한 건 → 기록 (매매·환전은 null). fx 는 거래에 환율이 없을 때 쓰는 원/달러 */
export function tossEvent(t: TossTransaction, fx: number): BrokerEvent | null {
  const type = t.transactionType as TxType;
  if (!(type in TX_LABEL) || type === "INCOME" || t.settled === false) return null;
  const base = num(t.netAmount) || num(t.amount);
  if (!base) return null;
  const sign = (OUT_TYPES.has(type) ? -1 : 1) * (t.isCancellation ? -1 : 1);
  const raw = sign * base;
  const rate = t.currency === "KRW" ? 1 : num(t.exchangeRate) || fx;
  if (!(rate > 0)) return null;
  const at = new Date(t.transactionTime).toISOString();
  const key = [type, t.settlementDate, t.transactionTime, t.currency, base, t.symbol ?? "", t.isCancellation ? "c" : ""].join("|");
  return { key, date: t.settlementDate, at, type, amount: Math.round(raw * rate), currency: t.currency, raw, ...(t.symbol ? { symbol: t.symbol } : {}) };
}

/**
 * 새로 받은 기록을 합침. 입출금 종류는 누적 수익률 입출금(src=key)도 만든다.
 * since 보다 앞 날짜(앱 기록 전)와 이미 본 key 는 건너뜀. 직접 넣은 입출금이 같은 날 같은 금액이면 겹치지 않게 matched.
 */
export function mergeEvents(events: BrokerEvent[], flows: Flow[], incoming: BrokerEvent[], since: string, flowId: () => string): { events: BrokerEvent[]; flows: Flow[]; added: BrokerEvent[] } {
  const seen = new Set(events.map((x) => x.key));
  const outEvents = [...events];
  const outFlows = [...flows];
  const added: BrokerEvent[] = [];
  for (const ev of incoming) {
    if (seen.has(ev.key) || ev.date < since) continue;
    seen.add(ev.key);
    let e = ev;
    if (FLOW_TYPES.has(ev.type)) {
      const twin = outFlows.findIndex((f) => !f.src && !f.auto && f.date === ev.date && f.amount === ev.amount);
      if (twin >= 0) e = { ...ev, matched: true };
      else outFlows.push({ id: flowId(), date: ev.date, amount: ev.amount, at: ev.at, note: `토스 ${TX_LABEL[ev.type]}`, src: ev.key });
    }
    outEvents.push(e);
    added.push(e);
  }
  outEvents.sort((a, b) => a.at.localeCompare(b.at));
  outFlows.sort((a, b) => a.at.localeCompare(b.at));
  return { events: outEvents.slice(-MAX_EVENTS), flows: outFlows, added };
}

interface ViewLike {
  env: string;
  total: number;
  at: string;
  partial?: boolean;
  positions: { ticker: string; qty: number; price: number }[];
  usd?: { cash: number; fx: number };
}

/**
 * 잔고 두 번 사이에 시세 변화로 설명되지 않는 평가액 차이 (입출금·배당 후보).
 * 시세 손익 = 지난 수량 × 가격 변화 + 달러 예수금 × 환율 변화. 사고판 만큼은 가격 차이로 오차가 생겨 허용폭을 넓힘.
 */
export function unexplained(prev: ViewLike, next: ViewLike): { amount: number; tolerance: number } | null {
  if (prev.env !== next.env || prev.partial || next.partial || !(prev.total > 0) || next.at <= prev.at) return null;
  const now = new Map(next.positions.map((p) => [p.ticker, p]));
  const before = new Map(prev.positions.map((p) => [p.ticker, p]));
  let market = 0, traded = 0;
  for (const p of prev.positions) {
    const n = now.get(p.ticker);
    if (n) market += p.qty * (n.price - p.price);
    traded += Math.abs((n?.qty ?? 0) - p.qty) * (n?.price ?? p.price);
  }
  for (const n of next.positions) if (!before.has(n.ticker)) traded += n.qty * n.price;
  if (prev.usd && next.usd && prev.usd.fx > 0 && next.usd.fx > 0) market += prev.usd.cash * (next.usd.fx - prev.usd.fx);
  const amount = Math.round(next.total - prev.total - market);
  const tolerance = Math.round(Math.max(20_000, prev.total * 0.002, traded * 0.03));
  return { amount, tolerance };
}
