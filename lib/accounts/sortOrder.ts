/** 저장한 순서대로, 순서에 없는 계좌는 원래 순서대로 뒤에 */
export function sortByOrder<T extends { id: string }>(items: T[], order: string[]): T[] {
  const rank = new Map(order.map((id, i) => [id, i]));
  return items.map((a, i) => ({ a, i, r: rank.get(a.id) ?? order.length + i })).sort((x, y) => x.r - y.r).map((x) => x.a);
}
