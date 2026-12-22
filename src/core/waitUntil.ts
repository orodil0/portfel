/** Czeka, aż warunek będzie prawdziwy (sprawdzany co `step` ms), najdłużej `ms`. Zwraca, czy warunek został spełniony. */
export async function waitUntil(cond: () => boolean, ms = 3000, step = 40): Promise<boolean> {
  const until = Date.now() + ms
  while (!cond()) { if (Date.now() >= until) return false; await new Promise(r => setTimeout(r, step)) }
  return true
}

/** Najwyższy identyfikator operacji w liście (0 dla pustej). */
export const maxTxId = (tx: { id?: number }[]) => tx.reduce((m, x) => Math.max(m, x.id ?? 0), 0)
