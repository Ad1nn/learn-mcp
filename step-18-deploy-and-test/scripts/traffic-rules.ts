// Works out which version gets how much of the requests. Its own file, so that a test can check
// it without a live server.
export type Share = { version_id: string; percentage: number };
export type Deployment = { versions: Share[] };

const largest = (deployment: Deployment): string => [...deployment.versions].sort((a, b) => b.percentage - a.percentage)[0]!.version_id;

// The newest version gets `percentage`, and the one that serves customers now keeps the rest.
// deployments: newest first, as Cloudflare lists them.
export function split(newest: string, deployments: Deployment[], percentage: number): Share[] {
  if (!Number.isInteger(percentage) || percentage < 1 || percentage > 100) throw new Error("The share must be a whole number from 1 to 100.");
  if (percentage === 100) return [{ version_id: newest, percentage: 100 }];
  const old = deployments[0]?.versions.filter((v) => v.version_id !== newest) ?? [];
  if (old.length === 0) throw new Error("The newest version already serves everybody, so there is nothing to split.");
  return [{ version_id: newest, percentage }, { version_id: largest({ versions: old }), percentage: 100 - percentage }];
}

// Everybody goes back to the version from before. During a split that is the older of the two.
// After a full release it is the last version that served most requests and isn't the one now.
export function back(newest: string, deployments: Deployment[]): Share[] {
  const now = deployments[0];
  const older = now && now.versions.length > 1 ? now.versions.find((v) => v.version_id !== newest)?.version_id : undefined;
  const before = older ?? deployments.slice(1).map(largest).find((id) => now && id !== largest(now));
  if (!before) throw new Error("There is no earlier version to go back to.");
  return [{ version_id: before, percentage: 100 }];
}
