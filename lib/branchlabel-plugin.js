/**
 * The branchlabel plugin applies a label to PRs targeting a protected base branch.
 */
module.exports = (robot) => {
  async function isProtectedBranch (context, branchName) {
    const repo = context.repo()
    try {
      const res = await context.github.repos.getBranch({ ...repo, branch: branchName })
      return Boolean(res && res.data && res.data.protected)
    } catch (err) {
      if (err.status === 404 || err.code === 404) {
        return false
      }
      throw err
    }
  }

  async function findCreateLabel (context, labelName, defaultColor) {
    const repo = context.repo()

    try {
      await context.github.issues.getLabel({ ...repo, name: labelName })
    } catch (err) {
      if (err.status !== 404 && err.code !== 404) throw err
      robot.log.info('Creating label "' + labelName + '" on "' + repo.owner + '/' + repo.repo + '"')
      await context.github.issues.createLabel({ ...repo, name: labelName, color: defaultColor })
    }
  }

  robot.on(['pull_request.opened', 'pull_request.reopened'], async context => {
    const repo = context.repo()

    const repoAuthz = await robot.checkRepoAuthz(repo.owner, repo.repo)
    if (!repoAuthz) {
      robot.log.debug('Ignore unauthorized repo: ' + repo.owner + '/' + repo.repo)
      return
    }
    // TODO: some kind of opt-in

    const labelName = context.payload.pull_request.base.ref
    if (!await isProtectedBranch(context, labelName)) {
      robot.log.debug('Ignore unprotected base branch "' + labelName + '" on "' + repo.owner + '/' + repo.repo + '"')
      return
    }

    await findCreateLabel(context, labelName, 'ededed')
    return context.github.issues.addLabels(context.issue({
      labels: [labelName]
    }))
  })

  robot.on(['pull_request.edited'], async context => {
    if (!context.payload.changes || !context.payload.changes.base || !context.payload.changes.base.ref) return
    const repo = context.repo()

    const repoAuthz = await robot.checkRepoAuthz(repo.owner, repo.repo)
    if (!repoAuthz) {
      robot.log.debug('Ignore unauthorized repo: ' + repo.owner + '/' + repo.repo)
      return
    }
    // TODO: some kind of opt-in

    const labelName = context.payload.pull_request.base.ref
    if (await isProtectedBranch(context, labelName)) {
      await findCreateLabel(context, labelName, 'ededed')
      await context.github.issues.addLabels(context.issue({
        labels: [labelName]
      }))
    }

    try {
      return await context.github.issues.removeLabel(context.issue({
        name: context.payload.changes.base.ref.from
      }))
    } catch (err) {
      if (err.status !== 404 && err.code !== 404) throw err
    }
  })
}
