import { assert, hostError, mockHost, mountWorker, test } from 'orca/testing'
import { fakeShortcut, ME, RAW_STORY } from './fixtures'
import * as main from './worker'

async function waitFor(check: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 5))
  assert.ok(check(), 'condition never became true')
}

const CAPABILITIES = ['secrets:own', 'settings:own', 'storage:own', 'workspace:read', 'workspace:write', 'workspace:create', 'agent:launch', 'agent:read']

const PROJECTS = {
  projects: [
    { id: 'github:acme/web', name: 'web', kind: 'git', hostId: 'local', path: '/r/web' },
    { id: 'github:acme/api', name: 'api', kind: 'git', hostId: 'local', path: '/r/api' },
    { id: 'github:acme/old', name: 'old', kind: 'git', hostId: 'local', path: '/r/old', hidden: true },
    { id: 'folder:notes', name: 'notes', kind: 'folder', hostId: 'local', path: '/r/notes' }
  ],
  truncated: false
}

const MAIN_WORK = { id: 'w-main', kind: 'worktree', name: 'main-work', path: '/w/main-work', branch: 'refs/heads/ada/main-work', projectId: 'github:acme/api', hostId: 'local' }
const CREATED = { id: 'w-new', kind: 'worktree', name: 'sc-123-fix-token-refresh', path: '/w/new', branch: 'refs/heads/ada/sc-123-fix-token-refresh', projectId: 'github:acme/api', hostId: 'local' }

async function setup(options: { secrets?: Record<string, string>; storage?: Record<string, never>; settings?: Record<string, string | boolean>; results?: Record<string, unknown>; shortcut?: Parameters<typeof fakeShortcut>[0] } = {}) {
  const shortcut = fakeShortcut(options.shortcut)
  main.setFetch(shortcut.fetchImpl)
  const orcaCalls: string[][] = []
  let created = false
  main.setOrcaRunner(async (args) => {
    orcaCalls.push(args)
    if (args[0] === 'worktree' && args[1] === 'list') {
      return { worktrees: [{ path: '/w/main-work', branch: 'refs/heads/ada/main-work', projectId: 'github:acme/api' }] }
    }
    throw new Error(`unexpected ${args.join(' ')}`)
  })
  const host = mockHost({
    capabilities: CAPABILITIES,
    secrets: options.secrets ?? { apiToken: 'good-token' },
    storage: options.storage ?? {},
    settings: { limit: 25, launchInstructions: '', ...options.settings },
    results: {
      'project.list': PROJECTS,
      'workspace.list': () => ({ workspaces: created ? [MAIN_WORK, CREATED] : [MAIN_WORK], truncated: false }),
      'workspace.create': () => {
        created = true
        return { workspaceId: CREATED.id }
      },
      ...options.results
    }
  })
  const worker = await mountWorker(main, {
    host,
    events: ['workspace.changed'],
    commands: ['shortcut.currentStory']
  })
  return { worker, host, shortcut, orcaCalls }
}

test('connect validates the token before storing it', async () => {
  const { worker, host } = await setup({ secrets: {} })
  assert.deepEqual(await worker.request('shortcut.status'), { configured: false, user: null })
  await assert.rejects(worker.request('shortcut.connect', { token: 'bad' }))
  assert.equal(host.data().secrets.apiToken, undefined)
  const status = await worker.request('shortcut.connect', { token: ' good-token ' })
  assert.deepEqual(status, { configured: true, user: { id: 'u-me', mentionName: 'ada', name: 'Ada Lovelace' } })
  assert.equal(host.data().secrets.apiToken, 'good-token')
  await worker.deactivate()
})

test('a customised query from the old setting becomes the saved first view, even without a token', async () => {
  const { worker, host } = await setup({ secrets: {}, settings: { mineQuery: 'owner:{me} is:started' } })
  await waitFor(() => host.data().storage['shortcut.views'] !== undefined)
  assert.deepEqual(host.data().storage['shortcut.views'], [{ id: 'mine', name: 'My active stories', query: 'owner:{me} is:started' }])
  await worker.deactivate()
})

