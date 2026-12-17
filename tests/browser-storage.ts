// Minimal Web Storage for browser modules under Node. Entries are own enumerable
// properties, as in browsers, so Object.keys(localStorage) lists stored keys.
export class MemoryStorage {
  // Private fields are invisible to Object.keys, unlike stored entries.
  #failWrites = false;
  failWrites(value: boolean): void {
    this.#failWrites = value;
  }
  get length(): number {
    return Object.keys(this).length;
  }
  key(index: number): string | null {
    return Object.keys(this)[index] ?? null;
  }
  getItem(key: string): string | null {
    const value: unknown = Object.hasOwn(this, key) ? Reflect.get(this, key) : null;
    return typeof value === 'string' ? value : null;
  }
  setItem(key: string, value: string): void {
    if (this.#failWrites) throw new DOMException('Storage is full.', 'QuotaExceededError');
    Reflect.set(this, key, value);
  }
  removeItem(key: string): void {
    Reflect.deleteProperty(this, key);
  }
  clear(): void {
    for (const key of Object.keys(this)) Reflect.deleteProperty(this, key);
  }
}

export function installStorage(): {
  local: MemoryStorage;
  session: MemoryStorage;
  restore(): void;
} {
  const names = ['localStorage', 'sessionStorage'];
  const previous = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));
  const local = new MemoryStorage();
  const session = new MemoryStorage();
  Object.defineProperty(globalThis, 'localStorage', { value: local, configurable: true });
  Object.defineProperty(globalThis, 'sessionStorage', { value: session, configurable: true });
  return {
    local,
    session,
    restore() {
      names.forEach((name, index) => {
        const descriptor = previous[index];
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else Reflect.deleteProperty(globalThis, name);
      });
    },
  };
}
