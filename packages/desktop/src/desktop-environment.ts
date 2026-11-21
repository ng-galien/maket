/** Variables that would compose the server on PostgreSQL. */
const POSTGRES_VARIABLES = [
  "MAKET_POSTGRES_URL",
  "MAKET_TENANT",
  "MAKET_TENANTS",
  "MAKET_TENANT_CACHE_SIZE",
  "MAKET_POSTGRES_POOL_SIZE",
] as const;

/**
 * The environment the desktop reads its configuration from: the process
 * environment without the PostgreSQL variables, so that the desktop always
 * composes on SQLite.
 */
export function desktopEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const copy = { ...env };
  for (const name of POSTGRES_VARIABLES) delete copy[name];
  return copy;
}
