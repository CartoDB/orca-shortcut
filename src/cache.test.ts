import { assert, test } from 'orca/testing'
import { ttlMap } from './cache'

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
