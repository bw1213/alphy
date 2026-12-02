/** 로그인한 사람의 주문·잔고용 자격 증명 (서버 전용) */
import type { User } from "../settings/users";
import { isTossId, OWNER_ID } from "../settings/userdir";
import { tradeCredentials, type KisCredentials } from "./config";
import { kisEnvFor, realLock, tossAccountFor } from "./userkeys";

type Env = Record<string, string | undefined>;

/** 실전이 잠겨 있을 때 그 사람에게 보여 줄 이유 */
export function realLockReason(u: User, e: Env = process.env): string | undefined {
  if (u.id === OWNER_ID) return undefined; // owner 는 예전 문구 그대로
  const l = realLock(u, e);
  if (l.open) return undefined;
  const need = [
    !l.server && "서버의 실전 주문 잠금 해제(관리자가 설정 화면에서)",
    !l.granted && "관리자(owner)의 실전 허용",
    !l.totp && "내 계정의 2단계 인증 켜기(설정 → 보안)",
  ].filter(Boolean).join(", ");
  return `실전 주문이 잠겨 있습니다. 필요한 것: ${need}.`;
}

/** 이 계좌로 지금 주문할 수 있는지. 안 되면 이유와 함께 에러 */
export function checkTradeReady(u: User, e: Env = process.env, acct?: string): void {
  if (!isTossId(acct)) { tradeCredentialsFor(u, e, acct); return; }
  if (!realLock(u, e).open) throw new Error(realLockReason(u, e) ?? "실전 주문이 잠겨 있습니다. 설정 화면의 '실전 주문 잠금'에서 2단계 인증 코드로 풀어야 합니다.");
  if (!tossAccountFor(u.id, acct, e)) throw new Error("토스증권 Client ID·Secret 이 없습니다. 설정 화면(/settings)에서 넣으세요.");
}

export function tradeCredentialsFor(u: User, e: Env = process.env, acct?: string): KisCredentials {
  return tradeCredentials({ ...kisEnvFor(u, e, acct), ALPHY_REAL_LOCK_REASON: realLockReason(u, e) });
}
