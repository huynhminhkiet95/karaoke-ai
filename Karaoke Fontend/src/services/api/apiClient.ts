import { apiUrl } from '../../config/env.ts'

export class ApiRequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
    this.name = 'ApiRequestError'
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(apiUrl(path), {
    ...init,
    headers: {
      Accept: 'application/json',
      ...init?.headers,
    },
  })

  if (!response.ok) {
    let message = `The API request failed (${response.status}).`
    try {
      const body = await response.json()
      message = typeof body.error?.message === 'string' ? body.error.message : message
    } catch {
      // Keep the HTTP status as an actionable fallback when an error has no JSON body.
    }
    throw new ApiRequestError(message, response.status)
  }

  if (response.status === 204)
    return undefined as T

  const payload = await response.json() as { data?: T }
  return (payload && typeof payload === 'object' && 'data' in payload ? payload.data : payload) as T
}

export const apiClient = {
  get: <T>(path: string, signal?: AbortSignal) => request<T>(path, { signal }),
  post: <T>(path: string, body?: unknown, signal?: AbortSignal) =>
    request<T>(path, {
      method: 'POST',
      body: body instanceof FormData ? body : JSON.stringify(body ?? {}),
      headers: body instanceof FormData ? undefined : { 'Content-Type': 'application/json' },
      signal,
    }),
  put: <T>(path: string, body: unknown, signal?: AbortSignal) =>
    request<T>(path, { method: 'PUT', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' }, signal }),
  delete: <T = void>(path: string, signal?: AbortSignal) => request<T>(path, { method: 'DELETE', signal }),
}
