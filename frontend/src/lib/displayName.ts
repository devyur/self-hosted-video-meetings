const KEY = 'vm.displayName';

/** The browser remembers the participant's name between meetings. */
export function loadDisplayName(): string {
  try {
    return localStorage.getItem(KEY) ?? '';
  } catch {
    return '';
  }
}

export function saveDisplayName(name: string) {
  try {
    localStorage.setItem(KEY, name.trim());
  } catch {
    /* storage blocked: nothing to remember */
  }
}
