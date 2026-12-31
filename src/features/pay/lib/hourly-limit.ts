// Часовой лимит кассы в долларах. Отдельный файл без хранилища телефона, чтобы проверять его обычным тестом.
interface Counted { state: string; created: number; amount: number }

/** Сумма за час в долларах вместе с новым счётом, если она выше лимита; иначе 0. */
export function overHourlyLimit(list: Counted[], newSol: number, solUsd: number, maxUsd: number, now: number): number {
  const sol = list.filter((x) => x.state !== 'EXPIRED' && x.created > now - 3_600_000).reduce((s, x) => s + x.amount, 0)
  const usd = Math.round((sol + newSol) * solUsd * 100) / 100
  return usd > maxUsd ? usd : 0
}
