const { Gitlab } = require('@gitbeaker/node')

const DEFAULT_GITLAB_URL = 'https://lab.civicrm.org'
const CIVICRM_RELEASE_REPOS = new Set([
  'civicrm-core',
  'civicrm-packages',
  'civicrm-backdrop',
  'civicrm-drupal',
  'civicrm-drupal-8',
  'civicrm-wordpress',
  'civicrm-joomla'
])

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
    `(?:^|[^a-zA-Z0-9])(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)(?:\\s+(?:issue|work[- ]?item|ticket|bug))?:?\\s+(${tokenPattern}(?:\\s*(?:,\\s*(?:and\\s+)?|\\s+and\\s+)${tokenPattern})*)`,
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

function normalizeCoreBranch (baseRef) {
  return (baseRef || '').trim().replace(/^\d+\.x-/, '')
}

function resolveTargetVersionFromXml (xmlContent) {
  if (!xmlContent) return null
  const versionMatch = /<version_no>\s*([^<\s]+)\s*<\/version_no>/i.exec(xmlContent)
  if (!versionMatch) return null
  const versionNo = versionMatch[1]

  const preReleaseMatch = /^(\d+)\.(\d+)\.(?:alpha|beta|rc)\d*$/i.exec(versionNo)
  if (preReleaseMatch) {
    return `${preReleaseMatch[1]}.${preReleaseMatch[2]}.0`
  }

  const stableMatch = /^(\d+)\.(\d+)\.(\d+)$/.exec(versionNo)
  if (stableMatch) {
    const releaseDateMatch = /<releaseDate>\s*([^<]*?)\s*<\/releaseDate>/i.exec(xmlContent)
    const releaseDate = releaseDateMatch ? releaseDateMatch[1] : ''
    if (!releaseDate || /unreleased/i.test(releaseDate)) {
      return `${stableMatch[1]}.${stableMatch[2]}.${stableMatch[3]}`
    }
    return `${stableMatch[1]}.${stableMatch[2]}.${parseInt(stableMatch[3], 10) + 1}`
  }

  return null
}

function parseVersion (versionStr) {
  const match = /^(\d+)\.(\d+)(?:\.(\d+))?$/.exec((versionStr || '').trim())
  if (!match) return null
  return [
    parseInt(match[1], 10),
    parseInt(match[2], 10),
    match[3] !== undefined ? parseInt(match[3], 10) : 0
  ]
}

function compareVersions (a, b) {
  const va = parseVersion(a)
  const vb = parseVersion(b)
  if (!va || !vb) return null
  for (let i = 0; i < 3; i++) {
    if (va[i] !== vb[i]) return va[i] - vb[i]
  }
  return 0
}

function shouldUpdateMilestone (issue, targetVersion) {
  if (!issue || !targetVersion) return false
  const currentTitle = issue.milestone && issue.milestone.title ? issue.milestone.title.trim() : ''
  if (!currentTitle) return true
  const cmp = compareVersions(targetVersion, currentTitle)
  return cmp !== null && cmp < 0
}

function extractPortedPrNumbers (pr, repo) {
  if (!pr) return []
  const nums = new Set()
  const shortRegex = /\b(?:back)?port(?:\s+of)?\s+#(\d+)\b/gi
  const urlRegex = repo && repo.owner && repo.repo
    ? new RegExp(`\\b(?:back)?port(?:\\s+of)?\\s+https?:\\/\\/github\\.com\\/${escapeRegExp(repo.owner)}\\/${escapeRegExp(repo.repo)}\\/pull\\/(\\d+)(?!\\d)`, 'gi')
    : null

  for (const rawText of [pr.title, pr.body]) {
    const text = stripIgnoredBlocks(rawText)
    if (!text) continue
    let match
    shortRegex.lastIndex = 0
    while ((match = shortRegex.exec(text)) !== null) {
      const n = parseInt(match[1], 10)
      if (n && n !== pr.number) nums.add(n)
    }
    if (urlRegex) {
      urlRegex.lastIndex = 0
      while ((match = urlRegex.exec(text)) !== null) {
        const n = parseInt(match[1], 10)
        if (n && n !== pr.number) nums.add(n)
      }
    }
  }
  return Array.from(nums)
}

async function listPortedPrTexts (context, repo, pr) {
  const portedNumbers = extractPortedPrNumbers(pr, repo)
  if (
    portedNumbers.length === 0 ||
    !context.github ||
    !context.github.pulls ||
    typeof context.github.pulls.get !== 'function'
  ) {
    return []
  }

  const texts = []
  for (const pullNumber of portedNumbers) {
    try {
      const response = await context.github.pulls.get({
        owner: repo.owner,
        repo: repo.repo,
        pull_number: pullNumber
      })
      const sourcePr = response && response.data
      if (sourcePr) {
        if (sourcePr.title) texts.push(sourcePr.title)
        if (sourcePr.body) texts.push(sourcePr.body)
      }
    } catch (err) {
      context.log.warn({ err, pullNumber }, 'Failed to fetch source PR for port')
    }
  }
  return texts
}

