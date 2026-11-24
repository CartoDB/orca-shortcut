import type { StoryDetail } from './shortcut'

export const ME = { id: 'u-me', mention_name: 'ada', name: 'Ada Lovelace', workspace2: { url_slug: 'acme' } }

export const WORKFLOWS = [
  {
    id: 1,
    name: 'Engineering',
    states: [
      { id: 503, name: 'Done', type: 'done', position: 3 },
      { id: 501, name: 'Ready', type: 'unstarted', position: 1 },
      { id: 502, name: 'In Progress', type: 'started', position: 2 }
    ]
  }
]

export const MEMBERS = [
  { id: 'u-me', profile: { name: 'Ada Lovelace', mention_name: 'ada' } },
  { id: 'u-2', profile: { name: 'Grace Hopper', mention_name: 'grace' } },
  { id: 'u-old', disabled: true, profile: { name: 'Former Member', mention_name: 'former' } }
]

export const EPICS = [{ id: 77, name: 'Auth hardening', app_url: 'https://app.shortcut.com/acme/epic/77' }]

export const RAW_STORY = {
  id: 123,
  name: 'Fix token refresh',
  epic_id: 77 as number | null,
  app_url: 'https://app.shortcut.com/acme/story/123',
  story_type: 'bug',
  workflow_id: 1,
  workflow_state_id: 501,
  owner_ids: ['u-2'],
  updated_at: '2026-11-01T10:00:00Z',
  description: 'Tokens expire **early**.',
  labels: [{ name: 'auth' }],
  comments: [
    { id: 1, author_id: 'u-2', text: 'Seen in prod.', created_at: '2026-11-01T11:00:00Z' },
    { id: 2, author_id: 'u-me', text: null, created_at: '2026-11-01T12:00:00Z', deleted: true }
  ],
  tasks: [] as unknown[],
  pull_requests: [] as unknown[],
  branches: [] as unknown[]
}

export const STORY: StoryDetail = {
  id: 123,
  name: 'Fix token refresh',
  epic: { id: 77, name: 'Auth hardening', url: 'https://app.shortcut.com/acme/epic/77' },
  url: 'https://app.shortcut.com/acme/story/123',
  type: 'bug',
  stateId: 501,
  stateName: 'Ready',
  stateType: 'unstarted',
  owners: ['Grace Hopper'],
  updatedAt: '2026-11-01T10:00:00Z',
  description: 'Tokens expire **early**.',
  labels: ['auth'],
  ownerIds: ['u-2'],
  workflowStates: [
    { id: 501, name: 'Ready', type: 'unstarted' },
    { id: 502, name: 'In Progress', type: 'started' },
    { id: 503, name: 'Done', type: 'done' }
  ],
  comments: [{ id: 1, author: 'Grace Hopper', authorId: 'u-2', createdAt: '2026-11-01T11:00:00Z', text: 'Seen in prod.' }],
  estimate: null,
  deadline: null,
  blocked: false,
  requester: null,
  requesterId: null,
  tasks: [],
  pullRequests: [],
  branches: []
}

export interface Call {
  method: string
  path: string
  token: string | null
  body: unknown
}

export function fakeShortcut(
  options: {
    rejectSearch?: string
    paged?: boolean
    token?: string
    story?: typeof RAW_STORY
    found?: (typeof RAW_STORY)[]
    loseCommentAnswer?: true | number
    failComment?: number
    loseDeleteAnswer?: boolean
  } = {}
) {
  const calls: Call[] = []
  let story = { ...(options.story ?? RAW_STORY) }
  const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } })
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    const path = url.pathname.replace('/api/v3', '') + url.search
    const headers = new Headers(init?.headers)
    const method = init?.method ?? 'GET'
    calls.push({ method, path, token: headers.get('Shortcut-Token'), body: init?.body ? JSON.parse(String(init.body)) : undefined })
    if (headers.get('Shortcut-Token') !== (options.token ?? 'good-token')) return new Response('Unauthorized', { status: 401 })
    if (path === '/member') return json(ME)
    if (path === '/workflows') return json(WORKFLOWS)
    if (path === '/members') return json(MEMBERS)
    const epic = /^\/epics\/(\d+)$/.exec(path)
    if (epic) {
      const found = EPICS.find((e) => e.id === Number(epic[1]))
      return found ? json(found) : new Response('Not found', { status: 404 })
    }
    if (path.startsWith('/search/stories')) {
      if (options.rejectSearch) return json({ message: options.rejectSearch }, 400)
      const data = options.found ?? [story]
      if (options.paged && !url.searchParams.get('next')) {
        return json({ data, total: data.length * 2, next: `/api/v3/search/stories?query=x&next=page-2` })
      }
      return json({ data, total: options.paged ? data.length * 2 : data.length, next: null })
    }
    if (path.startsWith('/search/epics')) return json({ data: EPICS, total: EPICS.length, next: null })
    if (path === `/stories/${story.id}` && method === 'GET') return json(story)
    if (path === `/stories/${story.id}` && method === 'PUT') {
      story = { ...story, ...(init?.body ? JSON.parse(String(init.body)) : {}) }
      return json(story)
    }
    if (path === '/stories/bulk' && method === 'PUT') {
      const body = init?.body ? JSON.parse(String(init.body)) : {}
      const owners = (story as { owner_ids?: string[] }).owner_ids ?? []
      const next = owners.filter((o: string) => !(body.owner_ids_remove ?? []).includes(o))
      for (const o of body.owner_ids_add ?? []) if (!next.includes(o)) next.push(o)
      story = { ...story, owner_ids: next }
      return json([story])
    }
    if (path === `/stories/${story.id}/comments` && method === 'POST') {
      if (options.failComment) return new Response('Bad gateway', { status: options.failComment })
      if (options.loseCommentAnswer) {
        const text = JSON.parse(String(init?.body)).text
        story = { ...story, comments: [...story.comments, { id: 9, author_id: ME.id, text, created_at: new Date().toISOString() }] }
        if (typeof options.loseCommentAnswer === 'number') return new Response('Gateway timeout', { status: options.loseCommentAnswer })
        throw new TypeError('fetch failed')
      }
      return json({ id: 9 }, 201)
    }
    const comment = new RegExp(`^/stories/${story.id}/comments/(\\d+)$`).exec(path)
    if (comment) {
      const id = Number(comment[1])
      const found = story.comments.find((c) => c.id === id)
      if (!found) return new Response('Not found', { status: 404 })
      if (method === 'GET') return json(found)
      if (method === 'PUT') {
        const text = JSON.parse(String(init?.body)).text
        story = { ...story, comments: story.comments.map((c) => (c.id === id ? { ...c, text } : c)) }
        return json({ ...found, text })
      }
      if (method === 'DELETE') {
        story = { ...story, comments: story.comments.filter((c) => c.id !== id) }
        if (options.loseDeleteAnswer) throw new TypeError('fetch failed')
        return new Response(null, { status: 204 })
      }
    }
    return new Response('Not found', { status: 404 })
  }) as typeof fetch
  return { fetchImpl, calls }
}
