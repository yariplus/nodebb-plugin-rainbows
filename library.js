// nodebb-plugin-rainbows
// library.js

const NodeBB = module => require.main.require(module)
const user = NodeBB('./src/user')
const topics = NodeBB('./src/topics')
const privileges = NodeBB('./src/privileges')
const postCache = NodeBB('./src/posts/cache')
const pubsub = NodeBB('./src/pubsub')
const Settings = NodeBB('./src/settings')
const SocketAdmin = NodeBB('./src/socket.io/admin')
const SocketPlugins = NodeBB('./src/socket.io/plugins')
const routeHelpers = NodeBB('./src/routes/helpers')
const validator = NodeBB('validator')

const RainbowVis = require('./lib/rainbowvis.js')

// name -> theme options, as saved
let themes = Object.create(null)

// name -> the theme's options with theme:name references followed
let themeOptions = Object.create(null)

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
    // Returns { topics: [{ tid, title, plain }] } for the topics with markers
    // in their titles that the user can read. title is html, coloured if the
    // author may use colours, and plain is the text without markers.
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
  if (invalid) throw new Error('[[rainbows:admin.invalid-theme-name, ' + escapeArg(invalid.name) + ']]')

  SWITCHES.forEach((key) => { settings.set(key, data[key] ? 1 : 0) })
  settings.set('hueModifier', numberSetting(data.hueModifier, 0, 0, 360))
  settings.set('lumModifier', numberSetting(data.lumModifier, 40, 0, 80))
  settings.set('themes', saved)

  await new Promise((resolve, reject) => settings.persist(err => (err ? reject(err) : resolve())))

  // The sync event below reloads the settings too, but only after a moment.
  // The caller sends the saved themes back to the ACP page, so load them now.
  loadSettings()

  pubsub.publish(SYNC_EVENT, {})
}

// Escape text for use as a translation argument, so brackets, commas and %
// in it can't add their own translations or arguments.
const escapeArg = text => validator.escape(String(text)).replace(/[[\],%]/g, char => '&#' + char.charCodeAt(0) + ';')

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

  themeOptions = Object.create(null)
  Object.keys(themes).forEach((name) => { themeOptions[name] = expandTheme(name) })
}

// Limits on how far a theme expands, so themes that refer to each other
// many times can't make every rainbow do lots of work.
const MAX_THEME_OPTIONS = 64
const MAX_THEME_STEPS = 1000

