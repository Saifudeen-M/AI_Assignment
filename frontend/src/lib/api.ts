export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

const PUBLIC_PATHS = ["/login", "/signup"];

/** Calls the Express API through the same-origin /api proxy. */
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`/api${path}`, { ...init, credentials: "same-origin" });

  if (res.status === 204) return undefined as T;

  const data = (await res.json().catch(() => ({}))) as { error?: string } & T;

  if (!res.ok) {
    const onPublicPage = PUBLIC_PATHS.some((p) => window.location.pathname.startsWith(p));
    if (res.status === 401 && !onPublicPage) {
      window.location.replace("/login");
    }
    throw new ApiError(res.status, data.error ?? "Something went wrong. Please try again.");
  }
  return data;
}

export function postJson<T>(path: string, body: unknown): Promise<T> {
  return api<T>(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}
