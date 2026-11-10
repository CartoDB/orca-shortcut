export interface TtlCache<T> {
  get(maxAgeMs?: number): Promise<T>
  peek(): T | undefined
  clear(): void
}

type Entry<T> = { value: Promise<T>; settled?: T; doneAt?: number }

export function ttlCache<T>(ms: number, load: () => Promise<T>): TtlCache<T> {
  let entry: Entry<T> | null = null
  return {
    get(maxAgeMs = ms) {
      const limit = Math.min(ms, maxAgeMs)
      const stale = !entry || limit === 0 || (entry.doneAt !== undefined && Date.now() - entry.doneAt > limit)
      if (stale) {
        const next: Entry<T> = { value: load() }
        next.value.then(
          (value) => {
            next.settled = value
            next.doneAt = Date.now()
          },
          () => {
            if (entry === next) entry = null
          }
        )
        entry = next
      }
      return entry!.value
    },
    peek() {
      return entry?.doneAt !== undefined && Date.now() - entry.doneAt <= ms ? entry.settled : undefined
    },
    clear() {
      entry = null
    }
  }
}

export interface TtlMap<K, V> {
  get(key: K, maxAgeMs?: number): Promise<V>
  peek(key: K): V | undefined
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
    peek(key) {
      return entries.get(key)?.peek()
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