test('the old setting is not copied again once views were saved, even if all were deleted', async () => {
  const { worker, host } = await setup({ storage: { 'shortcut.views': [] as never }, settings: { mineQuery: 'owner:{me} is:started' } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.deepEqual(host.data().storage['shortcut.views'], [])
  await worker.deactivate()
})

test('the default query from the old setting saves nothing', async () => {
  const { worker, host } = await setup({ settings: { mineQuery: 'owner:{me} !is:done !is:archived' } })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(host.data().storage['shortcut.views'], undefined)
  await worker.deactivate()
})

test('a search Shortcut rejects reports its message as an invalid query', async () => {
  const { worker } = await setup({ shortcut: { rejectSearch: 'Unknown operator: onwer' } })
  await assert.rejects(worker.request('shortcut.stories', { query: 'onwer:bob' }), /\[shortcut:invalid_query\] Unknown operator: onwer/)
  await worker.deactivate()
})

test('a reload follows pages of the usual size until it has as many stories as were shown', async () => {
  const { worker, shortcut } = await setup()
  const { fetchImpl } = fakeShortcut()
  const sizes: string[] = []
  main.setFetch((async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    if (!url.pathname.endsWith('/search/stories')) return fetchImpl(input, init)
    sizes.push(url.searchParams.get('page_size')!)
    const page = Number(url.searchParams.get('next') ?? '0')
    const data = Array.from({ length: 25 }, (_, i) => ({ ...RAW_STORY, id: 1000 + page * 25 + i }))
    return new Response(JSON.stringify({ data, total: 300, next: page < 11 ? `/api/v3/search/stories?next=${page + 1}` : null }), { status: 200 })
  }) as typeof fetch)
  const result = await worker.request('shortcut.stories', { query: 'is:started', size: 60 })
  assert.equal(result.stories.length, 75)
  assert.equal(result.next, '3')
  assert.deepEqual(sizes, ['25', '25', '25'])
  assert.equal(shortcut.calls.filter((c) => c.path.startsWith('/search/stories')).length, 0)
  await worker.deactivate()
})

test('search results page with the token Shortcut returns', async () => {
  const { worker, shortcut } = await setup({ shortcut: { paged: true } })
  const first = await worker.request('shortcut.stories', { query: 'is:started' })
  assert.equal(first.next, 'page-2')
  const second = await worker.request('shortcut.stories', { query: 'is:started', next: first.next! })
  assert.equal(second.next, null)
  const last = shortcut.calls.filter((c) => c.path.startsWith('/search/stories')).at(-1)!
  assert.equal(new URLSearchParams(last.path.split('?')[1]).get('next'), 'page-2')
  await worker.deactivate()
})

test('the story search is sent to Shortcut as written', async () => {
  const { worker, shortcut } = await setup()
  const result = await worker.request('shortcut.stories', { query: ' owner:ada !is:done !is:archived ' })
  assert.equal(result.stories[0].id, 123)
  const search = shortcut.calls.find((c) => c.path.startsWith('/search/stories'))!
  assert.equal(new URLSearchParams(search.path.split('?')[1]).get('query'), 'owner:ada !is:done !is:archived')
  await worker.deactivate()
})

test('detects the story from the branch, and a manual link overrides it', async () => {
  const { worker } = await setup()
  assert.deepEqual(await worker.request('shortcut.workspaceStory', { branch: 'ada/sc-123-x' }), {
    story: { storyId: 123, source: 'branch' }
  })
  assert.deepEqual(await worker.request('shortcut.workspaceStory', { branch: 'ada/sc-55-x' }), { story: null })
  assert.deepEqual(await worker.request('shortcut.workspaceStory', { branch: 'main-work' }), { story: null })
  await worker.request('shortcut.link', { branch: 'refs/heads/main-work', storyId: 123 })
  assert.deepEqual(await worker.request('shortcut.workspaceStory', { branch: 'main-work' }), {
    story: { storyId: 123, source: 'link' }
  })
  assert.deepEqual(await worker.request('shortcut.unlink', { branch: 'main-work' }), { story: null })
  await worker.deactivate()
})

test('assign to me adds only the current member, leaving other owners to Shortcut', async () => {
  const { worker, shortcut } = await setup()
  const answer = await worker.request('shortcut.assignToMe', { id: 123 })
  const put = shortcut.calls.find((c) => c.method === 'PUT')!
  assert.equal(put.path, '/stories/bulk')
  assert.deepEqual(put.body, { story_ids: [123], owner_ids_add: ['u-me'] })
  assert.deepEqual(answer.story?.ownerIds, ['u-2', 'u-me'])
  assert.ok(worker.posts.some((p) => p.event === 'shortcut.storyChanged'))
  await worker.deactivate()
})

test('set state and comment hit the API and refresh the story', async () => {
  const { worker, shortcut } = await setup()
  const after = await worker.request('shortcut.setState', { id: 123, stateId: 502 })
  assert.equal(after.story?.stateName, 'In Progress')
  await worker.request('shortcut.comment', { id: 123, text: '  PR ready  ' })
  assert.deepEqual(shortcut.calls.find((c) => c.method === 'POST')!.body, { text: 'PR ready' })
  await assert.rejects(worker.request('shortcut.comment', { id: 123, text: '  ' }))
  await worker.deactivate()
})

test('a write that lands is reported as done even when the refresh fails', async () => {
  const { worker, shortcut } = await setup()
  let posted = false
  main.setFetch(async (input, init) => {
    if (posted && (init?.method ?? 'GET') === 'GET' && String(input).endsWith('/stories/123')) {
      return new Response('Too many requests', { status: 429 })
    }
    const response = await shortcut.fetchImpl(input, init)
    if (init?.method === 'POST') posted = true
    return response
  })
  assert.deepEqual(await worker.request('shortcut.comment', { id: 123, text: 'Once' }), { story: null })
  assert.equal(shortcut.calls.filter((c) => c.method === 'POST').length, 1)
  await worker.deactivate()
})

test('a rate-limited member lookup keeps the token and retries later', async () => {
  const { worker, shortcut } = await setup()
  let limited = true
  main.setFetch(async (input, init) => {
    if (limited && String(input).endsWith('/member')) return new Response('Too many requests', { status: 429 })
    return shortcut.fetchImpl(input, init)
  })
  const first = await worker.request('shortcut.status')
  assert.equal(first.configured, true)
  assert.equal(first.errorCode, 'rate_limited')
  limited = false
  const second = await worker.request('shortcut.status')
  assert.equal(second.user?.mentionName, 'ada')
  await worker.deactivate()
})

test('lists active members for the owner and requester pickers', async () => {
  const { worker } = await setup()
  const { members } = await worker.request('shortcut.members')
  assert.deepEqual(members.map((m) => m.id), ['u-me', 'u-2'])
  await worker.deactivate()
})

test('adds and removes single owners atomically and sets the requester', async () => {
  const { worker, shortcut } = await setup()
  await worker.request('shortcut.editStory', { id: 123, addOwner: 'u-me' })
  await worker.request('shortcut.editStory', { id: 123, removeOwner: 'u-2' })
  await worker.request('shortcut.editStory', { id: 123, requesterId: 'u-2' })
  const puts = shortcut.calls.filter((c) => c.method === 'PUT').map((c) => c.body)
  assert.deepEqual(puts, [
    { story_ids: [123], owner_ids_add: ['u-me'] },
    { story_ids: [123], owner_ids_remove: ['u-2'] },
    { requested_by_id: 'u-2' }
  ])
  await worker.deactivate()
})

test('lists open epics and moves a story between epics', async () => {
  const { worker, shortcut } = await setup()
  const { epics } = await worker.request('shortcut.epics')
  assert.deepEqual(epics, [{ id: 77, name: 'Auth hardening', url: 'https://app.shortcut.com/acme/epic/77' }])
  assert.ok(shortcut.calls.some((c) => c.path.startsWith('/search/epics') && c.path.includes('is%3Adone')))
  await worker.request('shortcut.editStory', { id: 123, epicId: null })
  await worker.request('shortcut.editStory', { id: 123, epicId: 77 })
  const puts = shortcut.calls.filter((c) => c.method === 'PUT').map((c) => c.body)
  assert.deepEqual(puts, [{ epic_id: null }, { epic_id: 77 }])
  await worker.deactivate()
})

test('lists in-progress epics before the others', async () => {
  const { worker, shortcut } = await setup()
  main.setFetch(async (input, init) => {
    if (String(input).includes('/search/epics')) {
      const data = [
        { id: 1, name: 'A later', app_url: 'u1', started: false },
        { id: 2, name: 'B now', app_url: 'u2', started: true }
      ]
      return new Response(JSON.stringify({ data, total: 2, next: null }), { status: 200 })
    }
    return shortcut.fetchImpl(input, init)
  })
  const { epics } = await worker.request('shortcut.epics')
  assert.deepEqual(epics.map((e) => e.id), [2, 1])
  await worker.deactivate()
})

test('saves a description only if nobody changed it meanwhile', async () => {
  const { worker, shortcut } = await setup()
  const saved = await worker.request('shortcut.editStory', {
    id: 123,
    description: { from: 'Tokens expire **early**.', to: 'Tokens expire after 5 minutes.' }
  })
  assert.equal(saved.story?.description, 'Tokens expire after 5 minutes.')
  await assert.rejects(
    worker.request('shortcut.editStory', { id: 123, description: { from: 'Tokens expire **early**.', to: 'Mine' } }),
    (e: { code?: string; message?: string }) => e.code === 'edit_conflict' && Boolean(e.message?.startsWith('[shortcut:edit_conflict] '))
  )
  assert.equal(shortcut.calls.filter((c) => c.method === 'PUT').length, 1)
  const retried = await worker.request('shortcut.editStory', {
    id: 123,
    description: { from: 'Tokens expire **early**.', to: 'Tokens expire after 5 minutes.' }
  })
  assert.equal(retried.story?.description, 'Tokens expire after 5 minutes.')
  assert.equal(shortcut.calls.filter((c) => c.method === 'PUT' && c.path === '/stories/123').length, 1)
  await worker.deactivate()
})

test('a comment whose answer is lost but which reached Shortcut counts as posted', async () => {
  const { worker, shortcut } = await setup({ shortcut: { loseCommentAnswer: true } })
  const posted = await worker.request('shortcut.comment', { id: 123, text: 'Seen again.' })
  assert.ok(posted.story?.comments.some((c) => c.text === 'Seen again.'))
  assert.equal(shortcut.calls.filter((c) => c.method === 'POST').length, 1)
  await worker.deactivate()
})

test('a comment saved before a gateway error counts as posted', async () => {
  const { worker, shortcut } = await setup({ shortcut: { loseCommentAnswer: 504 } })
  const posted = await worker.request('shortcut.comment', { id: 123, text: 'Seen again.' })
  assert.ok(posted.story?.comments.some((c) => c.text === 'Seen again.'))
  assert.equal(shortcut.calls.filter((c) => c.method === 'POST').length, 1)
  await worker.deactivate()
})

test('a repeated comment that failed is not mistaken for the earlier one', async () => {
  const earlier = { id: 5, author_id: ME.id, text: 'LGTM', created_at: new Date().toISOString() }
  const { worker } = await setup({ shortcut: { failComment: 502, story: { ...RAW_STORY, comments: [...RAW_STORY.comments, earlier] } } })
  await worker.request('shortcut.story', { id: 123 })
  await assert.rejects(worker.request('shortcut.comment', { id: 123, text: 'LGTM' }), (e: { code?: string }) => e.code === 'http_error')
  await worker.deactivate()
})

test('a comment is posted without loading the story first', async () => {
  const { worker, shortcut } = await setup()
  await worker.request('shortcut.comment', { id: 123, text: 'LGTM' })
  const post = shortcut.calls.findIndex((c) => c.method === 'POST')
  assert.ok(post >= 0 && !shortcut.calls.slice(0, post).some((c) => c.path.includes('/stories/123')))
  await worker.deactivate()
})

test('a delete whose answer is lost but which went through counts as done', async () => {
  const { worker } = await setup({ shortcut: { loseDeleteAnswer: true } })
  const deleted = await worker.request('shortcut.deleteComment', { id: 123, commentId: 1 })
  assert.deepEqual(deleted.story?.comments, [])
  await worker.deactivate()
})

test('edits a comment only if it is unchanged, and deletes comments', async () => {
  const { worker, shortcut } = await setup()
  const edited = await worker.request('shortcut.editComment', { id: 123, commentId: 1, from: 'Seen in prod.', to: 'Seen in prod twice.' })
  assert.equal(edited.story?.comments[0]?.text, 'Seen in prod twice.')
  await assert.rejects(
    worker.request('shortcut.editComment', { id: 123, commentId: 1, from: 'Seen in prod.', to: 'Mine' }),
    (e: { code?: string }) => e.code === 'comment_conflict'
  )
  await worker.request('shortcut.editComment', { id: 123, commentId: 1, from: 'Seen in prod.', to: 'Seen in prod twice.' })
  const deleted = await worker.request('shortcut.deleteComment', { id: 123, commentId: 1 })
  assert.deepEqual(deleted.story?.comments, [])
  assert.equal(shortcut.calls.filter((c) => c.method === 'PUT' && c.path.includes('/comments/')).length, 1)
  await worker.deactivate()
})

test('opening a story reuses a fetch from the last moments, refreshing never does', async () => {
  const { worker, shortcut } = await setup()
  const fetches = () => shortcut.calls.filter((c) => c.method === 'GET' && c.path === '/stories/123').length
  await worker.request('shortcut.story', { id: 123 })
  await worker.request('shortcut.story', { id: 123 })
  assert.equal(fetches(), 1)
  await new Promise((resolve) => setTimeout(resolve, 5))
  await worker.request('shortcut.story', { id: 123, fresh: true })
  assert.equal(fetches(), 2)
  await worker.deactivate()
})

test('suggests the project of the current workspace', async () => {
  const { worker } = await setup()
  const answer = await worker.request('shortcut.orcaProjects', { branch: 'ada/main-work' })
  assert.deepEqual(answer.projects.map((p) => p.name), ['api', 'web'])
  assert.equal(answer.currentProjectId, 'github:acme/api')
  await worker.deactivate()
})

const LINKED_WORKSPACES = {
  'workspace.list': {
    workspaces: [{ id: 'w-1', kind: 'worktree', name: 'sc-123-fix', path: '/w/sc-123-fix', branch: 'refs/heads/ada/sc-123-fix', hostId: null }],
    truncated: false
  }
}

const LAUNCH = { agent: 'claude', workspaceId: 'w-1', workspaceKind: 'worktree' as const, command: 'claude', env: {} }

test('agents started in a linked workspace get the story in their environment', async () => {
  const { worker } = await setup({ results: LINKED_WORKSPACES })
  const decision = await worker.hooks.fire('agent.launch.before', LAUNCH)
  assert.equal(decision.kind, 'continue')
  assert.deepEqual(decision.kind === 'continue' ? decision.event.env : null, {
    SHORTCUT_STORY_ID: '123',
    SHORTCUT_STORY_URL: 'https://app.shortcut.com/acme/story/123'
  })
  const other = await worker.hooks.fire('agent.launch.before', { ...LAUNCH, workspaceId: 'w-unknown' })
  assert.deepEqual(other.kind === 'continue' ? other.event.env : null, {})
  await worker.deactivate()
})

test('the story environment comes from local links only and keeps variables already set', async () => {
  const { worker, shortcut, orcaCalls } = await setup({ results: LINKED_WORKSPACES })
  const decision = await worker.hooks.fire('agent.launch.before', { ...LAUNCH, env: { SHORTCUT_STORY_ID: 'mine', OTHER: 'x' } })
  assert.deepEqual(decision.kind === 'continue' ? decision.event.env : null, {
    SHORTCUT_STORY_ID: 'mine',
    SHORTCUT_STORY_URL: 'https://app.shortcut.com/acme/story/123',
    OTHER: 'x'
  })
  assert.equal(shortcut.calls.filter((c) => c.path.startsWith('/stories/')).length, 0)
  assert.equal(orcaCalls.filter((args) => args[0] === 'worktree').length, 0)
  await worker.deactivate()
})

test('the story environment can be turned off', async () => {
  const { worker } = await setup({ results: LINKED_WORKSPACES, settings: { agentStoryEnv: false } })
  const decision = await worker.hooks.fire('agent.launch.before', LAUNCH)
  assert.deepEqual(decision.kind === 'continue' ? decision.event.env : null, {})
  await worker.deactivate()
})

test('a state change uses the story Shortcut returns instead of fetching it again', async () => {
  const { worker, shortcut } = await setup()
  await worker.request('shortcut.story', { id: 123 })
  const before = shortcut.calls.length
  const { story } = await worker.request('shortcut.setState', { id: 123, stateId: 502 })
  assert.equal(story?.stateName, 'In Progress')
  assert.deepEqual(shortcut.calls.slice(before).map((c) => `${c.method} ${c.path}`), ['PUT /stories/123'])
  assert.equal((await worker.request('shortcut.story', { id: 123 })).stateName, 'In Progress')
  assert.deepEqual(shortcut.calls.slice(before).map((c) => `${c.method} ${c.path}`), ['PUT /stories/123'])
  assert.ok(worker.posts.some((p) => p.event === 'shortcut.storyChanged'))
  await worker.deactivate()
})

test('a slim update answer falls back to fetching the story', async () => {
  const { worker } = await setup()
  const shortcut = fakeShortcut()
  const { fetchImpl } = shortcut
  main.setFetch((async (input: string | URL | Request, init?: RequestInit) =>
    init?.method === 'PUT' ? new Response(JSON.stringify({ id: 123 }), { status: 200 }) : fetchImpl(input, init)) as typeof fetch)
  const { story } = await worker.request('shortcut.setState', { id: 123, stateId: 502 })
  assert.equal(story?.id, 123)
  assert.equal(shortcut.calls.filter((c) => c.method === 'GET' && c.path === '/stories/123').length, 1)
  await worker.deactivate()
})

test('starting a workspace moves an unstarted story to its first started state', async () => {
  const { worker, shortcut } = await setup()
  await worker.request('shortcut.startWorkspace', { storyId: 123, orcaProjectId: 'github:acme/api', agent: null, activate: false })
  await waitFor(() => worker.posts.some((p) => p.event === 'shortcut.workspaceStarted'))
  const started = worker.posts.find((p) => p.event === 'shortcut.workspaceStarted')?.payload as { movedTo: string | null }
  assert.equal(started.movedTo, 'In Progress')
  const put = shortcut.calls.find((c) => c.method === 'PUT' && c.path === '/stories/123')
  assert.deepEqual(put?.body, { workflow_state_id: 502 })
  await worker.deactivate()
})

test('the moveOnStart setting keeps the story where it is', async () => {
  const { worker, shortcut } = await setup({ settings: { moveOnStart: false } })
  await worker.request('shortcut.startWorkspace', { storyId: 123, orcaProjectId: 'github:acme/api', agent: null, activate: false })
  await waitFor(() => worker.posts.some((p) => p.event === 'shortcut.workspaceStarted'))
  const started = worker.posts.find((p) => p.event === 'shortcut.workspaceStarted')?.payload as { movedTo: string | null }
  assert.equal(started.movedTo, null)
  assert.ok(!shortcut.calls.some((c) => c.method === 'PUT'))
  await worker.deactivate()
})

test('start workspace answers at once and reports the created workspace by event', async () => {
  const { worker, host } = await setup()
  const accepted = await worker.request('shortcut.startWorkspace', {
    storyId: 123,
    orcaProjectId: 'github:acme/api',
    agent: 'claude',
    activate: true
  })
  assert.deepEqual(accepted, { accepted: true, name: 'sc-123-fix-token-refresh' })
  await waitFor(() => worker.posts.some((p) => p.event === 'shortcut.workspaceStarted'))
  assert.deepEqual(worker.posts.find((p) => p.event === 'shortcut.workspaceStarted')?.payload, {
    storyId: 123,
    name: 'sc-123-fix-token-refresh',
    displayName: 'sc-123-fix-token-refresh',
    branch: 'ada/sc-123-fix-token-refresh',
    warning: null,
    movedTo: 'In Progress'
  })
  const params = host.callsOf('workspace.create')[0] as { projectId: string; hostId?: string; name: string; agent?: string; prompt?: string; open?: boolean }
  assert.equal(params.projectId, 'github:acme/api')
  assert.equal(params.hostId, undefined)
  assert.equal(params.name, 'sc-123-fix-token-refresh')
  assert.equal(params.agent, 'claude')
  assert.equal(params.prompt, 'Work on Shortcut story sc-123. Read the story, its description and comments at https://app.shortcut.com/acme/story/123')
  assert.equal(params.open, true)
  assert.equal(host.data().storage.links, undefined)
  await worker.deactivate()
})

test('start workspace without an agent sends no prompt', async () => {
  const { worker, host } = await setup()
  await worker.request('shortcut.startWorkspace', { storyId: 123, orcaProjectId: 'github:acme/api', agent: null, activate: false })
  await waitFor(() => worker.posts.some((p) => p.event === 'shortcut.workspaceStarted'))
  const params = host.callsOf('workspace.create')[0] as Record<string, unknown>
  assert.ok(!('agent' in params) && !('prompt' in params))
  assert.equal(params.open, false)
  await worker.deactivate()
})

test('a workspace whose branch lacks the story id is linked to it', async () => {
  const { worker, host } = await setup({
    results: { 'workspace.list': { workspaces: [{ ...MAIN_WORK, id: 'w-new', branch: 'refs/heads/ada/brave-otter' }], truncated: false } }
  })
  await worker.request('shortcut.startWorkspace', { storyId: 123, orcaProjectId: 'github:acme/api', agent: null, activate: false })
  await waitFor(() => worker.posts.some((p) => p.event === 'shortcut.workspaceStarted'))
  assert.deepEqual(host.data().storage.links, { 'ada/brave-otter': { storyId: 123 } })
  await worker.deactivate()
})

test('a second start of the same story is refused while the first runs', async () => {
  const { worker, shortcut } = await setup()
  let release: () => void = () => undefined
  const gate = new Promise<void>((resolve) => (release = resolve))
  let reads = 0
  main.setFetch((async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).endsWith('/stories/123') && (init?.method ?? 'GET') === 'GET' && ++reads === 2) await gate
    return shortcut.fetchImpl(input, init)
  }) as typeof fetch)
  await worker.request('shortcut.startWorkspace', { storyId: 123, orcaProjectId: 'github:acme/api', agent: null, activate: false })
  await waitFor(() => reads === 2)
  await assert.rejects(
    worker.request('shortcut.startWorkspace', { storyId: 123, orcaProjectId: 'github:acme/api', agent: null, activate: false }),
    (e: { code?: string }) => e.code === 'start_in_progress'
  )
  release()
  await waitFor(() => worker.posts.some((p) => p.event === 'shortcut.workspaceStarted'))
  await worker.request('shortcut.startWorkspace', { storyId: 123, orcaProjectId: 'github:acme/api', agent: null, activate: false })
  await worker.deactivate()
})

