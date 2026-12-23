'use strict'

// Finds the rainbows in text, and takes their markers out. The browser loads
// this file too (as rainbows-markers, see plugin.json), so that the composer
// button and live updates read rainbows the same way as the server.

// Only allow colour names and hex codes, since this goes into a style attribute.
const isColor = value => /^(?:#[\da-f]{3,8}|[a-z]+)$/i.test(value)

// The colours a rainbow can have: the names RainbowVis knows, and rebeccapurple.
const COLOUR_NAMES = new Set((
  'aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue ' +
  'blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue ' +
  'cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey ' +
  'darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon ' +
  'darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet ' +
  'deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen ' +
  'fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew ' +
  'hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon ' +
  'lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey ' +
  'lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey ' +
  'lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine ' +
  'mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue ' +
  'mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose ' +
  'moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid ' +
  'palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink ' +
  'plum powderblue purple red rosybrown royalblue saddlebrown salmon sandybrown ' +
  'seagreen seashell sienna silver skyblue slateblue slategray slategrey snow ' +
  'springgreen steelblue tan teal thistle tomato turquoise violet wheat white ' +
  'whitesmoke yellow yellowgreen rebeccapurple'
).split(' '))

const isRainbowColour = value => /^#[\da-f]{3}$|^#?[\da-f]{6}$/i.test(value) || COLOUR_NAMES.has(value.toLowerCase())

// Whether text, from between two brackets, is a list of options. If not, like
// the (Solved) in -=(Solved) My question=-, it's part of the text.
function isOptions (text) {
  const options = text.replace(/ +/g, '').split(',').filter(Boolean)
  let sure = !options.length

  for (const option of options) {
    if (isOption(option)) sure = true
    // Could be a mistake, or a colour without a #. But (100000) or (Note: hi)
    // is only text.
    else if (!/^(?:\w+:[\w#]*|\d{6})$/.test(option)) return false
  }

  return sure
}

function isOption (option) {
  const [name, value] = option.split(':')

  switch (name.toLowerCase()) {
    case 'range':
    case 'length':
      return /^\d+$/.test(value)
    case 'bg':
    case 'bgcolor':
      return isColor(value)
    case 'theme':
      return !!value
    case 'mirror':
      return value === undefined
    default:
      return value === undefined && isRainbowColour(option) && !/^\d{6}$/.test(option)
  }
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

// NodeBB writes [[ and ]] as entities in titles (up to 4.13) and notifications,
// which hides the marker in ~[[Tag] title]~ and ~[title [tag]]~. Only the
// bracket next to the ~ is part of it.
const LEFT = '&lsqb;'
const RIGHT = '&rsqb;'

const DASH_OPENER = /-=/g
const DASH_CLOSER = /=-/g
const TILDE_OPENER = /~(?:\[|&lsqb;)/g
const TILDE_CLOSER = /(?:\]|&rsqb;)~/g

// The first match in text from start on, as { index, end }, or null.
function search (regex, text, start) {
  regex.lastIndex = start
  const match = regex.exec(text)
  return match && { index: match.index, end: regex.lastIndex }
}

// Dividers like -=-=-=- and ---===--- aren't rainbows, but a line of dashes
// between markers is.
const isDivider = run => /-=-=|=-=-|-=[-=]*=-/.test(run) && !/^-=-{2,}=-$/.test(run)
const hideDividers = text => text.replace(/[-=]{4,}/g, run => isDivider(run) ? blank(run) : run)

// Find the rainbows in text, left to right: -=text=- or ~[text]~(options).
// Gives the same matches as the old regex, except for dividers, and brackets
// with something else than options in them are part of the text. Each one is
// { start, end, contentStart, contentEnd, options }, where options is the
// text between the brackets, or ''. With first set, stops at the first one.
function findRainbows (text, first) {
  const found = []
  let offset = 0

  // A rainbow can't contain \0, so look at each stretch between them.
  for (const part of hideDividers(text).split('\0')) {
    findIn(part, offset, found, first)
    if (first && found.length) break
    offset += part.length + 1
  }

  return found
}

function findIn (text, offset, found, first) {
  // The next opener of each kind, or null if there are no more. Only look for
  // the next one after passing it, or a far one is searched for every time.
  let dash = search(DASH_OPENER, text, 0)
  let tilde = search(TILDE_OPENER, text, 0)

  while (dash || tilde) {
    const isDash = !!dash && (!tilde || dash.index < tilde.index)
    const { index: start, end: openerEnd } = isDash ? dash : tilde
    const closer = search(isDash ? DASH_CLOSER : TILDE_CLOSER, text, openerEnd + 1)

    // No closer after this opener means none after any later opener of the
    // same kind either, so stop looking for that kind.
    if (!closer) {
      if (isDash) dash = null
      else tilde = null
      continue
    }

    const close = closer.index
    let end = closer.end
    let contentStart = openerEnd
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
    if (dash && dash.index < end) dash = search(DASH_OPENER, text, end)
    if (tilde && tilde.index < end) tilde = search(TILDE_OPENER, text, end)
  }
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

// Taking the markers out

// Whether joining a and b makes [[ or ]]. NodeBB uses those for
// translations and escapes them in titles and notifications, so taking
// markers out mustn't create new ones.
const makesBrackets = (a, b) => (a === '[' || a === ']') && a === b

// The content of a rainbow. If one of two escaped brackets went with a marker,
// the other one is an ordinary bracket again, unless there's one next to it.
function readHalves (text, { contentStart, contentEnd }) {
  let content = text.slice(contentStart, contentEnd)

  if (text.startsWith(LEFT + LEFT, contentStart - LEFT.length) && content[LEFT.length] !== '[') {
    content = '[' + content.slice(LEFT.length)
  }
  if (text.startsWith(RIGHT + RIGHT, contentEnd - RIGHT.length) && content[content.length - RIGHT.length - 1] !== ']') {
    content = content.slice(0, -RIGHT.length) + ']'
  }

  return content
}

// Take the markers and options out of every rainbow in text, leaving the
// content. masked is text with the parts to leave alone blanked out. A rainbow
// is left whole if taking its markers out would join brackets into [[ or ]].
function stripMarkers (text, masked) {
  const rainbows = findRainbows(masked)

  let result = ''
  let last = 0
  // The last character of result. Reading it from there would copy the whole
  // result each time.
  let previous = ''

  const add = (part) => {
    if (!part) return
    result += part
    previous = part.slice(-1)
  }

  rainbows.forEach((rainbow) => {
    add(text.slice(last, rainbow.start))

    const content = readHalves(text, rainbow)
    const next = text.charAt(rainbow.end)

    const joinsBrackets = content
      ? makesBrackets(previous, content[0]) || makesBrackets(content.slice(-1), next)
      : makesBrackets(previous, next)

    add(joinsBrackets ? text.slice(rainbow.start, rainbow.end) : content)
    last = rainbow.end
  })

  return result + text.slice(last)
}

// The same for text without any code or html in it, like a title. If that
// leaves nothing, it's left as it is.
function stripText (text) {
  if (!text) return text

  text = String(text)
  const stripped = stripMarkers(text, text)

  return stripped.trim() ? stripped : text
}

// Take the markers out of markdown, except in code and links.
function stripMarkdown (text) {
  return stripMarkers(text, maskMarkdown(text))
}

// Blank out the code and addresses in markdown.
function maskMarkdown (text) {
  const lines = maskCodeBlocks(text)

  return mask(lines, markdownCode(lines))
    .replace(/\]\([^\s()]*/g, blank)
    .replace(LINK, (link) => {
      // A rainbow around a bare link ends where the address does.
      const end = link.search(/=-$|=-(?=[^\w%&=/-])|\]~/)
      return end === -1 ? blank(link) : blank(link.slice(0, end)) + link.slice(end)
    })
}

const BLANK = '\u0001'
const blank = text => BLANK.repeat(text.length)

// The address of a bare link: a server, and then maybe a path. Brackets are
// only part of it in pairs.
const LINK = /\bhttps?:\/\/(?:[^\s<>()[\]/?#=~-]|-(?!=))+(?:[/?#](?:[^\s<>()]|\([^\s<>()]*\))*)?/g

const LIST_ITEM = /^\s*(?:[-*+]|\d{1,9}[.)])\s+/

// The line above or below a code block. The one above can be a list item too.
// Chat messages can have the backticks as &#96;.
const FENCE_START = /^\s*(?:(?:[-*+]|\d{1,9}[.)])\s+)*(`{3,}|~{3,}|(?:&#96;){3,})([^]*)$/
const FENCE_END = /^\s*(`{3,}|~{3,}|(?:&#96;){3,})\s*$/

// Blank out the lines between ``` or ~~~, and the ones that are indented by 4
// or more spaces after an empty line. Text in a list is indented too, so there
// it takes 4 more.
function maskCodeBlocks (text) {
  let fence = null
  let list = 0
  let afterEmpty = true
  let inCode = false

  return text.split('\n').map((line) => {
    if (fence) {
      const end = FENCE_END.exec(line)
      if (end && end[1].startsWith(fence)) {
        fence = null
        afterEmpty = true
      }
      return blank(line)
    }

    if (!line.trim()) {
      afterEmpty = true
      return line
    }

    const indent = /^\s*/.exec(line)[0].replace(/\t/g, '    ').length

    if ((afterEmpty || inCode) && indent >= list + 4) {
      inCode = true
      afterEmpty = false
      return blank(line)
    }

    const mark = FENCE_START.exec(line)
    // Backticks can't have more of them in the same line: that's `code`.
    const startsFence = mark && (mark[1][0] === '~' || !/`|&#96;/.test(mark[2]))

    // Text that isn't indented can still be part of the list, but not if it
    // comes after an empty line, or is a heading, quote or code block.
    const item = LIST_ITEM.exec(line)
    if (item) list = item[0].replace(/\t/g, '    ').length
    else if (afterEmpty || startsFence || HEADING.test(line) || QUOTE.test(line)) list = Math.min(list, indent)

    inCode = false
    afterEmpty = HEADING.test(line)

    if (startsFence) {
      fence = mark[1]
      return blank(line)
    }

    return line
  }).join('\n')
}

const PARAGRAPH_START = /^\s*(?:$|(?:[-*+]|\d{1,9}[.)]|#{1,6})\s)/
const HEADING = /^\s*#{1,6}\s/
const QUOTE = /^\s*(?:>|&gt;)/

// Whether a line can't be in the same paragraph as the one before it. Code
// blocks are blanked out by now.
function startsParagraph (line, previous) {
  return PARAGRAPH_START.test(line) || line[0] === BLANK || HEADING.test(previous) || previous[0] === BLANK ||
    (QUOTE.test(line) && !QUOTE.test(previous))
}

// Find the `code` in markdown, as [start, end] pairs in order.
function markdownCode (text) {
  const ranges = []
  const lines = text.split('\n')
  let start = 0
  let end = 0
  let previous = ''

  const addCode = () => paragraphCode(text.slice(start, end)).forEach(([from, to]) => ranges.push([start + from, start + to]))

  lines.forEach((line) => {
    if (startsParagraph(line, previous)) {
      addCode()
      start = end
    }

    end += line.length + 1
    previous = line
  })
  addCode()

  return ranges
}

// Code runs from some backticks to the next time there are as many in a row in
// the same paragraph.
function paragraphCode (text) {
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

module.exports = { isColor, isRainbowColour, findRainbows, mask, makesBrackets, stripMarkers, stripText, stripMarkdown, maskMarkdown }
