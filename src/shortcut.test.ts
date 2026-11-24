import { assert, test } from 'orca/testing'
import { fakeShortcut, RAW_STORY, STORY } from './fixtures'
import { ShortcutClient } from './shortcut'

test('sends the token and maps the current member', async () => {
  const { fetchImpl, calls } = fakeShortcut()
  const me = await new ShortcutClient('good-token', fetchImpl).currentMember()
  assert.deepEqual(me, { id: 'u-me', mentionName: 'ada', name: 'Ada Lovelace' })
  assert.equal(calls[0].token, 'good-token')
})

test('rejects a bad token as unauthorized', async () => {
  const { fetchImpl } = fakeShortcut()
  await assert.rejects(new ShortcutClient('bad', fetchImpl).currentMember(), (e: any) => e.code === 'unauthorized')
})

test('maps 403 to forbidden, not to a bad token', async () => {
  const fetchImpl = (async () => new Response('Forbidden', { status: 403 })) as typeof fetch
  await assert.rejects(new ShortcutClient('t', fetchImpl).updateStory(1, { workflow_state_id: 2 }), (e: any) => e.code === 'forbidden')
})

test("a rejected search reports Shortcut's message even when the body is long", async () => {
  const body = JSON.stringify({ message: 'Unknown operator: onwer', errors: 'x'.repeat(1000) })
  const { fetchImpl: base } = fakeShortcut()
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) =>
    String(input).includes('/search/stories') ? new Response(body, { status: 400 }) : base(input, init)) as typeof fetch
  await assert.rejects(
    new ShortcutClient('good-token', fetchImpl).searchStories('onwer:bob'),
    (e: unknown) => (e as { code?: string }).code === 'invalid_query' && (e as Error).message === 'Unknown operator: onwer'
  )
})

test('sorts comments oldest first', async () => {
  const comments = [
    { id: 2, author_id: 'u-2', text: 'second', created_at: '2026-11-02T00:00:00Z' },
    { id: 1, author_id: 'u-2', text: 'first', created_at: '2026-11-01T00:00:00Z' }
  ]
  const { fetchImpl } = fakeShortcut({ story: { ...RAW_STORY, comments } })
  const story = await new ShortcutClient('good-token', fetchImpl).getStory(123)
  assert.deepEqual(
    story.comments.map((c) => c.text),
    ['first', 'second']
  )
})

test('searches with slim detail and resolves state and owner names', async () => {
  const { fetchImpl, calls } = fakeShortcut()
  const result = await new ShortcutClient('good-token', fetchImpl).searchStories('owner:ada !is:done', 10)
  const search = calls.find((c) => c.path.startsWith('/search/stories'))!
  const params = new URLSearchParams(search.path.split('?')[1])
  assert.equal(params.get('query'), 'owner:ada !is:done')
  assert.equal(params.get('page_size'), '10')
  assert.equal(params.get('detail'), 'slim')
  assert.equal(result.total, 1)
  assert.equal(result.stories[0].stateName, 'Ready')
  assert.deepEqual(result.stories[0].owners, ['Grace Hopper'])
})

test('maps a full story, ordering states and dropping deleted comments', async () => {
  const { fetchImpl } = fakeShortcut()
  assert.deepEqual(await new ShortcutClient('good-token', fetchImpl).getStory(123), STORY)
})

test('caches workflows and members across calls', async () => {
  const { fetchImpl, calls } = fakeShortcut()
  const client = new ShortcutClient('good-token', fetchImpl)
  await client.getStory(123)
  await client.getStory(123)
  assert.equal(calls.filter((c) => c.path === '/workflows').length, 1)
  assert.equal(calls.filter((c) => c.path === '/members').length, 1)
})

test('updates and comments with the documented payloads', async () => {
  const { fetchImpl, calls } = fakeShortcut()
  const client = new ShortcutClient('good-token', fetchImpl)
  await client.updateStory(123, { workflow_state_id: 502 })
  await client.addComment(123, 'PR: https://github.com/acme/api/pull/1')
  assert.deepEqual(
    calls.filter((c) => c.method !== 'GET').map((c) => [c.method, c.path, c.body]),
    [
      ['PUT', '/stories/123', { workflow_state_id: 502 }],
      ['POST', '/stories/123/comments', { text: 'PR: https://github.com/acme/api/pull/1' }]
    ]
  )
})

test('maps each story to its epic and looks each epic up once', async () => {
  const { fetchImpl, calls } = fakeShortcut()
  const client = new ShortcutClient('good-token', fetchImpl)
  const first = await client.searchStories('x')
  await client.searchStories('y')
  assert.deepEqual(first.stories[0].epic, { id: 77, name: 'Auth hardening', url: 'https://app.shortcut.com/acme/epic/77' })
  assert.equal(calls.filter((c) => c.path === '/epics/77').length, 1)
})

test('a list spanning many epics reads the open epic list instead of each epic', async () => {
  const found = [77, 501, 502, 503, 504].map((epicId, i) => ({ ...RAW_STORY, id: 1000 + i, epic_id: epicId }))
  const { fetchImpl, calls } = fakeShortcut({ found })
  const result = await new ShortcutClient('good-token', fetchImpl).searchStories('x')
  assert.equal(result.stories[0].epic?.name, 'Auth hardening')
  assert.equal(result.stories[1].epic?.name, 'Epic 501')
  assert.equal(calls.filter((c) => c.path.startsWith('/search/epics')).length, 1)
  assert.equal(calls.filter((c) => c.path === '/epics/77').length, 0)
  assert.equal(calls.filter((c) => /^\/epics\/50\d$/.test(c.path)).length, 4)
})