test('a project Orca no longer lists is refused before anything starts', async () => {
  const { worker, host } = await setup()
  await assert.rejects(
    worker.request('shortcut.startWorkspace', { storyId: 123, orcaProjectId: 'github:acme/gone', agent: null, activate: false }),
    (e: { code?: string }) => e.code === 'unknown_project'
  )
  assert.equal(host.callsOf('workspace.create').length, 0)
  await worker.request('shortcut.startWorkspace', { storyId: 123, orcaProjectId: 'github:acme/api', agent: null, activate: false })
  await worker.deactivate()
})

test('a failed start is reported by event', async () => {
  const { worker } = await setup({
    results: {
      'workspace.create': () => {
        throw hostError('action_failed', "this project's setup script needs a decision; pass setup: 'skip' or create it in Orca")
      }
    }
  })
  await worker.request('shortcut.startWorkspace', { storyId: 123, orcaProjectId: 'github:acme/api', agent: null, activate: false })
  await waitFor(() => worker.posts.some((p) => p.event === 'shortcut.workspaceFailed'))
  assert.deepEqual(worker.posts.find((p) => p.event === 'shortcut.workspaceFailed')?.payload, {
    storyId: 123,
    name: 'sc-123-fix-token-refresh',
    errorCode: 'action_failed',
    errorDetail: "this project's setup script needs a decision; pass setup: 'skip' or create it in Orca"
  })
  await worker.deactivate()
})

