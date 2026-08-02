export type ApiNote = {
  id: number;
  title: string;
  content: string;
  footnotes: string;
  version: number;
  updatedAt: number;
  publicToken: string | null;
};

export type ApiUser = {
  id: number;
  login: string;
  name: string | null;
  avatarUrl: string | null;
};

export type SavePayload = {
  title: string;
  content: string;
  footnotes: string;
};

export class UnauthorizedError extends Error {}
export class ConflictError extends Error {}

async function errorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { error?: string };
    return data.error || fallback;
  } catch {
    return fallback;
  }
}

async function request(path: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(path, {
    credentials: 'same-origin',
    ...init,
  });

  if (res.status === 401) {
    throw new UnauthorizedError('Not signed in.');
  }

  return res;
}

async function jsonRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await request(path, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init.headers ?? {}),
    },
  });

  if (res.status === 409) {
    throw new ConflictError(await errorMessage(res, 'Note changed elsewhere.'));
  }

  if (!res.ok) {
    throw new Error(await errorMessage(res, `Request failed (${res.status}).`));
  }

  return (await res.json()) as T;
}

export async function getCurrentUser(): Promise<ApiUser | null> {
  try {
    return await jsonRequest<ApiUser>('/api/me');
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      return null;
    }
    throw err;
  }
}

export function getNotes(): Promise<ApiNote[]> {
  return jsonRequest<ApiNote[]>('/api/notes');
}

export function createNote(payload: SavePayload): Promise<ApiNote> {
  return jsonRequest<ApiNote>('/api/notes', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function updateNote(
  id: number,
  payload: SavePayload,
  expectedVersion: number
): Promise<ApiNote> {
  return jsonRequest<ApiNote>(`/api/notes/${id}`, {
    method: 'PUT',
    body: JSON.stringify({ ...payload, expectedVersion }),
  });
}

export async function deleteNote(id: number): Promise<void> {
  const res = await request(`/api/notes/${id}`, { method: 'DELETE' });

  if (!res.ok && res.status !== 204) {
    throw new Error(await errorMessage(res, 'Failed to delete note.'));
  }
}

export function shareNote(id: number): Promise<{ publicToken: string }> {
  return jsonRequest<{ publicToken: string }>(`/api/notes/${id}/share`, {
    method: 'POST',
  });
}

export function unshareNote(id: number): Promise<{ publicToken: null }> {
  return jsonRequest<{ publicToken: null }>(`/api/notes/${id}/share`, {
    method: 'DELETE',
  });
}

export async function logout(): Promise<void> {
  await fetch('/auth/logout', { method: 'POST', credentials: 'same-origin' });
}
