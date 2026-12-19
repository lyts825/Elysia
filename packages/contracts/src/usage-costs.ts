/** 只归并相同币种的实测金额。未结算、币种缺失或数值溢出时保留未知状态。
 * EN: Aggregate observed amounts within one currency only. Never infer a missing price or conversion. */
export type CurrencyCost = { currency: 'USD' | 'CNY'; amount: number; requestCount: number };

export function addCurrencyCost(costs: CurrencyCost[], currency: unknown, amount: unknown, count = 1) {
  if (
    (currency !== 'USD' && currency !== 'CNY') ||
    typeof amount !== 'number' ||
    !Number.isFinite(amount) ||
    amount < 0
  )
    return 'unknown';
  const group = costs.find((item) => item.currency === currency);
  if (!group) costs.push({ currency, amount, requestCount: count });
  else {
    if (!Number.isFinite(group.amount + amount)) return 'overflow';
    group.amount += amount;
    group.requestCount += count;
  }
  return 'known';
}

type CostRecord = {
  status: string;
  priceCurrency?: string;
  usage?: { cost: number | null } | null;
};

/** 旧客户端的单值仅对完整、同币种的账本有效。新客户端按币种显示已知部分。 */
export function summarizeRunCosts(rows: CostRecord[], complete: boolean) {
  const costs: CurrencyCost[] = [];
  let costComplete = complete && rows.length > 0;
  for (const row of rows) {
    if (row.status !== 'SETTLED' || addCurrencyCost(costs, row.priceCurrency, row.usage?.cost) !== 'known')
      costComplete = false;
  }
  return {
    costs,
    costComplete,
    cost: costs.length === 1 ? costs[0].amount : 0,
    costKnown: costComplete && costs.length === 1,
  };
}