async function resolvePrTargetVersion (context, repo, pr) {
  const getContents = context && context.github && context.github.repos &&
    (context.github.repos.getContents || context.github.repos.getContent)
  if (
    !pr ||
    !pr.base ||
    !pr.base.ref ||
    !repo ||
    !CIVICRM_RELEASE_REPOS.has(repo.repo) ||
    typeof getContents !== 'function'
  ) {
    return null
  }

  const coreBranch = normalizeCoreBranch(pr.base.ref)
  if (!coreBranch) return null

  const versionOwner = repo.repo === 'civicrm-core' ? repo.owner : 'civicrm'
  try {
    const response = await getContents({
      owner: versionOwner,
      repo: 'civicrm-core',
      path: 'xml/version.xml',
      ref: coreBranch
    })
    const encoded = response && response.data && response.data.content
    if (!encoded) return null
    const xml = Buffer.from(encoded, 'base64').toString('utf8')
    return resolveTargetVersionFromXml(xml)
  } catch (err) {
    context.log.warn({ err, coreBranch }, 'Failed to resolve target CiviCRM version from xml/version.xml')
    return null
  }
}

async function findOrCreateMilestoneId (api, projectPath, versionTitle, cache) {
  const groupPath = projectPath.split('/')[0]
  const cacheKey = `${groupPath}:${versionTitle}`
  if (cache.has(cacheKey)) {
    return cache.get(cacheKey)
  }

  const milestones = await api.ProjectMilestones.all(projectPath, {
    title: versionTitle,
    includeParentMilestones: true
  })
  const existing = Array.isArray(milestones)
    ? milestones.find(m => m && m.title === versionTitle)
    : null
  if (existing && existing.id) {
    cache.set(cacheKey, existing.id)
    return existing.id
  }

  const created = await api.GroupMilestones.create(groupPath, versionTitle)
  const createdId = created && created.id ? created.id : null
  if (createdId) {
    cache.set(cacheKey, createdId)
  }
  return createdId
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
      const portedTexts = await listPortedPrTexts(context, repo, pr)
      const refs = extractReferences([pr.title, pr.body, ...commitMessages, ...portedTexts], gitlabUrl)
      if (refs.length === 0) {
        return
      }

      const closingRefKeys = new Set(
        extractClosingReferences([pr.title, pr.body, ...commitMessages, ...portedTexts], gitlabUrl).map(r => r.key)
      )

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

        if (closingRefKeys.has(ref.key)) {
          const hasLabel = Array.isArray(issue && issue.labels) && issue.labels.includes('has-pull-request')
          if (!hasLabel) {
            try {
              await api.Issues.edit(ref.projectPath, ref.iid, { add_labels: 'has-pull-request' })
            } catch (err) {
              robot.log.error({ err, ref: ref.key }, 'Failed to add has-pull-request label to GitLab issue')
            }
          }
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
    const portedTexts = await listPortedPrTexts(context, repo, pr)
    const closingRefs = extractClosingReferences([pr.title, pr.body, ...commitMessages, ...portedTexts], gitlabUrl)
    if (closingRefs.length === 0) {
      return
    }

    const targetVersion = await resolvePrTargetVersion(context, repo, pr)
    const milestoneCache = new Map()
    const api = getGitlabClient(gitlabUrl, gitlabToken)

    for (const ref of closingRefs) {
      let issue
      try {
        issue = await api.Issues.show(ref.projectPath, ref.iid)
      } catch (err) {
        robot.log.warn({ err, ref: ref.key }, 'GitLab issue not found or inaccessible when closing')
        continue
      }

      if (!issue) {
        continue
      }

      const needsClose = issue.state !== 'closed'
      const needsMilestone = shouldUpdateMilestone(issue, targetVersion)
      if (!needsClose && !needsMilestone) {
        continue
      }

      let milestoneId = null
      if (needsMilestone) {
        try {
          milestoneId = await findOrCreateMilestoneId(api, ref.projectPath, targetVersion, milestoneCache)
        } catch (err) {
          robot.log.error({ err, ref: ref.key, targetVersion }, 'Failed to resolve or create GitLab milestone')
        }
      }

      try {
        if (needsClose) {
          await api.IssueNotes.create(ref.projectPath, ref.iid, formatCloseNote(repo, pr))
          const editParams = { state_event: 'close' }
          if (milestoneId) {
            editParams.milestone_id = milestoneId
          }
          await api.Issues.edit(ref.projectPath, ref.iid, editParams)
        } else if (milestoneId) {
          await api.Issues.edit(ref.projectPath, ref.iid, { milestone_id: milestoneId })
        }
      } catch (err) {
        robot.log.error({ err, ref: ref.key }, 'Failed to close or update milestone on GitLab issue')
      }
    }
  })
}

module.exports.extractReferences = extractReferences
module.exports.extractClosingReferences = extractClosingReferences
module.exports.updatePrBodyLinks = updatePrBodyLinks
module.exports.hasPrUrl = hasPrUrl
module.exports.isMergePr = isMergePr
module.exports.resolveTargetVersionFromXml = resolveTargetVersionFromXml
module.exports.compareVersions = compareVersions
module.exports.shouldUpdateMilestone = shouldUpdateMilestone
module.exports.extractPortedPrNumbers = extractPortedPrNumbers
