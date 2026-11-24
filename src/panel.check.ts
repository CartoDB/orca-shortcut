import { defineCheck } from 'orca/testing'
import { STORY } from './fixtures'

const capabilities = ['secrets:own', 'settings:own', 'storage:own', 'workspace:read']
const stories = [
  STORY,
  {
    ...STORY,
    id: 124,
    name: 'Add SSO for the admin console',
    type: 'feature',
    stateName: 'In Progress',
    stateType: 'started' as const,
    owners: ['Ada Lovelace']
  },
  { ...STORY, id: 131, name: 'Document the release process', type: 'chore', stateName: 'Ready', owners: [], epic: null }
]
const workspace = [
  { event: 'workspace.changed' as const, payload: { context: { branch: 'ada/sc-124-add-sso', displayName: 'sc-124-add-sso', terminals: [] } } }
]

const longStory = {
  ...STORY,
  description: 'Long description. '.repeat(1200),
  comments: Array.from({ length: 25 }, (_, i) => ({
    id: i,
    author: 'Grace Hopper',
    authorId: 'u-2',
    createdAt: '2026-11-01T11:00:00Z',
    text: 'A long comment. '.repeat(200)
  })),
  tasks: Array.from({ length: 12 }, (_, i) => ({ id: i, description: `Task ${i} `.repeat(30), complete: i % 2 === 0 })),
  owners: Array.from({ length: 20 }, (_, i) => `Owner number ${i} with a long display name`),
  ownerIds: Array.from({ length: 20 }, (_, i) => `u-${i}`)
}

const ME_STATUS = { configured: true, user: { id: 'u-me', mentionName: 'ada', name: 'Ada Lovelace' } }
const PROJECTS = { projects: [{ id: 'github:acme/api', name: 'api' }], currentProjectId: 'github:acme/api' }
const AUTH = { id: 77, name: 'Auth hardening', url: 'https://app.shortcut.com/acme/epic/77' }
const BILLING = { id: 78, name: 'Usage-based billing', url: 'https://app.shortcut.com/acme/epic/78' }
const summary = (
  id: number,
  name: string,
  type: string,
  stateName: string,
  stateType: 'unstarted' | 'started' | 'done',
  epic: typeof AUTH | null,
  owners: string[]
) => ({
  ...STORY,
  id,
  name,
  type,
  stateName,
  stateType,
  epic,
  owners,
  url: `https://app.shortcut.com/acme/story/${id}`,
  updatedAt: new Date(Date.now() - (id % 9) * 3_600_000).toISOString()
})
const showcaseList = [
  summary(2048, 'Refresh expired tokens before the API call', 'bug', 'In Progress', 'started', AUTH, ['Ada Lovelace']),
  summary(2051, 'Rotate signing keys without downtime', 'feature', 'Ready', 'unstarted', AUTH, ['Ada Lovelace']),
  summary(2063, 'Lock accounts after repeated failed sign-ins', 'feature', 'In Review', 'started', AUTH, ['Ada Lovelace', 'Grace Hopper']),
  summary(2102, 'Show metered usage on the invoice page', 'feature', 'In Progress', 'started', BILLING, ['Ada Lovelace']),
  summary(2110, 'Round partial units consistently', 'bug', 'Ready', 'unstarted', BILLING, ['Ada Lovelace']),
  summary(2125, 'Document the release checklist', 'chore', 'Ready', 'unstarted', null, ['Ada Lovelace'])
]
const STATES = [
  { id: 501, name: 'Ready', type: 'unstarted' as const },
  { id: 502, name: 'In Progress', type: 'started' as const },
  { id: 504, name: 'In Review', type: 'started' as const },
  { id: 503, name: 'Done', type: 'done' as const }
]
const showcaseStory = {
  ...showcaseList[0],
  stateId: 502,
  workflowStates: STATES,
  description:
    'Requests made right after an access token expires fail with **401** and the user is signed out.\n\nRefresh the token when it is within a minute of expiry, before sending the request, and retry once on a 401.',
  labels: ['auth', 'backend'],
  ownerIds: ['u-me'],
  requester: 'Grace Hopper',
  requesterId: 'u-2',
  estimate: 3,
  deadline: new Date(Date.now() + 4 * 86_400_000).toISOString(),
  tasks: [
    { id: 1, description: 'Refresh ahead of expiry in the API client', complete: true },
    { id: 2, description: 'Retry once on a 401', complete: true },
    { id: 3, description: 'Cover clock skew in tests', complete: false }
  ],
  pullRequests: [
    {
      id: 1,
      number: 412,
      title: 'Refresh tokens ahead of expiry [sc-2048]',
      url: 'https://github.com/acme/api/pull/412',
      status: 'open' as const,
      target: 'main',
      branch: 'ada/sc-2048-refresh-tokens'
    }
  ],
  branches: [],
  comments: [
    {
      id: 1,
      author: 'Grace Hopper',
      authorId: 'u-2',
      createdAt: new Date(Date.now() - 26 * 3_600_000).toISOString(),
      text: 'Seen on the mobile app after it wakes from sleep.'
    },
    {
      id: 2,
      author: 'Ada Lovelace',
      authorId: 'u-me',
      createdAt: new Date(Date.now() - 3 * 3_600_000).toISOString(),
      text: 'PR is up: refresh happens a minute early and a 401 retries once.'
    }
  ]
}
const showcaseRequests = {
  'shortcut.status': () => ME_STATUS,
  'shortcut.stories': () => ({ stories: showcaseList, total: showcaseList.length }),
  'shortcut.orcaProjects': () => PROJECTS,
  'shortcut.members': () => ({
    members: [
      { id: 'u-me', name: 'Ada Lovelace', mentionName: 'ada' },
      { id: 'u-2', name: 'Grace Hopper', mentionName: 'grace' }
    ]
  }),
  'shortcut.epics': () => ({ epics: [AUTH, BILLING] })
}
const showcaseWorkspace = [
  { event: 'workspace.changed' as const, payload: { context: { branch: 'ada/sc-2048-refresh-tokens', displayName: 'sc-2048-refresh-tokens', terminals: [] } } }
]

