/** 매일 똑같이 나오는 계산 설명: 알림에선 빼고 화면에선 접어 둠 */
const ROUTINE = [
  /^미국 종목 \d+개/,
  /^데이터를 '증권사 API'로 고르면/,
  /^배당금·분배금: \d+종목/,
  /: 시세에 분배금이 이미 들어 있어 원래 가격으로/,
  /^한국투자증권 앱키가 없어 배당은/,
  /^원\/달러 환율은 \S+부터 있어/,
  /^data\/csv\/universe\.csv|^분기마다 그 시점의 시총|^유니버스는 '현재'/,
  /종목은 .*KRX 시세를 썼습니다/,
  /^직접 작성한 코드 전략입니다/,
  /보유 수량이 다릅니다/,
];

export const isRoutine = (w: string) => ROUTINE.some((re) => re.test(w));

export function splitNotes(r: { warnings: string[]; notes?: string[] }): { warnings: string[]; notes: string[] } {
  return { warnings: r.warnings.filter((w) => !isRoutine(w)), notes: [...(r.notes ?? []), ...r.warnings.filter(isRoutine)] };
}
