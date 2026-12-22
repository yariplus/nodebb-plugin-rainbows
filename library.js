// nodebb-plugin-rainbows
// library.js

const NodeBB = module => require.main.require(module)
const db = NodeBB('./src/database')
const meta = NodeBB('./src/meta')
const user = NodeBB('./src/user')
const topics = NodeBB('./src/topics')
const posts = NodeBB('./src/posts')
const groups = NodeBB('./src/groups')
const privileges = NodeBB('./src/privileges')
const plugins = NodeBB('./src/plugins')
const postCache = NodeBB('./src/posts/cache')
const pubsub = NodeBB('./src/pubsub')
const SocketPlugins = NodeBB('./src/socket.io/plugins')
const routeHelpers = NodeBB('./src/routes/helpers')
const slugify = NodeBB('./src/slugify')
const validator = NodeBB('validator')

const RainbowVis = require('./lib/rainbowvis.js')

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

// The switches (true/false) and modifiers (numbers) in use
let settings = {}

// Max topics per colorTopics socket call.
const MAX_TOPICS = 100

// Max length of text the composer dialog can preview.
const MAX_PREVIEW = 2000

exports.onLoad = async function ({ app, router }) {
  await migrateSettings()
  await loadSettings()
  runBeforeLinkPreview()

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
  const rainbows = hooks.find(hook => hook.id === 'nodebb-plugin-rainbows')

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

async function isAnyMod (uid) {
  return (await hasPerms(uid)) || (await user.isModeratorOfAnyCategory(uid))
}

// Posts are cached with or without their colours. When only moderators may
// use them, that has to be redone once somebody becomes or stops being one,
// or a post gets another author or goes to a category with other moderators.
const MOD_GROUP = /^(?:administrators|Global Moderators|cid:.+:privileges:(?:groups:)?moderate)$/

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

// Only allow colour names and hex codes, since this goes into a style attribute.
const isColor = value => /^(?:#[\da-f]{3,8}|[a-z]+)$/i.test(value)

// The colour names used so far that RainbowVis knows
const colourNames = new Set()

// Whether a rainbow can have this colour.
function isRainbowColour (value) {
  if (/^#[\da-f]{3}$|^#?[\da-f]{6}$/i.test(value)) return true
  if (!/^[a-z]{3,20}$/i.test(value)) return false

  const name = gradientColour(value.toLowerCase())
  if (colourNames.has(name)) return true

  try {
    new RainbowVis().setSpectrum(name, name)
  } catch (err) {
    return false
  }

  colourNames.add(name)
  return true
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

// Whether text, from between two brackets, is a list of options. If not, like
// the (Solved) in -=(Solved) My question=-, it's part of the text.
const isOptions = text => text.replace(/ +/g, '').split(',').every(option =>
  option === '' || option === 'mirror' || /^(?:range|length|theme|bg|bgcolor):/.test(option) || isRainbowColour(option))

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

// Finding rainbows
//
// Everything here runs in linear time. The old version used
// /-=[^\0]+?=-|~\[[^\0]+?\]~(?:\([\w\d:,# ]*?\))?/g, which slowed to
// seconds on long text with many openers and no closers, and anyone can
// send text through filter:parse.raw (the composer preview has no limit).

const OPTION_CHAR = /[\w:,# ]/

// How NodeBB writes a comma in a title it puts into a translation, like
// [[notifications:user-posted-to, bob, -=(red&#44;blue)Hi=-]].
const ESCAPED_COMMA = '&#44;'

// Where the options starting at from end: the first character before to that
// can't be part of them.
function optionsEnd (text, from, to) {
  while (from < to) {
    if (OPTION_CHAR.test(text[from])) from++
    else if (text.startsWith(ESCAPED_COMMA, from)) from += ESCAPED_COMMA.length
    else break
  }

  return from
}

// Read the options between the brackets from start to end, or null if they're
// something else.
function optionsIn (text, start, end) {
  const options = text.slice(start, end).replaceAll(ESCAPED_COMMA, ',')
  return isOptions(options) ? options : null
}

// Find the rainbows in text, left to right: -=text=- or ~[text]~(options).
// Gives the same matches as the old regex, except that brackets with
// something else than options in them are part of the text. Each one is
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
        const i = optionsEnd(text, start + 3, close)
        const found = i > start + 3 && i < close && text[i] === ')' ? optionsIn(text, start + 3, i) : null
        if (found !== null) {
          options = found
          contentStart = i + 1
        }
      }
    } else if (text[end] === '(') {
      // ~[text]~(options)
      const i = optionsEnd(text, end + 1, text.length)
      const found = text[i] === ')' ? optionsIn(text, end + 1, i) : null
      if (found !== null) {
        options = found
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

  text = html ? freeLinks(String(text)) : String(text)

  const stripped = stripMarkers(text, html ? mask(text, htmlRanges(text)) : text)

  // Don't leave a title with nothing in it.
  return stripped.trim() ? stripped : text
}

// masked is text with the parts to leave alone blanked out.
function stripMarkers (text, masked) {
  const rainbows = findRainbows(masked)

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

exports.parsePost = async function (data) {
  const { postData, type } = data

  if (!postData || !usesColors(postData.content)) return data

  // Raw source requested (e.g. for editing), leave the markers in.
  if (type === 'markdown') return data

  // NodeBB takes styles out of posts it sends to other servers, so colouring
  // those would only leave a useless span around every letter.
  if (type === 'plaintext' || /^activitypub\./.test(type)) {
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
  if (typeof topic.title === 'string') topic.title = strip(topic.title, false)
  if (typeof topic.titleRaw === 'string') topic.titleRaw = strip(topic.titleRaw, false)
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

// A topic without a title gets the first sentence of the post as its title. If
// that ends in the middle of a rainbow, take out the marker it starts with.
exports.cleanGeneratedTitle = async function (data) {
  const { topic, data: { content, sourceContent } = {} } = data

  if (topic && topic.generatedTitle && typeof topic.title === 'string' && usesColors(sourceContent || content)) {
    const last = findRainbows(topic.title).pop()
    const end = last ? last.end : 0
    const title = topic.title.slice(0, end) + topic.title.slice(end).replace(/~\[|-=(?:\(([^()]*)\))?/, (match, options) =>
      options === undefined || isOptions(options) ? '' : '(' + options + ')')

    if (title !== topic.title && title.trim()) {
      topic.title = title
      topic.slug = topic.tid + '/' + (slugify(title) || 'topic')
    }
  }

  return data
}

// The dropdown with search results. The search page gets cleaned here too.
exports.cleanSearch = async function (data) {
  const found = data && data.result && data.result.posts

  if (Array.isArray(found)) found.forEach((post) => { if (post && post.topic) stripTitle(post.topic) })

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
  'if(e.getAttribute("data-tid")===String(t.tid))all(e,\'[component="topic/header"] a\').forEach(function(a){a.innerHTML=t.rainbowTitle})' +
  '})})})()</script>'

exports.configGet = async function (data) {
  data.rainbows = {
    postsEnabled: enabled('postsEnabled'),
    postsModsOnly: enabled('postsModsOnly'),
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
    ;['bodyShort', 'subject', 'topicTitle'].forEach((key) => {
      if (typeof notification[key] === 'string') notification[key] = strip(notification[key], false)
    })

    // The post, which NodeBB sometimes puts in before it's been coloured
    if (typeof notification.bodyLong === 'string') notification.bodyLong = remove(readEquals(notification.bodyLong))
  }

  return data
}

// The templates write = as &#x3D;
const readEquals = html => html.replace(/-&#x3D;/g, '-=').replace(/&#x3D;-/g, '=-')

exports.cleanEmail = async function (data) {
  if (data) {
    if (typeof data.subject === 'string') data.subject = strip(data.subject, false)
    if (typeof data.html === 'string') data.html = remove(readEquals(data.html))
    if (typeof data.plaintext === 'string') data.plaintext = stripMarkers(data.plaintext, maskCodeOf(data.html, data.plaintext))
  }

  return data
}

exports.cleanFederatedNote = async function (data) {
  const object = data && data.object

  if (object) {
    if (typeof object.name === 'string') object.name = strip(object.name, false)

    // The post as it was written, which other NodeBB forums show instead of
    // the html.
    if (object.source && typeof object.source.content === 'string') {
      object.source.content = stripMarkdown(object.source.content)
    }
  }

  return data
}

// Blank out the lines of text that are code in html, which text was made from.
function maskCodeOf (html, text) {
  if (typeof html !== 'string' || !usesColors(text)) return text

  const lines = new Set()

  htmlRanges(html).forEach(([start, end]) => {
    if (!codeTag(html, start)) return

    unescape(html.slice(start, end).replace(/<[^>]*>/g, '')).split('\n').forEach((line) => {
      if (/-=|=-|~\[|\]~/.test(line)) lines.add(line.trim())
    })
  })

  return [...lines].reduce((masked, line) => masked.split(line).join('\u0001'.repeat(line.length)), text)
}

const ENTITIES = { '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&#x27;': "'", '&amp;': '&' }
const unescape = html => html.replace(/&(?:lt|gt|quot|#39|#x27|amp);/g, entity => ENTITIES[entity])

// Take the markers out of markdown, except in code and links.
function stripMarkdown (text) {
  return stripMarkers(text, maskMarkdown(text))
}

// Blank out the code and addresses in markdown.
function maskMarkdown (text) {
  const blank = match => '\u0001'.repeat(match.length)

  // Blocks of code: between lines of ``` or ~~~, or after an empty line and
  // indented.
  let fence = null
  let block = true

  const lines = text.split('\n').map((line) => {
    const mark = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)

    if (fence) {
      if (mark && mark[1].startsWith(fence) && !mark[2].trim()) fence = null
      return blank(line)
    }
    if (mark && !(mark[1][0] === '`' && mark[2].includes('`'))) {
      fence = mark[1]
      return blank(line)
    }

    const empty = !line.trim()
    block = empty || (block && /^(?: {4}|\t)/.test(line))
    return block && !empty ? blank(line) : line
  })

  // A rainbow around a bare link ends where the address does.
  return mask(lines.join('\n'), markdownCode(lines.join('\n')))
    .replace(/\]\([^\s()]*/g, blank)
    .replace(/\bhttps?:\/\/[^\s<>]+/g, (link) => {
      const end = link.search(/=-$|=-(?=[^\w%&=/-])|\]~/)
      return end === -1 ? blank(link) : blank(link.slice(0, end)) + link.slice(end)
    })
}

// Find the `code` in markdown, as [start, end] pairs in order. It runs from
// some backticks to the next time there are as many in a row. Chat messages
// can have them as &#96;.
function markdownCode (text) {
  const runs = [...text.matchAll(/(?:`|&#96;)+/g)]
  const last = {}
  runs.forEach((run, i) => { last[run[0]] = i })

  const ranges = []

  for (let i = 0; i < runs.length; i++) {
    const { 0: ticks, index } = runs[i]
    if (last[ticks] === i) continue

    do i++; while (runs[i][0] !== ticks)
    ranges.push([index, runs[i].index + ticks.length])
  }

  return ranges
}

function cleanResponses (req, res, next) {
  if (/\.rss$/.test(req.path)) {
    cleanFeed(res)
  } else if (req.method === 'GET' && /\/api\/v3\//.test(req.path)) {
    // For the draft list, moving posts, merging topics and the edit history
    cleanJSON(res, (body) => { stripTitles(body.response, 0) })
  } else if (/\/topic\/[^/]+$/.test(req.path)) {
    // The topic as other servers get it
    cleanJSON(res, (body) => { if (typeof body.name === 'string') body.name = strip(body.name, false) })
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

    const text = strip(sections.join(''), false)
    return CDATA_START + text.split(CDATA_END).join(']]' + CDATA_END + CDATA_START + '>') + CDATA_END
  }

  // Escaped text. Stripping can't add a < or &, so it stays escaped.
  return title.includes('<') ? title : strip(title, false)
}

exports.renderHeader = async function (data) {
  if (data.templateData && data.templateData.browserTitle) {
    data.templateData.browserTitle = strip(data.templateData.browserTitle, false)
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
  if (typeof node.repliedString === 'string') node.repliedString = strip(node.repliedString, false)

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
        if (crumb && crumb.text) crumb.text = strip(crumb.text, false)
      })
    }

    // og:title etc. from the topic controller
    const metaTags = data.res && data.res.locals && data.res.locals.metaTags
    if (Array.isArray(metaTags)) {
      metaTags.forEach((tag) => {
        if (tag && typeof tag.content === 'string') tag.content = strip(tag.content, false)
      })
    }

    // "This topic has been merged into ..." and "was forked from ..."
    const { merger, forker } = templateData
    if (merger && merger.mergedIntoTitle) merger.mergedIntoTitle = strip(merger.mergedIntoTitle, false)
    if (forker && forker.forkedFromTitle) forker.forkedFromTitle = strip(forker.forkedFromTitle, false)
  }

  // The full page composer, when replying or editing a reply. For a new topic
  // or a first post, this is the title being edited.
  if (templateData.template && templateData.template.compose && !templateData.isTopicOrMain && templateData.topicTitle) {
    templateData.topicTitle = strip(templateData.topicTitle, false)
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