export default defineCheck({
  disconnected: { capabilities },
  list: {
    capabilities,
    events: workspace,
    requests: {
      'shortcut.status': () => ({ configured: true, user: { id: 'u-me', mentionName: 'ada', name: 'Ada Lovelace' } }),
      'shortcut.stories': () => ({ stories, total: 3 }),
      'shortcut.workspaceStory': () => ({ story: { storyId: 124, source: 'branch' as const } }),
      'shortcut.orcaProjects': () => ({ projects: [{ id: 'github:acme/api', name: 'api' }], currentProjectId: 'github:acme/api' })
    }
  },
  story: {
    capabilities,
    events: workspace,
    storage: { 'shortcut.openStoryId': 123 },
    requests: {
      'shortcut.status': () => ({ configured: true, user: { id: 'u-me', mentionName: 'ada', name: 'Ada Lovelace' } }),
      'shortcut.stories': () => ({ stories, total: 3 }),
      'shortcut.story': () => longStory,
      'shortcut.workspaceStory': () => ({ story: { storyId: 123, source: 'branch' as const } }),
      'shortcut.storyWorkspaces': () => ({
        workspaces: [{ id: 'w1', displayName: 'sc-123-fix-token-refresh', branch: 'ada/sc-123-fix-token-refresh', source: 'branch' as const }]
      }),
      'shortcut.orcaProjects': () => ({ projects: [{ id: 'github:acme/api', name: 'api' }], currentProjectId: 'github:acme/api' }),
      'shortcut.members': () => ({ members: Array.from({ length: 600 }, (_, i) => ({ id: `m-${i}`, name: `Member ${i}`, mentionName: `m${i}` })) }),
      'shortcut.epics': () => ({ epics: Array.from({ length: 700 }, (_, i) => ({ id: i, name: `Epic ${i}`, url: null })) })
    }
  },
  'shot-list': {
    capabilities,
    events: showcaseWorkspace,
    requests: { ...showcaseRequests, 'shortcut.workspaceStory': () => ({ story: { storyId: 2048, source: 'branch' as const } }) }
  },
  'shot-story': {
    capabilities,
    events: showcaseWorkspace,
    storage: { 'shortcut.openStoryId': 2048 },
    requests: {
      ...showcaseRequests,
      'shortcut.story': () => showcaseStory,
      'shortcut.workspaceStory': () => ({ story: { storyId: 2048, source: 'branch' as const } }),
      'shortcut.storyWorkspaces': () => ({
        workspaces: [
          { id: 'w1', displayName: 'sc-2048-refresh-tokens', branch: 'ada/sc-2048-refresh-tokens', source: 'branch' as const },
          { id: 'w2', displayName: 'sc-2048-clock-skew-tests', branch: 'ada/sc-2048-clock-skew-tests', source: 'branch' as const }
        ]
      })
    }
  },
  'shot-details': {
    capabilities,
    events: showcaseWorkspace,
    storage: { 'shortcut.openStoryId': 2048 },
    persisted: { plugin: { 'shortcut.detailsOpen': true } },
    requests: {
      ...showcaseRequests,
      'shortcut.story': () => showcaseStory,
      'shortcut.workspaceStory': () => ({ story: { storyId: 2048, source: 'branch' as const } }),
      'shortcut.storyWorkspaces': () => ({ workspaces: [] })
    }
  }
})
