import { storage } from 'orca'
import { assert, hostError, mockHost, mount, test } from 'orca/testing'
import { STORY } from './fixtures'
import { tagErrorCode } from './protocol'
import * as panel from './panel'

const CAPABILITIES = ['secrets:own', 'settings:own', 'storage:own', 'workspace:read', 'workspace:write', 'workspace:create', 'agent:launch', 'agent:read']
const SUMMARY = { ...STORY }

const DEFAULT_REQUESTS = {
  'shortcut.status': () => ({ configured: true, user: { id: 'u-me', mentionName: 'ada', name: 'Ada' } }),
  'shortcut.orcaProjects': () => ({ projects: [], currentProjectId: null })
}

function testHost(options: Omit<NonNullable<Parameters<typeof mockHost>[0]>, 'capabilities'>) {
  return mockHost({ capabilities: CAPABILITIES, ...options, requests: { ...DEFAULT_REQUESTS, ...options.requests } })
}

function connectedHost(
  asked: { name: string; input: unknown }[] = [],
  options: {
    story?: typeof STORY
    workspaces?: { id: string; displayName: string; branch: string; source: 'link' | 'branch'; agent?: 'working' | 'permission' | 'done' }[]
    storage?: NonNullable<Parameters<typeof mockHost>[0]>['storage']
    writesWithoutStory?: boolean
    failEdit?: string
    starting?: number[]
    failWorkspaces?: boolean
  } = {}
) {
  let story = { ...(options.story ?? STORY) }
  let link: { storyId: number; source: 'link' | 'branch' } | null = null
  const log = (name: string) => (input: unknown) => {
    asked.push({ name, input })
  }
  return mockHost({
    capabilities: CAPABILITIES,
    storage: options.storage ?? {},
    requests: {
      'shortcut.status': () => ({ configured: true, user: { id: 'u-me', mentionName: 'ada', name: 'Ada Lovelace' } }),
      'shortcut.stories': (input) => {
        log('stories')(input)
        return { stories: [SUMMARY], total: 1 }
      },
      'shortcut.story': (input) => {
        log('story')(input)
        return story
      },
      'shortcut.setState': (input) => {
        log('setState')(input)
        const state = story.workflowStates.find((s) => s.id === input.stateId)!
        story = { ...story, stateId: state.id, stateName: state.name, stateType: state.type }
        return { story }
      },
      'shortcut.workspaceStory': (input) => (log('workspaceStory')(input), { story: link }),
      'shortcut.startsInProgress': () => ({ storyIds: options.starting ?? [] }),
      'shortcut.storyWorkspaces': ({ storyId }) => {
        log('storyWorkspaces')({ storyId })
        if (options.failWorkspaces) throw Object.assign(new Error('ssh host unreachable'), { code: 'unavailable' })
        return {
        workspaces: [
          ...(options.workspaces ?? []).map(({ agent: _agent, ...w }) => w),
          ...(link && link.storyId === storyId
            ? [{ id: 'w-main', displayName: 'main work', branch: 'ada/main-work', source: 'link' as const }]
            : [])
          ]
        }
      },
      'shortcut.agentStatus': ({ ids }) => {
        log('agentStatus')({ ids })
        if (options.failWorkspaces) throw Object.assign(new Error('ssh host unreachable'), { code: 'unavailable' })
        return { agents: Object.fromEntries((options.workspaces ?? []).filter((w) => ids.includes(w.id)).map((w) => [w.id, w.agent ?? null])) }
      },
      'shortcut.openWorkspace': (input) => {
        log('open')(input)
        return { opened: true }
      },
      'shortcut.unlink': (input) => {
        log('unlink')(input)
        link = null
        return { story: link }
      },
      'shortcut.link': (input) => {
        log('link')(input)
        link = { storyId: input.storyId, source: 'link' }
        return { story: link }
      },
      'shortcut.orcaProjects': () => ({ projects: [{ id: 'github:acme/api', name: 'api' }], currentProjectId: 'github:acme/api' }),
      'shortcut.startWorkspace': (input) => {
        log('start')(input)
        return { accepted: true, name: 'sc-123-fix-token-refresh' }
      },
      'shortcut.comment': (input) => {
        log('comment')(input)
        return { story: options.writesWithoutStory ? null : story }
      },
      'shortcut.copy': (input) => {
        log('copy')(input)
        return { copied: true }
      },
      'shortcut.ignoreMatch': (input) => {
        log('ignore')(input)
        return { story: null }
      },
      'shortcut.members': () => ({
        members: [
          { id: 'u-me', name: 'Ada Lovelace', mentionName: 'ada' },
          { id: 'u-2', name: 'Grace Hopper', mentionName: 'grace' }
        ]
      }),
      'shortcut.epics': () => ({
        epics: [
          { id: 77, name: 'Auth hardening', url: 'https://app.shortcut.com/acme/epic/77' },
          { id: 78, name: 'Billing', url: 'https://app.shortcut.com/acme/epic/78' }
        ]
      }),
      'shortcut.editStory': (input) => {
        log('edit')(input)
        if (options.failEdit) throw hostError('action_failed', tagErrorCode(options.failEdit, 'HTTP 403'))
        if (input.epicId !== undefined) {
          story = { ...story, epic: input.epicId === 78 ? { id: 78, name: 'Billing', url: 'https://app.shortcut.com/acme/epic/78' } : null }
        }
        if (input.description) story = { ...story, description: input.description.to }
        if (input.addOwner) story = { ...story, ownerIds: [...story.ownerIds, input.addOwner], owners: [...story.owners, 'Ada Lovelace'] }
        if (input.removeOwner) {
          const keep = story.ownerIds.map((id, i) => [id, story.owners[i]]).filter(([id]) => id !== input.removeOwner)
          story = { ...story, ownerIds: keep.map(([id]) => id), owners: keep.map(([, name]) => name) }
        }
        if (input.requesterId) story = { ...story, requesterId: input.requesterId, requester: 'Ada Lovelace' }
        return { story }
      }
    }
  })
}

