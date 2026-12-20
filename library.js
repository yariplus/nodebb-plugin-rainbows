// nodebb-plugin-rainbows
// library.js

const NodeBB = module => require.main.require(module)
const user = NodeBB('./src/user')
const topics = NodeBB('./src/topics')
const plugins = NodeBB('./src/plugins')
const privileges = NodeBB('./src/privileges')
const postCache = NodeBB('./src/posts/cache')
const Settings = NodeBB('./src/settings')
const SocketAdmin = NodeBB('./src/socket.io/admin')
const SocketPlugins = NodeBB('./src/socket.io/plugins')
const routeHelpers = NodeBB('./src/routes/helpers')
const validator = NodeBB('validator')

const RainbowVis = require('./lib/rainbowvis.js')

// Themes in use
let themes = { }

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

// Topics coloured per request by the colorTopics socket call.
const MAX_TOPICS = 100

exports.onLoad = async function ({ router }) {
  await new Promise((resolve) => {
    settings = new Settings('rainbows', '1.2.0', defaultSettings, resolve)
  })
  loadSettings()

  routeHelpers.setupAdminPageRoute(router, '/admin/plugins/rainbows', (req, res) => {
    res.render('admin/plugins/rainbows', { title: 'Rainbows' })
  })

  SocketAdmin.settings.syncRainbows = async function () {
    await new Promise(resolve => settings.sync(resolve))
    loadSettings()
    // Parsed posts are cached, so drop them for the new settings to show.
    postCache.reset()
  }

  SocketPlugins.rainbows = {
    // Preview for the composer dialog.
    colorPost: async function (socket, data) {
      return await plugins.hooks.fire('filter:parse.raw', String(data || ''))
    },
    // Resolves with { topics: [{ tid, title }] }, the coloured titles of those
    // of the given topics that the user can read and that use colours.
    colorTopics: async function (socket, data) {
      const tids = Array.isArray(data && data.tids) ? data.tids.slice(0, MAX_TOPICS) : []

      return { topics: await colorTopics(tids, socket.uid) }
    }
  }
}

function loadSettings () {
  themes = {}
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
        if (themes.hasOwnProperty(option[1]) && !!themes[option[1]]) {
          themes[option[1]].replace(/ */g, '').split(',').forEach(function (val) {
            if (val !== '') {
              readOption(options, val)
            }
          })
        }
        break
      case 'bg':
      case 'bgcolor':
        options.bgcolor = option[1]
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
    name: 'Rainbows'
  })

  return header
}

exports.composerFormatting = async function (payload) {
  if (parseInt(settings.get('postsEnabled'), 10) === 1) {
    payload.options.push({ name: 'rainbows', title: '[[rainbows:rainbows]]', className: 'fa fa-rainbow' })
  }

  return payload
}

// Splits a rainbow's content into html to pass through and the characters to
// colour. A character is what a reader sees as one: an emoji, a letter with
// its accents, or an html entity such as &amp;.
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

