function groupByScope(baseItems, identify) {
  const entries = baseItems.flatMap((item) =>
    [...new Set([item.scope, ""])].map((scope) => ({
      key: `${scope}\0${identify({ ...item, scope })}`,
      item,
    })),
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
  const baseByHead = new Map();
  const exhausted = new Set();

  const takeUnclaimed = ({ unclaimed }) => {
    let base = unclaimed.pop();
    while (headByBase.has(base)) base = unclaimed.pop();
    return base;
  };
  const passAlong = (lastHead, freeBase, claimants) => {
    let head = lastHead;
    let base = freeBase;
    while (head) {
      const released = baseByHead.get(head);
      headByBase.set(base, head);
      baseByHead.set(head, base);
      base = released;
      head = claimants.get(head);
    }
  };
  const openGroups = (head, seen) => {
    const groups = findGroups
      .map((findGroup) => findGroup(head))
      .filter((group) => group && !seen.has(group) && !exhausted.has(group));
    for (const group of groups) seen.add(group);
    return groups;
  };
  const claim = (newHead) => {
    const claimants = new Map([[newHead, undefined]]);
    const seen = new Set();
    for (const head of claimants.keys()) {
      const groups = openGroups(head, seen);
      const base = groups.values().map(takeUnclaimed).find(Boolean);
      if (base) {
        passAlong(head, base, claimants);
        return true;
      }
      const owners = groups.flatMap(({ items }) => items.map((item) => headByBase.get(item)));
      for (const owner of owners) if (!claimants.has(owner)) claimants.set(owner, head);
    }
    for (const group of seen) exhausted.add(group);
    return false;
  };

  return headItems.filter((head) => !claim(head));
}
