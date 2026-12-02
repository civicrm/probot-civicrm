const { Gitlab } = require('@gitbeaker/node')

const DEFAULT_GITLAB_URL = 'https://lab.civicrm.org'

function escapeRegExp (str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function normalizeGitlabUrl (url) {
  return (url || DEFAULT_GITLAB_URL).replace(/\/+$/, '')
}

function stripIgnoredBlocks (text) {
  if (!text) return ''
  return text
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, ' ')
}

function makeRef (projectPath, iid, gitlabBaseUrl) {
  const normalizedProject = projectPath.toLowerCase()
  const numericIid = parseInt(iid, 10)
  const key = `${normalizedProject}#${numericIid}`
  return {
    key,
    projectPath: normalizedProject,
    iid: numericIid,
    url: `${gitlabBaseUrl}/${normalizedProject}/-/work_items/${numericIid}`
  }
}

/**
 * Extract all unique dev/<project>#<iid> references (both shorthand and GitLab URLs)
 * from one or more text strings.
 */
function extractReferences (texts, gitlabUrl) {
  const baseUrl = normalizeGitlabUrl(gitlabUrl)
  const escapedBase = escapeRegExp(baseUrl)
  const refs = new Map()

  const urlRegex = new RegExp(
    `${escapedBase}\\/(dev\\/[a-z0-9][a-z0-9._-]*)\\/(?:-\\/)?(?:issues|work_items)\\/(\\d+)(?![0-9a-zA-Z])`,
    'gi'
  )
  const shorthandRegex = /(^|[^a-zA-Z0-9/-])(dev\/[a-z0-9][a-z0-9._-]*)#(\d+)\b/gi

  const list = Array.isArray(texts) ? texts : [texts]
  for (const rawText of list) {
    const text = stripIgnoredBlocks(rawText)
    if (!text) continue

    // Scan in textual order by finding all matches and sorting by index
    const matches = []
    let match

    urlRegex.lastIndex = 0
    while ((match = urlRegex.exec(text)) !== null) {
      matches.push({ index: match.index, projectPath: match[1], iid: match[2] })
    }

    shorthandRegex.lastIndex = 0
    while ((match = shorthandRegex.exec(text)) !== null) {
      matches.push({ index: match.index + match[1].length, projectPath: match[2], iid: match[3] })
    }

    matches.sort((a, b) => a.index - b.index)
    for (const item of matches) {
      const ref = makeRef(item.projectPath, item.iid, baseUrl)
      if (!refs.has(ref.key)) {
        refs.set(ref.key, ref)
      }
    }
  }

  return Array.from(refs.values())
}

/**
 * Extract all unique dev/<project>#<iid> references preceded by a closing keyword
 * (close/closes/closed, fix/fixes/fixed, resolve/resolves/resolved).
 */
function extractClosingReferences (texts, gitlabUrl) {
  const baseUrl = normalizeGitlabUrl(gitlabUrl)
  const escapedBase = escapeRegExp(baseUrl)
  const refs = new Map()

  const urlPattern = `${escapedBase}\\/dev\\/[a-z0-9][a-z0-9._-]*\\/(?:-\\/)?(?:issues|work_items)\\/\\d+(?![0-9a-zA-Z])(?:[?#][^\\s)\\]>]*)?`
  const mdLinkPattern = `\\[[^\\]]*\\]\\(\\s*${urlPattern}\\s*\\)`
  const shorthandPattern = 'dev\\/[a-z0-9][a-z0-9._-]*#\\d+\\b'
  const tokenPattern = `(?:${mdLinkPattern}|${urlPattern}|${shorthandPattern})`
  const closingClauseRegex = new RegExp(
    `(?:^|[^a-zA-Z0-9])(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\\s+(${tokenPattern}(?:\\s*(?:,\\s*(?:and\\s+)?|\\s+and\\s+)${tokenPattern})*)`,
    'gi'
  )

  const list = Array.isArray(texts) ? texts : [texts]
  for (const rawText of list) {
    const text = stripIgnoredBlocks(rawText)
    if (!text) continue

    let match
    closingClauseRegex.lastIndex = 0
    while ((match = closingClauseRegex.exec(text)) !== null) {
      const extracted = extractReferences(match[1], baseUrl)
      for (const ref of extracted) {
        if (!refs.has(ref.key)) {
          refs.set(ref.key, ref)
        }
      }
    }
  }

  return Array.from(refs.values())
}

/**
 * Transform raw `dev/<project>#<iid>` references in a PR body into markdown links,
 * and append links for any valid references missing from the PR body.
 */
