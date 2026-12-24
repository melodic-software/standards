function groupByScope(baseItems, identify) {
  const entries = baseItems.flatMap((item) =>
    [...new Set([item.scope, ""])].map((scope) => ({ key: `${scope}\0${identify(item)}`, item })),
  );
  const groups = new Map(
    [...Map.groupBy(entries, ({ key }) => key)].map(([key, members]) => {
      const items = members.map(({ item }) => item);
      return [key, { items, unclaimed: [...items] }];
    }),
  );
  return (head) => groups.get(`${head.scope}\0${identify(head)}`);
}

export function findUnmatched(headItems, baseItems, identities) {
  const findGroups = identities.map((identify) => groupByScope(baseItems, identify));
  const headByBase = new Map();
  const exhausted = new Set();

  const takeUnclaimed = ({ unclaimed }) => {
    let base = unclaimed.pop();
    while (headByBase.has(base)) base = unclaimed.pop();
    return base;
  };
  const claim = (head, seen) => {
    const groups = findGroups
      .map((findGroup) => findGroup(head))
      .filter((group) => group && !seen.has(group) && !exhausted.has(group));
    for (const group of groups) seen.add(group);
    const base =
      groups.values().map(takeUnclaimed).find(Boolean) ??
      groups
        .values()
        .flatMap(({ items }) => items)
        .find((item) => claim(headByBase.get(item), seen));
    if (base) headByBase.set(base, head);
    return base !== undefined;
  };

  return headItems.filter((head) => {
    const seen = new Set();
    const isMatched = claim(head, seen);
    if (!isMatched) for (const group of seen) exhausted.add(group);
    return !isMatched;
  });
}
