const STORAGE_KEY = 'multimail.hiddenAccounts'

/**
 * The accounts the user switched off, kept in this browser so a reload shows the same mail.
 * Storing the hidden ones means a newly connected account is shown without an extra step.
 */
export function readHiddenAccounts(): string[] {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '[]')
    return Array.isArray(stored) ? stored.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

export function saveHiddenAccounts(accounts: string[]): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(accounts))
  } catch {
    // Storage is unavailable: the choice lasts until the page reloads.
  }
}