// List a theme's options, replacing theme:name with that theme's options.
// Themes that refer back to themselves (directly or not) are skipped.
function expandTheme (name) {
  const options = []
  const seen = new Set()
  let steps = 0

  const walk = (themeName) => {
    if (themes[themeName] === undefined || seen.has(themeName)) return
    seen.add(themeName)

    for (const option of String(themes[themeName]).replace(/ */g, '').split(',')) {
      if (++steps > MAX_THEME_STEPS || options.length >= MAX_THEME_OPTIONS) break
      if (option === '') continue

      const parts = option.split(':')
      if (parts.length > 1 && parts[0] === 'theme') walk(parts[1])
      else options.push(option)
    }

    seen.delete(themeName)
  }

  walk(name)

  return options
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

// RainbowVis only reads six digit hex codes and an older list of colour
// names, so turn #f00 into #ff0000 and add the name it lacks.
function gradientColour (value) {
  if (/^#[\da-f]{3}$/i.test(value)) return value.replace(/[\da-f]/gi, '$&$&')
  if (value.toLowerCase() === 'rebeccapurple') return '#663399'
  return value
}

// Most colours one rainbow can have. More would only be squeezed together.
const MAX_COLOURS = 100

// Parse one option into options.
function readOption (options, option) {
  option = option.split(':')
  if (option.length > 1) {
    switch (option[0]) {
      case 'range':
      case 'length':
        options.range = Math.floor(parseInt(option[1]))
        options.range = options.range > -1 && options.range < 9000 ? options.range : 0
        break
      case 'theme':
        ;(themeOptions[option[1]] || []).forEach(value => readOption(options, value))
        break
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
    } else if (options.colors.length < MAX_COLOURS) {
      options.colors.push(gradientColour(option[0]))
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

// Finding rainbows
//
// Everything here runs in linear time. The old version used
// /-=[^\0]+?=-|~\[[^\0]+?\]~(?:\([\w\d:,# ]*?\))?/g, which slowed to
// seconds on long text with many openers and no closers, and anyone can
// send text through filter:parse.raw (the composer preview has no limit).

const OPTION_CHAR = /[\w:,# ]/

// Find the rainbows in text, left to right: -=text=- or ~[text]~(options).
// Gives the same matches as the old regex. Each one is
// { start, end, contentStart, contentEnd, options }, where options is the
// text between the brackets, or ''. With first set, stops at the first one.
function findRainbows (text, first) {
  const found = []
  let offset = 0

  // A rainbow can't contain \0, so look at each stretch between them.
  for (const part of text.split('\0')) {
    findIn(part, offset, found, first)
    if (first && found.length) break
    offset += part.length + 1
  }

  return found
}

function findIn (text, offset, found, first) {
  let pos = 0
  let dash = true
  let tilde = true

  while (dash || tilde) {
    const a = dash ? text.indexOf('-=', pos) : -1
    const b = tilde ? text.indexOf('~[', pos) : -1
    dash = a !== -1
    tilde = b !== -1
    if (!dash && !tilde) return

    const isDash = dash && (!tilde || a < b)
    const start = isDash ? a : b
    const close = text.indexOf(isDash ? '=-' : ']~', start + 3)

    // No closer after this opener means none after any later opener of the
    // same kind either, so stop looking for that kind.
    if (close === -1) {
      if (isDash) dash = false
      else tilde = false
      continue
    }

    let end = close + 2
    let contentStart = start + 2
    let options = ''

    if (isDash) {
      // -=(options)text=-
      if (text[start + 2] === '(') {
        let i = start + 3
        while (i < close && OPTION_CHAR.test(text[i])) i++
        if (i > start + 3 && i < close && text[i] === ')') {
          options = text.slice(start + 3, i)
          contentStart = i + 1
        }
      }
    } else if (text[end] === '(') {
      // ~[text]~(options)
      let i = end + 1
      while (i < text.length && OPTION_CHAR.test(text[i])) i++
      if (text[i] === ')') {
        options = text.slice(end + 1, i)
        end = i + 1
      }
    }

    found.push({ start: offset + start, end: offset + end, contentStart: offset + contentStart, contentEnd: offset + close, options })
    if (first) return
    pos = end
  }
}

// Find the tags and code blocks in html, as [start, end] pairs in order.
// Markers are only looked for outside them, and they're passed through
// uncoloured.
function htmlRanges (html) {
  const ranges = []
  const lastGt = html.lastIndexOf('>')
  const closers = { pre: /<\/pre>/gi, code: /<\/code>/gi }
  const nextClose = { pre: -1, code: -1 }
  let nul = -1
  let pos = 0

  while (true) {
    const lt = html.indexOf('<', pos)
    // A < with no > after it isn't a tag.
    if (lt === -1 || lt > lastGt) break

    let end = html.indexOf('>', lt) + 1
    const name = codeTag(html, lt)

    if (name) {
      // The block runs to the first closing tag, unless there's a \0 first.
      // Remember where that was so the same stretch isn't searched twice.
      if (nextClose[name] !== null && nextClose[name] < end) {
        closers[name].lastIndex = end
        const match = closers[name].exec(html)
        nextClose[name] = match ? match.index : null
      }
      if (nul !== null && nul < end) {
        nul = html.indexOf('\0', end)
        if (nul === -1) nul = null
      }

      const close = nextClose[name]
      if (close !== null && (nul === null || nul > close)) end = close + name.length + 3
    }

    ranges.push([lt, end])
    pos = end
  }

  return ranges
}

function codeTag (html, at) {
  const match = /^<(pre|code)\b/i.exec(html.slice(at, at + 6))
  return match ? match[1].toLowerCase() : null
}

// Blank out the ranges (keeping the same length) so markers are only
// matched in visible text.
function mask (text, ranges) {
  let masked = ''
  let last = 0

  ranges.forEach(([start, end]) => {
    masked += text.slice(last, start) + '\u0001'.repeat(end - start)
    last = end
  })

  return masked + text.slice(last)
}

// Split a rainbow's content into html (passed through) and characters (to
// colour). A "character" is a grapheme: an emoji, a letter plus accents, or
// an entity like &amp;. Tags and code blocks come from htmlRanges, and
// whitespace is kept as-is.
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

const SPACE_OR_ENTITY = /(\s+)|&(?:#\d+|#x[\da-f]+|[a-z][\da-z]*);/gi

function tokenize (text, from, to, ranges) {
  const tokens = []
  let pos = from
  let r = 0

  while (r < ranges.length && ranges[r][1] <= from) r++

  while (pos < to) {
    if (r < ranges.length && ranges[r][0] === pos) {
      tokens.push({ type: 'html', text: text.slice(ranges[r][0], ranges[r][1]) })
      pos = ranges[r][1]
      r++
    } else {
      const next = r < ranges.length && ranges[r][0] < to ? ranges[r][0] : to
      tokenizeText(text.slice(pos, next), tokens)
      pos = next
    }
  }

  return tokens
}

// Printable ASCII other than space and &: one character per char.
const PLAIN = /^[!-%'-~]*$/

// Split text with no tags in it into whitespace and characters.
function tokenizeText (text, tokens) {
  let last = 0

  const characters = (end) => {
    const piece = text.slice(last, end)

    if (PLAIN.test(piece)) {
      for (const char of piece) tokens.push({ type: 'character', text: char })
    } else {
      for (const { segment } of segmenter.segment(piece)) tokens.push({ type: 'character', text: segment })
    }
  }

  for (const match of text.matchAll(SPACE_OR_ENTITY)) {
    if (match.index > last) characters(match.index)
    tokens.push({ type: match[1] ? 'space' : 'character', text: match[0] })
    last = match.index + match[0].length
  }

  if (text.length > last) characters(text.length)
}

// Roughly how many characters a rainbow has, without splitting it into
// tokens: everything but whitespace and masked html, counting a surrogate
// pair once. Can count a few too many, which is fine for sharing colours.
function countCharacters (masked, from, to) {
  let count = 0

  for (let i = from; i < to; i++) {
    const code = masked.charCodeAt(i)
    if (code === 1 || code === 32 || (code >= 9 && code <= 13) || (code >= 0xdc00 && code <= 0xdfff)) continue
    count++
  }

  return count
}

// Colouring
//
// Each coloured character gets its own span, so colouring can make text
// many times longer. To stop a long post (or a composer preview) from
// growing without limit, one parse writes at most MAX_SPANS spans. Long
// rainbows share each colour between a few characters to fit, and any
// rainbow that still doesn't fit is shown plain.
const MAX_SPANS = 2000

// How many colour spans to aim for when sharing colours. Leaves some room
// for the spans around each run of characters.
const SHARED_SPANS = 1500

function parse (text) {
  if (!text) return text

  text = String(text)

  const ranges = htmlRanges(text)
  const masked = mask(text, ranges)
  const rainbows = findRainbows(masked)

  if (!rainbows.length) return text

  const characters = rainbows.reduce((total, rainbow) => total + countCharacters(masked, rainbow.contentStart, rainbow.contentEnd), 0)
  const perColour = Math.max(1, Math.ceil(characters / SHARED_SPANS))

  let budget = MAX_SPANS
  let result = ''
  let last = 0
  let r = 0

  // Build the string by hand: using String.replace here would expand $',
  // $` and $& in user content (see #24).
  rainbows.forEach((rainbow) => {
    let html = text.slice(rainbow.start, rainbow.end)

    // Each run of characters between tags needs its own spans, so a rainbow
    // with more tags in it than spans left can't fit.
    let tags = 0
    while (r < ranges.length && ranges[r][0] < rainbow.start) r++
    while (r < ranges.length && ranges[r][0] < rainbow.end) { tags++; r++ }

    const prepared = budget > 0 && tags < budget ? prepare(text, rainbow, ranges) : undefined

    if (prepared !== null) {
      const coloured = prepared ? render(prepared, perColour) : null

      if (coloured && coloured.spans <= budget) {
        html = coloured.html
        budget -= coloured.spans
      } else {
        // Out of spans: show the rest plain.
        html = text.slice(rainbow.contentStart, rainbow.contentEnd)
        budget = 0
      }
    }

    result += text.slice(last, rainbow.start) + html
    last = rainbow.end
  })

  return result + text.slice(last)
}

// Read a rainbow's options and split its content into tokens. Returns null
// if there's nothing to colour or a colour isn't valid, so the rainbow is
// left as it is.
function prepare (text, rainbow, ranges) {
  const options = {
    range: 0,
    colors: [],
    bgcolor: '',
    mirror: false
  }

  rainbow.options.replace(/ +/g, '').split(',').forEach(option => {
    if (option !== '') readOption(options, option)
  })

  const tokens = tokenize(text, rainbow.contentStart, rainbow.contentEnd, ranges)
  const characters = tokens.filter(token => token.type === 'character').length

  if (!characters) return null

  const ownColors = options.colors.length > 0

  if (!ownColors) options.colors = [ 'red', 'orange', 'gold', 'lime', 'deepskyblue', 'blue', 'blueviolet', 'magenta']
  if (options.colors.length === 1) options.colors[1] = options.colors[0]

  // mirror: red,blue -> red,blue,red
  if (options.mirror) options.colors = options.colors.concat(options.colors.slice(0, -1).reverse())

  const vis = new RainbowVis()

  try {
    vis.setSpectrumByArray(options.colors)
  } catch (e) {
    return null
  }

  return { options, ownColors, tokens, characters, vis }
}

// Write the html for one rainbow, sharing each colour between perColour
// characters. Returns { html, spans }.
function render ({ options, ownColors, tokens, characters, vis }, perColour) {
  const steps = Math.ceil(characters / perColour)

  // Number of colour steps before the gradient repeats.
  let range
  if (options.range === 0) {
    // Stretch over the whole text. The default rainbow always shows every
    // colour, even on short text; custom colours get squeezed to fit.
    range = Math.max(steps, ownColors ? 2 : options.colors.length)
  } else {
    range = Math.max(Math.ceil(options.range / perColour), options.colors.length)
  }

  vis.setNumberRange(0, range - 1)

  // Wrap each run of characters separately so spans never cross tags, e.g.
  // when a rainbow spans two paragraphs or ends inside a link.
  const open = '<span class="rainbowified"' + (options.bgcolor ? ' style="background-color:' + options.bgcolor + '"' : '') + '>'

  let html = ''
  let spans = 0
  let inRun = false
  let step = -1 // colour step of the open colour span, or -1
  let space = '' // whitespace not written yet
  let offset = 0

  const closeColour = () => {
    if (step !== -1) html += '</span>'
    step = -1
  }

  tokens.forEach((token) => {
    if (token.type === 'space') {
      if (inRun) space += token.text
      else html += token.text
    } else if (token.type === 'character') {
      if (!inRun) {
        html += open
        spans++
        inRun = true
      }

      const at = Math.floor(offset / perColour)

      if (at !== step) {
        closeColour()
        html += space + '<span style="color:#' + vis.colourAt(at % range) + '">'
        spans++
        step = at
      } else {
        html += space
      }

      space = ''
      html += token.text
      offset++
    } else {
      closeColour()
      html += space
      space = ''
      if (inRun) html += '</span>'
      inRun = false
      html += token.text
    }
  })

  closeColour()
  html += space
  if (inRun) html += '</span>'

  return { html, spans }
}

// Stripping

// Whether joining a and b makes [[ or ]]. NodeBB uses those for
// translations and escapes them in titles and notifications, so taking
// markers out mustn't create new ones.
const makesBrackets = (a, b) => (a === '[' || a === ']') && a === b

// Take the markers and options out of every rainbow in text, leaving the
// plain text. html is whether text is html, in which case markers in tags
// and code are left alone. A rainbow is left whole if taking its markers out
// would join brackets into [[ or ]].
function strip (text, html) {
  if (!text) return text

  text = String(text)

  const rainbows = findRainbows(html ? mask(text, htmlRanges(text)) : text)

  let result = ''
  let last = 0

  rainbows.forEach((rainbow) => {
    const before = text.slice(last, rainbow.start)
    const content = text.slice(rainbow.contentStart, rainbow.contentEnd)
    const previous = before ? before.slice(-1) : result.slice(-1)
    const next = text.charAt(rainbow.end)

    const joinsBrackets = content
      ? makesBrackets(previous, content[0]) || makesBrackets(content.slice(-1), next)
      : makesBrackets(previous, next)

    result += before + (joinsBrackets ? text.slice(rainbow.start, rainbow.end) : content)
    last = rainbow.end
  })

  return result + text.slice(last)
}

function remove (content) {
  return strip(content, true)
}

const usesColors = text => !!text && findRainbows(String(text), true).length > 0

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

// Chats already went through filter:parse.raw, which coloured them. If the
// author isn't allowed colours, take the colour spans back out. (Stripping
// the markers and parsing again doesn't work: stripping -=-=a=-=- once
// leaves -=a=-, which would get coloured.)
exports.parseChat = async function (data) {
  if (!data || typeof data.parsedMessage !== 'string' || !usesColors(data.message) || !enabled('postsModsOnly')) return data
  if (await canColor(data.fromuid)) return data

  data.parsedMessage = uncolour(data.parsedMessage)

  return data
}

// The spans parse writes: a rainbowified span around colour spans and
// whitespace, each colour span around text only.
const rainbowSpan = /<span class="rainbowified"(?: style="background-color:#?\w+")?>((?:[^<]|<span style="color:#[\da-f]{6}">[^<]*<\/span>)*)<\/span>/g
const colourSpan = /<span style="color:#[\da-f]{6}">([^<]*)<\/span>/g

// Take the spans parse added back out of html, leaving the text.
function uncolour (html) {
  return html.replace(rainbowSpan, (match, inner) => inner.replace(colourSpan, (span, text) => text))
}

// The latest message in the chat list is plain text and isn't parsed, so
// just take the markers out.
exports.cleanTeaser = async function (data) {
  if (data && data.teaser && typeof data.teaser.content === 'string') {
    data.teaser.content = strip(data.teaser.content, false)
  }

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
  if (!tids.length) return []

  tids = await privileges.topics.filterTids('topics:read', tids, uid)

  const topicsData = (await topics.getTopicsFields(tids, ['tid', 'cid', 'uid', 'title', 'titleEmoji']))
    .filter(topic => topic && usesColors(topic.title))

  return await Promise.all(topicsData.map(async (topic) => {
    const plain = remove(topic.title)
    const title = (await coloredTitle(topic)) || withEmoji(validator.escape(plain), topic.titleEmoji)
    return { tid: topic.tid, title, plain }
  }))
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
      body = cleanFeedTitles(body)
      res.set('Content-Length', Buffer.byteLength(body))
    }

    return send.call(this, body)
  }

  next()
}

// Strip the markers from every <title> in a feed.
function cleanFeedTitles (xml) {
  let result = ''
  let pos = 0

  while (true) {
    const open = xml.indexOf('<title>', pos)
    if (open === -1) break

    const start = open + '<title>'.length
    const close = xml.indexOf('</title>', start)
    if (close === -1) break

    result += xml.slice(pos, start) + cleanFeedTitle(xml.slice(start, close))
    pos = close
  }

  return result + xml.slice(pos)
}

const CDATA_START = '<![CDATA['
const CDATA_END = ']]>'

// Feed titles are CDATA sections (the feed library splits one in two
// wherever the title has ]]> in it) or escaped text. Strip the markers from
// the text, not the XML: stripping -=]=- next to ]> would close the CDATA
// early and let the rest of the title in as markup. So unwrap the CDATA,
// strip, and wrap it again.
function cleanFeedTitle (title) {
  if (title.startsWith(CDATA_START) && title.endsWith(CDATA_END)) {
    const sections = title.slice(CDATA_START.length, -CDATA_END.length).split(CDATA_END + CDATA_START)
    if (sections.some(section => section.includes(CDATA_END))) return title

    const text = strip(sections.join(''), false)
    return CDATA_START + text.split(CDATA_END).join(']]' + CDATA_END + CDATA_START + '>') + CDATA_END
  }

  // Escaped text. Stripping can't add a < or &, so it stays escaped.
  return title.includes('<') ? title : strip(title, false)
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
