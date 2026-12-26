export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
  ) {
    super(message)
  }
}

async function send<T>(method: string, path: string, body?: unknown): Promise<T> {
  const file = body instanceof Blob
  let res: Response
  try {
    res = await fetch(`/api${path}`, {
      method,
      credentials: 'same-origin',
      headers: body === undefined ? undefined : { 'Content-Type': file ? body.type || 'application/octet-stream' : 'application/json' },
      body: body === undefined ? undefined : file ? body : JSON.stringify(body),
    })
  } catch {
    throw new ApiError(0, 'Can’t reach Hallway. Check your connection and try again.', 'offline')
  }
  const isJson = res.headers.get('content-type')?.includes('json')
  const data = isJson ? await res.json().catch(() => undefined) : undefined
  if (!res.ok || !isJson) {
    // A web filter often answers with its own page instead of ours.
    throw new ApiError(res.status, data?.error ?? 'Your network blocked this request. If you’re at school, a web filter may be stopping it.', data?.code ?? 'network')
  }
  return data as T
}

export const api = {
  get: <T>(path: string) => send<T>('GET', path),
  post: <T = unknown>(path: string, body: unknown = {}) => send<T>('POST', path, body),
  patch: <T = unknown>(path: string, body: unknown) => send<T>('PATCH', path, body),
  put: <T = unknown>(path: string, body: unknown = {}) => send<T>('PUT', path, body),
  del: <T = unknown>(path: string) => send<T>('DELETE', path),
}

export const fileUrl = (id: string) => `/api/files/${id}`
export const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong. Please try again.')
