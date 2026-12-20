// nodebb-plugin-rainbows
// library.js

const NodeBB = module => require.main.require(module)
const user = NodeBB('./src/user')
const topics = NodeBB('./src/topics')
const plugins = NodeBB('./src/plugins')
const privileges = NodeBB('./src/privileges')
const postCache = NodeBB('./src/posts/cache')
const pubsub = NodeBB('./src/pubsub')
const Settings = NodeBB('./src/settings')
const SocketAdmin = NodeBB('./src/socket.io/admin')
const SocketPlugins = NodeBB('./src/socket.io/plugins')
const routeHelpers = NodeBB('./src/routes/helpers')
const validator = NodeBB('validator')

const RainbowVis = require('./lib/rainbowvis.js')

// name -> theme options
let themes = Object.create(null)

// Default settings
const defaultSettings = {
  themes: [
    { name: 'flutter', value: 'magenta,yellow' },
    { name: 'dashie', value: 'red,orange,yellow,green,blue,purple' },
    { name: 'sunbutt', value: 'lightblue,lightpink,lightgreen' }
  ],
  postsEnabled: 1,
  tagsEnabled: 1,
  topicsEnabled: 1,
  postsModsOnly: 0,
  topicsModsOnly: 0,
  hueModifier: 0,
  lumModifier: 40
}

// Settings object
let settings

