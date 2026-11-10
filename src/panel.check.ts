import { defineCheck } from 'orca/testing'
import { STORY } from './fixtures'

const capabilities = ['secrets:own', 'settings:own', 'storage:own', 'workspace:read']
const stories = [
  STORY,
  { ...STORY, id: 124, name: 'Add SSO for the admin console', type: 'feature', stateName: 'In Progress', stateType: 'started' as const, owners: ['Ada Lovelace'] },
  { ...STORY, id: 131, name: 'Document the release process', type: 'chore', stateName: 'Ready', owners: [], epic: null }
]
const workspace = [
  { event: 'workspace.changed' as const, payload: { context: { branch: 'ada/sc-124-add-sso', displayName: 'sc-124-add-sso', terminals: [] } } }
]

const longStory = {
  ...STORY,
  description: 'Long description. '.repeat(1200),
  comments: Array.from({ length: 25 }, (_, i) => ({ id: i, author: 'Grace Hopper', createdAt: '2026-11-01T11:00:00Z', text: 'A long comment. '.repeat(200) })),
  tasks: Array.from({ length: 12 }, (_, i) => ({ id: i, description: `Task ${i} `.repeat(30), complete: i % 2 === 0 })),
  owners: Array.from({ length: 20 }, (_, i) => `Owner number ${i} with a long display name`),
  ownerIds: Array.from({ length: 20 }, (_, i) => `u-${i}`)
}

export default defineCheck({
  disconnected: { capabilities },
  list: {
    capabilities,
    events: workspace,
    requests: {
      'shortcut.status': () => ({ configured: true, user: { id: 'u-me', mentionName: 'ada', name: 'Ada Lovelace' } }),
      'shortcut.stories': () => ({ stories, total: 3 }),
      'shortcut.starterViews': () => ({
        views: [
          { id: 'mine', name: 'My active stories', query: 'owner:{me} !is:done !is:archived' },
          { id: 'requested', name: 'Requested by me', query: 'requester:{me} !is:done !is:archived' },
          { id: 'team-web-started', name: 'Web: in progress', query: 'team:"Web" is:started !is:done !is:archived' }
        ]
      }),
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
  }
})
