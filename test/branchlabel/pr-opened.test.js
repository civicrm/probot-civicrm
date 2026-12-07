const { Application } = require('probot')
const plugin = require('../../lib/branchlabel-plugin')
const fixture = require('../fixtures/pull_request.opened')

describe('branchlabel-plugin pull_request.opened', () => {
  let app
  let github

  beforeEach(() => {
    app = new Application({ githubToken: 'test-gh-token' })
    app.checkRepoAuthz = async (owner) => owner === 'exampleuser'
    app.load(plugin)

    github = {
      repos: {
        getBranch: jest.fn().mockResolvedValue({ data: { name: 'master', protected: true } })
      },
      issues: {
        getLabel: jest.fn().mockResolvedValue({}),
        createLabel: jest.fn().mockResolvedValue({}),
        addLabels: jest.fn().mockResolvedValue({})
      }
    }

    app.auth = () => Promise.resolve(github)
  })

  test('adds a label on a new PR targeting a protected branch', async () => {
    await app.receive({ name: fixture.event, payload: fixture.payload })

    expect(github.repos.getBranch).toHaveBeenCalledWith({
      owner: 'exampleuser',
      repo: 'examplerepo',
      branch: 'master'
    })

    expect(github.issues.getLabel).toHaveBeenCalledWith({
      owner: 'exampleuser',
      repo: 'examplerepo',
      name: 'master'
    })

    expect(github.issues.addLabels).toHaveBeenCalledWith({
      owner: 'exampleuser',
      repo: 'examplerepo',
      number: 6,
      labels: ['master']
    })
  })

  test('does not add a label on a new PR targeting an unprotected branch', async () => {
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
  })
})
