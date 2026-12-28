// nodebb-plugin-rainbows
// library.js

const NodeBB = module => require.main.require(module)
const db = NodeBB('./src/database')
const meta = NodeBB('./src/meta')
const user = NodeBB('./src/user')
const topics = NodeBB('./src/topics')
const posts = NodeBB('./src/posts')
const groups = NodeBB('./src/groups')
const messaging = NodeBB('./src/messaging')
const privileges = NodeBB('./src/privileges')
const plugins = NodeBB('./src/plugins')
const postCache = NodeBB('./src/posts/cache')
const pubsub = NodeBB('./src/pubsub')
const SocketPlugins = NodeBB('./src/socket.io/plugins')
const routeHelpers = NodeBB('./src/routes/helpers')
const slugify = NodeBB('./src/slugify')
const nconf = NodeBB('nconf')
const validator = NodeBB('validator')

const RainbowVis = require('./lib/rainbowvis.js')
const { isColor, isRainbowColour, findRainbows, mask, stripMarkers, stripText, stripMarkdown } = require('./lib/markers.js')

// name -> theme options, as saved
let themes = Object.create(null)

// name -> the theme's options with theme:name references followed
let themeOptions = Object.create(null)

const SWITCHES = ['postsEnabled', 'postsModsOnly', 'tagsEnabled', 'topicsEnabled', 'topicsModsOnly']

// Default settings, as the ACP form saves them. themes is a JSON list.
const defaultSettings = {
  themes: JSON.stringify([
    { name: 'flutter', value: 'magenta,yellow' },
    { name: 'dashie', value: 'red,orange,yellow,green,blue,purple' },
    { name: 'sunbutt', value: 'lightblue,lightpink,lightgreen' }
  ]),
  postsEnabled: 'on',
  tagsEnabled: 'on',
  topicsEnabled: 'on',
  postsModsOnly: 'off',
  topicsModsOnly: 'off',
  hueModifier: '0',
  lumModifier: '40'
}

// Whether this is NodeBB 4.0 to 4.13
let translatesPages = false

// The switches (true/false) and modifiers (numbers) in use
let settings = {}

// Max topics per colorTopics socket call.
const MAX_TOPICS = 100

// Max length of the html of a chat message in a notification about a flag, as
// in NodeBB.
const MAX_FLAGGED = 500

// Max length of text the composer dialog can preview.
const MAX_PREVIEW = 2000

