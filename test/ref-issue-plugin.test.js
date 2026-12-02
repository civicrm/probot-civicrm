const { Application } = require('probot')
const nock = require('nock')
const refIssuePlugin = require('../lib/ref-issue-plugin')

const {
  extractReferences,
  extractClosingReferences,
  updatePrBodyLinks,
  hasPrUrl,
  isMergePr
} = refIssuePlugin

function makePrPayload (action, overrides = {}) {
  const pr = Object.assign({
    number: 38353,
    title: 'Install - Consistently quote sql names in inserts',
    body: '',
    html_url: 'https://github.com/civicrm/civicrm-core/pull/38353',
    merged: false,
    user: { login: 'colemanw', html_url: 'https://github.com/colemanw' },
    base: { ref: '6.21' }
  }, overrides.pull_request || {})

  return Object.assign({
    action,
    repository: {
      name: 'civicrm-core',
      owner: { login: 'civicrm' }
    },
    pull_request: pr
  }, overrides.extra || {})
}

describe('ref-issue-plugin helpers', () => {
  const gitlabUrl = 'https://lab.civicrm.org'

  test('extracts shorthand and URL references anywhere in title, body, or commits', () => {
    const refs = extractReferences([
      'Draft: Dispatcher for altering taxes dev/core#6953',
      'Related to https://lab.civicrm.org/dev/user-interface/-/work_items/42 and [issue](https://lab.civicrm.org/dev/backdrop/-/issues/15#note_99)',
      'Fixes dev/core#6953\nAlso touches dev/civicrm-asset-plugin#7'
    ], gitlabUrl)

    expect(refs.map(r => r.key)).toEqual([
      'dev/core#6953',
      'dev/user-interface#42',
      'dev/backdrop#15',
      'dev/civicrm-asset-plugin#7'
    ])
    expect(refs[0].url).toBe('https://lab.civicrm.org/dev/core/-/work_items/6953')
  })

  test('ignores references inside HTML comments and fenced code blocks', () => {
    const refs = extractReferences([
      '<!-- Example: dev/core#1111 -->\n```md\ndev/core#2222\n```\nReal ref: dev/core#3333'
    ], gitlabUrl)

    expect(refs.map(r => r.key)).toEqual(['dev/core#3333'])
  })

  test('extracts closing references only when preceded by closing keywords', () => {
    // PR #38347 style: "Fix ..." prose + "Related ..." URL should NOT close
    expect(extractClosingReferences([
      'Fix MariaDB 13 ACL seed query',
      'Fix fresh CiviCRM installations.\n\nRelated CiviCRM work item: https://lab.civicrm.org/dev/core/-/work_items/6974'
    ], gitlabUrl)).toEqual([])

    // PR #38353 style: markdown link after Fixes, raw shorthand after Fixes, bare URL after Closes, comma/and list
    const closing = extractClosingReferences([
      'Fixes [dev/core#6974](https://lab.civicrm.org/dev/core/-/work_items/6974) by always putting backticks around sql names.',
      'Closes: https://lab.civicrm.org/dev/backdrop/-/issues/19',
      'Resolves dev/mail#10, dev/report#20 and dev/event#30'
    ], gitlabUrl)

    expect(closing.map(r => r.key)).toEqual([
      'dev/core#6974',
      'dev/backdrop#19',
      'dev/mail#10',
      'dev/report#20',
      'dev/event#30'
    ])
  })

  test('transforms raw shorthand in PR body into markdown link without appending', () => {
    const validRefs = extractReferences('dev/core#6974', gitlabUrl)
    const input = 'Overview\n---\nFixes dev/core#6974 by quoting SQL names.'
    const output = updatePrBodyLinks(input, validRefs, gitlabUrl)

    expect(output).toBe(
      'Overview\n---\nFixes [dev/core#6974](https://lab.civicrm.org/dev/core/-/work_items/6974) by quoting SQL names.'
    )
    // Idempotent on second pass
    expect(updatePrBodyLinks(output, validRefs, gitlabUrl)).toBe(output)
  })

  test('does not modify PR body when link or bare URL is already present', () => {
    const validRefs = extractReferences('dev/core#6974', gitlabUrl)

    const withMdLink = 'Fixes [dev/core#6974](https://lab.civicrm.org/dev/core/-/work_items/6974) in templates.'
    expect(updatePrBodyLinks(withMdLink, validRefs, gitlabUrl)).toBe(withMdLink)

    const withIssuesUrl = 'Related: https://lab.civicrm.org/dev/core/-/issues/6974'
    expect(updatePrBodyLinks(withIssuesUrl, validRefs, gitlabUrl)).toBe(withIssuesUrl)
  })

  test('appends link to PR body when reference was only in title or commit message', () => {
    const validRefs = extractReferences('dev/core#6974', gitlabUrl)
    const input = 'Overview\n---\nConsistently quote SQL names.'
    const output = updatePrBodyLinks(input, validRefs, gitlabUrl)

    expect(output).toBe(
      'Overview\n---\nConsistently quote SQL names.\n\n[dev/core#6974](https://lab.civicrm.org/dev/core/-/work_items/6974)'
    )
    expect(updatePrBodyLinks(output, validRefs, gitlabUrl)).toBe(output)
  })

  test('preserves inline code and HTML comments when updating PR body', () => {
    const validRefs = extractReferences('dev/core#6974', gitlabUrl)
    const input = 'See `dev/core#6974` for context.'
    const output = updatePrBodyLinks(input, validRefs, gitlabUrl)

    expect(output).toBe(
      'See `dev/core#6974` for context.\n\n[dev/core#6974](https://lab.civicrm.org/dev/core/-/work_items/6974)'
    )
  })

  test('matches exact PR URL without prefix false positives', () => {
    expect(hasPrUrl('Opened https://github.com/civicrm/civicrm-core/pull/38353', 'https://github.com/civicrm/civicrm-core/pull/38353')).toBe(true)
    expect(hasPrUrl('Opened https://github.com/civicrm/civicrm-core/pull/38353', 'https://github.com/civicrm/civicrm-core/pull/383')).toBe(false)
  })

  test('detects PRs containing merged PR commits without false positives on normal PRs', () => {
    expect(isMergePr(['dev/core#6816 - Unschedule Mailing', 'Merge pull request #38381 from eileenmcnaughton/6957'])).toBe(true)
    expect(isMergePr(['Fix contact merge query\n\nFixes dev/core#1234'])).toBe(false)
    expect(isMergePr([])).toBe(false)
  })
})

