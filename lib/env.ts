/** Reads INK_<name>, falling back to the old GAIT_<name> so existing deployments keep working. */
export function ink(name: string): string | undefined {
  return process.env[`INK_${name}`] || process.env[`GAIT_${name}`] || undefined;
}
