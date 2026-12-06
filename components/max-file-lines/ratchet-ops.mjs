const REPO_RELATIVE_PATH_PATTERN = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$)).+$/;

function sortRatchets(ratchets) {
  const sorted = {};
  for (const key of Object.keys(ratchets).sort((a, b) => a.localeCompare(b))) {
    sorted[key] = ratchets[key];
  }
  return sorted;
}

export function parseTransferSpec(spec) {
  if (typeof spec !== "string") {
    throw new Error("--transfer requires <from>=<to>");
  }
  const separator = spec.indexOf("=");
  if (separator <= 0 || separator === spec.length - 1 || spec.includes("=", separator + 1)) {
    throw new Error(`--transfer must have the form <from>=<to>, got "${spec}"`);
  }
  const from = spec.slice(0, separator).trim();
  const to = spec.slice(separator + 1).trim();
  if (!REPO_RELATIVE_PATH_PATTERN.test(from) || !REPO_RELATIVE_PATH_PATTERN.test(to)) {
    throw new Error(`--transfer paths must be repository-relative, got "${spec}"`);
  }
  if (from === to) {
    throw new Error(`--transfer source and destination must differ, got "${from}"`);
  }
  return { from, to };
}

export function shrinkRatchets({ rawConfig, scanResult }) {
  const nextRatchets = { ...(rawConfig.ratchets ?? {}) };
  const tightened = [];
  const removed = [];

  for (const item of scanResult.tightenableRatchets) {
    const existing = nextRatchets[item.file];
    if (!existing || existing.maxLines <= item.actual) {
      continue;
    }
    nextRatchets[item.file] = { ...existing, maxLines: item.actual };
    tightened.push({ file: item.file, from: existing.maxLines, to: item.actual });
  }

  for (const finding of scanResult.findings) {
    if (
      finding.rule !== "max-file-lines-obsolete-ratchet" &&
      finding.rule !== "max-file-lines-stale-ratchet"
    ) {
      continue;
    }
    const existing = nextRatchets[finding.file];
    if (!existing) {
      continue;
    }
    delete nextRatchets[finding.file];
    removed.push({ file: finding.file, rule: finding.rule, previousMaxLines: existing.maxLines });
  }

  return {
    nextConfig: { ...rawConfig, ratchets: sortRatchets(nextRatchets) },
    changed: tightened.length > 0 || removed.length > 0,
    tightened,
    removed,
  };
}

export function transferRatchet({ rawConfig, from, to, targetLines = null, effectiveCap = null }) {
  const nextRatchets = { ...(rawConfig.ratchets ?? {}) };
  const source = nextRatchets[from];
  if (!source) {
    throw new Error(`--transfer source "${from}" is not present in ratchets`);
  }
  if (nextRatchets[to]) {
    throw new Error(`--transfer destination "${to}" already has a ratchet entry`);
  }

  delete nextRatchets[from];
  let newMaxLines = source.maxLines;
  let pruned = false;

  if (targetLines !== null && effectiveCap !== null && targetLines <= effectiveCap) {
    pruned = true;
    newMaxLines = null;
  } else {
    if (targetLines !== null && targetLines < newMaxLines) {
      newMaxLines = targetLines;
    }
    nextRatchets[to] = { ...source, maxLines: newMaxLines };
  }

  return {
    nextConfig: { ...rawConfig, ratchets: sortRatchets(nextRatchets) },
    from,
    to,
    previousMaxLines: source.maxLines,
    newMaxLines,
    pruned,
  };
}

export function formatConfigJson(config) {
  return `${JSON.stringify(config, null, 2)}\n`;
}
