export function getFamilyInviteToken(): string | null {
  return new URLSearchParams(window.location.hash.slice(1)).get('invite') || null
}

export function clearFamilyInviteToken(): void {
  window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search)
}
