let accessTokenInMemory: string | null = null;

export function setAccessToken(token: string | null): void {
  accessTokenInMemory = token;
}

export function getAccessToken(): string | null {
  return accessTokenInMemory;
}

async function refreshSessionToken(): Promise<string | null> {
  try {
    const res = await fetch('/api/auth/refresh', {
      method: 'POST',
      credentials: 'include',
    });
    if (!res.ok) {
      accessTokenInMemory = null;
      return null;
    }
    const data = (await res.json()) as { accessToken?: string };
    accessTokenInMemory = data.accessToken ?? null;
    return accessTokenInMemory;
  } catch {
    accessTokenInMemory = null;
    return null;
  }
}

export async function apiFetch<T = unknown>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const headers = new Headers(options.headers);
  if (accessTokenInMemory) {
    headers.set('Authorization', `Bearer ${accessTokenInMemory}`);
  }
  if (typeof options.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  let res = await fetch(path, {
    ...options,
    headers,
    credentials: 'include',
  });

  if (res.status === 401 && path !== '/api/auth/login' && path !== '/api/auth/refresh') {
    const renewed = await refreshSessionToken();
    if (renewed) {
      headers.set('Authorization', `Bearer ${renewed}`);
      res = await fetch(path, { ...options, headers, credentials: 'include' });
    }
  }

  const contentType = res.headers.get('content-type') || '';
  if (!res.ok) {
    if (contentType.includes('application/json')) {
      const errBody = (await res.json()) as { error?: string };
      throw new Error(errBody.error || `Request failed (${res.status})`);
    }
    throw new Error(`Request failed (${res.status})`);
  }

  if (contentType.includes('application/json')) {
    return (await res.json()) as T;
  }
  return {} as T;
}

export async function downloadAuthenticatedFile(url: string, fallbackFileName: string): Promise<void> {
  const headers = new Headers();
  if (accessTokenInMemory) {
    headers.set('Authorization', `Bearer ${accessTokenInMemory}`);
  }
  let res = await fetch(url, { headers, credentials: 'include' });
  if (res.status === 401) {
    const renewed = await refreshSessionToken();
    if (renewed) {
      headers.set('Authorization', `Bearer ${renewed}`);
      res = await fetch(url, { headers, credentials: 'include' });
    }
  }
  if (!res.ok) {
    let msg = 'Download failed';
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) msg = body.error;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  const blob = await res.blob();
  const disposition = res.headers.get('content-disposition') || '';
  const match = disposition.match(/filename="?([^"]+)"?/i);
  const fileName = match ? decodeURIComponent(match[1]) : fallbackFileName;

  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(objectUrl);
}