test('falls back to the epic id when its name cannot be read', async () => {
  const { fetchImpl, calls } = fakeShortcut({ story: { ...RAW_STORY, epic_id: 404 } })
  const client = new ShortcutClient('good-token', fetchImpl)
  const result = await client.searchStories('x')
  assert.deepEqual(result.stories[0].epic, { id: 404, name: 'Epic 404', url: null })
  await client.searchStories('x')
  assert.equal(calls.filter((c) => c.path === '/epics/404').length, 2)
})

test('a story without an epic has none', async () => {
  const { fetchImpl, calls } = fakeShortcut({ story: { ...RAW_STORY, epic_id: null } })
  const result = await new ShortcutClient('good-token', fetchImpl).searchStories('x')
  assert.equal(result.stories[0].epic, null)
  assert.ok(!calls.some((c) => c.path.startsWith('/epics')))
})

test('maps tasks, pull requests, branches, estimate, deadline and requester', async () => {
  const story = {
    ...RAW_STORY,
    estimate: 3,
    deadline: '2026-11-20T00:00:00Z',
    blocked: true,
    requested_by_id: 'u-me',
    tasks: [
      { id: 2, description: 'Second', complete: false, position: 2 },
      { id: 1, description: 'First', complete: true, position: 1 }
    ],
    pull_requests: [
      {
        id: 10,
        number: 42,
        title: 'Fix refresh',
        url: 'https://github.com/a/b/pull/42',
        merged: false,
        closed: false,
        draft: true,
        target_branch_name: 'main'
      },
      { id: 11, number: 43, title: 'Follow-up', url: 'https://github.com/a/b/pull/43', merged: true, closed: true, draft: false }
    ],
    branches: [
      { name: 'ada/sc-123-fix', url: 'https://github.com/a/b/tree/x', pull_requests: [{}] },
      { name: 'ada/sc-123-spike', url: 'https://github.com/a/b/tree/y', pull_requests: [] },
      { name: 'ada/sc-123-old', url: 'https://github.com/a/b/tree/z', deleted: true }
    ]
  }
  const { fetchImpl } = fakeShortcut({ story: story as typeof RAW_STORY })
  const detail = await new ShortcutClient('good-token', fetchImpl).getStory(123)
  assert.equal(detail.estimate, 3)
  assert.equal(detail.deadline, '2026-11-20T00:00:00Z')
  assert.equal(detail.blocked, true)
  assert.equal(detail.requester, 'Ada Lovelace')
  assert.deepEqual(
    detail.tasks.map((t) => [t.description, t.complete]),
    [
      ['First', true],
      ['Second', false]
    ]
  )
  assert.deepEqual(
    detail.pullRequests.map((p) => [p.number, p.status, p.target]),
    [
      [42, 'draft', 'main'],
      [43, 'merged', '']
    ]
  )
  assert.deepEqual(detail.branches, [{ name: 'ada/sc-123-spike', url: 'https://github.com/a/b/tree/y' }])
})

test('ticks a task with the documented payload', async () => {
  const { fetchImpl, calls } = fakeShortcut()
  await new ShortcutClient('good-token', fetchImpl).setTaskComplete(123, 7, true).catch(() => undefined)
  assert.deepEqual(
    calls.map((c) => [c.method, c.path, c.body]),
    [['PUT', '/stories/123/tasks/7', { complete: true }]]
  )
})

test('a request that fails before reaching Shortcut never echoes the token', async () => {
  const fetchImpl = (async () => {
    throw new TypeError('Headers.append: "abc-SECRET\\nx" is an invalid header value.')
  }) as typeof fetch
  await assert.rejects(new ShortcutClient('abc-SECRET\nx', fetchImpl).currentMember(), (e: any) => e.code === 'network' && !e.message.includes('SECRET'))
  const offline = (async () => {
    throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } })
  }) as typeof fetch
  await assert.rejects(new ShortcutClient('t', offline).currentMember(), (e: any) => e.message.endsWith(': ENOTFOUND'))
})

test('a read Shortcut rate-limits is retried once after the wait it asks for', async () => {
  const { fetchImpl: base } = fakeShortcut()
  let limited = 0
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    if (limited < 1) {
      limited += 1
      return new Response('slow down', { status: 429, headers: { 'Retry-After': '0.01' } })
    }
    return base(input, init)
  }) as typeof fetch
  assert.equal((await new ShortcutClient('good-token', fetchImpl).currentMember()).id, 'u-me')
  const always = (async () => new Response('slow down', { status: 429, headers: { 'Retry-After': '0.01' } })) as typeof fetch
  await assert.rejects(new ShortcutClient('t', always).currentMember(), (e: any) => e.code === 'rate_limited')
})

test('a write Shortcut rate-limits is not retried', async () => {
  let calls = 0
  const fetchImpl = (async () => {
    calls += 1
    return new Response('slow down', { status: 429 })
  }) as typeof fetch
  await assert.rejects(new ShortcutClient('t', fetchImpl).updateStory(1, { workflow_state_id: 2 }), (e: any) => e.code === 'rate_limited')
  assert.equal(calls, 1)
})
