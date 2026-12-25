const configuredApiUrl = import.meta.env?.VITE_API_BASE_URL?.trim()

export const apiBaseUrl = configuredApiUrl ? configuredApiUrl.replace(/\/+$/, '') : ''

export function apiUrl(path: string) {
  return `${apiBaseUrl}${path.startsWith('/') ? path : `/${path}`}`
}

export function hubUrl(path: string) {
  const url = new URL(apiUrl(path), window.location.origin)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  return url
}