test('asks for a token when not connected and connects', async () => {
  let connected = false
  const host = mockHost({
    capabilities: CAPABILITIES,
    requests: {
      'shortcut.status': () => ({ configured: connected, user: null }),
      'shortcut.connect': ({ token }) => {
        if (token !== 'good') throw hostError('unauthorized', 'nope')
        connected = true
        return { configured: true, user: { id: 'u-me', mentionName: 'ada', name: 'Ada' } }
      },
      'shortcut.stories': () => ({ stories: [], total: 0 }),
      'shortcut.orcaProjects': () => ({ projects: [], currentProjectId: null })
    }
  })
  const view = await mount(panel, { host })
  assert.ok(view.find({ text: 'Connect Shortcut' }))
  await view.type({ label: 'API token' }, 'bad')
  await view.press({ text: 'Connect' })
  assert.ok(view.find({ text: /rejected the API token/ }))
  await view.type({ label: 'API token' }, 'good', { replace: true })
  await view.press({ text: 'Connect' })
  assert.ok(view.summary().some((line) => line.includes('No stories')), view.summary().join('; '))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('lists my stories, opens one, changes state and links the workspace', async () => {
  const asked: { name: string; input: unknown }[] = []
  const view = await mount(panel, { host: connectedHost(asked) })
  await view.emit('workspace.changed', { context: { branch: 'ada/main-work', displayName: 'main work', terminals: [] } })
  assert.ok(view.find({ text: 'No Shortcut story linked' }))
  assert.deepEqual(asked[0], { name: 'stories', input: { query: 'owner:ada !is:done !is:archived' } })

  await view.press({ type: 'ListItem', text: /^Fix token refresh/ })
  assert.ok(view.summary().some((line) => line === 'Heading "Fix token refresh"'), view.summary().join('; '))
  assert.ok(JSON.stringify(view.tree()).includes('Tokens expire **early**.'))

  assert.equal(view.find({ type: 'Select', label: 'State' }), null)
  await view.press({ type: 'Button', text: 'Ready' })
  assert.ok(view.find({ type: 'ListItem', text: 'In Progress' }))
  await view.press({ type: 'ListItem', text: 'In Progress' })
  assert.deepEqual(asked.find((a) => a.name === 'setState')?.input, { id: 123, stateId: 502 })
  assert.ok(view.find({ text: 'State updated.' }))
  assert.equal(view.find({ type: 'ListItem', text: 'Done' }), null)
  assert.ok(view.find({ type: 'Button', text: 'In Progress' }))

  await view.press({ text: 'Link this workspace' })
  assert.deepEqual(asked.find((a) => a.name === 'link')?.input, { branch: 'ada/main-work', displayName: 'main work', storyId: 123 })
  assert.equal(view.find({ text: 'Link this workspace' }), null)
  assert.ok(view.find({ text: 'Current' }))
  assert.ok(view.find({ label: 'Unlink main work' }))
  assert.equal(view.find({ text: 'Start workspace' }), null)
  assert.ok(view.find({ text: 'Start another' }))
  await view.press({ label: 'Unlink main work' })
  assert.ok(view.find({ text: 'Link this workspace' }))

  await view.press({ text: 'Start workspace' })
  assert.deepEqual(asked.find((a) => a.name === 'start')?.input, {
    storyId: 123,
    orcaProjectId: 'github:acme/api',
    agent: 'claude',
    activate: true
  })
  assert.ok(view.summary().some((line) => line.includes('Creating sc-123-fix-token-refresh')) || JSON.stringify(view.tree()).includes('Creating sc-123-fix-token-refresh'))
  assert.equal(view.find({ text: 'Start workspace' }), null)
  await view.post('shortcut.workspaceStarted', {
    storyId: 123,
    name: 'sc-123-fix-token-refresh',
    displayName: 'sc-123-fix-token-refresh',
    branch: 'ada/sc-123-fix-token-refresh',
    warning: null
  })
  assert.ok(view.find({ text: /Created workspace sc-123-fix-token-refresh on ada\/sc-123-fix-token-refresh/ }))
  assert.ok(view.find({ text: 'Start workspace' }))

  await view.select({ label: 'Story content' }, 'comments')
  await view.type({ label: 'Add a comment' }, 'PR: https://github.com/acme/api/pull/1')
  await view.press({ text: 'Post comment' })
  assert.deepEqual(asked.find((a) => a.name === 'comment')?.input, { id: 123, text: 'PR: https://github.com/acme/api/pull/1' })

  await view.press({ text: '‹ Back' })
  assert.ok(view.find({ type: 'ListItem', text: /^Fix token refresh/ }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('a comment saved without a fresh story clears the draft and reloads it', async () => {
  const asked: { name: string; input: unknown }[] = []
  const view = await mount(panel, { host: connectedHost(asked, { writesWithoutStory: true }) })
  await view.press({ type: 'ListItem', text: /^Fix token refresh/ })
  await view.select({ label: 'Story content' }, 'comments')
  await view.type({ label: 'Add a comment' }, 'Once')
  await view.press({ text: 'Post comment' })
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(asked.filter((a) => a.name === 'comment').length, 1)
  assert.equal(view.valueOf({ label: 'Add a comment' }), '')
  assert.ok(view.find({ text: 'Comment posted.' }), view.summary().join('; '))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('edits the description, owners and requester in place', async () => {
  const asked: { name: string; input: unknown }[] = []
  const view = await mount(panel, { host: connectedHost(asked) })
  await view.press({ type: 'ListItem', text: /^Fix token refresh/ })

  await view.press({ label: 'Edit description' })
  await view.type({ type: 'Textarea', label: 'Description' }, ' Seen after 5 minutes.')
  await view.press({ text: 'Save' })
  assert.deepEqual(asked.find((a) => a.name === 'edit')?.input, {
    id: 123,
    description: { from: 'Tokens expire **early**.', to: 'Tokens expire **early**. Seen after 5 minutes.' }
  })
  assert.equal(view.find({ type: 'Textarea', label: 'Description' }), null)
  assert.ok(view.find({ text: 'Description saved.' }))

  assert.equal(view.find({ type: 'Badge', text: 'auth' }), null)
  await view.toggle({ type: 'Collapsible', label: 'Details' })
  assert.ok(view.find({ type: 'Badge', text: 'auth' }))
  await view.select({ label: 'Owners' }, 'u-me')
  assert.deepEqual(asked.filter((a) => a.name === 'edit').at(-1)?.input, { id: 123, addOwner: 'u-me' })
  await view.select({ label: 'Owners' }, 'u-2')
  assert.deepEqual(asked.filter((a) => a.name === 'edit').at(-1)?.input, { id: 123, removeOwner: 'u-2' })

  assert.equal(view.valueOf({ label: 'Epic' }), '77')
  assert.ok(view.find({ label: 'Open epic in Shortcut' }))
  await view.select({ label: 'Epic' }, '78')
  assert.deepEqual(asked.filter((a) => a.name === 'edit').at(-1)?.input, { id: 123, epicId: 78 })
  await view.select({ label: 'Epic' }, 'none')
  assert.deepEqual(asked.filter((a) => a.name === 'edit').at(-1)?.input, { id: 123, epicId: null })
  assert.equal(view.find({ label: 'Open epic in Shortcut' }), null)

  await view.select({ label: 'Requester' }, 'u-me')
  assert.deepEqual(asked.filter((a) => a.name === 'edit').at(-1)?.input, { id: 123, requesterId: 'u-me' })
  assert.equal(view.valueOf({ label: 'Requester' }), 'u-me')
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('a message appears next to the section whose action caused it, then fades', async () => {
  const asked: { name: string; input: unknown }[] = []
  const view = await mount(panel, { host: connectedHost(asked) })
  await view.press({ type: 'ListItem', text: /^Fix token refresh/ })
  await view.select({ label: 'Story content' }, 'comments')
  await view.type({ label: 'Add a comment' }, 'Hi')
  await view.press({ text: 'Post comment' })
  const tree = JSON.stringify(view.tree())
  const posted = tree.indexOf('Comment posted.')
  assert.ok(posted > tree.indexOf('"Story content"') && posted > tree.indexOf('Add a comment'), tree)
  await new Promise((resolve) => setTimeout(resolve, 4_200))
  await view.rerender()
  assert.equal(view.find({ text: 'Comment posted.' }), null)
  await view.unmount()
})

test('a state change and a comment show at once, and roll back when they fail', async () => {
  let release!: () => void
  let gate = new Promise<void>((resolve) => (release = resolve))
  const host = testHost({
    requests: {
      'shortcut.stories': () => ({ stories: [SUMMARY], total: 1 }),
      'shortcut.story': () => STORY,
      'shortcut.storyWorkspaces': () => ({ workspaces: [] }),
      'shortcut.members': () => ({ members: [] }),
      'shortcut.epics': () => ({ epics: [] }),
      'shortcut.setState': async () => {
        await gate
        throw hostError('forbidden', 'HTTP 403')
      },
      'shortcut.comment': async () => {
        await gate
        throw hostError('forbidden', 'HTTP 403')
      }
    }
  })
  const view = await mount(panel, { host })
  await view.press({ type: 'ListItem', text: /^Fix token refresh/ })
  await view.press({ type: 'Button', text: 'Ready' })
  let during = false
  setTimeout(() => {
    during = Boolean(view.find({ type: 'Button', text: 'In Progress' })) && Boolean(view.find({ type: 'Spinner', label: 'Loading' }))
    release()
  }, 30)
  await view.press({ type: 'ListItem', text: 'In Progress' })
  assert.ok(during, 'the new state and a spinner show while the write runs')
  assert.equal(view.find({ type: 'Spinner', label: 'Loading' }), null)
  assert.ok(view.find({ type: 'Button', text: 'Ready' }), view.summary().join('; '))

  gate = new Promise<void>((resolve) => (release = resolve))
  await view.select({ label: 'Story content' }, 'comments')
  await view.type({ label: 'Add a comment' }, 'Shipped')
  let pending = false
  setTimeout(() => {
    pending = JSON.stringify(view.tree()).includes('Shipped') && view.valueOf({ label: 'Add a comment' }) === ''
    release()
  }, 30)
  await view.press({ text: 'Post comment' })
  assert.ok(pending, 'the comment shows while it posts')
  assert.equal(view.valueOf({ label: 'Add a comment' }), 'Shipped')
  assert.equal(view.findAll({ label: 'Delete comment' }).length, 0)
  await view.unmount()
})

test('a search in progress shows a spinner over the old list', async () => {
  let release: () => void = () => undefined
  let gate: Promise<void> = Promise.resolve()
  const host = testHost({
    requests: {
      'shortcut.stories': async () => {
        await gate
        return { stories: [SUMMARY], total: 1 }
      }
    }
  })
  const view = await mount(panel, { host })
  assert.equal(view.find({ type: 'Spinner', label: 'Loading' }), null)
  gate = new Promise<void>((resolve) => (release = resolve))
  let spinning = false
  setTimeout(() => {
    spinning = Boolean(view.find({ type: 'Spinner', label: 'Loading' })) && Boolean(view.find({ type: 'ListItem', text: /^Fix token refresh/ }))
    release()
  }, 30)
  await view.type({ label: 'Search stories' }, 'is:started', { submit: true })
  assert.ok(spinning, 'the spinner shows while the old list stays')
  assert.equal(view.find({ type: 'Spinner', label: 'Loading' }), null)
  await view.unmount()
})

test('a status-bar request that lands before the connection check still opens its story', async () => {
  let release!: () => void
  const gate = new Promise<void>((resolve) => (release = resolve))
  const other = { ...STORY, id: 999, name: 'Other story', url: 'https://app.shortcut.com/acme/story/999' }
  const host = testHost({
    storage: { 'shortcut.openStoryId': 123 },
    requests: {
      'shortcut.status': async () => {
        await gate
        return { configured: true, user: { id: 'u-me', mentionName: 'ada', name: 'Ada' } }
      },
      'shortcut.stories': () => ({ stories: [SUMMARY], total: 1 }),
      'shortcut.story': ({ id }) => (id === 999 ? other : STORY),
      'shortcut.storyWorkspaces': () => ({ workspaces: [] })
    }
  })
  setTimeout(() => {
    void storage.set('shortcut.openRequest', 999).then(() => setTimeout(release, 50))
  }, 20)
  const view = await mount(panel, { host })
  await view.settled()
  assert.ok(view.summary().includes('Heading "Other story"'), view.summary().join('; '))
  await view.unmount()
})

test('a placeholder whose open is overtaken by a failing request goes back to the list', async () => {
  let release!: () => void
  const gate = new Promise<void>((resolve) => (release = resolve))
  const host = testHost({
    requests: {
      'shortcut.stories': () => ({ stories: [SUMMARY], total: 1 }),
      'shortcut.story': async ({ id }) => {
        if (id === 999) throw hostError('http_error', 'HTTP 500')
        await gate
        return STORY
      },
      'shortcut.storyWorkspaces': () => ({ workspaces: [] })
    }
  })
  const view = await mount(panel, { host })
  setTimeout(() => {
    void storage.set('shortcut.openRequest', 999).then(() => setTimeout(release, 50))
  }, 20)
  await view.press({ type: 'ListItem', text: /^Fix token refresh/ })
  await view.settled()
  assert.equal(view.find({ type: 'Skeleton' }), null, view.summary().join('; '))
  assert.ok(view.find({ type: 'ListItem', text: /^Fix token refresh/ }), view.summary().join('; '))
  await view.unmount()
})

test('a workspace event during the placeholder does not match workspaces without the story code', async () => {
  let release!: () => void
  const gate = new Promise<void>((resolve) => (release = resolve))
  const codes: { branches: unknown[] }[] = []
  const full = { ...STORY, branches: [{ name: 'ada/sc-123-x', url: 'https://github.com/a/b/tree/ada/sc-123-x' }] }
  const host = testHost({
    requests: {
      'shortcut.stories': () => ({ stories: [SUMMARY], total: 1 }),
      'shortcut.story': async () => {
        await gate
        return full
      },
      'shortcut.storyWorkspaces': async ({ code }) => {
        codes.push(code as { branches: unknown[] })
        await new Promise((resolve) => setTimeout(resolve, 100))
        return { workspaces: [] }
      }
    }
  })
  const view = await mount(panel, { host })
  setTimeout(() => {
    void view.post('shortcut.workspaceStarted', { storyId: 123, name: 'sc-123-x', displayName: 'x', branch: 'ada/sc-123-x', warning: null })
    setTimeout(release, 30)
  }, 20)
  await view.press({ type: 'ListItem', text: /^Fix token refresh/ })
  await view.settled()
  assert.ok(codes.length > 0 && codes.every((code) => code.branches.length === 1), JSON.stringify(codes))
  await view.unmount()
})

test('a failed member or epic list can be retried', async () => {
  let fail = true
  const host = testHost({
    requests: {
      'shortcut.stories': () => ({ stories: [SUMMARY], total: 1 }),
      'shortcut.story': () => STORY,
      'shortcut.storyWorkspaces': () => ({ workspaces: [] }),
      'shortcut.members': () => ({ members: [{ id: 'u-me', name: 'Ada', mentionName: 'ada' }] }),
      'shortcut.epics': () => {
        if (fail) throw hostError('http_error', 'HTTP 500')
        return { epics: [] }
      }
    }
  })
  const view = await mount(panel, { host })
  await view.press({ type: 'ListItem', text: /^Fix token refresh/ })
  await new Promise((resolve) => setTimeout(resolve, 10))
  await view.toggle({ type: 'Collapsible', label: 'Details' })
  assert.ok(view.find({ text: "Couldn't load epics." }), view.summary().join('; '))
  fail = false
  await view.press({ text: 'Retry' })
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(view.find({ text: "Couldn't load epics." }), null)
  assert.equal(view.find({ text: 'Loading epics…' }), null)
  await view.unmount()
})

function followHost(settingsValues: Record<string, unknown> = {}, storyGate?: Promise<void>, lookupGate?: Promise<void>) {
  const byBranch: Record<string, number> = { 'ws-a': 200, 'ws-b': 123 }
  return testHost({
    settings: settingsValues,
    requests: {
      'shortcut.stories': () => ({ stories: [SUMMARY, { ...SUMMARY, id: 300, name: 'Something else' }], total: 2 }),
      'shortcut.story': async ({ id }) => {
        if (id === 200) await storyGate
        return { ...STORY, id, name: `Story ${id}` }
      },
      'shortcut.workspaceStory': async ({ branch }) => {
        if (branch === 'ws-a') await lookupGate
        if (branch === 'ws-broken') throw hostError('rate_limited', 'HTTP 429')
        return { story: byBranch[branch] ? { storyId: byBranch[branch], source: 'branch' } : null }
      },
      'shortcut.storyWorkspaces': () => ({ workspaces: [] }),
      'shortcut.setState': () => {
        throw hostError('forbidden', 'HTTP 403')
      },
      'shortcut.members': () => ({ members: [] }),
      'shortcut.epics': () => ({ epics: [] })
    }
  })
}

const switchTo = (view: { emit: (event: 'workspace.changed', payload: unknown) => Promise<void> }, branch: string | null) =>
  view.emit('workspace.changed', { context: branch ? { branch, displayName: branch, terminals: [] } : null })

const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

test('switching workspaces opens the new workspace story from the list or the previous one', async () => {
  const view = await mount(panel, { host: followHost() })
  await switchTo(view, 'ws-c')
  await switchTo(view, 'ws-b')
  await settle()
  assert.ok(view.find({ text: 'Story 123' }), view.summary().join('; '))
  await switchTo(view, 'ws-a')
  await settle()
  assert.ok(view.find({ text: 'Story 200' }), view.summary().join('; '))
  await switchTo(view, 'ws-c')
  await settle()
  assert.ok(view.find({ label: 'View' }), view.summary().join('; '))
  await view.unmount()
})

test('switching to a workspace with a story replaces a story you opened yourself', async () => {
  const view = await mount(panel, { host: followHost() })
  await switchTo(view, 'ws-c')
  await view.press({ type: 'ListItem', text: /^Something else/ })
  await switchTo(view, 'ws-b')
  await settle()
  assert.ok(view.find({ text: 'Story 123' }), view.summary().join('; '))
  await view.unmount()
})

test('following workspaces can be turned off', async () => {
  const view = await mount(panel, { host: followHost({ followWorkspace: false }) })
  await switchTo(view, 'ws-c')
  await switchTo(view, 'ws-b')
  await settle()
  assert.ok(view.find({ label: 'View' }), view.summary().join('; '))
  await view.unmount()
})

test('the story header opens and copies the story link', async () => {
  const asked: { name: string; input: unknown }[] = []
  const view = await mount(panel, { host: connectedHost(asked) })
  await view.press({ type: 'ListItem', text: /^Fix token refresh/ })
  assert.equal(view.find({ type: 'IconButton', label: 'Open story in Shortcut' }), null)
  await view.press({ label: 'Copy story link' })
  assert.deepEqual(asked.find((a) => a.name === 'copy')?.input, { text: 'https://app.shortcut.com/acme/story/123' })
  assert.ok(view.find({ text: 'Story link copied.' }))
  await view.unmount()
})

test('switching workspaces keeps an unsaved edit', async () => {
  const view = await mount(panel, { host: followHost() })
  await switchTo(view, 'ws-c')
  await switchTo(view, 'ws-b')
  await settle()
  await view.press({ label: 'Edit description' })
  await view.type({ type: 'Textarea', label: 'Description' }, ' draft')
  await switchTo(view, 'ws-a')
  await settle()
  assert.ok(view.find({ text: 'Story 123' }), view.summary().join('; '))
  assert.ok(String(view.valueOf({ type: 'Textarea', label: 'Description' })).endsWith(' draft'))
  await view.unmount()
})

test('a switch does not replace a story you start editing while the next one loads', async () => {
  let release!: () => void
  const view = await mount(panel, { host: followHost({}, new Promise<void>((resolve) => (release = resolve))) })
  await switchTo(view, 'ws-c')
  await switchTo(view, 'ws-b')
  await settle()
  const switching = switchTo(view, 'ws-a')
  setTimeout(release, 30)
  await view.press({ label: 'Edit description' })
  await switching
  await settle()
  assert.ok(view.find({ text: 'Story 123' }), view.summary().join('; '))
  assert.ok(view.find({ type: 'Textarea', label: 'Description' }))
  await view.unmount()
})

test('a reopened panel still shows a start the worker is running', async () => {
  const view = await mount(panel, { host: connectedHost([], { starting: [123] }) })
  await view.press({ type: 'ListItem', text: /^Fix token refresh/ })
  assert.ok(JSON.stringify(view.tree()).includes('Creating sc-123-fix-token-refresh'), view.summary().join('; '))
  await view.unmount()
})

test('a failed epic change stays on screen after the list reloads', async () => {
  const view = await mount(panel, { host: connectedHost([], { failEdit: 'forbidden' }) })
  await view.press({ type: 'ListItem', text: /^Fix token refresh/ })
  await view.toggle({ type: 'Collapsible', label: 'Details' })
  await view.select({ label: 'Epic' }, '78')
  await settle()
  assert.ok(view.find({ text: /role doesn't allow this action/ }), view.summary().join('; '))
  await view.unmount()
})

test('a story you open while a switch is still looking up its story stays open', async () => {
  let release!: () => void
  const view = await mount(panel, { host: followHost({}, undefined, new Promise<void>((resolve) => (release = resolve))) })
  await switchTo(view, 'ws-c')
  const switching = switchTo(view, 'ws-a')
  setTimeout(release, 30)
  await view.press({ type: 'ListItem', text: /^Something else/ })
  await switching
  await settle()
  assert.ok(view.find({ text: 'Story 300' }), view.summary().join('; '))
  await view.unmount()
})

test("a switch leaves the previous story's error behind", async () => {
  const view = await mount(panel, { host: followHost() })
  await switchTo(view, 'ws-c')
  await view.press({ type: 'ListItem', text: /^Something else/ })
  await view.press({ type: 'Button', text: 'Ready' })
  await view.press({ type: 'ListItem', text: 'In Progress' })
  assert.ok(view.find({ text: /role doesn't allow this action/ }), view.summary().join('; '))
  await switchTo(view, 'ws-b')
  await settle()
  assert.ok(view.find({ text: 'Story 123' }), view.summary().join('; '))
  assert.equal(view.find({ text: /role doesn't allow this action/ }), null)
  await view.unmount()
})

test('a failed workspace lookup during a switch keeps the story open', async () => {
  const view = await mount(panel, { host: followHost() })
  await switchTo(view, 'ws-c')
  await switchTo(view, 'ws-b')
  await settle()
  assert.ok(view.find({ text: 'Story 123' }))
  await switchTo(view, 'ws-broken')
  await settle()
  assert.ok(view.find({ text: 'Story 123' }), view.summary().join('; '))
  await view.unmount()
})

test('switching to a workspace without a story keeps a story you opened yourself', async () => {
  const view = await mount(panel, { host: followHost() })
  await switchTo(view, 'ws-b')
  await view.press({ type: 'ListItem', text: /^Something else/ })
  await switchTo(view, 'ws-c')
  await settle()
  assert.ok(view.find({ text: 'Story 300' }), view.summary().join('; '))
  await view.unmount()
})

test('reconnecting reloads the member list for the new workspace', async () => {
  let org = 1
  const host = testHost({
    requests: {
      'shortcut.connect': () => ({ configured: true, user: { id: 'u-me', mentionName: 'ada', name: 'Ada' } }),
      'shortcut.disconnect': () => ({ configured: false, user: null }),
      'shortcut.stories': () => ({ stories: [SUMMARY], total: 1 }),
      'shortcut.story': () => STORY,
      'shortcut.storyWorkspaces': () => ({ workspaces: [] }),
      'shortcut.members': () => ({ members: [{ id: `org-${org}`, name: `Member of org ${org}`, mentionName: 'm' }] }),
      'shortcut.epics': () => ({ epics: [] })
    }
  })
  const view = await mount(panel, { host })
  await view.press({ type: 'ListItem', text: /^Fix token refresh/ })
  await view.toggle({ type: 'Collapsible', label: 'Details' })
  await settle()
  const labels = () => JSON.stringify((view.find({ type: 'Select', label: 'Requester' }) as { props: unknown }).props)
  assert.ok(labels().includes('Member of org 1'), labels())
  await view.press({ text: '‹ Back' })
  await view.press({ text: 'Disconnect' })
  org = 2
  await view.type({ label: 'API token' }, 'other-token')
  await view.press({ text: 'Connect' })
  await view.press({ type: 'ListItem', text: /^Fix token refresh/ })
  await settle()
  assert.ok(labels().includes('Member of org 2'), labels())
  await view.unmount()
})

test('your own comments can be edited and deleted; others cannot', async () => {
  const asked: { name: string; input: unknown }[] = []
  const comments = [
    { id: 1, author: 'Grace Hopper', authorId: 'u-2', createdAt: '2026-11-01T11:00:00Z', text: 'Seen in prod.' },
    { id: 2, author: 'Ada Lovelace', authorId: 'u-me', createdAt: '2026-11-01T12:00:00Z', text: 'Looking.' }
  ]
  const host = testHost({
    requests: {
      'shortcut.stories': () => ({ stories: [SUMMARY], total: 1 }),
      'shortcut.story': () => ({ ...STORY, comments }),
      'shortcut.storyWorkspaces': () => ({ workspaces: [] }),
      'shortcut.members': () => ({ members: [] }),
      'shortcut.epics': () => ({ epics: [] }),
      'shortcut.editComment': (input) => {
        asked.push({ name: 'edit', input })
        return { story: { ...STORY, comments: [comments[0], { ...comments[1], text: input.to }] } }
      },
      'shortcut.deleteComment': (input) => {
        asked.push({ name: 'delete', input })
        return { story: { ...STORY, comments: [comments[0]] } }
      }
    }
  })
  const view = await mount(panel, { host })
  await view.press({ type: 'ListItem', text: /^Fix token refresh/ })
  await view.select({ label: 'Story content' }, 'comments')
  assert.equal(view.findAll({ label: 'Edit comment' }).length, 1)
  assert.equal(view.findAll({ label: 'Delete comment' }).length, 1)

  await view.press({ label: 'Edit comment' })
  await view.type({ type: 'Textarea', label: 'Edit comment' }, ' Fixed.')
  await view.press({ text: 'Save' })
  assert.deepEqual(asked.find((a) => a.name === 'edit')?.input, { id: 123, commentId: 2, from: 'Looking.', to: 'Looking. Fixed.' })
  assert.ok(view.find({ text: 'Comment updated.' }))

  await view.press({ label: 'Delete comment' })
  assert.ok(view.find({ text: 'Delete this comment?' }))
  await view.press({ type: 'Button', text: 'Delete' })
  assert.deepEqual(asked.find((a) => a.name === 'delete')?.input, { id: 123, commentId: 2 })
  assert.equal(view.findAll({ label: 'Delete comment' }).length, 0)
  await view.unmount()
})

const TWO_VIEWS = [
  { id: 'mine', name: 'My active stories', query: 'owner:ada !is:done' },
  { id: 'bugs', name: 'Web bugs', query: 'team:"Web" type:bug' }
]

test('the list starts on My active stories and follows the chosen view', async () => {
  const asked: { name: string; input: unknown }[] = []
  const view = await mount(panel, { host: connectedHost(asked) })
  assert.deepEqual(asked.at(-1), { name: 'stories', input: { query: 'owner:ada !is:done !is:archived' } })
  assert.equal(view.persisted.storage['shortcut.views'], undefined)
  await view.unmount()
  const saved = await mount(panel, { host: connectedHost(asked, { storage: { 'shortcut.views': TWO_VIEWS } }) })
  await saved.select({ label: 'View' }, 'bugs')
  assert.deepEqual(asked.at(-1), { name: 'stories', input: { query: 'team:"Web" type:bug' } })
  assert.equal(saved.persisted.plugin['shortcut.activeView'], 'bugs')
  await saved.unmount()
})

test('the search box holds the view search; an edited search can be saved, saved as new or reset', async () => {
  const asked: { name: string; input: unknown }[] = []
  const view = await mount(panel, { host: connectedHost(asked, { storage: { 'shortcut.views': TWO_VIEWS } }) })
  const stored = () => view.persisted.storage['shortcut.views'] as { id: string; name: string; query: string }[]
  assert.equal(view.find({ label: 'Search stories' })!.props.value, 'owner:ada !is:done')
  assert.equal(view.find({ text: 'Unsaved changes' }), null)

  await view.type({ label: 'Search stories' }, ' type:bug', { submit: true })
  assert.deepEqual(asked.at(-1), { name: 'stories', input: { query: 'owner:ada !is:done type:bug' } })
  assert.ok(view.find({ text: 'Unsaved changes' }))
  await view.press({ type: 'Button', text: 'Discard' })
  assert.equal(view.find({ label: 'Search stories' })!.props.value, 'owner:ada !is:done')
  assert.deepEqual(asked.at(-1), { name: 'stories', input: { query: 'owner:ada !is:done' } })
  assert.equal(view.find({ text: 'Unsaved changes' }), null)

  await view.type({ label: 'Search stories' }, ' is:blocked', { submit: true })
  await view.press({ type: 'Button', text: 'Update view' })
  assert.equal(stored()[0].query, 'owner:ada !is:done is:blocked')
  assert.equal(view.find({ text: 'Unsaved changes' }), null)

  await view.type({ label: 'Search stories' }, 'label:infra', { replace: true, submit: true })
  await view.press({ type: 'Button', text: 'Save as new view' })
  await view.type({ label: 'New view name' }, 'Infra', { submit: true })
  assert.deepEqual(stored().map((v) => [v.name, v.query]).at(-1), ['Infra', 'label:infra'])
  assert.equal(view.persisted.plugin['shortcut.activeView'], stored().at(-1)!.id)
  assert.equal(view.find({ text: 'Unsaved changes' }), null)

  await view.select({ label: 'View' }, 'bugs')
  assert.equal(view.find({ label: 'Search stories' })!.props.value, 'team:"Web" type:bug')
  assert.deepEqual(asked.at(-1), { name: 'stories', input: { query: 'team:"Web" type:bug' } })
  await view.type({ label: 'Search stories' }, '', { replace: true, submit: true })
  assert.equal(view.find({ label: 'Search stories' })!.props.value, 'team:"Web" type:bug')
  await view.unmount()
})

test('views are reordered, renamed, copied and deleted from the view manager', async () => {
  const asked: { name: string; input: unknown }[] = []
  const view = await mount(panel, { host: connectedHost(asked, { storage: { 'shortcut.views': TWO_VIEWS } }) })
  const ids = () => (view.persisted.storage['shortcut.views'] as { id: string }[]).map((v) => v.id)
  await view.select({ label: 'View' }, 'bugs')
  await view.press({ label: 'Manage views' })
  assert.equal(view.find({ label: 'Move My active stories up' }), null)
  assert.equal(view.find({ label: 'Move Web bugs down' })!.disabled, true)
  await view.press({ label: 'Move Web bugs up' })
  assert.deepEqual(ids(), ['bugs', 'mine'])
  const loads = asked.length
  await view.press({ label: 'Move Web bugs down' })
  assert.deepEqual(ids(), ['mine', 'bugs'])
  assert.equal(asked.length, loads)

  await view.press({ label: 'Copy the search of Web bugs' })
  assert.deepEqual(asked.at(-1), { name: 'copy', input: { text: 'team:"Web" type:bug' } })

  await view.press({ label: 'Rename Web bugs' })
  await view.type({ label: 'View name' }, 'my active STORIES', { replace: true })
  assert.ok(view.find({ text: 'A view with this name already exists.' }))
  await view.type({ label: 'View name' }, 'Bugs', { replace: true, submit: true })
  assert.deepEqual((view.persisted.storage['shortcut.views'] as { name: string }[]).map((v) => v.name), ['My active stories', 'Bugs'])
  await view.press({ label: 'Rename Bugs' })
  await view.press({ label: 'Cancel' })
  assert.equal(view.find({ label: 'View name' }), null)

  await view.press({ label: 'Delete Bugs' })
  await view.press({ type: 'Button', text: 'Keep' })
  assert.deepEqual(ids(), ['mine', 'bugs'])
  await view.press({ label: 'Delete Bugs' })
  await view.press({ type: 'Button', text: 'Delete' })
  assert.deepEqual(ids(), ['mine'])
  assert.deepEqual(asked.at(-1), { name: 'stories', input: { query: 'owner:ada !is:done' } })
  assert.equal(view.find({ label: 'Search stories' })!.props.value, 'owner:ada !is:done')

  await view.press({ label: 'Delete My active stories' })
  await view.press({ type: 'Button', text: 'Delete' })
  assert.deepEqual(ids(), [])
  assert.equal(view.find({ label: 'Search stories' })!.props.value, 'owner:ada !is:done !is:archived')
  assert.deepEqual((view.find({ label: 'View' })!.props.options as { label: string }[]).map((o) => o.label), ['My active stories'])
  await view.press({ label: 'Manage views' })
  assert.equal(view.find({ label: 'Rename My active stories' }), null)
  await view.unmount()
})

test('a rejected search is shown at the box, replaces the list, and cannot be saved', async () => {
  const view = await mount(panel, {
    host: testHost({
      storage: { 'shortcut.views': TWO_VIEWS },
      requests: {
        'shortcut.stories': ({ query }) => {
          if (query === 'onwer:bob') throw hostError('action_failed', tagErrorCode('invalid_query', 'Unknown operator: onwer'))
          return { stories: [SUMMARY], total: 1, next: null }
        }
      }
    })
  })
  await view.type({ label: 'Search stories' }, 'onwer:bob', { replace: true })
  assert.ok(view.find({ text: 'Press Enter to search.' }))
  await view.submit({ label: 'Search stories' })
  assert.equal(view.find({ text: 'Press Enter to search.' }), null)
  assert.ok(view.find({ text: 'Shortcut rejected this search: Unknown operator: onwer' }))
  assert.ok(view.summary().some((line) => line.includes("Shortcut couldn't run this search")), view.summary().join('; '))
  assert.equal(view.find({ type: 'ListItem', text: /^Fix token refresh/ }), null)
  assert.equal(view.find({ type: 'Button', text: 'Update view' })!.disabled, true)
  assert.equal(view.find({ type: 'Button', text: 'Save as new view' })!.disabled, true)
  assert.equal(view.find({ text: /Something went wrong/ }), null)
  await view.press({ type: 'Button', text: 'Discard' })
  assert.ok(view.find({ type: 'ListItem', text: /^Fix token refresh/ }))
  assert.equal(view.find({ text: /Shortcut rejected this search/ }), null)
  await view.unmount()
})

test("an edited search with no results points to Shortcut's operator guide", async () => {
  const view = await mount(panel, {
    host: testHost({
      requests: {
        'shortcut.stories': ({ query }) => ({ stories: query === 'onwer:bob' ? [] : [SUMMARY], total: 1 })
      }
    })
  })
  assert.equal(view.find({ type: 'Link', text: "Check the search against Shortcut's operator guide" }), null)
  await view.type({ label: 'Search stories' }, 'onwer:bob', { replace: true, submit: true })
  assert.ok(view.find({ type: 'Link', text: "Check the search against Shortcut's operator guide" }))
  await view.unmount()
})

test('show more appends the next page of results', async () => {
  const asked: { query: string; next?: string }[] = []
  const view = await mount(panel, {
    host: testHost({
      requests: {
        'shortcut.stories': (input) => {
          asked.push(input)
          return input.next
            ? { stories: [{ ...SUMMARY, id: 124, name: 'Second page story' }], total: 2, next: null }
            : { stories: [SUMMARY], total: 2, next: 'page-2' }
        }
      }
    })
  })
  assert.ok(view.find({ text: 'Showing 1 of 2 stories.' }))
  await view.press({ type: 'Button', text: 'Show more' })
  assert.deepEqual(asked.at(-1), { query: 'owner:ada !is:done !is:archived', next: 'page-2' })
  assert.ok(view.find({ type: 'ListItem', text: /^Second page story/ }))
  assert.ok(view.find({ text: '2 stories.' }))
  assert.equal(view.find({ type: 'Button', text: 'Show more' }), null)
  await view.unmount()
})

test('saved views written with {me} are rewritten with the mention name', async () => {
  const asked: { name: string; input: unknown }[] = []
  const stored = [
    { id: 'mine', name: 'Mine', query: 'owner:{me} !is:done' },
    { id: 'asked', name: 'Asked', query: 'requester:{me}' }
  ]
  const view = await mount(panel, { host: connectedHost(asked, { storage: { 'shortcut.views': stored } }) })
  assert.deepEqual(
    (view.persisted.storage['shortcut.views'] as { query: string }[]).map((v) => v.query),
    ['owner:ada !is:done', 'requester:ada']
  )
  assert.equal(view.find({ label: 'Search stories' })!.props.value, 'owner:ada !is:done')
  assert.equal(view.find({ text: 'Unsaved changes' }), null)
  assert.deepEqual(asked.filter((a) => a.name === 'stories'), [{ name: 'stories', input: { query: 'owner:ada !is:done' } }])
  await view.unmount()
})

test('connecting as another account after disconnecting loads that account\'s default view', async () => {
  const asked: { query: string }[] = []
  let user: { id: string; mentionName: string; name: string } | null = { id: 'u-me', mentionName: 'ada', name: 'Ada' }
  const view = await mount(panel, {
    host: testHost({
      requests: {
        'shortcut.status': () => ({ configured: user !== null, user }),
        'shortcut.disconnect': () => {
          user = null
          return { configured: false, user: null }
        },
        'shortcut.connect': () => {
          user = { id: 'u-bob', mentionName: 'bob', name: 'Bob' }
          return { configured: true, user }
        },
        'shortcut.stories': (input) => {
          asked.push(input)
          return { stories: [SUMMARY], total: 1 }
        }
      }
    })
  })
  assert.deepEqual(asked.at(-1), { query: 'owner:ada !is:done !is:archived' })
  await view.press({ text: 'Disconnect' })
  await view.type({ label: 'API token' }, 'bob-token')
  await view.press({ text: 'Connect' })
  assert.deepEqual(asked.at(-1), { query: 'owner:bob !is:done !is:archived' })
  assert.equal(view.find({ label: 'Search stories' })!.props.value, 'owner:bob !is:done !is:archived')
  assert.equal(view.find({ text: 'Unsaved changes' }), null)
  await view.unmount()
})

test('a search that fails after a paged list drops the old page and the old rejection', async () => {
  const view = await mount(panel, {
    host: testHost({
      requests: {
        'shortcut.stories': ({ query }) => {
          if (query === 'onwer:bob') throw hostError('action_failed', tagErrorCode('invalid_query', 'Unknown operator'))
          if (query === 'offline') throw hostError('action_failed', tagErrorCode('network', 'fetch failed'))
          return { stories: [SUMMARY], total: 2, next: 'page-2' }
        }
      }
    })
  })
  assert.ok(view.find({ type: 'Button', text: 'Show more' }))
  await view.type({ label: 'Search stories' }, 'offline', { replace: true, submit: true })
  assert.equal(view.find({ type: 'Button', text: 'Show more' }), null)
  await view.type({ label: 'Search stories' }, 'onwer:bob', { replace: true, submit: true })
  assert.ok(view.find({ text: /Shortcut rejected this search/ }))
  await view.type({ label: 'Search stories' }, 'offline', { replace: true, submit: true })
  assert.equal(view.find({ text: /Shortcut rejected this search/ }), null)
  assert.equal(view.find({ type: 'Button', text: 'Update view' })!.disabled, false)
  await view.unmount()
})

test('the list waits with a spinner until Shortcut says who is connected', async () => {
  const asked: unknown[] = []
  const view = await mount(panel, {
    host: testHost({
      requests: {
        'shortcut.status': () => ({ configured: true, user: null }),
        'shortcut.stories': (input) => {
          asked.push(input)
          return { stories: [SUMMARY], total: 1 }
        }
      }
    })
  })
  assert.deepEqual(asked, [])
  assert.ok(view.find({ type: 'Spinner', label: 'Loading stories' }), view.summary().join('; '))
  await view.unmount()
})

test('views cannot be changed and {me} searches wait until Shortcut says who is connected', async () => {
  const asked: unknown[] = []
  const view = await mount(panel, {
    host: testHost({
      storage: { 'shortcut.views': [{ id: 'mine', name: 'Mine', query: 'owner:{me} is:started' }] },
      requests: {
        'shortcut.status': () => ({ configured: true, user: null }),
        'shortcut.stories': (input) => {
          asked.push(input)
          return { stories: [SUMMARY], total: 1 }
        }
      }
    })
  })
  assert.deepEqual(asked, [])
  assert.equal(view.find({ label: 'Manage views' })!.disabled, true)
  await view.type({ label: 'Search stories' }, 'is:blocked', { replace: true, submit: true })
  assert.deepEqual(asked, [{ query: 'is:blocked' }])
  assert.equal(view.find({ type: 'Button', text: 'Update view' })!.disabled, true)
  assert.equal(view.find({ type: 'Button', text: 'Save as new view' })!.disabled, true)
  await view.unmount()
})

test('a failed status check shows no endless spinner', async () => {
  const view = await mount(panel, {
    host: testHost({ requests: { 'shortcut.status': () => ({ configured: true, user: null, errorCode: 'network', errorDetail: 'fetch failed' }) } })
  })
  assert.equal(view.find({ type: 'Spinner', label: 'Loading stories' }), null, view.summary().join('; '))
  await view.unmount()
})

test('a very long list shows its first 300 stories and asks to narrow the search', async () => {
  const many = Array.from({ length: 450 }, (_, i) => ({ ...SUMMARY, id: 1000 + i, name: `Story ${i}` }))
  const view = await mount(panel, {
    host: testHost({ requests: { 'shortcut.stories': () => ({ stories: many, total: 900, next: 'page-2' }) } })
  })
  assert.deepEqual(view.errors, [])
  assert.ok(view.find({ text: 'Showing 300 of 900 stories. Narrow the search to see the rest.' }), view.summary().join('; '))
  assert.equal(view.find({ type: 'Button', text: 'Show more' }), null)
  assert.equal(view.find({ type: 'ListItem', text: /^Story 300\b/ }), null)
  await view.unmount()
})

test('a reload keeps the pages already shown', async () => {
  const asked: { query: string; next?: string; size?: number }[] = []
  const second = { ...SUMMARY, id: 124, name: 'Second page story' }
  const view = await mount(panel, {
    host: testHost({
      requests: {
        'shortcut.stories': (input) => {
          asked.push(input)
          if (input.next) return { stories: [second], total: 3, next: null }
          return input.size === 2 ? { stories: [SUMMARY, second], total: 3, next: 'page-3' } : { stories: [SUMMARY], total: 3, next: 'page-2' }
        }
      }
    })
  })
  await view.press({ type: 'Button', text: 'Show more' })
  await view.press({ label: 'Refresh' })
  assert.deepEqual(asked.at(-1), { query: 'owner:ada !is:done !is:archived', size: 2 })
  assert.ok(view.find({ type: 'ListItem', text: /^Second page story/ }))
  assert.ok(view.find({ type: 'Button', text: 'Show more' }))
  await view.unmount()
})

test('a rejected search stays unsavable when a reload of it fails', async () => {
  let offline = false
  const view = await mount(panel, {
    host: testHost({
      requests: {
        'shortcut.stories': ({ query }) => {
          if (offline) throw hostError('action_failed', tagErrorCode('network', 'fetch failed'))
          if (query === 'onwer:bob') throw hostError('action_failed', tagErrorCode('invalid_query', 'Unknown operator'))
          return { stories: [SUMMARY], total: 1 }
        }
      }
    })
  })
  await view.type({ label: 'Search stories' }, 'onwer:bob', { replace: true, submit: true })
  offline = true
  await view.press({ label: 'Refresh' })
  assert.ok(view.find({ text: /Shortcut rejected this search/ }))
  assert.equal(view.find({ type: 'Button', text: 'Update view' })!.disabled, true)
  await view.unmount()
})

test('saving is off while the box holds text that has not been run', async () => {
  const view = await mount(panel, { host: connectedHost([]) })
  await view.type({ label: 'Search stories' }, 'is:blocked', { replace: true, submit: true })
  assert.equal(view.find({ type: 'Button', text: 'Update view' })!.disabled, false)
  await view.type({ label: 'Search stories' }, ' type:bug')
  assert.equal(view.find({ type: 'Button', text: 'Update view' })!.disabled, true)
  assert.equal(view.find({ type: 'Button', text: 'Save as new view' })!.disabled, true)
  await view.unmount()
})

test('a story moved when its workspace starts is refreshed in the list', async () => {
  const asked: { name: string; input: unknown }[] = []
  const view = await mount(panel, { host: connectedHost(asked) })
  const loads = asked.filter((a) => a.name === 'stories').length
  await view.post('shortcut.workspaceStarted', { storyId: 123, name: 'sc-123-x', displayName: 'x', branch: 'ada/sc-123-x', warning: null, movedTo: 'In Progress' })
  assert.equal(asked.filter((a) => a.name === 'stories').length, loads + 1)
  assert.ok(view.find({ text: /Moved sc-123 to In Progress/ }))
  await view.unmount()
})

test('views written elsewhere replace the panel copy and reset an unedited search', async () => {
  const asked: { name: string; input: unknown }[] = []
  const view = await mount(panel, { host: connectedHost(asked) })
  await storage.set('shortcut.views', [{ id: 'mine', name: 'Mine', query: 'owner:ada is:started' }])
  await settle()
  await view.settled()
  assert.equal(view.find({ label: 'Search stories' })!.props.value, 'owner:ada is:started')
  assert.deepEqual(asked.at(-1), { name: 'stories', input: { query: 'owner:ada is:started' } })
  await view.press({ label: 'Manage views' })
  await view.press({ label: 'Rename Mine' })
  await view.type({ label: 'View name' }, 'Started', { replace: true, submit: true })
  assert.deepEqual(view.persisted.storage['shortcut.views'], [{ id: 'mine', name: 'Started', query: 'owner:ada is:started' }])
  await view.unmount()
})

test('moving views before one was ever picked keeps the shown view selected', async () => {
  const view = await mount(panel, { host: connectedHost([], { storage: { 'shortcut.views': TWO_VIEWS } }) })
  await view.press({ label: 'Manage views' })
  await view.press({ label: 'Move My active stories down' })
  assert.deepEqual((view.persisted.storage['shortcut.views'] as { id: string }[]).map((v) => v.id), ['bugs', 'mine'])
  assert.equal(view.find({ label: 'View' })!.props.value, 'mine')
  assert.equal(view.find({ text: 'Unsaved changes' }), null)
  await view.unmount()
})

test('stored views are read leniently and unreadable ones are kept', async () => {
  const stored = [
    { id: 'a', name: 'A', query: '  is:blocked  ' },
    { id: 'a', name: 'Duplicate', query: 'y' },
    { id: 'b', name: 'B', query: 42 },
    { id: 'c', name: 'C', query: 'z' }
  ]
  const view = await mount(panel, { host: connectedHost([], { storage: { 'shortcut.views': stored } }) })
  assert.equal(view.find({ label: 'Search stories' })!.props.value, 'is:blocked')
  assert.equal(view.find({ text: 'Unsaved changes' }), null)
  assert.deepEqual((view.find({ label: 'View' })!.props.options as { value: string }[]).map((o) => o.value), ['a', 'c'])
  await view.press({ label: 'Manage views' })
  await view.press({ label: 'Delete C' })
  await view.press({ type: 'Button', text: 'Delete' })
  assert.deepEqual(view.persisted.storage['shortcut.views'], [{ id: 'a', name: 'A', query: 'is:blocked' }, stored[1], stored[2]])
  await view.unmount()
})

test('running a search keeps a rename in progress', async () => {
  const view = await mount(panel, { host: connectedHost([], { storage: { 'shortcut.views': TWO_VIEWS } }) })
  await view.press({ label: 'Manage views' })
  await view.press({ label: 'Rename Web bugs' })
  await view.type({ label: 'View name' }, 'Bu', { replace: true })
  await view.type({ label: 'Search stories' }, ' x', { submit: true })
  await view.press({ type: 'Button', text: 'Save as new view' })
  assert.equal(view.find({ label: 'View name' })!.props.value, 'Bu')
  assert.ok(view.find({ label: 'New view name' }))
  await view.unmount()
})

test('a story shows at once from its list row while the rest loads', async () => {
  let release: () => void = () => undefined
  const gate = new Promise<void>((resolve) => (release = resolve))
  let fail = false
  const host = testHost({
    requests: {
      'shortcut.stories': () => ({ stories: [SUMMARY], total: 1 }),
      'shortcut.story': async () => {
        await gate
        if (fail) throw hostError('http_error', 'HTTP 500')
        return STORY
      },
      'shortcut.storyWorkspaces': () => ({ workspaces: [] })
    }
  })
  const view = await mount(panel, { host })
  let during: string[] = []
  setTimeout(() => {
    during = view.summary()
    release()
  }, 30)
  await view.press({ type: 'ListItem', text: /^Fix token refresh/ })
  assert.ok(during.includes('Heading "Fix token refresh"'), during.join('; '))
  assert.ok(during.some((line) => line.includes('Spinner')), during.join('; '))
  assert.ok(!during.some((line) => line.startsWith('Heading "Workspace')), during.join('; '))
  assert.ok(JSON.stringify(view.tree()).includes('Tokens expire **early**.'))

  await view.press({ text: '‹ Back' })
  await view.settled()
  assert.ok(view.find({ type: 'ListItem', text: /^Fix token refresh/ }), view.summary().join('; '))
  fail = true
  await view.press({ type: 'ListItem', text: /^Fix token refresh/ })
  assert.ok(view.find({ type: 'ListItem', text: /^Fix token refresh/ }), view.summary().join('; '))
  assert.ok(view.find({ text: /HTTP 500|went wrong|Shortcut/ }), view.summary().join('; '))
  await view.unmount()
})

test('hides Assign to me when you already own the story', async () => {
  const view = await mount(panel, { host: connectedHost([], { story: { ...STORY, ownerIds: ['u-2', 'u-me'] } }) })
  await view.press({ type: 'ListItem', text: /^Fix token refresh/ })
  assert.equal(view.find({ text: 'Assign to me' }), null)
  await view.unmount()
})

test('shows Assign to me when you do not own the story', async () => {
  const view = await mount(panel, { host: connectedHost() })
  await view.press({ type: 'ListItem', text: /^Fix token refresh/ })
  assert.ok(view.find({ text: 'Assign to me' }))
  await view.unmount()
})

test('a story with a linked workspace offers to switch to it instead of starting one', async () => {
  const asked: { name: string; input: unknown }[] = []
  const view = await mount(panel, {
    host: connectedHost(asked, {
      workspaces: [
        { id: 'w1', displayName: 'sc-123-fix-token-refresh', branch: 'ada/sc-123-fix-token-refresh', source: 'branch' },
        { id: 'w2', displayName: 'main work', branch: 'ada/main-work', source: 'link' }
      ]
    })
  })
  await view.emit('workspace.changed', { context: { branch: 'refs/heads/ada/main-work', displayName: 'main work', terminals: [] } })
  await view.press({ type: 'ListItem', text: /^Fix token refresh/ })
  assert.equal(view.find({ text: 'Start workspace' }), null)
  assert.equal(view.findAll({ text: 'Switch to it' }).length, 1)
  assert.ok(view.find({ text: 'Current' }))
  await view.press({ text: 'Switch to it' })
  assert.deepEqual(asked.find((a) => a.name === 'open')?.input, { workspaceId: 'w1' })
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('linking warns when it replaces the workspace link to another story', async () => {
  const host = testHost({
    requests: {
      'shortcut.stories': () => ({ stories: [SUMMARY], total: 1 }),
      'shortcut.story': () => STORY,
      'shortcut.workspaceStory': () => ({ story: { storyId: 999, source: 'link' } }),
      'shortcut.storyWorkspaces': () => ({ workspaces: [] })
    }
  })
  const view = await mount(panel, { host })
  await view.emit('workspace.changed', { context: { branch: 'ada/main-work', displayName: 'main work', terminals: [] } })
  await view.press({ type: 'ListItem', text: /^Fix token refresh/ })
  assert.ok(view.find({ text: 'Link this workspace' }))
  assert.ok(view.find({ text: /Linking replaces main work's link to sc-999\./ }))
  await view.unmount()
})

test('a branch-name link is explained and can be unlinked', async () => {
  const host = testHost({
    requests: {
      'shortcut.stories': () => ({ stories: [SUMMARY], total: 1 }),
      'shortcut.story': () => STORY,
      'shortcut.workspaceStory': () => ({ story: { storyId: 123, source: 'branch' } }),
      'shortcut.storyWorkspaces': () => ({
        workspaces: [{ id: 'w1', displayName: 'sc-123-fix', branch: 'ada/sc-123-fix', source: 'branch' }]
      })
    }
  })
  const view = await mount(panel, { host })
  await view.emit('workspace.changed', { context: { branch: 'ada/sc-123-fix', displayName: 'sc-123-fix', terminals: [] } })
  await view.press({ type: 'ListItem', text: /^Fix token refresh/ })
  assert.ok(view.find({ text: 'ada/sc-123-fix · linked by branch name' }))
  assert.ok(view.find({ text: 'Current' }))
  assert.ok(view.find({ label: 'Unlink sc-123-fix' }))
  assert.equal(view.find({ text: 'Link this workspace' }), null)
  await view.unmount()
})

test('groups stories by epic, alphabetically, with No epic last', async () => {
  const list = [
    { ...SUMMARY, id: 1, name: 'Loose end', epic: null },
    { ...SUMMARY, id: 2, name: 'Rotate keys', epic: { id: 9, name: 'Security' } },
    { ...SUMMARY, id: 3, name: 'Refresh tokens', epic: { id: 77, name: 'Auth hardening' } },
    { ...SUMMARY, id: 4, name: 'Audit log', epic: { id: 9, name: 'Security' } }
  ]
  const host = testHost({
    requests: {
      'shortcut.stories': () => ({ stories: list, total: 4 })
    }
  })
  const view = await mount(panel, { host })
  const sections = view.findAll({ type: 'Collapsible' }).map((c) => (c as { props?: { title?: string } }).props?.title ?? (c as { label?: string }).label)
  assert.deepEqual(sections, ['Auth hardening · 1', 'Security · 2', 'No epic · 1'])
  assert.ok(view.find({ type: 'ListItem', text: /^Audit log/ }))
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('reopens the story that was open when the panel last closed', async () => {
  const host = connectedHost([], { storage: { 'shortcut.openStoryId': 123 } })
  const view = await mount(panel, { host })
  assert.ok(view.summary().some((line) => line === 'Heading "Fix token refresh"'), view.summary().join('; '))
  await view.press({ text: '‹ Back' })
  assert.equal(view.persisted.storage['shortcut.openStoryId'], null)
  await view.unmount()
})

test('forgets a remembered story that no longer exists', async () => {
  const host = testHost({
    storage: { 'shortcut.openStoryId': 404 },
    requests: {
      'shortcut.stories': () => ({ stories: [], total: 0 }),
      'shortcut.story': () => {
        throw hostError('not_found', 'gone')
      }
    }
  })
  const view = await mount(panel, { host })
  assert.equal(view.persisted.storage['shortcut.openStoryId'], null)
  assert.ok(view.summary().some((line) => line.includes('No stories')), view.summary().join('; '))
  assert.equal(view.find({ role: 'alert' }), null)
  await view.unmount()
})

test('colours each story state and marks the type with an icon', async () => {
  const list = [
    { ...SUMMARY, id: 1, name: 'A', type: 'bug', stateName: 'Blocked', stateType: 'started' as const, epic: null },
    { ...SUMMARY, id: 2, name: 'B', type: 'chore', stateName: 'In Review', stateType: 'started' as const, epic: null },
    { ...SUMMARY, id: 3, name: 'C', type: 'feature', stateName: 'Waiting for Customer Reply', stateType: 'started' as const, epic: null },
    { ...SUMMARY, id: 4, name: 'D', type: 'chore', stateName: 'Backlog', stateType: 'backlog' as const, epic: null },
    { ...SUMMARY, id: 5, name: 'E', type: 'chore', stateName: 'Done', stateType: 'done' as const, epic: null }
  ]
  const host = testHost({
    requests: {
      'shortcut.stories': () => ({ stories: list, total: 5 })
    }
  })
  const view = await mount(panel, { host })
  const tree = JSON.stringify(view.tree())
  for (const [state, tone] of [['Blocked', 'danger'], ['In Review', 'accent'], ['Waiting for Customer Reply', 'warning'], ['Done', 'success']]) {
    assert.ok(tree.includes(`{"type":"Text","props":{"tone":"${tone}","size":"xs","weight":"medium"},"children":["${state}"]}`), state)
  }
  assert.ok(tree.includes('{"type":"Text","props":{"muted":true,"size":"xs"},"children":["Backlog"]}'))
  assert.ok(tree.includes('"icon":"bug"') && tree.includes('"icon":"puzzle"') && tree.includes('"icon":"wrench"'))
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('shows tasks with progress, code status and tabbed comments, and ticks a task', async () => {
  const asked: { name: string; input: unknown }[] = []
  const rich = {
    ...STORY,
    estimate: 3,
    blocked: true,
    requester: 'Grace Hopper',
    tasks: [
      { id: 1, description: 'Write the fix', complete: true },
      { id: 2, description: 'Add a regression test', complete: false }
    ],
    pullRequests: [{ id: 10, number: 42, title: 'Fix refresh', url: 'https://github.com/a/b/pull/42', status: 'merged' as const, target: 'main' }],
    branches: [{ name: 'ada/sc-123-spike', url: 'https://github.com/a/b/tree/y' }]
  }
  const host = testHost({
    requests: {
      'shortcut.stories': () => ({ stories: [SUMMARY], total: 1 }),
      'shortcut.story': () => rich,
      'shortcut.storyWorkspaces': () => ({ workspaces: [] }),
      'shortcut.setTask': (input) => {
        asked.push({ name: 'task', input })
        return { story: { ...rich, tasks: rich.tasks.map((t) => (t.id === 2 ? { ...t, complete: true } : t)) } }
      }
    }
  })
  const view = await mount(panel, { host })
  await view.press({ type: 'ListItem', text: /^Fix token refresh/ })
  const tree = JSON.stringify(view.tree())
  const storyLink = view.find({ type: 'Button', text: 'sc-123 · 3 pts' }) as { props?: { tooltip?: string } } | null
  assert.equal(storyLink?.props?.tooltip, 'Open bug in Shortcut', view.summary().join('; '))
  assert.ok(tree.includes('{"type":"Badge","props":{"tone":"danger"},"children":["Blocked"]}'))
  assert.ok(tree.includes('"value":50'))
  assert.ok(tree.includes('{"type":"Text","props":{"tone":"success","size":"xs","weight":"medium"},"children":["Merged"]}'))
  assert.ok(tree.includes(' · #42') && !tree.includes('into main') && tree.includes('Fix refresh'))
  assert.ok(tree.includes('ada/sc-123-spike'))
  assert.ok(tree.includes('Comments (1)'))
  await view.toggle({ label: 'Add a regression test' })
  assert.deepEqual(asked[0].input, { id: 123, taskId: 2, complete: true })
  assert.ok(JSON.stringify(view.tree()).includes('"value":100'))
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('task labels drop Markdown syntax', async () => {
  const rich = { ...STORY, tasks: [{ id: 1, description: 'Ship `.coderabbit.yaml` with **care**, see [the spec](https://x/y)', complete: false }] }
  const host = testHost({
    requests: {
      'shortcut.stories': () => ({ stories: [SUMMARY], total: 1 }),
      'shortcut.story': () => rich,
      'shortcut.storyWorkspaces': () => ({ workspaces: [] })
    }
  })
  const view = await mount(panel, { host })
  await view.press({ type: 'ListItem', text: /^Fix token refresh/ })
  assert.ok(view.find({ label: 'Ship .coderabbit.yaml with care, see the spec' }))
  await view.unmount()
})

test('long task lists show five tasks until expanded', async () => {
  const tasks = Array.from({ length: 8 }, (_, i) => ({ id: i + 1, description: `Task ${i + 1}`, complete: false }))
  const host = testHost({
    requests: {
      'shortcut.stories': () => ({ stories: [SUMMARY], total: 1 }),
      'shortcut.story': () => ({ ...STORY, tasks }),
      'shortcut.storyWorkspaces': () => ({ workspaces: [] })
    }
  })
  const view = await mount(panel, { host })
  await view.press({ type: 'ListItem', text: /^Fix token refresh/ })
  assert.equal(view.findAll({ type: 'Checkbox' }).length, 5)
  await view.press({ text: 'Show all 8 tasks' })
  assert.equal(view.findAll({ type: 'Checkbox' }).length, 8)
  await view.press({ text: 'Show fewer tasks' })
  assert.equal(view.findAll({ type: 'Checkbox' }).length, 5)
  await view.unmount()
})

function linkHost(openLinksIn: 'browser' | 'orca', asked: { name: string; input: unknown }[]) {
  return testHost({
    settings: { openLinksIn },
    requests: {
      'shortcut.stories': () => ({ stories: [SUMMARY], total: 1 }),
      'shortcut.story': () => STORY,
      'shortcut.storyWorkspaces': () => ({ workspaces: [] }),
      'shortcut.openInOrca': (input) => {
        asked.push({ name: 'orca', input })
        return { opened: true }
      }
    }
  })
}

test('opens the story and its epic in the default browser', async () => {
  const asked: { name: string; input: unknown }[] = []
  const host = linkHost('browser', asked)
  host.respond('shell.openExternal', { opened: true })
  const view = await mount(panel, { host })
  await view.press({ type: 'ListItem', text: /^Fix token refresh/ })
  await view.press({ type: 'Button', text: /^sc-123/ })
  await view.toggle({ type: 'Collapsible', label: 'Details' })
  await view.press({ label: 'Open epic in Shortcut' })
  assert.deepEqual(host.callsOf('shell.openExternal'), [
    { url: 'https://app.shortcut.com/acme/story/123' },
    { url: 'https://app.shortcut.com/acme/epic/77' }
  ])
  assert.deepEqual(asked, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test("opens links in Orca's built-in browser when set to", async () => {
  const asked: { name: string; input: unknown }[] = []
  const host = linkHost('orca', asked)
  const view = await mount(panel, { host })
  await view.press({ type: 'ListItem', text: /^Fix token refresh/ })
  await view.press({ type: 'Button', text: /^sc-123/ })
  assert.deepEqual(asked, [{ name: 'orca', input: { url: 'https://app.shortcut.com/acme/story/123' } }])
  assert.deepEqual(host.callsOf('shell.openExternal'), [])
  await view.unmount()
})

test('a workspace found through a pull request says so and can be unlinked', async () => {
  const asked: { name: string; input: unknown }[] = []
  const view = await mount(panel, {
    host: connectedHost(asked, { workspaces: [{ id: 'w1', displayName: 'app studio b2', branch: 'feature/app-studio-b2', source: 'pr', pullRequest: 28680 } as never] })
  })
  await view.press({ type: 'ListItem', text: /^Fix token refresh/ })
  assert.ok(view.find({ text: 'feature/app-studio-b2 · linked by PR #28680' }))
  assert.ok(view.find({ text: 'Switch to it' }))
  await view.press({ label: 'Unlink app studio b2' })
  assert.deepEqual(asked.find((a) => a.name === 'ignore')?.input, { branch: 'feature/app-studio-b2', displayName: 'app studio b2', storyId: 123 })
  await view.unmount()
})

test('the refresh button reloads the open story and its workspaces', async () => {
  let state = { stateId: 501, stateName: 'Ready', stateType: 'unstarted' as const }
  let storyCalls = 0
  let workspaceCalls = 0
  const host = testHost({
    requests: {
      'shortcut.stories': () => ({ stories: [SUMMARY], total: 1 }),
      'shortcut.story': () => {
        storyCalls += 1
        return { ...STORY, ...state }
      },
      'shortcut.storyWorkspaces': () => {
        workspaceCalls += 1
        return { workspaces: [] }
      }
    }
  })
  const view = await mount(panel, { host })
  await view.press({ type: 'ListItem', text: /^Fix token refresh/ })
  state = { stateId: 502, stateName: 'In Progress', stateType: 'started' as never }
  await view.press({ label: 'Refresh story' })
  assert.equal(storyCalls, 2)
  assert.equal(workspaceCalls, 2)
  assert.ok(JSON.stringify(view.tree()).includes('"children":["In Progress"]'))
  await view.unmount()
})

test('a failed workspace check is shown, not mistaken for no workspace', async () => {
  const host = testHost({
    requests: {
      'shortcut.stories': () => ({ stories: [SUMMARY], total: 1 }),
      'shortcut.story': () => STORY,
      'shortcut.storyWorkspaces': () => ({ workspaces: [], errorCode: 'unavailable', errorDetail: 'host not ready' })
    }
  })
  const view = await mount(panel, { host })
  await view.press({ type: 'ListItem', text: /^Fix token refresh/ })
  assert.ok(view.find({ text: /Couldn't check which workspaces belong to this story/ }))
  await view.unmount()
})

test('huge stories stay within render limits', async () => {
  const comments = Array.from({ length: 30 }, (_, i) => ({ id: i, author: 'G', createdAt: '2026-11-01T00:00:00Z', text: 'x'.repeat(50_000) }))
  const big = { ...STORY, description: 'd'.repeat(120_000), comments, tasks: [{ id: 1, description: 't'.repeat(5_000), complete: false }] }
  const host = testHost({
    requests: {
      'shortcut.stories': () => ({ stories: [SUMMARY], total: 1 }),
      'shortcut.story': () => big,
      'shortcut.storyWorkspaces': () => ({ workspaces: [] })
    }
  })
  const view = await mount(panel, { host })
  await view.press({ type: 'ListItem', text: /^Fix token refresh/ })
  assert.ok(view.summary().some((line) => line === 'Heading "Fix token refresh"'), view.summary().join('; '))
  assert.ok(view.find({ text: /open the story in Shortcut to read all of it/ }))
  assert.equal(view.findAll({ type: 'Checkbox' }).length, 1)
  await view.select({ label: 'Story content' }, 'comments')
  assert.ok(view.find({ text: '10 older comments are in Shortcut.' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('opening a story from the status bar keeps an unsent comment and says so', async () => {
  const other = { ...STORY, id: 999, name: 'Other story', url: 'https://app.shortcut.com/acme/story/999' }
  const host = testHost({
    requests: {
      'shortcut.stories': () => ({ stories: [SUMMARY], total: 1 }),
      'shortcut.story': ({ id }) => (id === 999 ? other : STORY),
      'shortcut.storyWorkspaces': () => ({ workspaces: [] })
    }
  })
  const view = await mount(panel, { host })
  await view.press({ type: 'ListItem', text: /^Fix token refresh/ })
  await view.select({ label: 'Story content' }, 'comments')
  await view.type({ label: 'Add a comment' }, 'draft for 123')
  await storage.set('shortcut.openRequest', 999)
  await view.settled()
  assert.ok(view.find({ text: /Save or cancel your edit on sc-123, then open sc-999 again\./ }), view.summary().join('; '))
  assert.equal(view.valueOf({ label: 'Add a comment' }), 'draft for 123')
  await view.press({ text: '‹ Back' })
  await storage.set('shortcut.openRequest', 999)
  await view.settled()
  assert.ok(view.summary().some((line) => line === 'Heading "Other story"'), view.summary().join('; '))
  assert.equal(view.valueOf({ label: 'Add a comment' }), '')
  await view.unmount()
})

test('collapses and expands all epic sections from the list heading', async () => {
  const list = [
    { ...SUMMARY, id: 1, name: 'A', epic: { id: 9, name: 'Security', url: null } },
    { ...SUMMARY, id: 2, name: 'B', epic: null }
  ]
  const host = testHost({
    requests: {
      'shortcut.stories': () => ({ stories: list, total: 2 })
    }
  })
  const view = await mount(panel, { host })
  const openStates = () => view.findAll({ type: 'Collapsible' }).map((c) => view.valueOf(c as never))
  assert.deepEqual(openStates(), [true, true])
  await view.press({ label: 'Collapse all epics' })
  assert.deepEqual(openStates(), [false, false])
  await view.press({ label: 'Expand all epics' })
  assert.deepEqual(openStates(), [true, true])
  await view.unmount()
})

const rowIcon = (view: { find: (q: never) => unknown }, name: string) =>
  (view.find({ type: 'ListItem', text: new RegExp(`^${name}`) } as never) as { props: { icon?: string } } | null)?.props.icon

test("a linked workspace shows its agent's status and reloads once for a burst of its own agent's changes", async () => {
  const asked: { name: string; input: unknown }[] = []
  const options: Parameters<typeof connectedHost>[1] = { workspaces: [{ id: 'w-a', displayName: 'sc-123-a', branch: 'ada/sc-123-a', source: 'branch', agent: 'working' }] }
  const view = await mount(panel, { host: connectedHost(asked, options) })
  await view.press({ type: 'ListItem', text: /^Fix token refresh/ })
  assert.equal(rowIcon(view, 'sc-123-a'), 'bot')
  assert.ok(view.find({ text: 'Switch to it' }))
  const loads = () => asked.filter((a) => a.name === 'agentStatus').length
  const fullLoads = asked.filter((a) => a.name === 'storyWorkspaces').length
  const before = loads()
  options.workspaces = [{ ...options.workspaces![0], agent: 'permission' }]
  const event = (workspaceListId?: string) => ({ workspaceId: null, ...(workspaceListId ? { workspaceListId } : {}), paneKey: 'p', state: 'blocked' as const, receivedAt: 1 })
  await view.emit('agent.status.changed', event('w-other'))
  await view.emit('agent.status.changed', event())
  await new Promise((resolve) => setTimeout(resolve, 1_100))
  await view.settled()
  assert.equal(loads(), before)
  await view.emit('agent.status.changed', event('w-a'))
  await view.emit('agent.status.changed', event('w-a'))
  await new Promise((resolve) => setTimeout(resolve, 1_100))
  await view.settled()
  assert.equal(loads(), before + 1)
  assert.equal(asked.filter((a) => a.name === 'storyWorkspaces').length, fullLoads)
  assert.deepEqual(asked.filter((a) => a.name === 'agentStatus').at(-1)?.input, { ids: ['w-a'] })
  assert.equal(rowIcon(view, 'sc-123-a'), 'warning')
  assert.ok(view.find({ text: 'ada/sc-123-a · linked by branch name · waiting for your permission' }))
  assert.ok(view.find({ text: 'Review it' }))
  await view.unmount()
})

test("a failed workspace refresh keeps the story's workspaces instead of offering to start another", async () => {
  const asked: { name: string; input: unknown }[] = []
  const options: Parameters<typeof connectedHost>[1] = { workspaces: [{ id: 'w-a', displayName: 'sc-123-a', branch: 'ada/sc-123-a', source: 'branch', agent: 'permission' }] }
  const view = await mount(panel, { host: connectedHost(asked, options) })
  await view.press({ type: 'ListItem', text: /^Fix token refresh/ })
  options.failWorkspaces = true
  await view.post('shortcut.linksChanged', { branch: 'ada/other' })
  await view.emit('agent.status.changed', { workspaceId: null, workspaceListId: 'w-a', paneKey: 'p', state: 'working', receivedAt: 1 })
  await new Promise((resolve) => setTimeout(resolve, 1_100))
  await view.settled()
  assert.equal(rowIcon(view, 'sc-123-a'), 'warning')
  assert.ok(view.find({ text: 'sc-123-a' }))
  assert.equal(view.find({ text: 'Start workspace' }), null)
  assert.ok(view.find({ text: /Couldn't check which workspaces/ }))
  await view.unmount()
})

test('a start-form choice not to move stories carries over to the setting', async () => {
  const host = connectedHost()
  const view = await mount(panel, { host, persisted: { plugin: { 'shortcut.moveOnStart': false } } })
  await view.settled()
  assert.equal(host.data().settings.moveOnStart, false)
  assert.equal(view.persisted.plugin['shortcut.moveOnStart'], null)
  await view.unmount()
  const kept = connectedHost()
  const again = await mount(panel, { host: kept, persisted: { plugin: { 'shortcut.moveOnStart': true } } })
  await again.settled()
  assert.equal(kept.data().settings.moveOnStart, undefined)
  assert.equal(again.persisted.plugin['shortcut.moveOnStart'], null)
  await again.unmount()
})

test('a story the worker already holds is reloaded from its cache, not refetched', async () => {
  const asked: { name: string; input: unknown }[] = []
  const view = await mount(panel, { host: connectedHost(asked) })
  await view.press({ type: 'ListItem', text: /^Fix token refresh/ })
  await view.post('shortcut.storyChanged', { id: 123, cached: true })
  assert.deepEqual(asked.filter((a) => a.name === 'story').at(-1)?.input, { id: 123, fresh: false })
  await view.post('shortcut.storyChanged', { id: 123 })
  assert.deepEqual(asked.filter((a) => a.name === 'story').at(-1)?.input, { id: 123, fresh: true })
  await view.unmount()
})

test('a started workspace that is the focused one refreshes the focused story', async () => {
  const asked: { name: string; input: unknown }[] = []
  const view = await mount(panel, { host: connectedHost(asked) })
  await view.emit('workspace.changed', { context: { branch: 'ada/brave-otter', displayName: 'brave-otter', terminals: [] } })
  const lookups = () => asked.filter((a) => a.name === 'workspaceStory').length
  const before = lookups()
  await view.post('shortcut.workspaceStarted', { storyId: 123, name: 'sc-123-x', displayName: 'brave-otter', branch: 'ada/brave-otter', warning: null, movedTo: null })
  assert.equal(lookups(), before + 1)
  await view.post('shortcut.workspaceStarted', { storyId: 123, name: 'sc-123-y', displayName: 'other', branch: 'ada/other', warning: null, movedTo: null })
  assert.equal(lookups(), before + 1)
  await view.unmount()
})

test('every workspace load reads agent status after the list, so a change during the load still shows', async () => {
  const options: Parameters<typeof connectedHost>[1] = { workspaces: [{ id: 'w-a', displayName: 'sc-123-a', branch: 'ada/sc-123-a', source: 'branch', agent: 'working' }] }
  const view = await mount(panel, { host: connectedHost([], options) })
  await view.press({ type: 'ListItem', text: /^Fix token refresh/ })
  assert.equal(rowIcon(view, 'sc-123-a'), 'bot')
  options.workspaces = [{ ...options.workspaces![0], agent: 'permission' }]
  await view.post('shortcut.linksChanged', { branch: 'ada/other' })
  assert.equal(rowIcon(view, 'sc-123-a'), 'warning')
  options.workspaces = [{ ...options.workspaces![0], agent: 'done' }]
  await view.post('shortcut.linksChanged', { branch: 'ada/other' })
  assert.equal(rowIcon(view, 'sc-123-a'), 'folder')
  assert.ok(view.find({ text: 'ada/sc-123-a · linked by branch name' }))
  assert.ok(view.find({ text: 'Switch to it' }))
  await view.unmount()
})

test('a removed workspace leaves the story', async () => {
  const options: Parameters<typeof connectedHost>[1] = { workspaces: [{ id: 'w-a', displayName: 'sc-123-a', branch: 'ada/sc-123-a', source: 'branch', agent: 'done' }] }
  const view = await mount(panel, { host: connectedHost([], options) })
  await view.press({ type: 'ListItem', text: /^Fix token refresh/ })
  options.workspaces = []
  await view.emit('workspace.removed', { workspaceId: 'raw', workspaceListId: 'w-a', kind: 'worktree', path: '/w/a' })
  assert.equal(view.find({ text: 'sc-123-a' }), null)
  await view.unmount()
})

test('an unlinked workspace leaves the list even when the reload fails', async () => {
  const options: Parameters<typeof connectedHost>[1] = {
    workspaces: [
      { id: 'w-l', displayName: 'linked one', branch: 'ada/linked', source: 'link' },
      { id: 'w-b', displayName: 'sc-123-b', branch: 'ada/sc-123-b', source: 'branch' }
    ]
  }
  const view = await mount(panel, { host: connectedHost([], options) })
  await view.press({ type: 'ListItem', text: /^Fix token refresh/ })
  options.failWorkspaces = true
  await view.press({ label: 'Unlink linked one' })
  assert.equal(view.find({ text: 'linked one' }), null)
  assert.ok(view.find({ text: 'sc-123-b' }))
  await view.unmount()
})