test('an agent that fails after its workspace exists still reports the workspace, with a warning', async () => {
  const { worker } = await setup({
    results: {
      'workspace.create': () => {
        throw hostError('action_failed', 'claude is not installed; the workspace was created: w-new')
      },
      'workspace.list': { workspaces: [MAIN_WORK, CREATED], truncated: false }
    }
  })
  await worker.request('shortcut.startWorkspace', { storyId: 123, orcaProjectId: 'github:acme/api', agent: 'claude', activate: false })
  await waitFor(() => worker.posts.some((p) => p.event === 'shortcut.workspaceStarted'))
  const started = worker.posts.find((p) => p.event === 'shortcut.workspaceStarted')?.payload as { branch: string | null; warning: string | null; movedTo: string | null }
  assert.equal(started.branch, 'ada/sc-123-fix-token-refresh')
  assert.equal(started.warning, 'The workspace was created, but its agent did not start: claude is not installed')
  assert.equal(started.movedTo, 'In Progress')
  await worker.deactivate()
})

test('the current-story command reads the focused workspace', async () => {
  const { worker } = await setup()
  await worker.emit('workspace.changed', { context: { branch: 'refs/heads/ada/sc-123-fix', displayName: 'x', terminals: [] } })
  assert.equal(await worker.command('shortcut.currentStory'), 'sc-123 [Ready] Fix token refresh\nhttps://app.shortcut.com/acme/story/123')
  await worker.emit('workspace.changed', { context: { branch: 'main', displayName: 'y', terminals: [] } })
  assert.equal(await worker.command('shortcut.currentStory'), 'No Shortcut story is linked to this workspace.')
  await worker.deactivate()
})

test('the status bar shows the story state of the focused workspace', async () => {
  const { worker, host } = await setup()
  await worker.emit('workspace.changed', { context: { branch: 'ada/sc-123-fix', displayName: 'x', terminals: [] } })
  const calls = host.callsOf('statusBar.update')
  assert.deepEqual(calls.at(-1), {
    id: 'story',
    visible: true,
    text: 'sc-123 · Ready',
    tooltip: 'sc-123: Fix token refresh',
    tone: 'neutral'
  })
  await worker.emit('workspace.changed', { context: null })
  assert.deepEqual(host.callsOf('statusBar.update').at(-1), { id: 'story', visible: false })
  await worker.deactivate()
})

test('opening a story also looks up the workspaces, ready for its workspace section', async () => {
  const { worker, orcaCalls } = await setup()
  await worker.request('shortcut.story', { id: 123 })
  assert.ok(orcaCalls.some((args) => args[0] === 'worktree' && args[1] === 'list'))
  await worker.deactivate()
})

test('the status bar names a linked story before its state arrives', async () => {
  const { worker, host } = await setup({ storage: { links: { 'feature/x': { storyId: 123 } } } as never })
  await worker.emit('workspace.changed', { context: { branch: 'feature/x', displayName: 'x', terminals: [] } })
  const texts = host.callsOf('statusBar.update').map((call) => (call as { text?: string }).text)
  assert.deepEqual(texts.slice(-2), ['sc-123', 'sc-123 · Ready'])
  await worker.deactivate()
})

test('the status bar names a branch story before Shortcut confirms it', async () => {
  const { worker, host } = await setup()
  await worker.emit('workspace.changed', { context: { branch: 'ada/sc-123-fix', displayName: 'x', terminals: [] } })
  const texts = host.callsOf('statusBar.update').map((call) => (call as { text?: string }).text)
  assert.deepEqual(texts.slice(-2), ['sc-123', 'sc-123 · Ready'])
  await worker.deactivate()
})

test('the agent hook sends the story id at once even while Shortcut is slow', async () => {
  const { worker } = await setup({ results: LINKED_WORKSPACES })
  const { fetchImpl } = fakeShortcut()
  main.setFetch(((input: string | URL | Request, init?: RequestInit) =>
    String(input).endsWith('/member') ? new Promise<Response>(() => undefined) : fetchImpl(input, init)) as typeof fetch)
  const started = Date.now()
  const decision = await worker.hooks.fire('agent.launch.before', LAUNCH)
  assert.ok(Date.now() - started < 500)
  assert.equal(decision.kind === 'continue' ? decision.event.env.SHORTCUT_STORY_ID : null, '123')
  await worker.deactivate()
})

test("the status bar keeps a linked story's state while it refreshes after a write", async () => {
  const { worker, host } = await setup({ storage: { links: { 'feature/x': { storyId: 123 } } } as never })
  await worker.emit('workspace.changed', { context: { branch: 'feature/x', displayName: 'x', terminals: [] } })
  const before = host.callsOf('statusBar.update').length
  await worker.request('shortcut.setState', { id: 123, stateId: 502 })
  await new Promise((resolve) => setTimeout(resolve, 20))
  const texts = host.callsOf('statusBar.update').slice(before).map((call) => (call as { text?: string }).text)
  assert.ok(texts.length > 0 && !texts.includes('sc-123'), JSON.stringify(texts))
  await worker.deactivate()
})

test('a non-auth failure keeps the token and reports the error', async () => {
  const { worker, host } = await setup({ secrets: { apiToken: 'good-token' } })
  main.setFetch((async () => {
    throw new TypeError('fetch failed')
  }) as typeof fetch)
  const status = await worker.request('shortcut.status')
  assert.equal(status.configured, true)
  assert.equal(status.errorCode, 'network')
  assert.equal(host.data().secrets.apiToken, 'good-token')
  await worker.deactivate()
})

test('a rejected token reads as not configured', async () => {
  const { worker } = await setup({ secrets: { apiToken: 'revoked' } })
  const status = await worker.request('shortcut.status')
  assert.equal(status.configured, false)
  assert.equal(status.errorCode, 'unauthorized')
  await worker.deactivate()
})

test('concurrent link writes all land', async () => {
  const { worker, host } = await setup()
  await Promise.all([
    worker.request('shortcut.link', { branch: 'a', storyId: 1 }),
    worker.request('shortcut.link', { branch: 'b', storyId: 2 }),
    worker.request('shortcut.link', { branch: 'c', storyId: 3 })
  ])
  assert.deepEqual(Object.keys(host.data().storage.links as object).sort(), ['a', 'b', 'c'])
  await worker.deactivate()
})

