/** Use the configured browser-facing origin, never an internal URL or a request header as authority. */
export function matchesCrmOrigin(origin: string | null, configuredUrl = process.env.AUTH_URL): boolean {
  if (!origin || !configuredUrl) return false;
  try {
    const url = new URL(configuredUrl);
    return (url.protocol === "https:" || url.protocol === "http:") && origin === url.origin;
  } catch {
    return false;
  }
}