// Capture rainbow format: -=text=- or ~[text]~(options)
const regex = /-=[^\0]+?=-|~\[[^\0]+?\]~(?:\([\w\d:,# ]*?\))?/gm

// Max topics per colorTopics socket call.
const MAX_TOPICS = 100

// Max length of text the composer dialog can preview.
const MAX_PREVIEW = 2000

exports.onLoad = async function ({ app, router }) {
  await new Promise((resolve) => {
    settings = new Settings('rainbows', '1.2.0', defaultSettings, resolve)
  })
  loadSettings()

  // Core RSS routes output raw topic titles and have no hook for them, so
  // strip the markers from the response on the way out.
  if (app) app.use(cleanFeeds)

  routeHelpers.setupAdminPageRoute(router, '/admin/plugins/rainbows', (req, res) => {
    res.render('admin/plugins/rainbows', { title: '[[rainbows:rainbows]]' })
  })

  // Keep settings in sync across NodeBB processes.
  pubsub.on(SYNC_EVENT, () => {
    reloadSettings().catch(err => console.error('[rainbows] Could not reload the settings', err))
  })

  // ACP settings sockets. NodeBB 4.17 removed sync/persist from the client
  // settings module, so the ACP page uses these instead.
  SocketAdmin.settings.getRainbows = async function () {
    return currentSettings()
  }

  SocketAdmin.settings.setRainbows = async function (socket, data) {
    await saveSettings(data && data.settings)
    return currentSettings()
  }

  SocketPlugins.rainbows = {
    // Composer dialog preview, for signed-in users only. Just escapes and
    // colours the text. Don't run it through filter:parse.raw here, or any
    // logged-in user could poke at every parser plugin through this socket.
    colorPost: async function (socket, data) {
      if (!socket.uid || socket.uid <= 0 || !enabled('postsEnabled')) throw new Error('[[error:no-privileges]]')

      const text = String(data || '')
      if (text.length > MAX_PREVIEW) throw new Error('[[error:invalid-data]]')

      return parse(validator.escape(text))
    },
    // Returns { topics: [{ tid, title }] } with coloured titles, skipping
    // topics the user can't read or that have no colours.
    colorTopics: async function (socket, data) {
      const tids = Array.isArray(data && data.tids) ? data.tids.slice(0, MAX_TOPICS) : []

      return { topics: await colorTopics(tids, socket.uid) }
    }
  }
}

const SYNC_EVENT = 'nodebb-plugin-rainbows:sync'

const SWITCHES = ['postsEnabled', 'postsModsOnly', 'tagsEnabled', 'topicsEnabled', 'topicsModsOnly']

// Theme names end up in theme:{name} options, so limit them to what the
// options regex accepts.
const THEME_NAME = /^[\w#]+$/

// Parse a numeric setting, falling back to def if it's missing or out of range.
function numberSetting (value, def, min, max) {
  const number = parseInt(value, 10)
  return Number.isNaN(number) || number < min || number > max ? def : number
}

function currentSettings () {
  const current = {}

  SWITCHES.forEach((key) => { current[key] = enabled(key) })
  current.hueModifier = numberSetting(settings.get('hueModifier'), 0, 0, 360)
  current.lumModifier = numberSetting(settings.get('lumModifier'), 40, 0, 80)
  current.themes = Object.keys(themes).map(name => ({ name, value: themes[name] }))

  return current
}

async function saveSettings (data) {
  if (!data || typeof data !== 'object') throw new Error('[[error:invalid-data]]')

  const saved = (Array.isArray(data.themes) ? data.themes : [])
    .map(theme => ({ name: String((theme && theme.name) || '').trim(), value: String((theme && theme.value) || '').trim() }))
    .filter(theme => theme.name)

  const invalid = saved.find(theme => !THEME_NAME.test(theme.name))
  if (invalid) throw new Error('[[rainbows:admin.invalid-theme-name, ' + validator.escape(invalid.name) + ']]')

  SWITCHES.forEach((key) => { settings.set(key, data[key] ? 1 : 0) })
  settings.set('hueModifier', numberSetting(data.hueModifier, 0, 0, 360))
  settings.set('lumModifier', numberSetting(data.lumModifier, 40, 0, 80))
  settings.set('themes', saved)

  await new Promise((resolve, reject) => settings.persist(err => (err ? reject(err) : resolve())))

  pubsub.publish(SYNC_EVENT, {})
}

// Re-read settings from the db.
async function reloadSettings () {
  await new Promise(resolve => settings.sync(resolve))
  loadSettings()
  // Clear the post cache so posts get re-parsed with the new settings.
  postCache.reset()
}

function loadSettings () {
  themes = Object.create(null)
  const saved = settings.get('themes')
  ;(Array.isArray(saved) ? saved : []).forEach(function (theme) {
    if (theme && theme.name) themes[theme.name] = theme.value
  })
}

async function hasPerms (uid, cid) {
  const [isAdminOrGlobalMod, isModerator] = await Promise.all([
    user.isAdminOrGlobalMod(uid),
    cid ? user.isModerator(uid, cid) : false
  ])

  return isAdminOrGlobalMod || isModerator
}

// Only allow colour names and hex codes, since this goes into a style attribute.
const isColor = value => /^(?:#[\da-f]{3,8}|[a-z]+)$/i.test(value)

// Parse one option into options. Themes are expanded recursively; `seen`
// guards against themes that reference themselves (directly or not).
function readOption (options, option, seen) {
  option = option.split(':')
  if (option.length > 1) {
    switch (option[0]) {
      case 'range':
      case 'length':
        options.range = Math.floor(parseInt(option[1]))
        options.range = options.range > -1 && options.range < 9000 ? options.range : 0
        break
      case 'theme': {
        const name = option[1]
        seen = seen || new Set()
        if (themes[name] && !seen.has(name)) {
          seen.add(name)
          String(themes[name]).replace(/ */g, '').split(',').forEach(function (val) {
            if (val !== '') {
              readOption(options, val, seen)
            }
          })
          seen.delete(name)
        }
        break
      }
      case 'bg':
      case 'bgcolor':
        if (isColor(option[1])) options.bgcolor = option[1]
        break
      default:
        break
    }
  } else {
    if (option[0] === 'mirror') {
      options.mirror = true
    } else {
      options.colors.push(option[0])
    }
  }
}

exports.adminHeader = async function (header) {
  header.plugins.push({
    route: '/plugins/rainbows',
    icon: 'fa-rainbow',
    name: '[[rainbows:rainbows]]'
  })

  return header
}

exports.composerFormatting = async function (payload) {
  if (enabled('postsEnabled')) {
    payload.options.push({ name: 'rainbows', title: '[[rainbows:rainbows]]', className: 'fa fa-rainbow' })
  }

  return payload
}

// Split a rainbow's content into html (passed through) and characters (to
// colour). A "character" is a grapheme: an emoji, a letter plus accents, or
// an entity like &amp;. Code blocks are passed through untouched, and
// whitespace is kept as-is.
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

const codeBlock = /^<(pre|code)\b[^>]*>[^\0]*?<\/\1>/i

function tokenize (content) {
  const tokens = []
  let rest = content

  while (rest.length) {
    let match

    if ((match = rest.match(/^\s+/))) {
      tokens.push({ type: 'space', text: match[0] })
    } else if ((match = rest.match(codeBlock))) {
      tokens.push({ type: 'html', text: match[0] })
    } else if ((match = rest.match(/^<[^>]*>/))) {
      tokens.push({ type: 'html', text: match[0] })
    } else if ((match = rest.match(/^&(?:#\d+|#x[\da-f]+|[a-z][\da-z]*);/i))) {
      tokens.push({ type: 'character', text: match[0] })
    } else {
      // Only segment a short slice, since a tag or entity may come next.
      const { segment } = segmenter.segment(rest.slice(0, 64))[Symbol.iterator]().next().value
      match = [segment]
      tokens.push({ type: 'character', text: segment })
    }

    rest = rest.slice(match[0].length)
  }

  return tokens
}

// Blank out tags and code blocks (keeping the same length) so markers are
// only matched in visible text.
function mask (html) {
  const blank = text => '\u0001'.repeat(text.length)

  return html
    .replace(/<(pre|code)\b[^>]*>[^\0]*?<\/\1>/gi, blank)
    .replace(/<[^>]*>/g, blank)
}

// Replace each rainbow in text with fn(rainbow). Matches come from the
// masked text, content from the real one. Build the string by hand: using
// String.replace here would expand $', $` and $& in user content (see #24).
function eachRainbow (text, fn) {
  text = String(text)

  let result = ''
  let last = 0

  for (const match of mask(text).matchAll(regex)) {
    const end = match.index + match[0].length
    result += text.slice(last, match.index) + fn(text.slice(match.index, end))
    last = end
  }

  return result + text.slice(last)
}

function parse (text) {
  if (!text) return text

  return eachRainbow(text, colour)
}

// Colour one rainbow. Returns it unchanged if there's nothing to colour.
function colour (matchedString) {
  const rainbow = new RainbowVis()

  let matchedParts
  let matchedContent
  let matchedOptions
  let characters

  let options = {
    range: 0,
    colors: [],
    bgcolor: '',
    mirror: false
  }

  if (matchedString.match(/^-=/)) {
    matchedParts = matchedString.slice(2, matchedString.length - 2)
    matchedParts = matchedParts.match(/^(?:\(([\w\d:,# ]+?)\))?([^\0]*)$/)
    matchedContent = matchedParts[2]
    matchedOptions = matchedParts[1]
  } else {
    matchedParts = matchedString.slice(1)
    matchedParts = matchedParts.match(/^\[([^\0]+?)\]~(?:\(([\w\d:,# ]*?)\))?$/)
    matchedContent = matchedParts[1]
    matchedOptions = matchedParts[2]
  }

  if (matchedOptions) {
    matchedOptions = matchedOptions.replace(/ +/g, '').split(',')

    matchedOptions.forEach(option => {
      if (option !== '') {
        readOption(options, option)
      }
    })
  }

  const tokens = tokenize(matchedContent)

  characters = tokens.filter(token => token.type === 'character').length

  if (!characters) return matchedString

  const ownColors = options.colors.length > 0

  if (!ownColors) options.colors = [ 'red', 'orange', 'gold', 'lime', 'deepskyblue', 'blue', 'blueviolet', 'magenta']
  if (options.colors.length === 1) options.colors[1] = options.colors[0]

  // mirror: red,blue -> red,blue,red
  if (options.mirror) options.colors = options.colors.concat(options.colors.slice(0, -1).reverse())

  if (options.range === 0) {
    // Stretch over the whole text. The default rainbow always shows every
    // colour, even on short text; custom colours get squeezed to fit.
    options.range = Math.max(characters, ownColors ? 2 : options.colors.length)
  } else {
    options.range = Math.max(options.range, options.colors.length)
  }

  try {
    rainbow.setSpectrumByArray(options.colors)
  } catch (e) {
    return matchedString
  }

  rainbow.setNumberRange(0, options.range - 1)

  // Wrap each run of characters separately so spans never cross tags, e.g.
  // when a rainbow spans two paragraphs or ends inside a link.
  const open = '<span class="rainbowified"' + (options.bgcolor ? ' style="background-color:' + options.bgcolor + '"' : '') + '>'

  let parsed = ''
  let offset = 0
  let inRun = false

  tokens.forEach((token) => {
    if (token.type === 'character') {
      if (!inRun) parsed += open
      inRun = true
      parsed += '<span style="color:#' + rainbow.colourAt(offset % options.range) + '">' + token.text + '</span>'
      offset++
    } else if (token.type === 'space') {
      parsed += token.text
    } else {
      if (inRun) parsed += '</span>'
      inRun = false
      parsed += token.text
    }
  })

  if (inRun) parsed += '</span>'

  return parsed
}

// Strip the markers and options from a rainbow, leaving the plain text.
function contentOf (matchedString) {
  if (matchedString.startsWith('-=')) {
    return matchedString.slice(2, -2).replace(/^\([\w\d:,# ]+?\)/, '')
  }

  return matchedString.slice(2, matchedString.lastIndexOf(']~'))
}

function remove (content) {
  if (!content) return content

  return eachRainbow(content, contentOf)
}

const usesColors = text => !!text && String(text).search(regex) !== -1

// Stored as 1/0, but older ACP versions may have saved true/false.
const enabled = (key) => {
  const value = settings.get(key)
  return value === true || value === 'true' || value === 'on' || parseInt(value, 10) === 1
}

// Whether uid can use colours in posts, signatures and chats. cid is the
// post's category, if any.
async function canColor (uid, cid) {
  if (!enabled('postsEnabled')) return false
  if (!enabled('postsModsOnly')) return true

  return await hasPerms(uid, cid)
}

// Handles chats, category/group descriptions, etc. There's no author info
// here, so the mods-only check for chats happens in parseChat. Everything
// else that comes through is written by admins or mods anyway.
exports.parseRaw = async function (content) {
  if (!usesColors(content)) return content

  return enabled('postsEnabled') ? parse(content) : remove(content)
}

// Chats already went through filter:parse.raw. If the author isn't allowed
// colours, re-parse the message with the markers stripped.
exports.parseChat = async function (data) {
  if (!data || !usesColors(data.message) || !enabled('postsModsOnly')) return data
  if (await canColor(data.fromuid)) return data

  data.parsedMessage = await plugins.hooks.fire('filter:parse.raw', remove(data.message))

  return data
}

exports.parseSignature = async function (data) {
  const userData = data && data.userData

  if (userData && usesColors(userData.signature)) {
    userData.signature = (await canColor(userData.uid)) ? parse(userData.signature) : remove(userData.signature)
  }

  return data
}

exports.parsePost = async function (data) {
  const { postData, type } = data

  if (!postData || !usesColors(postData.content)) return data

  // Raw source requested (e.g. for editing), leave the markers in.
  if (type === 'markdown') return data

  if (type === 'plaintext') {
    postData.content = remove(postData.content)
    return data
  }

  let allowed = enabled('postsEnabled')

  if (allowed && enabled('postsModsOnly')) {
    const cid = postData.cid || (postData.tid ? await topics.getTopicField(postData.tid, 'cid') : null)
    allowed = await canColor(postData.uid, cid)
  }

  postData.content = allowed ? parse(postData.content) : remove(postData.content)

  return data
}

async function canColorTitle (uid, cid) {
  if (!enabled('topicsEnabled')) return false
  if (!enabled('topicsModsOnly')) return true

  return await hasPerms(uid, cid)
}

// Coloured html for a topic title, or null if it has no colours or the
// author isn't allowed them. Titles are stored unescaped and only escaped by
// templates, and this gets inserted as html, so escape it first.
async function coloredTitle (topic) {
  if (!topic || !usesColors(topic.title)) return null
  if (!(await canColorTitle(topic.uid, topic.cid))) return null

  return parse(withEmoji(validator.escape(String(topic.title)), topic.titleEmoji))
}

// Render federated custom emoji in an escaped title, like NodeBB's
// renderShortcodeEmoji helper. The <img> tags are skipped when colouring.
function withEmoji (title, titleEmoji) {
  if (!Array.isArray(titleEmoji)) return title

  titleEmoji.forEach(({ clean, hostname } = {}) => {
    if (!clean || !hostname) return

    const code = ':' + clean + ':'
    const src = '/emoji/ap/' + encodeURIComponent(clean) + '/' + encodeURIComponent(hostname)
    const img = '<img class="not-responsive emoji" src="' + validator.escape(src) + '" title="' + validator.escape(code) + '" />'

    title = title.split(validator.escape(code)).join(img)
  })

  return title
}

async function colorTopics (tids, uid) {
  if (!enabled('topicsEnabled') || !tids.length) return []

  tids = await privileges.topics.filterTids('topics:read', tids, uid)

  const topicsData = (await topics.getTopicsFields(tids, ['tid', 'cid', 'uid', 'title', 'titleEmoji']))
    .filter(topic => topic && usesColors(topic.title))

  const colored = await Promise.all(topicsData.map(async (topic) => {
    const title = await coloredTitle(topic)
    return title ? { tid: topic.tid, title } : null
  }))

  return colored.filter(Boolean)
}

// Inline script that swaps in coloured titles on first load, before paint
// and before the client bundle loads. applyTitles in public/js/client.js
// handles ajaxify navigation after that.
const coldLoadScript = '<script>(function(){' +
  'var d=window._ajaxifyData;if(!d)return;' +
  'function put(s,h){document.querySelectorAll(s).forEach(function(e){e.innerHTML=h})}' +
  'if(d.rainbowTitle)put(\'[component="topic/title"]\',d.rainbowTitle);' +
  '(d.topics||[]).forEach(function(t){' +
  'if(t&&t.rainbowTitle)put(\'[component="category/topic"][data-tid="\'+parseInt(t.tid,10)+\'"] [component="topic/header"] a\',t.rainbowTitle)' +
  '})})()</script>'

exports.configGet = async function (data) {
  data.rainbows = {
    postsEnabled: enabled('postsEnabled'),
    postsModsOnly: enabled('postsModsOnly'),
    tagsEnabled: enabled('tagsEnabled'),
    topicsEnabled: enabled('topicsEnabled'),
    topicsModsOnly: enabled('topicsModsOnly'),
    hueModifier: numberSetting(settings.get('hueModifier'), 0, 0, 360),
    lumModifier: numberSetting(settings.get('lumModifier'), 40, 0, 80),
    // Just the names for the composer dropdown; theme colours stay server-side.
    themes: Object.keys(themes).filter(name => THEME_NAME.test(name))
  }

  return data
}

// Titles are stored with markers in them. Strip them anywhere titles leave
// the forum: notifications, emails, RSS and federated posts.

exports.cleanNotification = async function (data) {
  const notification = data && data.data

  if (notification) {
    ;['bodyShort', 'subject', 'topicTitle'].forEach((key) => {
      if (typeof notification[key] === 'string') notification[key] = remove(notification[key])
    })
  }

  return data
}

exports.cleanEmail = async function (data) {
  if (data) {
    ;['subject', 'html', 'plaintext'].forEach((key) => {
      if (typeof data[key] === 'string') data[key] = remove(data[key])
    })
  }

  return data
}

exports.cleanFederatedNote = async function (data) {
  if (data && data.object && typeof data.object.name === 'string') {
    data.object.name = remove(data.object.name)
  }

  return data
}

function cleanFeeds (req, res, next) {
  if (!/\.rss$/.test(req.path)) return next()

  const send = res.send

  res.send = function (body) {
    if (typeof body === 'string' && usesColors(body)) {
      body = body.replace(/(<title>)([^\0]*?)(<\/title>)/g, (match, open, title, close) => open + title.replace(regex, contentOf) + close)
      res.set('Content-Length', Buffer.byteLength(body))
    }

    return send.call(this, body)
  }

  next()
}

exports.renderHeader = async function (data) {
  if (data.templateData && data.templateData.browserTitle) {
    data.templateData.browserTitle = remove(data.templateData.browserTitle)
  }

  return data
}

// Strip markers from any remaining topic titles in the page data (objects
// with tid + title, or a `topic` object with a title).
function stripTitles (node, depth, isTopic) {
  if (!node || typeof node !== 'object' || depth > 8) return

  if (Array.isArray(node)) {
    node.forEach(item => stripTitles(item, depth + 1, isTopic))
    return
  }

  if (typeof node.title === 'string' && (node.tid || isTopic) && usesColors(node.title)) {
    node.title = remove(node.title)
  }

  Object.keys(node).forEach((key) => {
    if (node[key] && typeof node[key] === 'object') stripTitles(node[key], depth + 1, key === 'topic')
  })
}

// Runs on every page. Titles get their markers stripped since they're also
// used where html isn't allowed (attributes, <title>). The coloured version
// is sent as rainbowTitle (null if none) and swapped in client-side; see
// coldLoadScript and public/js/client.js.
exports.parseController = async function (data) {
  const templateData = data && data.templateData

  if (!templateData) return data

  let colored = false

  if (Array.isArray(templateData.topics)) {
    await Promise.all(templateData.topics.map(async (topic) => {
      if (!topic || !topic.title) return

      topic.rainbowTitle = await coloredTitle(topic)
      topic.title = remove(topic.title)
      colored = colored || !!topic.rainbowTitle
    }))
  }

  // Topic page
  if (templateData.tid && templateData.title) {
    templateData.rainbowTitle = await coloredTitle(templateData)
    templateData.title = remove(templateData.title)
    colored = colored || !!templateData.rainbowTitle

    if (Array.isArray(templateData.breadcrumbs)) {
      templateData.breadcrumbs.forEach((crumb) => {
        if (crumb && crumb.text) crumb.text = remove(crumb.text)
      })
    }

    // og:title etc. from the topic controller
    const metaTags = data.res && data.res.locals && data.res.locals.metaTags
    if (Array.isArray(metaTags)) {
      metaTags.forEach((tag) => {
        if (tag && typeof tag.content === 'string') tag.content = remove(tag.content)
      })
    }
  }

  // Titles also show up in teasers, profiles, search results, etc. We don't
  // colour those, but the markers still need to go.
  stripTitles(templateData, 0)

  // Only on full page loads, not API requests.
  if (colored && data.res && data.res.locals && !data.res.locals.isAPI) {
    data.res.locals.preFooter = (data.res.locals.preFooter || '') + coldLoadScript
  }

  return data
}