test('terminal-only workspace events do not refetch the story', async () => {
  const { worker, shortcut } = await setup()
  const context = { branch: 'ada/sc-123-fix', displayName: 'x', terminals: [] }
  await worker.emit('workspace.changed', { context })
  const fetches = () => shortcut.calls.filter((c) => c.path === '/stories/123').length
  const before = fetches()
  await worker.emit('workspace.changed', { context: { ...context, terminals: [{ id: 't1', title: 'claude' }] } })
  assert.equal(fetches(), before)
  await worker.deactivate()
})

test('branch names that match built-in object properties are not links', async () => {
  const { worker, shortcut } = await setup()
  for (const branch of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    assert.deepEqual(await worker.request('shortcut.workspaceStory', { branch }), { story: null }, branch)
  }
  await worker.emit('workspace.changed', { context: { branch: 'constructor', displayName: 'x', terminals: [] } })
  assert.ok(!shortcut.calls.some((c) => c.path.includes('undefined')))
  await worker.request('shortcut.link', { branch: 'toString', storyId: 7 })
  assert.deepEqual(await worker.request('shortcut.workspaceStory', { branch: 'toString' }), { story: { storyId: 7, source: 'link' } })
  await worker.deactivate()
})

test('finds the workspaces linked to a story by branch or by manual link', async () => {
  const { worker, host } = await setup()
  host.respond('workspace.list', {
    workspaces: [
      { id: 'w1', kind: 'worktree', name: 'sc-123-fix', path: '/a', branch: 'refs/heads/ada/sc-123-fix', hostId: null },
      { id: 'w2', kind: 'worktree', name: 'hotfix', path: '/b', branch: 'ada/hotfix', hostId: null },
      { id: 'w3', kind: 'worktree', name: 'relinked', path: '/c', branch: 'ada/sc-123-old', hostId: null },
      { id: 'w4', kind: 'folder', name: 'notes', path: '/d', branch: null, hostId: null }
    ],
    truncated: false
  })
  await worker.request('shortcut.link', { branch: 'ada/hotfix', storyId: 123 })
  await worker.request('shortcut.link', { branch: 'ada/sc-123-old', storyId: 999 })
  assert.deepEqual(await worker.request('shortcut.storyWorkspaces', { storyId: 123 }), {
    workspaces: [
      { id: 'w1', displayName: 'sc-123-fix', branch: 'ada/sc-123-fix', source: 'branch' },
      { id: 'w2', displayName: 'hotfix', branch: 'ada/hotfix', source: 'link' }
    ]
  })
  await worker.deactivate()
})

test('switches Orca to a linked workspace', async () => {
  const { worker, host } = await setup()
  host.respond('workspace.open', { opened: true })
  assert.deepEqual(await worker.request('shortcut.openWorkspace', { workspaceId: 'w1' }), { opened: true })
  assert.deepEqual(host.callsOf('workspace.open'), [{ workspaceId: 'w1' }])
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test("opens a link in a tab of Orca's built-in browser", async () => {
  const { worker } = await setup()
  const calls: string[][] = []
  main.setOrcaRunner(async (args) => {
    calls.push(args)
    return {}
  })
  assert.deepEqual(await worker.request('shortcut.openInOrca', { url: 'https://app.shortcut.com/acme/story/1' }), { opened: true })
  assert.deepEqual(calls, [['tab', 'create', '--url', 'https://app.shortcut.com/acme/story/1', '--worktree', 'active']])
  await assert.rejects(worker.request('shortcut.openInOrca', { url: 'javascript:alert(1)' }), (e: { code?: string }) => e.code === 'invalid_url')
  assert.equal(calls.length, 1)
  await worker.deactivate()
})

function workspaceListing() {
  return {
    workspaces: [
      { id: 'w-url', kind: 'worktree', name: 'by url', path: '/w/url', branch: 'refs/heads/ada/whatever', hostId: null },
      { id: 'w-num', kind: 'worktree', name: 'by number', path: '/w/num', branch: 'ada/other', hostId: null },
      { id: 'w-head', kind: 'worktree', name: 'by head branch', path: '/w/head', branch: 'feature/app-studio-b2', hostId: null },
      { id: 'w-sc-branch', kind: 'worktree', name: 'by shortcut branch', path: '/w/scb', branch: 'spike/tokens', hostId: null },
      { id: 'w-manual', kind: 'worktree', name: 'manual', path: '/w/manual', branch: 'ada/manual', hostId: null },
      { id: 'w-none', kind: 'worktree', name: 'unrelated', path: '/w/none', branch: 'main', hostId: null }
    ],
    truncated: false
  }
}

const ORCA_WORKTREES = {
  worktrees: [
    { path: '/w/url', branch: 'refs/heads/ada/whatever', projectId: 'github:acme/api', linkedItems: [{ provider: 'github', type: 'pr', number: 42, url: 'https://github.com/Acme/API/pull/42' }] },
    { path: '/w/num', branch: 'refs/heads/ada/other', projectId: 'github:acme/api', linkedPR: 43, linkedItems: [] },
    { path: '/w/head', branch: 'refs/heads/feature/app-studio-b2', projectId: 'github:acme/api' },
    { path: '/w/scb', branch: 'refs/heads/spike/tokens', projectId: 'github:acme/api' },
    { path: '/w/manual', branch: 'refs/heads/ada/manual', projectId: 'github:acme/api', linkedPR: 42 },
    { path: '/w/none', branch: 'refs/heads/main', projectId: 'github:acme/api', linkedPR: 1 }
  ]
}

const CODE = {
  pullRequests: [
    { url: 'https://github.com/acme/api/pull/42', number: 42, branch: 'ada/whatever' },
    { url: 'https://github.com/acme/api/pull/43', number: 43, branch: 'ada/other' },
    { url: 'https://github.com/acme/api/pull/44', number: 44, branch: 'feature/app-studio-b2' }
  ],
  branches: [{ name: 'spike/tokens', url: 'https://github.com/acme/api/tree/spike/tokens' }]
}

test('finds workspaces through the pull requests and branches Shortcut attached to the story', async () => {
  const { worker, host } = await setup()
  host.respond('workspace.list', workspaceListing())
  main.setOrcaRunner(async (args) => {
    if (args[0] === 'worktree' && args[1] === 'list') return ORCA_WORKTREES
    throw new Error(`unexpected ${args.join(' ')}`)
  })
  await worker.request('shortcut.link', { branch: 'ada/manual', storyId: 123 })
  const { workspaces } = await worker.request('shortcut.storyWorkspaces', { storyId: 123, code: CODE })
  assert.deepEqual(
    workspaces.map((w) => [w.id, w.source, w.pullRequest ?? null]),
    [
      ['w-url', 'pr', 42],
      ['w-num', 'pr', 43],
      ['w-head', 'pr', 44],
      ['w-sc-branch', 'pr', null],
      ['w-manual', 'link', null]
    ]
  )
  await worker.deactivate()
})

test('without Shortcut code links or the orca CLI, only manual and branch-name links count', async () => {
  const { worker, host } = await setup()
  host.respond('workspace.list', workspaceListing())
  let cliCalls = 0
  main.setOrcaRunner(async () => {
    cliCalls += 1
    throw Object.assign(new Error('missing'), { code: 'orca_cli_missing' })
  })
  await worker.request('shortcut.link', { branch: 'ada/manual', storyId: 123 })
  const none = await worker.request('shortcut.storyWorkspaces', { storyId: 123, code: { pullRequests: [], branches: [] } })
  assert.deepEqual(none.workspaces.map((w) => w.id), ['w-manual'])
  assert.ok(cliCalls >= 1)
  const cliDown = await worker.request('shortcut.storyWorkspaces', { storyId: 123, code: CODE })
  assert.deepEqual(cliDown.workspaces.map((w) => w.id), ['w-manual'])
  assert.equal(cliDown.errorCode, undefined)
  await worker.deactivate()
})

function storiesFetch(ids: number[]) {
  const base = fakeShortcut().fetchImpl
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input)).pathname.replace('/api/v3', '')
    const match = /^\/stories\/(\d+)$/.exec(path)
    if (match && (!init?.method || init.method === 'GET')) {
      const id = Number(match[1])
      return ids.includes(id) ? new Response(JSON.stringify({ ...RAW_STORY, id }), { status: 200 }) : new Response('nope', { status: 404 })
    }
    return base(input, init)
  }) as typeof fetch
}

function worktreeWith(branch: string, linkedPR: number | null, items: { number: number; title?: string }[]) {
  return {
    worktrees: [
      {
        path: '/w/app',
        displayName: 'app',
        branch: `refs/heads/${branch}`,
        projectId: 'github:acme/api',
        linkedPR,
        linkedItems: items.map((i) => ({ provider: 'github', type: 'pr', number: i.number, ...(i.title ? { title: i.title } : {}) }))
      }
    ]
  }
}