describe('ref-issue-plugin webhook integration', () => {
  let app
  let github
  const origGitlabUrl = process.env.GITLAB_URL
  const origGitlabToken = process.env.GITLAB_TOKEN

  beforeEach(() => {
    nock.disableNetConnect()
    process.env.GITLAB_URL = 'https://lab.civicrm.org'
    process.env.GITLAB_TOKEN = 'test-gitlab-token'

    app = new Application({ githubToken: 'test-gh-token' })
    app.checkRepoAuthz = async (owner) => owner === 'civicrm'
    app.load(refIssuePlugin)

    github = {
      pulls: {
        listCommits: jest.fn().mockResolvedValue({ data: [] }),
        update: jest.fn().mockResolvedValue({})
      },
      issues: {
        createComment: jest.fn()
      }
    }
    app.auth = () => Promise.resolve(github)
  })

  afterEach(() => {
    nock.cleanAll()
    nock.enableNetConnect()
    process.env.GITLAB_URL = origGitlabUrl
    process.env.GITLAB_TOKEN = origGitlabToken
  })

  test('PR #38353 scenario: mentions PR from description link on open and closes work item on merge to 6.21', async () => {
    const prBody = 'Overview\n----------------------------------------\nFixes [dev/core#6974](https://lab.civicrm.org/dev/core/-/work_items/6974) by always putting backticks around sql names in our install templates.'
    github.pulls.listCommits.mockResolvedValue({
      data: [{ commit: { message: 'Install - Consistently quote sql names in inserts\n\nFixes dev/core#6974' } }]
    })

    const openScope = nock('https://lab.civicrm.org')
      .get('/api/v4/projects/dev%2Fcore/issues/6974')
      .reply(200, { iid: 6974, state: 'opened', description: 'Issue body' })
      .get('/api/v4/projects/dev%2Fcore/issues/6974/notes')
      .reply(200, [])
      .post('/api/v4/projects/dev%2Fcore/issues/6974/notes', body => {
        expect(body.body).toBe(
          'A pull request related to this issue has been opened by [colemanw](https://github.com/colemanw): [civicrm/civicrm-core#38353](https://github.com/civicrm/civicrm-core/pull/38353) — Install - Consistently quote sql names in inserts'
        )
        return true
      })
      .reply(201, { id: 1 })

    await app.receive({
      name: 'pull_request',
      payload: makePrPayload('opened', { pull_request: { body: prBody } })
    })

    expect(openScope.isDone()).toBe(true)
    expect(github.pulls.update).not.toHaveBeenCalled()
    expect(github.issues.createComment).not.toHaveBeenCalled()

    // Now merge PR #38353 into 6.21 -> should close dev/core#6974
    const mergeScope = nock('https://lab.civicrm.org')
      .get('/api/v4/projects/dev%2Fcore/issues/6974')
      .reply(200, { iid: 6974, state: 'opened' })
      .post('/api/v4/projects/dev%2Fcore/issues/6974/notes', body => {
        expect(body.body).toBe(
          'Closed by [civicrm/civicrm-core#38353](https://github.com/civicrm/civicrm-core/pull/38353) (authored by [colemanw](https://github.com/colemanw), merged by [mattwire](https://github.com/mattwire)).'
        )
        return true
      })
      .reply(201, { id: 2 })
      .put('/api/v4/projects/dev%2Fcore/issues/6974', body => {
        expect(body).toEqual({ state_event: 'close' })
        return true
      })
      .reply(200, { iid: 6974, state: 'closed' })

    await app.receive({
      name: 'pull_request',
      payload: makePrPayload('closed', {
        pull_request: {
          body: prBody,
          merged: true,
          merged_by: { login: 'mattwire', html_url: 'https://github.com/mattwire' }
        }
      })
    })

    expect(mergeScope.isDone()).toBe(true)
  })

  test('PR #38347 scenario: mentions PR with non-closing URL in body and does not close issue even if merged', async () => {
    const prBody = 'Fix fresh CiviCRM installations.\n\nRelated CiviCRM work item: https://lab.civicrm.org/dev/core/-/work_items/6974'

    const openScope = nock('https://lab.civicrm.org')
      .get('/api/v4/projects/dev%2Fcore/issues/6974')
      .reply(200, { iid: 6974, state: 'opened', description: '' })
      .get('/api/v4/projects/dev%2Fcore/issues/6974/notes')
      .reply(200, [])
      .post('/api/v4/projects/dev%2Fcore/issues/6974/notes', body => {
        expect(body.body).toContain('https://github.com/civicrm/civicrm-core/pull/38347')
        return true
      })
      .reply(201, { id: 1 })

    await app.receive({
      name: 'pull_request',
      payload: makePrPayload('opened', {
        pull_request: {
          number: 38347,
          title: 'Fix MariaDB 13 ACL seed query',
          body: prBody,
          html_url: 'https://github.com/civicrm/civicrm-core/pull/38347'
        }
      })
    })

    expect(openScope.isDone()).toBe(true)

    // Merging without closing keyword must NOT touch GitLab close endpoint
    await app.receive({
      name: 'pull_request',
      payload: makePrPayload('closed', {
        pull_request: {
          number: 38347,
          title: 'Fix MariaDB 13 ACL seed query',
          body: prBody,
          html_url: 'https://github.com/civicrm/civicrm-core/pull/38347',
          merged: true
        }
      })
    })
  })

  test('transforms raw shorthand in PR body and avoids duplicate comments on subsequent edit', async () => {
    const scope = nock('https://lab.civicrm.org')
      .get('/api/v4/projects/dev%2Fcore/issues/6974')
      .reply(200, { iid: 6974, state: 'opened', description: '' })
      .get('/api/v4/projects/dev%2Fcore/issues/6974/notes')
      .reply(200, [])
      .post('/api/v4/projects/dev%2Fcore/issues/6974/notes')
      .reply(201, { id: 10 })

    await app.receive({
      name: 'pull_request',
      payload: makePrPayload('opened', {
        pull_request: { body: 'Fixes dev/core#6974' }
      })
    })

    expect(scope.isDone()).toBe(true)
    expect(github.pulls.update).toHaveBeenCalledWith({
      owner: 'civicrm',
      repo: 'civicrm-core',
      pull_number: 38353,
      body: 'Fixes [dev/core#6974](https://lab.civicrm.org/dev/core/-/work_items/6974)'
    })

    // Simulate the resulting pull_request.edited webhook after body update
    github.pulls.update.mockClear()
    const editScope = nock('https://lab.civicrm.org')
      .get('/api/v4/projects/dev%2Fcore/issues/6974')
      .reply(200, { iid: 6974, state: 'opened', description: '' })
      .get('/api/v4/projects/dev%2Fcore/issues/6974/notes')
      .reply(200, [
        { body: 'A pull request related to this issue has been opened: [civicrm/civicrm-core#38353](https://github.com/civicrm/civicrm-core/pull/38353) — Install' }
      ])

    await app.receive({
      name: 'pull_request',
      payload: makePrPayload('edited', {
        pull_request: {
          body: 'Fixes [dev/core#6974](https://lab.civicrm.org/dev/core/-/work_items/6974)'
        },
        extra: { changes: { body: { from: 'Fixes dev/core#6974' } } }
      })
    })

    expect(editScope.isDone()).toBe(true)
    expect(github.pulls.update).not.toHaveBeenCalled()
  })

  test('appends link to PR body when issue is only referenced in commit message, and closes on merge', async () => {
    github.pulls.listCommits.mockResolvedValue({
      data: [{ commit: { message: 'Quote SQL columns\n\nFixes dev/core#6974' } }]
    })

    const openScope = nock('https://lab.civicrm.org')
      .get('/api/v4/projects/dev%2Fcore/issues/6974')
      .reply(200, { iid: 6974, state: 'opened', description: '' })
      .get('/api/v4/projects/dev%2Fcore/issues/6974/notes')
      .reply(200, [])
      .post('/api/v4/projects/dev%2Fcore/issues/6974/notes')
      .reply(201, { id: 11 })

    await app.receive({
      name: 'pull_request',
      payload: makePrPayload('opened', {
        pull_request: { body: 'Quote SQL columns in installer.' }
      })
    })

    expect(openScope.isDone()).toBe(true)
    expect(github.pulls.update).toHaveBeenCalledWith({
      owner: 'civicrm',
      repo: 'civicrm-core',
      pull_number: 38353,
      body: 'Quote SQL columns in installer.\n\n[dev/core#6974](https://lab.civicrm.org/dev/core/-/work_items/6974)'
    })
  })

  test('stays silent when GitLab issue does not exist and skips closing already-closed issues', async () => {
    const missingScope = nock('https://lab.civicrm.org')
      .get('/api/v4/projects/dev%2Fcore/issues/999999')
      .reply(404, { message: '404 Issue Not Found' })

    await app.receive({
      name: 'pull_request',
      payload: makePrPayload('opened', {
        pull_request: { body: 'Fixes dev/core#999999' }
      })
    })

    expect(missingScope.isDone()).toBe(true)
    expect(github.pulls.update).not.toHaveBeenCalled()
    expect(github.issues.createComment).not.toHaveBeenCalled()

    const alreadyClosedScope = nock('https://lab.civicrm.org')
      .get('/api/v4/projects/dev%2Fcore/issues/6974')
      .reply(200, { iid: 6974, state: 'closed' })

    await app.receive({
      name: 'pull_request',
      payload: makePrPayload('closed', {
        pull_request: { body: 'Fixes dev/core#6974', merged: true }
      })
    })

    expect(alreadyClosedScope.isDone()).toBe(true)
  })

  test('PR #38393 scenario: ignores merge PRs on open and merge', async () => {
    github.pulls.listCommits.mockResolvedValue({
      data: [
        { commit: { message: 'dev/core#6816 - Unschedule Mailing' } },
        { commit: { message: 'Merge pull request #38381 from eileenmcnaughton/6957' } }
      ]
    })

    await app.receive({
      name: 'pull_request',
      payload: makePrPayload('opened', {
        pull_request: {
          number: 38393,
          title: 'Merge 6.21 to master',
          body: 'Forward merge with conflict fixes',
          head: { ref: 'merge-6.21' },
          base: { ref: 'master' }
        }
      })
    })

    await app.receive({
      name: 'pull_request',
      payload: makePrPayload('closed', {
        pull_request: {
          number: 38393,
          title: 'Merge 6.21 to master',
          body: 'Fixes dev/core#6816',
          merged: true,
          head: { ref: 'merge-6.21' },
          base: { ref: 'master' }
        }
      })
    })

    expect(github.pulls.listCommits).toHaveBeenCalledTimes(2)
    expect(github.pulls.update).not.toHaveBeenCalled()
    expect(github.issues.createComment).not.toHaveBeenCalled()
  })
})
