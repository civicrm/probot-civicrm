const { Application } = require('probot')
const plugin = require('../../lib/branchlabel-plugin')
const fixture = require('../fixtures/pull_request.change_base')

describe('branchlabel-plugin pull_request.edited base change', () => {
  let app
  let github

  beforeEach(() => {
    app = new Application({ githubToken: 'test-gh-token' })
    app.checkRepoAuthz = async (owner) => owner === 'exampleuser'
    app.load(plugin)

    github = {
      repos: {
        getBranch: jest.fn().mockResolvedValue({ data: { name: 'master-foo', protected: true } })
      },
      issues: {
        getLabel: jest.fn().mockResolvedValue({}),
        createLabel: jest.fn().mockResolvedValue({}),
        addLabels: jest.fn().mockResolvedValue({}),
        removeLabel: jest.fn().mockResolvedValue({})
      }
    }

    app.auth = () => Promise.resolve(github)
  })

  test('adds new label and removes old label when changing to a protected branch', async () => {
    await app.receive({ name: fixture.event, payload: fixture.payload })

    expect(github.repos.getBranch).toHaveBeenCalledWith({
      owner: 'exampleuser',
      repo: 'examplerepo',
      branch: 'master-foo'
    })

    expect(github.issues.getLabel).toHaveBeenCalledWith({
      owner: 'exampleuser',
      repo: 'examplerepo',
      name: 'master-foo'
    })

    expect(github.issues.addLabels).toHaveBeenCalledWith({
      owner: 'exampleuser',
      repo: 'examplerepo',
      number: 12,
      labels: ['master-foo']
    })

    expect(github.issues.removeLabel).toHaveBeenCalledWith({
      owner: 'exampleuser',
      repo: 'examplerepo',
      number: 12,
      name: 'master'
    })
  })

  test('does not add new label and still removes old label when changing to an unprotected branch', async () => {
    github.repos.getBranch.mockResolvedValue({ data: { name: 'dropTheWeight', protected: false } })
    const payload = JSON.parse(JSON.stringify(fixture.payload))
    payload.pull_request.base.ref = 'dropTheWeight'

    await app.receive({ name: fixture.event, payload })

    expect(github.repos.getBranch).toHaveBeenCalledWith({
      owner: 'exampleuser',
      repo: 'examplerepo',
      branch: 'dropTheWeight'
    })
    expect(github.issues.getLabel).not.toHaveBeenCalled()
    expect(github.issues.createLabel).not.toHaveBeenCalled()
    expect(github.issues.addLabels).not.toHaveBeenCalled()
    expect(github.issues.removeLabel).toHaveBeenCalledWith({
      owner: 'exampleuser',
      repo: 'examplerepo',
      number: 12,
      name: 'master'
    })
  })

  test('ignores 404 when removing old unprotected branch label', async () => {
    const err = new Error('Label does not exist')
    err.status = 404
    github.issues.removeLabel.mockRejectedValue(err)

    await expect(app.receive({ name: fixture.event, payload: fixture.payload })).resolves.toBeDefined()
  })
})