async function resolveWith(ids: number[], worktrees: unknown, branch: string, link?: number) {
  const { worker } = await setup()
  main.setFetch(storiesFetch(ids))
  main.setOrcaRunner(async (args) => {
    if (args[1] === 'list') return worktrees
    throw new Error(`unexpected ${args.join(' ')}`)
  })
  if (link) await worker.request('shortcut.link', { branch, storyId: link })
  const answer = await worker.request('shortcut.workspaceStory', { branch, displayName: 'app' })
  await worker.deactivate()
  return answer.story
}

test("an older pull request's title is ignored in favour of the workspace's current one", async () => {
  const story = await resolveWith([123, 124], worktreeWith('bug/sc-123/fix', 28297, [{ number: 27646, title: 'Old [sc-124]' }, { number: 28297 }]), 'bug/sc-123/fix')
  assert.deepEqual(story, { storyId: 123, source: 'branch' })
})

test("the branch's story leads and the current pull request's other stories are extras", async () => {
  const story = await resolveWith([123, 124], worktreeWith('feature/sc-123/b2', 28680, [{ number: 28680, title: 'Part 2 [sc-124]' }]), 'feature/sc-123/b2')
  assert.deepEqual(story, { storyId: 123, source: 'branch', otherStoryIds: [124] })
})

test('a branch story Shortcut no longer has gives way to the pull request', async () => {
  const story = await resolveWith([124], worktreeWith('feature/sc-561070/b2', 28680, [{ number: 28680, title: 'Part 2 [sc-124]' }]), 'feature/sc-561070/b2')
  assert.deepEqual(story, { storyId: 124, source: 'pr', pullRequest: 28680 })
})

test('a pull request that names the branch story is reported as the source', async () => {
  const story = await resolveWith([123], worktreeWith('feature/sc-123/b2', 28680, [{ number: 28680, title: 'Fix [sc-123]' }]), 'feature/sc-123/b2')
  assert.deepEqual(story, { storyId: 123, source: 'pr', pullRequest: 28680 })
})

test('a story named only in a pull request title is not trusted when Shortcut cannot confirm it', async () => {
  const { worker } = await setup()
  main.setFetch((async () => {
    throw new TypeError('offline')
  }) as typeof fetch)
  main.setOrcaRunner(async () => worktreeWith('feature/sc-123/b2', 1, [{ number: 1, title: '[sc-777]' }]))
  assert.deepEqual(await worker.request('shortcut.workspaceStory', { branch: 'feature/sc-123/b2', displayName: 'app' }), {
    story: { storyId: 123, source: 'branch' }
  })
  assert.deepEqual(await worker.request('shortcut.workspaceStory', { branch: 'shared-fix', displayName: 'app' }), { story: null })
  await worker.deactivate()
})

test('a manual link still wins over the pull request', async () => {
  const story = await resolveWith([123, 124], worktreeWith('feature/sc-123/b2', 1, [{ number: 1, title: '[sc-124]' }]), 'feature/sc-123/b2', 77)
  assert.deepEqual(story, { storyId: 77, source: 'link' })
})

test('a pull request naming several stories reports the others, and the status bar counts them', async () => {
  const { worker, host } = await setup()
  main.setFetch(storiesFetch([123, 124]))
  main.setOrcaRunner(async (args) => {
    if (args[1] === 'list') return worktreeWith('shared-fix', 28680, [{ number: 28680, title: 'Shared fix [sc-123] [sc-124]' }])
    throw new Error(`unexpected ${args.join(' ')}`)
  })
  assert.deepEqual(await worker.request('shortcut.workspaceStory', { branch: 'shared-fix', displayName: 'app' }), {
    story: { storyId: 123, source: 'pr', pullRequest: 28680, otherStoryIds: [124] }
  })
  await worker.emit('workspace.changed', { context: { branch: 'refs/heads/shared-fix', displayName: 'app', terminals: [] } })
  const last = host.callsOf('statusBar.update').at(-1) as { text: string; tooltip: string }
  assert.equal(last.text, 'sc-123 · Ready +1')
  assert.ok(last.tooltip.endsWith('(also sc-124)'))
  await worker.deactivate()
})

test('without the orca CLI the branch rule still applies', async () => {
  const { worker } = await setup()
  main.setOrcaRunner(async () => {
    throw Object.assign(new Error('missing'), { code: 'orca_cli_missing' })
  })
  assert.deepEqual(await worker.request('shortcut.workspaceStory', { branch: 'feature/sc-123/app' }), {
    story: { storyId: 123, source: 'branch' }
  })
  await worker.deactivate()
})

test('the status bar command opens the panel on the workspace story', async () => {
  const { worker, host } = await setup()
  const calls: string[][] = []
  main.setOrcaRunner(async (args) => {
    calls.push(args)
    if (args[0] === 'worktree') return { worktrees: [] }
    if (args[0] === 'plugin' && args[1] === 'list') {
      return { plugins: [{ pluginKey: 'acme.other', status: 'running' }, { pluginKey: 'cartodb.shortcut-for-orca', status: 'running' }] }
    }
    if (args[0] === 'plugin' && args[1] === 'open') return { opened: true }
    throw new Error(`unexpected ${args.join(' ')}`)
  })
  await worker.emit('workspace.changed', { context: { branch: 'ada/sc-123-fix', displayName: 'x', terminals: [] } })
  assert.equal(await worker.command('shortcut.currentStory'), undefined)
  assert.equal(host.data().storage['shortcut.openRequest'], 123)
  assert.deepEqual(calls.at(-1), ['plugin', 'open', 'cartodb.shortcut-for-orca', '--panel', 'shortcut'])
  await worker.deactivate()
})

test('without the orca CLI the status bar command falls back to a summary', async () => {
  const { worker } = await setup()
  main.setOrcaRunner(async () => {
    throw Object.assign(new Error('missing'), { code: 'orca_cli_missing' })
  })
  await worker.emit('workspace.changed', { context: { branch: 'ada/sc-123-fix', displayName: 'x', terminals: [] } })
  assert.equal(await worker.command('shortcut.currentStory'), 'sc-123 [Ready] Fix token refresh\nhttps://app.shortcut.com/acme/story/123')
  await worker.deactivate()
})

test('story view matching respects the repo and includes workspaces whose current PR names the story', async () => {
  const { worker, host } = await setup()
  host.respond('workspace.list', {
    workspaces: [
      { id: 'api-fix', kind: 'worktree', name: 'api fix', path: '/api/fix', branch: 'fix/login', hostId: null },
      { id: 'web-fix', kind: 'worktree', name: 'web fix', path: '/web/fix', branch: 'fix/login', hostId: null },
      { id: 'titled', kind: 'worktree', name: 'titled', path: '/api/titled', branch: 'feature/other', hostId: null }
    ],
    truncated: false
  })
  main.setOrcaRunner(async (args) => {
    if (args[1] === 'list') {
      return {
        worktrees: [
          { path: '/api/fix', branch: 'refs/heads/fix/login', projectId: 'github:acme/api' },
          { path: '/web/fix', branch: 'refs/heads/fix/login', projectId: 'github:acme/web' },
          { path: '/api/titled', branch: 'refs/heads/feature/other', projectId: 'github:acme/api', linkedPR: 9, linkedItems: [{ provider: 'github', type: 'pr', number: 9, title: 'Refactor [sc-123]' }] }
        ]
      }
    }
    throw new Error(`unexpected ${args.join(' ')}`)
  })
  const { workspaces } = await worker.request('shortcut.storyWorkspaces', {
    storyId: 123,
    code: { pullRequests: [{ url: 'https://github.com/acme/api/pull/8', number: 8, branch: 'fix/login' }], branches: [] }
  })
  assert.deepEqual(workspaces.map((w) => [w.id, w.pullRequest ?? null]), [['api-fix', 8], ['titled', 9]])
  const unknownRepo = await worker.request('shortcut.storyWorkspaces', {
    storyId: 123,
    code: {
      pullRequests: [{ url: 'https://git.example.com/acme/api/merge_requests/8', number: 8, branch: 'fix/login' }],
      branches: [{ name: 'fix/login', url: 'https://git.example.com/acme/api/tree/fix/login' }]
    }
  })
  assert.deepEqual(unknownRepo.workspaces.map((w) => w.id), ['titled'])
  await worker.deactivate()
})