function tokenize (content) {
  const tokens = []
  let rest = content

  while (rest.length) {
    let match

    if ((match = rest.match(/^(?:\r\n|\n|\r)/))) {
      tokens.push({ type: 'html', text: '<br>' })
    } else if ((match = rest.match(/^[ \t]/))) {
      tokens.push({ type: 'html', text: ' ' })
    } else if ((match = rest.match(/^<\/p><p>/))) {
      tokens.push({ type: 'html', text: '<br /><br />' })
    } else if ((match = rest.match(/^<[^>]*>/))) {
      tokens.push({ type: 'html', text: match[0] })
    } else if ((match = rest.match(/^&(?:#\d+|#x[\da-f]+|[a-z][\da-z]*);/i))) {
      tokens.push({ type: 'character', text: match[0] })
    } else {
      // Only the start of the text is looked at, a tag or entity may follow.
      const { segment } = segmenter.segment(rest.slice(0, 64))[Symbol.iterator]().next().value
      match = [segment]
      tokens.push({ type: 'character', text: segment })
    }

    rest = rest.slice(match[0].length)
  }

  return tokens
}

function parse (text) {
  if (!text) return text

  // A function, not a string, as the replacement: a string would have its
  // $', $` and $& patterns expanded, pasting other parts of the html in.
  return String(text).replace(regex, colour)
}

// The coloured html for one rainbow, or the rainbow unchanged.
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
    matchedParts = matchedParts.match(/^(?:\(([\w\d:,# ]+?)\))?(.*)$/m)
    matchedContent = matchedParts[2]
    matchedOptions = matchedParts[1]
  } else {
    matchedParts = matchedString.slice(1)
    matchedParts = matchedParts.match(/^\[([^\0]+?)\]~(?:\(([\w\d:,# ]*?)\))?$/m)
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

  if (options.colors.length > 0) {
    if (options.colors.length === 1) options.colors[1] = options.colors[0]

    if (options.range === 0) {
      options.range = characters > 1 ? characters : 2
    } else {
      options.range = options.range > options.colors.length ? options.range : options.colors.length
    }
  } else {
    options.colors = [ 'red', 'orange', 'gold', 'lime', 'deepskyblue', 'blue', 'blueviolet', 'magenta']

    if (options.range === 0) {
      options.range = characters > 8 ? characters : 8
    } else {
      options.range = options.range > 8 ? options.range : 8
    }
  }

  try {
    rainbow.setSpectrumByArray(options.colors)
  } catch (e) {
    return matchedString
  }

  rainbow.setNumberRange(0, options.range - 1)

  let parsed = ''
  let offset = 0

  tokens.forEach((token) => {
    if (token.type === 'character') {
      parsed += '<span style="color:#' + rainbow.colourAt(offset % options.range) + '">' + token.text + '</span>'
      offset++
    } else {
      parsed += token.text
    }
  })

  if (options.bgcolor) parsed = '<span style="background-color:' + options.bgcolor + '">' + parsed + '</span>'

  return '<span class="rainbowified">' + parsed + '</span>'
}

// The text of a rainbow without its markers and options.
function contentOf (matchedString) {
  if (matchedString.startsWith('-=')) {
    return matchedString.slice(2, -2).replace(/^\([\w\d:,# ]+?\)/, '')
  }

  return matchedString.slice(2, matchedString.lastIndexOf(']~'))
}

function remove (content) {
  if (!content) return content

  return String(content).replace(regex, contentOf)
}

const usesColors = text => !!text && String(text).search(regex) !== -1

const enabled = key => parseInt(settings.get(key), 10) === 1

exports.parseRaw = async function (content) {
  return parse(content)
}

exports.parseSignature = async function (data) {
  if (data && data.userData && data.userData.signature) {
    data.userData.signature = enabled('postsEnabled') ? parse(data.userData.signature) : remove(data.userData.signature)
  }

  return data
}

exports.parsePost = async function (data) {
  const { postData, type } = data

  if (!postData || !usesColors(postData.content)) return data

  // The source is being asked for, not something to show.
  if (type === 'markdown') return data

  if (type === 'plaintext') {
    postData.content = remove(postData.content)
    return data
  }

  let allowed = enabled('postsEnabled')

  if (allowed && enabled('postsModsOnly')) {
    const cid = postData.cid || (postData.tid ? await topics.getTopicField(postData.tid, 'cid') : null)
    allowed = await hasPerms(postData.uid, cid)
  }

  postData.content = allowed ? parse(postData.content) : remove(postData.content)

  return data
}

async function canColorTitle (uid, cid) {
  if (!enabled('topicsEnabled')) return false
  if (!enabled('topicsModsOnly')) return true

  return await hasPerms(uid, cid)
}

// The coloured html of a topic's title, or null when it has no colours or its
// author may not use them. NodeBB stores and returns titles as typed and its
// templates escape them. This is inserted as html, so escape the title first.
async function coloredTitle (topic) {
  if (!topic || !usesColors(topic.title)) return null
  if (!(await canColorTitle(topic.uid, topic.cid))) return null

  return parse(validator.escape(String(topic.title)))
}

async function colorTopics (tids, uid) {
  if (!enabled('topicsEnabled') || !tids.length) return []

  tids = await privileges.topics.filterTids('topics:read', tids, uid)

  const topicsData = (await topics.getTopicsFields(tids, ['tid', 'cid', 'uid', 'title']))
    .filter(topic => topic && usesColors(topic.title))

  const colored = await Promise.all(topicsData.map(async (topic) => {
    const title = await coloredTitle(topic)
    return title ? { tid: topic.tid, title } : null
  }))

  return colored.filter(Boolean)
}

// Puts the coloured titles in place as soon as the page's content is parsed,
// before the browser paints it and long before the forum's scripts load.
// applyTitles in public/js/client.js does the same after that.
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
    hueModifier: parseInt(settings.get('hueModifier'), 10) || 0,
    lumModifier: parseInt(settings.get('lumModifier'), 10) || 40,
    // Names only, for the composer dialog. The colours stay on the server.
    themes: Object.keys(themes).filter(name => /^[\w#]+$/.test(name))
  }

  return data
}

exports.renderHeader = async function (data) {
  if (data.templateData && data.templateData.browserTitle) {
    data.templateData.browserTitle = remove(data.templateData.browserTitle)
  }

  return data
}

// Takes the markers out of every topic title left in a page's data: any
// object with a tid and a title, and any `topic` object with a title.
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

// Runs for every page. Pages are built with the markers taken out of topic titles, which are also
// used in places where html is not allowed (attributes, the browser title).
// The coloured html goes along as rainbowTitle, null when there is none, and
// the client puts it in place: see coldLoadScript and public/js/client.js.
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

  // Topic page.
  if (templateData.tid && templateData.title) {
    templateData.rainbowTitle = await coloredTitle(templateData)
    templateData.title = remove(templateData.title)
    colored = colored || !!templateData.rainbowTitle

    if (Array.isArray(templateData.breadcrumbs)) {
      templateData.breadcrumbs.forEach((crumb) => {
        if (crumb && crumb.text) crumb.text = remove(crumb.text)
      })
    }

    // The og:title and similar tags, set by the topic controller.
    const metaTags = data.res && data.res.locals && data.res.locals.metaTags
    if (Array.isArray(metaTags)) {
      metaTags.forEach((tag) => {
        if (tag && typeof tag.content === 'string') tag.content = remove(tag.content)
      })
    }
  }

  // Titles also show up in teasers, profiles, search results and more. Those
  // are not coloured, but must not show the markers either.
  stripTitles(templateData, 0)

  // A full page load, not a request for the page's data.
  if (colored && data.res && data.res.locals && !data.res.locals.isAPI) {
    data.res.locals.preFooter = (data.res.locals.preFooter || '') + coldLoadScript
  }

  return data
}