function updatePrBodyLinks (body, validRefs, gitlabUrl) {
  const originalBody = body || ''
  if (!validRefs || validRefs.length === 0) {
    return originalBody
  }

  const baseUrl = normalizeGitlabUrl(gitlabUrl)
  const escapedBase = escapeRegExp(baseUrl)
  const validRefMap = new Map(validRefs.map(ref => [ref.key, ref]))

  // Match protected regions first so raw shorthand replacements only happen in plain text
  const tokenRegex = /(<!--[\s\S]*?-->|```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]+`|\[[^\]]*\]\([^)]*\)|<a\b[^>]*>[\s\S]*?<\/a>|https?:\/\/[^\s)>\]]+)|(^|[^a-zA-Z0-9/-])(dev\/[a-z0-9][a-z0-9._-]*#\d+)\b/gi

  let updatedBody = originalBody.replace(tokenRegex, (fullMatch, protectedBlock, prefix, rawRef) => {
    if (protectedBlock) {
      return fullMatch
    }
    const key = rawRef.toLowerCase()
    const ref = validRefMap.get(key)
    if (!ref) {
      return fullMatch
    }
    return `${prefix}[${ref.key}](${ref.url})`
  })

  // Determine which validRefs now have a clickable URL in updatedBody (outside comments/code)
  const visibleText = updatedBody
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, ' ')
    .replace(/`[^`\n]+`/g, ' ')

  const linkedKeys = new Set()
  const urlRegex = new RegExp(
    `${escapedBase}\\/(dev\\/[a-z0-9][a-z0-9._-]*)\\/(?:-\\/)?(?:issues|work_items)\\/(\\d+)(?![0-9a-zA-Z])`,
    'gi'
  )
  let match
  while ((match = urlRegex.exec(visibleText)) !== null) {
    linkedKeys.add(`${match[1].toLowerCase()}#${parseInt(match[2], 10)}`)
  }

  const missingRefs = validRefs.filter(ref => !linkedKeys.has(ref.key))
  if (missingRefs.length > 0) {
    const trailer = missingRefs.map(ref => `[${ref.key}](${ref.url})`).join('\n')
    updatedBody = updatedBody.trim()
      ? `${updatedBody.replace(/\s+$/, '')}\n\n${trailer}`
      : trailer
  }

  return updatedBody
}

function formatGithubUser (user) {
  if (!user || !user.login) return null
  const url = user.html_url || `https://github.com/${user.login}`
  return `[${user.login}](${url})`
}

function formatOpenNote (repo, pr) {
  const author = formatGithubUser(pr.user)
  const openedBy = author ? ` by ${author}` : ''
  return `A pull request related to this issue has been opened${openedBy}: [${repo.owner}/${repo.repo}#${pr.number}](${pr.html_url}) — ${pr.title}`
}

function formatCloseNote (repo, pr) {
  const author = formatGithubUser(pr.user)
  const mergedBy = formatGithubUser(pr.merged_by)
  let attribution = ''
  if (author && mergedBy && pr.user.login !== pr.merged_by.login) {
    attribution = ` (authored by ${author}, merged by ${mergedBy})`
  } else if (author) {
    attribution = ` (by ${author})`
  } else if (mergedBy) {
    attribution = ` (merged by ${mergedBy})`
  }
  return `Closed by [${repo.owner}/${repo.repo}#${pr.number}](${pr.html_url})${attribution}.`
}