exports.onLoad = async function ({ app, router }) {
  await migrateSettings()
  await loadSettings()
  runBeforeLinkPreview()

  const [major, minor] = String(nconf.get('version')).split('.').map(Number)
  translatesPages = major === 4 && minor < 14

  // A few places in NodeBB send titles as saved and have no hook for them, so
  // strip the markers from the response on the way out.
  if (app) app.use(cleanResponses)

  routeHelpers.setupAdminPageRoute(router, '/admin/plugins/rainbows', (req, res) => {
    res.render('admin/plugins/rainbows', { title: '[[rainbows:rainbows]]' })
  })

  // NodeBB publishes this to every process when the settings are saved.
  pubsub.on('action:settings.set.rainbows', () => {
    reloadSettings().catch(err => console.error('[rainbows] Could not reload the settings', err))
  })

  SocketPlugins.rainbows = {
    // Composer dialog preview. Forums can let guests post, so they can use it
    // too. Just escapes and colours the text. Don't run it through
    // filter:parse.raw here, or anyone could poke at every parser plugin
    // through this socket.
    colorPost: async function (socket, data) {
      if (!enabled('postsEnabled')) throw new Error('[[error:no-privileges]]')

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

// Whether nodebb-plugin-link-preview is in use
let linkPreviews = false

// nodebb-plugin-link-preview, which comes with NodeBB, turns a link on its own
// line into a preview. If it has to fetch the page first, it later takes the
// post as it was when its own hook ran, and saves that and sends it to
// everyone reading the topic. Our hook runs after it, so the markers came back.
// So go right before it, and have both run after the others of its priority,
// like mentions, but still before NodeBB's own hook, which cleans the html.
function runBeforeLinkPreview () {
  const hooks = plugins.loadedHooks['filter:parse.post'] || []
  const preview = hooks.find(hook => hook.id === 'nodebb-plugin-link-preview')
  const rainbows = hooks.find(hook => hook.id === 'nodebb-plugin-rainbows' && hook.priority === 100)

  linkPreviews = !!(preview && rainbows)
  if (!linkPreviews || hooks.indexOf(rainbows) < hooks.indexOf(preview)) return

  const others = hooks.filter(hook => hook !== preview && hook !== rainbows)
  const next = others.findIndex(hook => hook.priority > preview.priority || (hook.id === 'core' && hook.priority === preview.priority))

  others.splice(next === -1 ? others.length : next, 0, rainbows, preview)
  plugins.loadedHooks['filter:parse.post'] = others
}

// Fill in the defaults for anything not saved yet, here and in the ACP form.
exports.getSettings = async function (data) {
  if (data.plugin === 'rainbows') data.values = { ...defaultSettings, ...data.values }

  return data
}

// Versions up to 2.1.0 kept all settings as JSON in one field, _, next to a
// version, v. Move them to a field each. If those fields are already there
// they're newer than the JSON, so never overwrite them.
async function migrateSettings () {
  const saved = await db.getObject('settings:rainbows')
  if (!saved || !saved._) return

  if (saved.postsEnabled === undefined) {
    const old = parseJSON(saved._) || {}
    const values = {}

    // The name of tagsEnabled up to 1.3.1
    if (old.tagsEnabled === undefined) old.tagsEnabled = old.rainbowifyTags

    SWITCHES.forEach((key) => { if (old[key] !== undefined) values[key] = isOn(old[key]) ? 'on' : 'off' })
    if (old.hueModifier !== undefined) values.hueModifier = String(readHue(old.hueModifier))
    if (old.lumModifier !== undefined) values.lumModifier = String(readLum(old.lumModifier))
    if (old.themes && typeof old.themes === 'object') values.themes = JSON.stringify(readThemes(old.themes))

    await meta.settings.set('rainbows', { ...defaultSettings, ...values }, true)
  }

  await db.deleteObjectFields('settings:rainbows', ['_', 'v'])
}

// Themes are a list of { name, value }. Up to 1.3.1 they were a list of
// 'name=value' texts, and 1.4 and 1.5 could save them as { name: value }.
function readThemes (saved) {
  if (!Array.isArray(saved)) return Object.keys(saved).map(name => ({ name, value: saved[name] }))

  return saved.map((theme) => {
    if (typeof theme !== 'string') return theme

    const at = theme.indexOf('=')
    return at > 0 ? { name: theme.slice(0, at).trim(), value: theme.slice(at + 1).trim() } : null
  }).filter(Boolean)
}

function parseJSON (text) {
  try {
    return JSON.parse(text)
  } catch (err) {
    return null
  }
}

// Theme names end up in theme:{name} options, so limit them to what the
// options regex accepts.
const THEME_NAME = /^[\w#]+$/

// Parse a numeric setting, falling back to def if it's missing or out of range.
function numberSetting (value, def, min, max) {
  const number = parseInt(value, 10)
  return Number.isNaN(number) || number < min || number > max ? def : number
}

const readHue = value => numberSetting(value, 0, 0, 360)
const readLum = value => numberSetting(value, 40, 0, 80)

// Re-read settings after a save.
async function reloadSettings () {
  await loadSettings()
  // Clear the post cache so posts get re-parsed with the new settings.
  postCache.reset()
}

// Checkboxes are saved as on/off. Older versions used 1/0 or true/false.
const isOn = value => value === 'on' || value === true || value === 'true' || parseInt(value, 10) === 1

async function loadSettings () {
  const saved = await meta.settings.get('rainbows')

  settings = {
    hueModifier: readHue(saved.hueModifier),
    lumModifier: readLum(saved.lumModifier)
  }
  SWITCHES.forEach((key) => { settings[key] = isOn(saved[key]) })

  const savedThemes = parseJSON(saved.themes)
  themes = Object.create(null)
  ;(Array.isArray(savedThemes) ? savedThemes : []).forEach(function (theme) {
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
      if (parts.length > 1 && parts[0].toLowerCase() === 'theme') walk(parts[1])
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

async function isAnyMod (uid) {
  return (await hasPerms(uid)) || (await user.isModeratorOfAnyCategory(uid))
}

// Posts are cached with or without their colours. When only moderators may
// use them, that has to be redone once somebody becomes or stops being one,
// or a post gets another author or goes to a category with other moderators.
// NodeBB 4.17 renamed the global moderators.
const MOD_GROUP = /^(?:administrators|Global Moderators|global-moderators|cid:.+:privileges:(?:groups:)?moderate)$/

exports.onGroupChange = async function (data) {
  if (!enabled('postsEnabled') || !enabled('postsModsOnly')) return

  const names = [].concat((data && data.groupNames) || (data && data.groupName) || [])
  if (names.some(name => MOD_GROUP.test(name)) || await areModGroups(names)) postCache.reset()
}

// Whether any of the groups moderates a category.
async function areModGroups (names) {
  names = names.filter(name => !groups.isPrivilegeGroup(name))
  if (!names.length) return false

  const cids = await db.getSortedSetRange('categories:cid', 0, -1)
  const keys = cids.map(cid => `group:cid:${cid}:privileges:groups:moderate:members`)
  const found = await Promise.all(names.map(name => db.isMemberOfSortedSets(keys, name)))

  return found.some(list => list.some(Boolean))
}

// A topic or post was moved, a post got another owner, or a group was deleted.
exports.onModsMayDiffer = async function () {
  if (enabled('postsEnabled') && enabled('postsModsOnly')) postCache.reset()
}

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
    switch (option[0].toLowerCase()) {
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
    if (option[0].toLowerCase() === 'mirror') {
      options.mirror = true
    } else if (options.colors.length < MAX_COLOURS && isRainbowColour(option[0])) {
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
  // NodeBB 4.0 doesn't say who the buttons are for, so show it to everyone there.
  const allowed = enabled('postsEnabled') &&
    (!enabled('postsModsOnly') || payload.uid === undefined || await isAnyMod(payload.uid))

  if (allowed) {
    payload.options.push({ name: 'rainbows', title: '[[rainbows:rainbows]]', className: 'fa fa-rainbow' })
  }

  return payload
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

// Split a rainbow's content into html (passed through) and characters (to
// colour). A "character" is a grapheme: an emoji, a letter plus accents, or
// an entity like &amp;. Tags and code blocks come from htmlRanges, and
// whitespace is kept as-is.
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

const SPACE_OR_ENTITY = /(\s+)|&(?:#\d+|#x[\da-f]+|[a-z][\da-z]*);/gi

// r is the index of a range at or before from.
function tokenize (text, from, to, ranges, r) {
  const tokens = []
  let pos = from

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

// In -=https://example.com/page=- the parser that makes links takes the =- as
// part of the address, which breaks the link. Move it to after the link.
function freeLinks (text) {
  if (!text.includes('=-</a>')) return text

  let result = ''
  let last = 0

  findRainbows(mask(text, htmlRanges(text))).forEach(({ start, contentEnd, end }) => {
    if (!text.startsWith('=-</a>', contentEnd)) return

    const open = text.lastIndexOf('<', contentEnd)
    const gt = text.indexOf('>', open)
    const tag = text.slice(open, gt + 1)
    const label = text.slice(gt + 1, contentEnd)

    // Only links made from a bare address that's all inside the rainbow
    if (start > open || !/^<a\s[^>]*\bhref="[^"]*=-"/i.test(tag) || /\s/.test(label)) return

    result += text.slice(last, open) + tag.replace(/(\bhref="[^"]*)=-"/i, '$1"') + label + '</a>=-'
    last = end + '</a>'.length
  })

  return result + text.slice(last)
}

function parse (text) {
  if (!text) return text

  text = freeLinks(String(text))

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
    const firstRange = r
    while (r < ranges.length && ranges[r][0] < rainbow.end) { tags++; r++ }

    const fits = budget > 0 && tags < budget
    const prepared = fits ? prepare(text, rainbow, ranges, firstRange) : undefined

    if (prepared !== null) {
      const coloured = prepared ? render(prepared, perColour) : null

      if (coloured && coloured.spans <= budget) {
        html = coloured.html
        // A link that's all of the rainbow stays a coloured link. Without
        // something before it, it would be replaced by a preview.
        if (linkPreviews && ONLY_LINK.test(text.slice(rainbow.contentStart, rainbow.contentEnd))) html = '<span class="rainbowified"></span>' + html
        budget -= coloured.spans
      } else {
        html = text.slice(rainbow.contentStart, rainbow.contentEnd)
        // Out of spans: show the rest plain too.
        if (prepared || !fits) budget = 0
      }
    }

    result += text.slice(last, rainbow.start) + html
    last = rainbow.end
  })

  return result + text.slice(last)
}

const ONLY_LINK = /^\s*<a\s[^>]*>[^<]*<\/a>\s*$/i

// Tags that show something without any text in them, like emoji, and code.
const VISIBLE_TAG = /^<(?:img|picture|video|audio|iframe|embed|object|svg|code|pre)\b/i

// Read a rainbow's options and split its content into tokens. Returns null
// if it's empty, so the rainbow is left as it is, or undefined if there's
// something in it but no text to colour, like an emoji, so that only its
// markers are taken out.
function prepare (text, rainbow, ranges, r) {
  const options = {
    range: 0,
    colors: [],
    bgcolor: '',
    mirror: false
  }

  rainbow.options.replace(/ +/g, '').split(',').forEach(option => {
    if (option !== '') readOption(options, option)
  })

  const tokens = tokenize(text, rainbow.contentStart, rainbow.contentEnd, ranges, r)
  const characters = tokens.filter(token => token.type === 'character').length

  if (!characters) return tokens.some(token => token.type === 'html' && VISIBLE_TAG.test(token.text)) ? undefined : null

  const ownColors = options.colors.length > 0

  if (!ownColors) options.colors = ['red', 'orange', 'gold', 'lime', 'deepskyblue', 'blue', 'blueviolet', 'magenta']
  if (options.colors.length === 1) options.colors[1] = options.colors[0]

  // mirror: red,blue -> red,blue,red
  if (options.mirror) options.colors = options.colors.concat(options.colors.slice(0, -1).reverse())

  const vis = new RainbowVis().setSpectrumByArray(options.colors)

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

// Take the markers out of html, except in tags and code.
function remove (html) {
  if (!html) return html

  html = freeLinks(String(html))

  return stripMarkers(html, mask(html, htmlRanges(html)))
}

const usesColors = text => !!text && findRainbows(String(text), true).length > 0

const enabled = key => settings[key] === true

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

// The latest message in the chat list isn't parsed, so just take the markers
// out.
exports.cleanTeaser = async function (data) {
  if (data && data.teaser && typeof data.teaser.content === 'string') {
    data.teaser.content = stripMarkdown(data.teaser.content)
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

// The text of a post for topic lists and digests. This runs before NodeBB's own
// hook, which takes the tags out, so that code can still be told apart.
exports.cleanPlaintext = async function (data) {
  if (data.type === 'plaintext' && data.postData) data.postData.content = remove(data.postData.content)

  return data
}

exports.parsePost = async function (data) {
  const { postData, type } = data

  if (!postData || !usesColors(postData.content)) return data

  // Raw source requested (e.g. for editing), leave the markers in.
  if (type === 'markdown') return data

  // Done in cleanPlaintext. Any markers left are code.
  if (type === 'plaintext') return data

  // NodeBB takes styles out of posts it sends to other servers, so colouring
  // those would only leave a useless span around every letter.
  if (/^activitypub\./.test(type)) {
    postData.content = remove(postData.content)
    return data
  }

  let allowed = enabled('postsEnabled')

  if (allowed && enabled('postsModsOnly')) {
    allowed = await canColor(postData.uid, await getCid(postData))
  }

  postData.content = allowed ? parse(postData.content) : remove(postData.content)

  return data
}

// Up to 4.13 NodeBB translates its pages, so it escapes [[ and ]] in posts. It
// can't see them with spans in between, but some pages take the spans out later.
// So escape those here. This runs after the hook that NodeBB cleans html in,
// since that turns entities back into characters.
const SPLIT_LEFT = /\[(?:(?:<\/?span\b[^<>]*>)+\[)+/g
const SPLIT_RIGHT = /\](?:(?:<\/?span\b[^<>]*>)+\])+/g
const escapeOutsideTags = (html, bracket, entity) => html.split(/(<[^<>]*>)/).map((part, i) => i % 2 ? part : part.replace(bracket, entity)).join('')

exports.escapeBrackets = async function (data) {
  const { postData, type } = data

  if (translatesPages && type !== 'markdown' && postData && postData.content) {
    postData.content = String(postData.content)
      .replace(SPLIT_LEFT, match => escapeOutsideTags(match, '[', '&lsqb;'))
      .replace(SPLIT_RIGHT, match => escapeOutsideTags(match, ']', '&rsqb;'))
  }

  return data
}

// Up to NodeBB 4.16, a new post gets ready for other servers while it's still
// on its way to the people reading the topic, and it's the same object, so they
// got it without colours, or even with the markers. keepNewPost runs before
// it's copied for each reader, and puts the html they should get next to it.
// It can't change the content itself, or other servers would get that. Posts
// without rainbows need this too, since looking them up here takes time in
// which NodeBB changes them.
const NEW_POST = Symbol('rainbows')

exports.keepNewPost = async function (data) {
  const pid = data && data.post && data.post.pid
  if (!pid || topics.getNewPostDataForUser) return data

  const saved = await getSaved(pid)
  if (saved) data.post[NEW_POST] = await parseSaved(pid, saved)

  return data
}

exports.restoreNewPost = async function (data) {
  if (data && data.post && data.post[NEW_POST] !== undefined) data.post.content = data.post[NEW_POST]

  return data
}

// A post as it's saved, and the html for that.
const getSaved = pid => posts.getPostFields(pid, ['content', 'sourceContent', 'uid', 'tid'])
const parseSaved = async (pid, saved) => (await posts.parsePost({ ...saved, pid })).content

// The post's category. NodeBB doesn't always send the tid along (4.17 leaves
// it out for the post a reply is to), but the result is cached for the whole
// forum, so look it up.
async function getCid ({ pid, tid, cid }) {
  if (cid) return cid
  if (tid) return await topics.getTopicField(tid, 'cid')
  return pid ? await posts.getCidByPid(pid) : null
}

async function canColorTitle (uid, cid) {
  if (!enabled('topicsEnabled')) return false
  if (!enabled('topicsModsOnly')) return true

  return await hasPerms(uid, cid)
}

// A topic's title as html. NodeBB 4.14 and up leave escaping to the templates.
// Older versions hand out title already escaped, next to a titleRaw that isn't.
const titleHtml = topic => topic.titleRaw === undefined ? validator.escape(String(topic.title)) : String(topic.title)

// Coloured html for a topic title, or null if it has no colours or the
// author isn't allowed them.
async function coloredTitle (topic) {
  if (!topic || !usesColors(topic.title)) return null
  if (!(await canColorTitle(topic.uid, topic.cid))) return null

  return parse(withEmoji(titleHtml(topic), topic.titleEmoji))
}

// Take the markers out of a topic's title.
function stripTitle (topic) {
  if (typeof topic.title === 'string') topic.title = stripText(topic.title)
  if (typeof topic.titleRaw === 'string') topic.titleRaw = stripText(topic.titleRaw)
}

// Runs whenever NodeBB loads a list of topics: for pages, but also for
// widgets, infinite scroll, email digests and the new topic event, which
// don't go through parseController. Sets rainbowTitle (see parseController).
exports.cleanTopics = async function (data) {
  await Promise.all((data && data.topics ? data.topics : []).map(async (topic) => {
    if (!topic || !topic.title || topic.rainbowTitle !== undefined) return

    // Core hides the titles of deleted topics after this.
    const hidden = usesColors(topic.title) && topic.deleted && !(await canSeeDeleted(topic, data.uid))

    topic.rainbowTitle = hidden ? null : await coloredTitle(topic)
    stripTitle(topic)
  }))

  return data
}

async function canSeeDeleted (topic, uid) {
  return topic.isOwner || (await privileges.categories.get(topic.cid, uid)).view_deleted
}

// A topic without a title gets the first sentence of the post as its title. That
// can have half a rainbow in it, or only the options of one. Then use what the
// title would be without the markers.
exports.cleanNewTopic = async function (data) {
  const { topic, data: { content, sourceContent } = {} } = data
  const post = String(content || sourceContent || '')

  if (topic && topic.generatedTitle && usesColors(post)) {
    const title = plainTitle(topic.title, post)
    const max = meta.config.maximumTitleLength

    if (title && title !== stripText(topic.title)) {
      topic.title = title.length > max ? title.slice(0, max - 3) + '...' : title
      setSlug(topic, topic.title)
    }
  }

  return exports.cleanSlug(data)
}

// The title NodeBB would make from the post without any markers, or null if it
// didn't make the title from the post. It can be a content warning too.
function plainTitle (title, post) {
  const strip = /<\/[a-z]/i.test(post) ? remove : stripMarkdown

  if (title === firstSentence(post)) return firstSentence(strip(post)).trim()
  if (title === firstSentence(tidy(post))) return firstSentence(tidy(strip(post))).trim()

  return null
}

// These do the same as NodeBB: see src/topics/create.js, and for posts from
// other servers src/activitypub/notes.js.
function firstSentence (text) {
  try {
    return NodeBB('sbd').sentences(text, { sanitize: true, newline_boundaries: true })[0] || ''
  } catch (err) {
    // It can't handle some texts without words.
    return ''
  }
}

const tidy = html => NodeBB('pretty')(html).split('\n').filter(line => !line.startsWith('<p class="quote-inline"')).join('\n')

// The topic's address has its title in it, so leave the options out of that.
exports.cleanSlug = async function (data) {
  const topic = data && data.topic

  if (topic && typeof topic.title === 'string' && usesColors(topic.title)) setSlug(topic, stripText(topic.title))

  return data
}

// nodebb-plugin-category-sort-by-title asks for the titles to sort by. The colors
// come before the text in some titles.
exports.cleanSortTitles = async function (data) {
  data.titles = data.titles.map(title => typeof title === 'string' ? stripText(title) : title)
  return data
}

function setSlug (topic, title) {
  topic.slug = topic.tid + '/' + (slugify(title) || 'topic')
}

// The dropdown with search results. The search page gets cleaned here too. To
// highlight what was searched for, NodeBB takes every element in a post out and
// puts them back one by one. With one for each letter that took seconds, and it
// didn't find any words.
exports.cleanSearch = async function (data) {
  const found = data && data.result && data.result.posts

  if (Array.isArray(found)) {
    found.forEach((post) => {
      if (post && post.topic) stripTitle(post.topic)
      if (post && typeof post.content === 'string') post.content = uncolour(post.content)
    })
  }

  return data
}

// When editing a reply, the composer shows the topic's title. In the first
// post it's edited there, so it needs its markers.
exports.cleanComposer = async function (data) {
  if (data && !data.isMain) stripTitle(data)

  return data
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
    const colored = await coloredTitle(topic)
    stripTitle(topic)
    return {
      tid: topic.tid,
      title: colored || withEmoji(titleHtml(topic), topic.titleEmoji),
      // titleRaw has [[ escaped, but isn't html otherwise.
      plain: topic.titleRaw === undefined ? topic.title : topic.titleRaw.replace(/&lsqb;/g, '[').replace(/&rsqb;/g, ']')
    }
  }))
}

// Inline script that swaps in coloured titles on first load, before paint
// and before the client bundle loads. applyTitles in public/js/client.js
// handles ajaxify navigation after that.
const coldLoadScript = '<script>(function(){' +
  // Up to NodeBB 4.14 the page data is only in the script tag, as JSON.
  'var d=window._ajaxifyData;if(!d){try{d=JSON.parse(document.getElementById("ajaxify-data").textContent)}catch(e){return}}' +
  'function all(e,s){return Array.prototype.slice.call(e.querySelectorAll(s))}' +
  'if(d.rainbowTitle)all(document,\'[component="topic/title"]\').forEach(function(e){e.innerHTML=d.rainbowTitle});' +
  'var r=all(document,\'[component="category/topic"]\');' +
  '(d.topics||[]).forEach(function(t){if(t&&t.rainbowTitle)r.forEach(function(e){' +
  'if(e.getAttribute("data-tid")===String(t.tid))all(e,\'[component="topic/header"] a,a[component="topic/header"]\').forEach(function(a){a.innerHTML=t.rainbowTitle})' +
  '})})})()</script>'

exports.configGet = async function (data) {
  data.rainbows = {
    postsEnabled: enabled('postsEnabled'),
    postsModsOnly: enabled('postsModsOnly'),
    // Moderators only: leave it to the post itself which categories they
    // moderate.
    postsAllowed: !enabled('postsModsOnly') || await isAnyMod(data.uid),
    tagsEnabled: enabled('tagsEnabled'),
    topicsEnabled: enabled('topicsEnabled'),
    topicsModsOnly: enabled('topicsModsOnly'),
    hueModifier: settings.hueModifier,
    lumModifier: settings.lumModifier,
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
    if (typeof notification.bodyShort === 'string') notification.bodyShort = stripToken(notification.bodyShort)
    ;['subject', 'topicTitle'].forEach((key) => {
      if (typeof notification[key] === 'string') notification[key] = stripText(notification[key])
    })

    if (typeof notification.bodyLong === 'string') {
      if (notification.type === 'new-message-flag') notification.bodyLong = await flaggedMessage(notification)
      notification.bodyLong = await cleanBody(notification.bodyLong, notification.pid)
    }
  }

  return data
}

// NodeBB cuts off the html of a flagged chat message at 500 characters. With
// colours that's only about 12 letters, so do that again without them.
async function flaggedMessage ({ nid, bodyLong }) {
  if (bodyLong.length < MAX_FLAGGED) return bodyLong

  // flag:message:<mid>:<uid>
  const content = await messaging.getMessageField(String(nid).split(':')[2], 'content')
  if (!usesColors(content)) return bodyLong

  const html = uncolour(await plugins.hooks.fire('filter:parse.raw', String(content)))
  return html.length > MAX_FLAGGED ? html.slice(0, MAX_FLAGGED - 3) + '...' : html
}

// The text of a notification. While NodeBB makes a post ready for other
// servers, it can put it in before it's been coloured, or as it's saved. Then
// it takes the html of the post, or code in markdown would lose its markers.
async function cleanBody (text, pid) {
  if (pid && usesColors(text)) {
    const saved = await getSaved(pid)
    if (saved && saved.content === text) {
      // Up to NodeBB 4.8 an edited post still has its old html in the cache.
      posts.clearCachedPost(String(pid))
      text = await parseSaved(pid, saved)
    }
  }

  // Without colours, since NodeBB sends an email about a chat message right away
  // if its html is over 1000 characters, rather than when it's still unread later.
  return uncolour(remove(readEquals(text)))
}

// [[notifications:key, bob, title]]. The brackets of the token aren't next to
// the title, so a title that ends in one can lose its markers.
function stripToken (text) {
  const inner = text.slice(2, -2)
  if (!text.startsWith('[[') || !text.endsWith(']]') || !usesColors(inner)) return stripText(text)

  return '[[' + stripText(inner) + ']]'
}

// The templates write = as &#x3D;, and so do the meta tags of NodeBB 4.13.
const readEquals = html => html.replace(/-&#x3D;/g, '-=').replace(/&#x3D;-/g, '=-')

// These have several texts in them that are clean already, and a marker that's
// code in one could pair up with one in the next.
function isCleanEmail (data) {
  if (data.template === 'digest') return true
  if (data.template !== 'notification') return false

  // The one about a queued post also has the title, as it was typed.
  const { notification } = data._raw || {}
  return !notification || notification.type !== 'post-queue'
}

exports.cleanEmail = async function (data) {
  if (data) {
    if (typeof data.subject === 'string') data.subject = stripText(data.subject)
    if (isCleanEmail(data)) return data

    if (typeof data.html === 'string') data.html = remove(readEquals(data.html))
    if (typeof data.plaintext === 'string') data.plaintext = stripMarkers(data.plaintext, maskCodeOf(data.html, data.plaintext))
  }

  return data
}

exports.cleanFederatedNote = async function (data) {
  const object = data && data.object

  if (object) {
    if (typeof object.name === 'string') object.name = stripText(object.name)

    // The post as it was written, which other NodeBB forums show instead of
    // the html.
    if (object.source && typeof object.source.content === 'string') {
      object.source.content = stripMarkdown(object.source.content)
    }
  }

  return data
}

// Blank out the code in text, which was made from html.
function maskCodeOf (html, text) {
  if (typeof html !== 'string' || !usesColors(text)) return text

  // The text can have a line break in place of a space, so look for the code
  // with all whitespace as one space. at is where each character of that is.
  const at = []
  const flat = text.replace(/\s+|\S/g, (part, index) => {
    at.push(index)
    return part.trim() || ' '
  })
  const lines = new Set()

  htmlRanges(html).forEach(([start, end]) => {
    if (!codeTag(html, start)) return

    unescape(html.slice(start, end).replace(/<[^>]*>/g, '')).split('\n').forEach((line) => {
      if (/-=|=-|~\[|\]~/.test(line)) lines.add(line.trim().replace(/\s+/g, ' '))
    })
  })

  const code = new Uint8Array(text.length)

  lines.forEach((line) => {
    for (let i = flat.indexOf(line); i !== -1; i = flat.indexOf(line, i + line.length)) {
      code.fill(1, at[i], at[i + line.length - 1] + 1)
    }
  })

  return text.replace(/[^]/g, (character, i) => code[i] ? '\u0001' : character)
}

const ENTITIES = { '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&#x27;': "'", '&amp;': '&' }
const unescape = html => html.replace(/&(?:lt|gt|quot|#39|#x27|amp);/g, entity => ENTITIES[entity])

function cleanResponses (req, res, next) {
  if (/\.rss$/.test(req.path)) {
    cleanFeed(res)
  } else if (req.method === 'GET' && /\/api\/v3\//.test(req.path)) {
    // For the draft list, moving posts, merging topics and the edit history
    cleanJSON(res, (body) => { stripTitles(body.response, 0) })
  } else if (/\/api\/(?:recent\/posts|topic\/teaser)(?:\/|$)/.test(req.path)) {
    cleanJSON(res, (body) => { stripTitles(body, 0) })
  } else if (/\/topic\/[^/]+(?:\/[^/]*){0,2}$/.test(req.path)) {
    // The topic as other servers get it
    cleanJSON(res, (body) => { if (typeof body.name === 'string') body.name = stripText(body.name) })
  }

  next()
}

function cleanJSON (res, clean) {
  const json = res.json

  res.json = function (body) {
    if (body && typeof body === 'object') clean(body)

    return json.call(this, body)
  }
}

function cleanFeed (res) {
  const send = res.send

  res.send = function (body) {
    if (typeof body === 'string' && usesColors(body)) {
      body = cleanFeedTitles(body)
      res.set('Content-Length', Buffer.byteLength(body))
    }

    return send.call(this, body)
  }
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

    const text = stripText(sections.join(''))
    return CDATA_START + text.split(CDATA_END).join(']]' + CDATA_END + CDATA_START + '>') + CDATA_END
  }

  // Escaped text. Stripping can't add a < or &, so it stays escaped.
  return title.includes('<') ? title : stripText(title)
}

exports.renderHeader = async function (data) {
  if (data.templateData && data.templateData.browserTitle) {
    data.templateData.browserTitle = stripText(data.templateData.browserTitle)
  }

  return data
}

// Strip markers from any remaining topic titles in the page data (objects
// with a title and a tid or pid, or a `topic` object with a title), and from the "replied
// in" line of feeds, which has one in it.
function stripTitles (node, depth, isTopic) {
  if (!node || typeof node !== 'object' || depth > 8) return

  if (Array.isArray(node)) {
    node.forEach(item => stripTitles(item, depth + 1, isTopic))
    return
  }

  if (typeof node.title === 'string' && (node.tid || node.pid || isTopic) && usesColors(node.title)) stripTitle(node)
  if (typeof node.repliedString === 'string') node.repliedString = stripText(node.repliedString)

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

      // Most lists already went through cleanTopics.
      if (topic.rainbowTitle === undefined) {
        topic.rainbowTitle = await coloredTitle(topic)
        stripTitle(topic)
      }
      colored = colored || !!topic.rainbowTitle
    }))
  }

  // Topic page
  if (templateData.tid && templateData.title) {
    templateData.rainbowTitle = await coloredTitle(templateData)
    stripTitle(templateData)
    colored = colored || !!templateData.rainbowTitle

    if (Array.isArray(templateData.breadcrumbs)) {
      templateData.breadcrumbs.forEach((crumb) => {
        if (crumb && crumb.text) crumb.text = stripText(crumb.text)
      })
    }

    // The title tags. The description comes from the html of a post, so any
    // markers left in it are code.
    const metaTags = data.res && data.res.locals && data.res.locals.metaTags
    if (Array.isArray(metaTags)) {
      metaTags.forEach((tag) => {
        if (tag && typeof tag.content === 'string' && !/description$/.test(tag.name || tag.property)) tag.content = stripText(readEquals(tag.content))
      })
    }

    // "This topic has been merged into ..." and "was forked from ..."
    const { merger, forker } = templateData
    if (merger && merger.mergedIntoTitle) merger.mergedIntoTitle = stripText(merger.mergedIntoTitle)
    if (forker && forker.forkedFromTitle) forker.forkedFromTitle = stripText(forker.forkedFromTitle)
  }

  // The full page composer. For a new topic or a first post, topicTitle is the
  // title being edited.
  if (templateData.template && templateData.template.compose) {
    if (!templateData.isTopicOrMain && templateData.topicTitle) templateData.topicTitle = stripText(templateData.topicTitle)
    // The heading, on NodeBB 4.9 to 4.13
    if (typeof templateData.titleLabel === 'string') templateData.titleLabel = stripText(templateData.titleLabel)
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
