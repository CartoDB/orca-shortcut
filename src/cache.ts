export interface TtlCache<T> {
  get(maxAgeMs?: number): Promise<T>
  peek(): T | undefined
  clear(): void
}

export function ttlCache<T>(ms: number, load: () => Promise<T>): TtlCache<T> {
  let entry: { at: number; value: Promise<T>; settled?: T } | null = null
  return {
    get(maxAgeMs = ms) {
      if (!entry || Date.now() - entry.at > Math.min(ms, maxAgeMs)) {
        const next: { at: number; value: Promise<T>; settled?: T } = { at: Date.now(), value: load() }
        next.value.then(
          (value) => {
            next.settled = value
          },
          () => {
            if (entry === next) entry = null
          }
        )
        entry = next
      }
      return entry.value
    },
    peek() {
      return entry && Date.now() - entry.at <= ms ? entry.settled : undefined
    },
    clear() {
      entry = null
    }
  }
}

export interface TtlMap<K, V> {
  get(key: K, maxAgeMs?: number): Promise<V>
  delete(key: K): void
  clear(): void
}

export function ttlMap<K, V>(ms: number, load: (key: K) => Promise<V>, maxEntries = 200): TtlMap<K, V> {
  const entries = new Map<K, TtlCache<V>>()
  return {
    get(key, maxAgeMs) {
      let cache = entries.get(key)
      if (cache) {
        entries.delete(key)
      } else {
        cache = ttlCache(ms, () => load(key))
        if (entries.size >= maxEntries) entries.delete(entries.keys().next().value as K)
      }
      entries.set(key, cache)
      return cache.get(maxAgeMs)
    },
    delete(key) {
      entries.delete(key)
    },
    clear() {
      entries.clear()
    }
  }
}

export const byName = new Intl.Collator().compare