function isMergePr (commitMessages = []) {
  if (!Array.isArray(commitMessages)) return false
  return commitMessages.some(msg => /^Merge pull request #\d+\b/i.test((msg || '').trim()))
}

function hasPrUrl (text, prUrl) {
  if (!text || !prUrl) return false
  const regex = new RegExp(`${escapeRegExp(prUrl)}(?!\\d)`)
  return regex.test(text)
}

async function listPrCommitMessages (context, repo, pullNumber) {
  if (!context.github || !context.github.pulls || typeof context.github.pulls.listCommits !== 'function') {
    return []
  }
  try {
    const response = await context.github.pulls.listCommits({
      owner: repo.owner,
      repo: repo.repo,
      pull_number: pullNumber,
      per_page: 100
    })
    const commits = (response && response.data) || []
    return commits
      .map(entry => entry && entry.commit && entry.commit.message)
      .filter(Boolean)
  } catch (err) {
    context.log.warn({ err }, 'Failed to fetch PR commits')
    return []
  }
}

function createGitlabClient (gitlabUrl, gitlabToken) {
  return new Gitlab({
    host: normalizeGitlabUrl(gitlabUrl),
    token: gitlabToken
  })
}

module.exports = (robot, options = {}) => {
  const getGitlabClient = options.createGitlabClient || createGitlabClient

  async function isAuthorized (context) {
    if (typeof robot.checkRepoAuthz !== 'function') {
      return true
    }
    const repo = context.repo()
    const allowed = await robot.checkRepoAuthz(repo.owner, repo.repo)
    if (!allowed) {
      robot.log.debug('Ignore unauthorized repo: ' + repo.owner + '/' + repo.repo)
    }
    return allowed
  }

  robot.on(
    ['pull_request.opened', 'pull_request.reopened', 'pull_request.edited', 'pull_request.synchronize'],
    async context => {
      if (context.payload.action === 'edited') {
        const changes = context.payload.changes || {}
        if (!changes.title && !changes.body) {
          return
        }
      }

      if (!(await isAuthorized(context))) return

      const gitlabToken = process.env.GITLAB_TOKEN
      const gitlabUrl = normalizeGitlabUrl(process.env.GITLAB_URL)
      if (!gitlabToken) {
        robot.log.warn('Skipping GitLab issue sync: GITLAB_TOKEN is not configured')
        return
      }

      const pr = context.payload.pull_request
      const repo = context.repo()
      const commitMessages = await listPrCommitMessages(context, repo, pr.number)
      if (isMergePr(commitMessages)) {
        return
      }
      const refs = extractReferences([pr.title, pr.body, ...commitMessages], gitlabUrl)
      if (refs.length === 0) {
        return
      }

      const api = getGitlabClient(gitlabUrl, gitlabToken)
      const validRefs = []

      for (const ref of refs) {
        let issue
        try {
          issue = await api.Issues.show(ref.projectPath, ref.iid)
        } catch (err) {
          robot.log.warn({ err, ref: ref.key }, 'GitLab issue not found or inaccessible')
          continue
        }

        validRefs.push(ref)

        try {
          const notes = await api.IssueNotes.all(ref.projectPath, ref.iid)
          const alreadyMentioned =
            hasPrUrl(issue && issue.description, pr.html_url) ||
            (Array.isArray(notes) && notes.some(note => hasPrUrl(note && note.body, pr.html_url)))

          if (!alreadyMentioned) {
            await api.IssueNotes.create(ref.projectPath, ref.iid, formatOpenNote(repo, pr))
          }
        } catch (err) {
          robot.log.error({ err, ref: ref.key }, 'Failed to post PR reference note to GitLab')
        }
      }

      if (validRefs.length > 0 && context.github.pulls && typeof context.github.pulls.update === 'function') {
        const currentBody = pr.body || ''
        const updatedBody = updatePrBodyLinks(currentBody, validRefs, gitlabUrl)
        if (updatedBody !== currentBody) {
          try {
            await context.github.pulls.update({
              owner: repo.owner,
              repo: repo.repo,
              pull_number: pr.number,
              body: updatedBody
            })
          } catch (err) {
            robot.log.error({ err }, 'Failed to update PR body with GitLab issue links')
          }
        }
      }
    }
  )

  robot.on('pull_request.closed', async context => {
    const pr = context.payload.pull_request
    if (!pr || !pr.merged) {
      return
    }

    if (!(await isAuthorized(context))) return

    const gitlabToken = process.env.GITLAB_TOKEN
    const gitlabUrl = normalizeGitlabUrl(process.env.GITLAB_URL)
    if (!gitlabToken) {
      robot.log.warn('Skipping GitLab issue close: GITLAB_TOKEN is not configured')
      return
    }

    const repo = context.repo()
    const commitMessages = await listPrCommitMessages(context, repo, pr.number)
    if (isMergePr(commitMessages)) {
      return
    }
    const closingRefs = extractClosingReferences([pr.title, pr.body, ...commitMessages], gitlabUrl)
    if (closingRefs.length === 0) {
      return
    }

    const api = getGitlabClient(gitlabUrl, gitlabToken)

    for (const ref of closingRefs) {
      let issue
      try {
        issue = await api.Issues.show(ref.projectPath, ref.iid)
      } catch (err) {
        robot.log.warn({ err, ref: ref.key }, 'GitLab issue not found or inaccessible when closing')
        continue
      }

      if (!issue || issue.state === 'closed') {
        continue
      }

      try {
        await api.IssueNotes.create(ref.projectPath, ref.iid, formatCloseNote(repo, pr))
        await api.Issues.edit(ref.projectPath, ref.iid, { state_event: 'close' })
      } catch (err) {
        robot.log.error({ err, ref: ref.key }, 'Failed to close GitLab issue')
      }
    }
  })
}

module.exports.extractReferences = extractReferences
module.exports.extractClosingReferences = extractClosingReferences
module.exports.updatePrBodyLinks = updatePrBodyLinks
module.exports.hasPrUrl = hasPrUrl
module.exports.isMergePr = isMergePr
