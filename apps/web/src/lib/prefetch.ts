let matchPrefetched = false;

export function prefetchMatchPage(): void {
  if (matchPrefetched) return;
  matchPrefetched = true;
  void import('../pages/MatchPage').catch(() => {
    matchPrefetched = false;
  });
}