test('a pull request from a base branch does not claim the workspaces on it', async () => {
  const { worker, host } = await setup()
  host.respond('workspace.list', {
    workspaces: [
      { id: 'develop', kind: 'worktree', name: 'develop', path: '/api/develop', branch: 'develop', hostId: null },
      { id: 'main', kind: 'worktree', name: 'main', path: '/api/main', branch: 'main', hostId: null },
      { id: 'feature', kind: 'worktree', name: 'feature', path: '/api/feature', branch: 'feature/x', hostId: null }
    ],
    truncated: false
  })
  main.setOrcaRunner(async (args) => {
    if (args[1] === 'list') {
      return {
        worktrees: [
          { path: '/api/develop', branch: 'refs/heads/develop', projectId: 'github:acme/api' },
          { path: '/api/main', branch: 'refs/heads/main', projectId: 'github:acme/api' },
          { path: '/api/feature', branch: 'refs/heads/feature/x', projectId: 'github:acme/api', baseRef: 'refs/remotes/origin/develop' }
        ]
      }
    }
    throw new Error(`unexpected ${args.join(' ')}`)
  })
  const { workspaces } = await worker.request('shortcut.storyWorkspaces', {
    storyId: 123,
    code: {
      pullRequests: [
        { url: 'https://github.com/acme/api/pull/50', number: 50, branch: 'develop', target: 'main' },
        { url: 'https://github.com/acme/api/pull/51', number: 51, branch: 'main', target: 'main' }
      ],
      branches: []
    }
  })
  assert.deepEqual(workspaces, [])
  await worker.deactivate()
})

test('a stacked pull request still finds the workspace it comes from', async () => {
  const { worker, host } = await setup()
  host.respond('workspace.list', {
    workspaces: [
      { id: 'a', kind: 'worktree', name: 'a', path: '/api/a', branch: 'feature/a', hostId: null },
      { id: 'b', kind: 'worktree', name: 'b', path: '/api/b', branch: 'feature/b', hostId: null },
      { id: 'r', kind: 'worktree', name: 'r', path: '/api/r', branch: 'release', hostId: null },
      { id: 'x', kind: 'worktree', name: 'x', path: '/api/x', branch: 'feature/x', hostId: null },
      { id: 'y', kind: 'worktree', name: 'y', path: '/api/y', branch: 'feature/y', hostId: null }
    ],
    truncated: false
  })
  const based = (path: string, branch: string, base: string) => ({ path, branch: `refs/heads/${branch}`, projectId: 'github:acme/api', baseRef: `refs/remotes/origin/${base}` })
  main.setOrcaRunner(async (args) => {
    if (args[1] === 'list') {
      return {
        worktrees: [
          based('/api/a', 'feature/a', 'main'),
          based('/api/b', 'feature/b', 'feature/a'),
          based('/api/r', 'release', 'main'),
          based('/api/x', 'feature/x', 'release'),
          based('/api/y', 'feature/y', 'release')
        ]
      }
    }
    throw new Error(`unexpected ${args.join(' ')}`)
  })
  const { workspaces } = await worker.request('shortcut.storyWorkspaces', {
    storyId: 123,
    code: {
      pullRequests: [
        { url: 'https://github.com/acme/api/pull/60', number: 60, branch: 'feature/a', target: 'main' },
        { url: 'https://github.com/acme/api/pull/61', number: 61, branch: 'release', target: 'main' }
      ],
      branches: []
    }
  })
  assert.deepEqual(workspaces.map((w) => [w.id, w.pullRequest]), [['a', 60]])
  await worker.deactivate()
})

test('an unlinked pull request match stays unlinked until the workspace is linked again', async () => {
  const { worker, host } = await setup()
  host.respond('workspace.list', {
    workspaces: [{ id: 'api-fix', kind: 'worktree', name: 'api fix', path: '/api/fix', branch: 'fix/login', hostId: null }],
    truncated: false
  })
  main.setOrcaRunner(async (args) => {
    if (args[1] === 'list') {
      return { worktrees: [{ path: '/api/fix', branch: 'refs/heads/fix/login', projectId: 'github:acme/api', linkedPR: 8, linkedItems: [{ provider: 'github', type: 'pr', number: 8, title: 'Fix login [sc-123]' }] }] }
    }
    throw new Error(`unexpected ${args.join(' ')}`)
  })
  const code = { pullRequests: [{ url: 'https://github.com/acme/api/pull/8', number: 8, branch: 'fix/login' }], branches: [] }
  const before = await worker.request('shortcut.storyWorkspaces', { storyId: 123, code })
  assert.deepEqual(before.workspaces.map((w) => w.id), ['api-fix'])
  assert.equal((await worker.request('shortcut.workspaceStory', { branch: 'fix/login' })).story?.storyId, 123)

  await worker.request('shortcut.ignoreMatch', { branch: 'fix/login', storyId: 123 })
  assert.deepEqual((await worker.request('shortcut.storyWorkspaces', { storyId: 123, code })).workspaces, [])
  assert.equal((await worker.request('shortcut.workspaceStory', { branch: 'fix/login' })).story, null)

  await worker.request('shortcut.link', { branch: 'fix/login', storyId: 123 })
  await worker.request('shortcut.unlink', { branch: 'fix/login' })
  assert.deepEqual((await worker.request('shortcut.storyWorkspaces', { storyId: 123, code })).workspaces.map((w) => w.id), ['api-fix'])
  await worker.deactivate()
})

test('an unlinked branch-name match no longer names the story', async () => {
  const { worker } = await setup()
  assert.equal((await worker.request('shortcut.workspaceStory', { branch: 'ada/sc-123-fix' })).story?.storyId, 123)
  await worker.request('shortcut.ignoreMatch', { branch: 'ada/sc-123-fix', storyId: 123 })
  assert.equal((await worker.request('shortcut.workspaceStory', { branch: 'ada/sc-123-fix' })).story, null)
  await worker.deactivate()
})

test('disconnecting hides the status bar and forgets cached stories', async () => {
  const { worker, host } = await setup()
  await worker.emit('workspace.changed', { context: { branch: 'ada/sc-123-fix', displayName: 'x', terminals: [] } })
  assert.equal((host.callsOf('statusBar.update').at(-1) as { visible: boolean }).visible, true)
  await worker.request('shortcut.disconnect')
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.deepEqual(host.callsOf('statusBar.update').at(-1), { id: 'story', visible: false })
  assert.equal(await worker.command('shortcut.currentStory'), 'Connect Shortcut in its sidebar panel first.')
  await worker.deactivate()
})

test('the agent hook finds the workspace by its path when Orca names it by its raw id', async () => {
  const { worker } = await setup({
    results: {
      'workspace.list': {
        workspaces: [{ id: 'identity:local:abc', kind: 'worktree', name: 'sc-123-fix', path: '/w/sc-123-fix', branch: 'refs/heads/ada/sc-123-fix', hostId: 'local' }],
        truncated: false
      }
    }
  })
  const decision = await worker.hooks.fire('agent.launch.before', { ...LAUNCH, workspaceId: 'repo-1::/w/sc-123-fix' })
  assert.deepEqual(decision.kind === 'continue' ? decision.event.env : null, {
    SHORTCUT_STORY_ID: '123',
    SHORTCUT_STORY_URL: 'https://app.shortcut.com/acme/story/123'
  })
  await worker.deactivate()
})

test('offers Git projects Orca shows, naming the host only when two hosts have the project', async () => {
  const { worker, host } = await setup({
    results: {
      'project.list': {
        projects: [...PROJECTS.projects, { id: 'github:acme/api', name: 'api', kind: 'git', hostId: 'ssh:box', path: '/srv/api' }],
        truncated: false
      }
    }
  })
  const answer = await worker.request('shortcut.orcaProjects', {})
  assert.deepEqual(answer.projects, [
    { id: 'github:acme/api@local', name: 'api (local)' },
    { id: 'github:acme/api@ssh:box', name: 'api (ssh:box)' },
    { id: 'github:acme/web', name: 'web' }
  ])
  await worker.request('shortcut.startWorkspace', { storyId: 123, orcaProjectId: 'github:acme/api@ssh:box', agent: null, activate: false })
  await waitFor(() => host.callsOf('workspace.create').length > 0)
  const params = host.callsOf('workspace.create')[0] as { projectId: string; hostId?: string }
  assert.deepEqual([params.projectId, params.hostId], ['github:acme/api', 'ssh:box'])
  await worker.deactivate()
})

