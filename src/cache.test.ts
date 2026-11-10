import { assert, test } from 'orca/testing'
import { ttlCache, ttlMap } from './cache'

test('a ttl map drops its least recently used key past its cap', async () => {
  const loads: number[] = []
  const map = ttlMap(
    60_000,
    async (key: number) => {
      loads.push(key)
      return key
    },
    2
  )
  await map.get(1)
  await map.get(2)
  await map.get(1)
  await map.get(3)
  await map.get(1)
  await map.get(2)
  assert.deepEqual(loads, [1, 2, 3, 2])
})

test("a cache counts an entry's age from when its fetch finished, and a refresh never shares one in flight", async () => {
  let loads = 0
  const cache = ttlCache(60_000, async () => {
    loads += 1
    await new Promise((resolve) => setTimeout(resolve, 40))
    return loads
  })
  await cache.get()
  assert.equal(await cache.get(20), 1)
  const first = cache.get(0)
  const second = cache.get(0)
  await Promise.all([first, second])
  assert.equal(loads, 3)
})