test('the focused workspace id picks the project and pull request when two workspaces share a branch', async () => {
  const twins = [
    { id: 'api-fix', kind: 'worktree', name: 'fix', path: '/api/fix', branch: 'refs/heads/fix/login', projectId: 'github:acme/api', hostId: 'local' },
    { id: 'web-fix', kind: 'worktree', name: 'fix', path: '/web/fix', branch: 'refs/heads/fix/login', projectId: 'github:acme/web', hostId: 'local' }
  ]
  const { worker } = await setup({ results: { 'workspace.list': { workspaces: twins, truncated: false } } })
  main.setOrcaRunner(async () => ({
    worktrees: [
      { path: '/api/fix', branch: 'refs/heads/fix/login', projectId: 'github:acme/api', linkedPR: 8, linkedItems: [{ provider: 'github', type: 'pr', number: 8, title: 'Fix login [sc-123]' }] },
      { path: '/web/fix', branch: 'refs/heads/fix/login', projectId: 'github:acme/web', linkedPR: 9, linkedItems: [{ provider: 'github', type: 'pr', number: 9, title: 'Fix login' }] }
    ]
  }))
  await worker.emit('workspace.changed', { context: { workspaceId: 'web-fix', branch: 'refs/heads/fix/login', displayName: 'fix', terminals: [] } })
  assert.equal((await worker.request('shortcut.orcaProjects', { branch: 'fix/login', displayName: 'fix' })).currentProjectId, 'github:acme/web')
  assert.equal((await worker.request('shortcut.workspaceStory', { branch: 'fix/login', displayName: 'fix' })).story, null)
  await worker.emit('workspace.changed', { context: { workspaceId: 'api-fix', branch: 'refs/heads/fix/login', displayName: 'fix', terminals: [] } })
  assert.equal((await worker.request('shortcut.orcaProjects', { branch: 'fix/login', displayName: 'fix' })).currentProjectId, 'github:acme/api')
  assert.equal((await worker.request('shortcut.workspaceStory', { branch: 'fix/login', displayName: 'fix' })).story?.storyId, 123)
  await worker.deactivate()
})

test('agent status clears a workspace Orca no longer lists, and keeps one Orca did not report on', async () => {
  const row = (id: string, state?: string) => ({ ...MAIN_WORK, id, path: `/w/${id}`, ...(state ? { status: { state, unread: false, terminalCount: 1, lastActivityAt: null } } : {}) })
  let listing: Record<string, unknown> = { workspaces: [row('a', 'permission'), row('b')], truncated: false }
  const { worker, host } = await setup({ results: { 'workspace.list': () => listing } })
  assert.deepEqual(await worker.request('shortcut.agentStatus', { ids: ['a', 'b', 'gone'] }), { agents: { a: 'permission', b: null, gone: null } })
  listing = { workspaces: [row('a', 'permission'), row('b')], truncated: true, statusTruncated: true }
  assert.deepEqual(await worker.request('shortcut.agentStatus', { ids: ['a', 'b', 'gone'] }), { agents: { a: 'permission' } })
  await worker.request('shortcut.storyWorkspaces', { storyId: 123 })
  assert.deepEqual(host.callsOf('workspace.list').at(-1), {})
  await worker.deactivate()
})

test('a quick switch between workspaces on one branch never uses the previous workspace', async () => {
  const twins = [
    { id: 'api-fix', kind: 'worktree', name: 'api', path: '/api/fix', branch: 'refs/heads/fix/login', projectId: 'github:acme/api', hostId: 'local' },
    { id: 'web-fix', kind: 'worktree', name: 'web', path: '/web/fix', branch: 'refs/heads/fix/login', projectId: 'github:acme/web', hostId: 'local' }
  ]
  const { worker } = await setup({ results: { 'workspace.list': { workspaces: twins, truncated: false } } })
  main.setOrcaRunner(async () => ({
    worktrees: [
      { path: '/api/fix', branch: 'refs/heads/fix/login', projectId: 'github:acme/api', linkedPR: 8, linkedItems: [{ provider: 'github', type: 'pr', number: 8, title: 'Fix login [sc-123]' }] },
      { path: '/web/fix', branch: 'refs/heads/fix/login', projectId: 'github:acme/web', linkedPR: 9, linkedItems: [{ provider: 'github', type: 'pr', number: 9, title: 'Fix login' }] }
    ]
  }))
  await worker.emit('workspace.changed', { context: { workspaceId: 'api-fix', branch: 'refs/heads/fix/login', displayName: 'api', terminals: [] } })
  assert.equal((await worker.request('shortcut.workspaceStory', { branch: 'fix/login', displayName: 'web' })).story, null)
  assert.equal((await worker.request('shortcut.orcaProjects', { branch: 'fix/login', displayName: 'web' })).currentProjectId, null)
  await worker.deactivate()
})

test("a failed agent status lookup still lists the story's workspaces", async () => {
  const { worker } = await setup({
    results: {
      'workspace.list': (params: { includeStatus?: boolean } | undefined) => {
        if (params?.includeStatus) throw hostError('unavailable', 'ssh host unreachable')
        return { workspaces: [{ ...MAIN_WORK, id: 'w-a', branch: 'refs/heads/ada/sc-123-a' }], truncated: false }
      }
    }
  })
  const answer = await worker.request('shortcut.storyWorkspaces', { storyId: 123 })
  assert.deepEqual(answer.workspaces.map((w) => w.id), ['w-a'])
  assert.equal(answer.errorCode, undefined)
  await worker.deactivate()
})

test('a failure reading the move setting after the workspace exists is a warning, not a failed start', async () => {
  const { worker } = await setup({ results: { 'settings.get': () => { throw hostError('unavailable', 'settings store busy') } } })
  await worker.request('shortcut.startWorkspace', { storyId: 123, orcaProjectId: 'github:acme/api', agent: null, activate: false })
  await waitFor(() => worker.posts.some((p) => p.event.startsWith('shortcut.workspace')))
  const started = worker.posts.find((p) => p.event === 'shortcut.workspaceStarted')?.payload as { warning: string | null } | undefined
  assert.ok(started?.warning?.includes('moving sc-123 failed'))
  await worker.deactivate()
})

test('agent status answers for the asked workspaces only, without the full matching', async () => {
  const row = (id: string, state: string) => ({ ...MAIN_WORK, id, path: `/w/${id}`, status: { state, unread: false, terminalCount: 1, lastActivityAt: null } })
  const { worker, orcaCalls, host } = await setup({
    results: { 'workspace.list': { workspaces: [row('a', 'working'), row('b', 'inactive'), row('c', 'done')], truncated: false } }
  })
  assert.deepEqual(await worker.request('shortcut.agentStatus', { ids: ['a', 'b'] }), { agents: { a: 'working', b: null } })
  assert.deepEqual(host.callsOf('workspace.list').at(-1), { includeStatus: true })
  assert.equal(orcaCalls.length, 0)
  await worker.deactivate()
})

test('a focus change lists workspaces once for the status bar, the story and the project', async () => {
  const { worker, host } = await setup()
  await worker.emit('workspace.changed', { context: { workspaceId: 'w-main', branch: 'refs/heads/ada/main-work', displayName: 'main-work', terminals: [] } })
  await worker.request('shortcut.workspaceStory', { branch: 'ada/main-work', displayName: 'main-work' })
  const answer = await worker.request('shortcut.orcaProjects', { branch: 'ada/main-work' })
  assert.equal(answer.currentProjectId, 'github:acme/api')
  assert.equal(host.callsOf('workspace.list').length, 1)
  await worker.deactivate()
})

test('a start reports the link with its started event and hands the moved story over without a refetch', async () => {
  const { worker, shortcut } = await setup({
    results: { 'workspace.list': { workspaces: [{ ...MAIN_WORK, id: 'w-new', branch: 'refs/heads/ada/brave-otter' }], truncated: false } }
  })
  await worker.request('shortcut.startWorkspace', { storyId: 123, orcaProjectId: 'github:acme/api', agent: null, activate: false })
  await waitFor(() => worker.posts.some((p) => p.event === 'shortcut.workspaceStarted'))
  assert.equal(worker.posts.filter((p) => p.event === 'shortcut.linksChanged').length, 0)
  assert.deepEqual(worker.posts.find((p) => p.event === 'shortcut.storyChanged')?.payload, { id: 123, cached: true })
  const gets = shortcut.calls.filter((c) => c.method === 'GET' && c.path === '/stories/123').length
  await worker.request('shortcut.story', { id: 123, fresh: false })
  assert.equal(shortcut.calls.filter((c) => c.method === 'GET' && c.path === '/stories/123').length, gets)
  await worker.deactivate()
})

test('the agent hook looks again when a just-created workspace is missing from the last listing', async () => {
  let rows = [MAIN_WORK]
  const { worker } = await setup({ results: { 'workspace.list': () => ({ workspaces: rows, truncated: false }) } })
  await worker.request('shortcut.orcaProjects', { branch: 'ada/main-work' })
  rows = [MAIN_WORK, { ...CREATED, id: 'w-1', branch: 'refs/heads/ada/sc-123-fix' }]
  const decision = await worker.hooks.fire('agent.launch.before', LAUNCH)
  assert.equal(decision.kind === 'continue' ? decision.event.env.SHORTCUT_STORY_ID : null, '123')
  await worker.deactivate()
})
