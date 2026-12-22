'use strict'

const assert = require('assert')
const { settingsStore, save } = require('./setup')
const markdown = require('markdown-it')({ html: false, xhtmlOut: true, breaks: true, linkify: true })
const lib = require('../library')

// Render like a post: markdown with NodeBB's defaults, then rainbows.
const render = async text => lib.parseRaw(markdown.render(text))

// Strip the colour spans so we can compare structure.
const plain = html => html.replace(/<span style="color:#[\da-f]{6}">([^<]*?)<\/span>/g, '$1')

describe('parse', function () {
  before(async function () {
    await lib.onLoad({ router: {} })
  })

  it('colours each character of a rainbow', async function () {
    const html = await render('-=hello=-')
    assert.strictEqual((html.match(/<span style="color:#/g) || []).length, 5)
    assert.strictEqual(plain(html), '<p><span class="rainbowified">hello</span></p>\n')
  })

  it('colours both forms', async function () {
    assert.strictEqual(plain(await render('~[hi]~(red,blue)')), '<p><span class="rainbowified">hi</span></p>\n')
    assert.strictEqual(plain(await render('-=(red,blue)hi=-')), '<p><span class="rainbowified">hi</span></p>\n')
  })

  it('keeps every line of a -= =- rainbow (#26)', async function () {
    const html = plain(await render('-=(blue,lightblue,range:12)Line one\nLine two\nLine three=- after'))
    assert.ok(html.includes('Line two'))
    assert.ok(html.includes('Line three'))
    assert.ok(html.includes(' after'))
  })

  it('does not double line breaks (#27)', async function () {
    const html = plain(await render('~[Line one\nLine two]~'))
    assert.strictEqual(html, '<p><span class="rainbowified">Line one</span><br />\n<span class="rainbowified">Line two</span></p>\n')
  })

  it('keeps the html well formed across paragraphs (#27)', async function () {
    const html = plain(await render('Para one -=start\n\nsecond para=- end'))
    assert.strictEqual(html, '<p>Para one <span class="rainbowified">start</span></p>\n<p><span class="rainbowified">second para</span> end</p>\n')
  })

  it('leaves code blocks, inline code and URLs alone (#28)', async function () {
    assert.strictEqual(await render('```\nx -= 1\ny =- 2\n```'), '<pre><code>x -= 1\ny =- 2\n</code></pre>\n')
    assert.strictEqual(await render('`a -= b` and `c =- d`'), '<p><code>a -= b</code> and <code>c =- d</code></p>\n')
    assert.strictEqual(await render('[link](http://e.com/a-=b) and text=-'), '<p><a href="http://e.com/a-=b">link</a> and text=-</p>\n')
  })

  it('passes code inside a rainbow through uncoloured (#28)', async function () {
    assert.strictEqual(plain(await render('-=see `x -= 1` here=-')), '<p><span class="rainbowified">see </span><code>x -= 1</code> <span class="rainbowified">here</span></p>\n')
  })

  it('never expands replacement patterns in the html (#24)', async function () {
    const html = await render("-=hello [x](http://a.com/$') world=-\n\n[y](http://z/onmouseover=alert(1)//)")
    assert.ok(html.includes('href="http://a.com/$\'"'))
    assert.strictEqual(html.match(/onmouseover/g).length, 1)
  })

  it('colours emoji and combined characters as one character', async function () {
    const html = await render('-=😀é=-')
    assert.strictEqual((html.match(/<span style="color:#/g) || []).length, 2)
  })

  it('does not loop on themes that refer back to themselves (#31)', async function () {
    assert.ok((await render('-=(theme:loop)hi=-')).includes('rainbowified'))
    assert.ok((await render('-=(theme:ping)hi=-')).includes('rainbowified'))
  })

  it('reads theme colours', async function () {
    const html = await render('-=(theme:flutter)ab=-')
    assert.deepStrictEqual(html.match(/#[\da-f]{6}/g), ['#ff00ff', '#ffff00'])
  })

  it('only takes a colour as the background (#31)', async function () {
    assert.ok((await render('-=(bg:#ff0)hi=-')).includes('style="background-color:#ff0"'))
    assert.ok(!(await render('-=(bg:red"x)hi=-')).includes('background-color'))
  })

  it('reads short hex codes and rebeccapurple', async function () {
    const [short, long] = [await render('~[ab]~(#f00,#0AF,rebeccapurple)'), await render('~[ab]~(#ff0000,#00AAFF,#663399)')]
    assert.ok(long.includes('<span style="color:#ff0000">'))
    assert.strictEqual(short, long)
  })

  it('mirrors the colours (#33)', async function () {
    const html = await render('-=(mirror,red,blue)abcde=-')
    assert.deepStrictEqual(html.match(/#[\da-f]{6}/g), ['#ff0000', '#800080', '#0000ff', '#800080', '#ff0000'])
  })

  it('takes the markers out when posts are off', async function () {
    await save({ postsEnabled: 'off' })
    try {
      assert.strictEqual(await render('-=hi=- `a -= b`'), '<p>hi <code>a -= b</code></p>\n')
    } finally {
      await save({ postsEnabled: 'on' })
    }
  })
})

describe('cleaning titles', function () {
  it('takes the markers out of notifications, emails and federated notes (#36)', async function () {
    const { data } = await lib.cleanNotification({ data: { bodyShort: '[[notifications:user-posted-to, bob, -=Welcome=- all]]' } })
    assert.strictEqual(data.bodyShort, '[[notifications:user-posted-to, bob, Welcome all]]')

    const email = await lib.cleanEmail({ subject: 'Reply in -=Hi=-', html: '<p>-=Hi=-</p>', plaintext: '-=Hi=-' })
    assert.deepStrictEqual(email, { subject: 'Reply in Hi', html: '<p>Hi</p>', plaintext: 'Hi' })

    const { object } = await lib.cleanFederatedNote({ object: { name: '-=(red,blue)Hi=- there' } })
    assert.strictEqual(object.name, 'Hi there')
  })

  it('takes the markers out of the chat list', async function () {
    const data = await lib.cleanTeaser({ teaser: { content: '-=(red)hello=- ~[you]~(blue) there' } })
    assert.strictEqual(data.teaser.content, 'hello you there')
    assert.strictEqual((await lib.cleanTeaser({ teaser: null })).teaser, null)
  })

  it('keeps a brightness of 0 (#32)', async function () {
    const { rainbows } = await lib.configGet({})
    assert.strictEqual(rainbows.lumModifier, 0)
  })
})

describe('composer preview', function () {
  const preview = (text, uid = 1) => process.mainModule.require('./src/socket.io/plugins').rainbows.colorPost({ uid }, text)

  before(async function () {
    await lib.onLoad({ router: {} })
  })

  it('colours escaped text and adds no html of its own', async function () {
    const html = await preview('~[<b>a</b>&]~(red,blue)')
    assert.ok(!html.includes('<b>'))
    assert.strictEqual(plain(html), '<span class="rainbowified">&lt;b&gt;a&lt;&#x2F;b&gt;&amp;</span>')
  })

  it('is only for signed-in users', async function () {
    await assert.rejects(preview('~[a]~', 0))
  })

  it('refuses long text', async function () {
    await assert.rejects(preview('~[' + 'a'.repeat(3000) + ']~'))
  })
})

describe('hardening', function () {
  // The pattern the plugin used before, to check the new matching against.
  const oldPattern = /-=[^\0]+?=-|~\[[^\0]+?\]~(?:\([\w\d:,# ]*?\))?/g
  const oldContent = match => match.startsWith('-=')
    ? match.slice(2, -2).replace(/^\([\w\d:,# ]+?\)/, '')
    : match.slice(2, match.lastIndexOf(']~'))
  const strip = async text => (await lib.cleanFederatedNote({ object: { name: text } })).object.name

  before(async function () {
    await lib.onLoad({ router: {} })
  })

  it('takes linear time on openers with no closers', async function () {
    this.timeout(10000)
    const start = Date.now()
    for (const text of ['-=a'.repeat(300000), '~[a'.repeat(300000), '-=~[a'.repeat(200000), '<code>-=a'.repeat(100000), '<-=a'.repeat(200000)]) {
      assert.strictEqual(await lib.parseRaw(text), text)
      await strip(text)
    }
    assert.ok(Date.now() - start < 2000, 'took ' + (Date.now() - start) + 'ms')
  })

  it('finds the same rainbows as the old pattern', async function () {
    const pieces = ['-=', '=-', '~[', ']~', '(', ')', 'red', ',', ':', '#', ' ', 'a', 'b', '\n', '\0', '-', '=', '~']
    let seed = 1
    const random = n => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n }

    for (let i = 0; i < 20000; i++) {
      let text = ''
      for (let n = 1 + random(25); n > 0; n--) text += pieces[random(pieces.length)]

      const expected = text.replace(oldPattern, oldContent)
      assert.strictEqual(await strip(text), expected, JSON.stringify(text))
    }
  })

  it('limits how much colouring can grow a post', async function () {
    this.timeout(10000)
    const long = '<p>-=(range:2,red,blue)' + 'ab'.repeat(100000) + '=-</p>'
    const tiny = '<p>' + '-=a=-'.repeat(40000) + '</p>'
    const tags = '<p>-=' + '<em>a</em> '.repeat(20000) + '=-</p>'

    for (const text of [long, tiny, tags]) {
      const html = await lib.parseRaw(text)
      assert.ok(html.length < text.length + 100000, html.length + ' chars from ' + text.length)
      assert.ok(!/-=|=-/.test(html.replace(/<[^>]*>/g, '')), 'markers left in')
    }
  })

  it('still colours every character of shorter rainbows', async function () {
    const html = await lib.parseRaw('<p>-=' + 'a'.repeat(1000) + '=-</p>')
    assert.strictEqual(html.match(/<span style="color:#/g).length, 1000)
  })

  it('does not let themes expand without limit', async function () {
    this.timeout(5000)
    assert.ok((await render('-=(theme:tree0)hi=-')).includes('rainbowified'))
  })

  it('does not join brackets into translation tokens when stripping', async function () {
    const { data } = await lib.cleanNotification({ data: { bodyShort: '[[notifications:user-posted-to, bob, a [-=[global:home]=-] b]]' } })
    assert.ok(!data.bodyShort.includes('[[global'), data.bodyShort)
    assert.strictEqual(await strip('[-=x=-] and -=]=-'), '[x] and ]')
  })

  it('keeps feed titles inside their CDATA', async function () {
    let middleware
    await lib.onLoad({ app: { use: fn => { middleware = fn } }, router: {} })

    const feedTitle = (title) => {
      const xml = '<rss><channel><title><![CDATA[' + title.split(']]>').join(']]]]><![CDATA[>') + ']]></title></channel></rss>'
      let sent
      const res = { send: body => { sent = body }, set () {} }
      middleware({ path: '/topic/1.rss' }, res, () => {})
      res.send(xml)

      // The title must still be CDATA sections only, with nothing between them.
      const inner = sent.match(/<title>([^\0]*?)<\/title>/)[1]
      assert.ok(/^<!\[CDATA\[[^\0]*\]\]>$/.test(inner), inner)
      const sections = inner.slice(9, -3).split(']]><![CDATA[')
      assert.ok(sections.every(section => !section.includes(']]>')), inner)
      return sections.join('')
    }

    assert.strictEqual(feedTitle('Feed -=a]]=-><b>x</b> -=end=-'), 'Feed a]]><b>x</b> end')
    assert.ok(!feedTitle('Feed ]-=]=-><b>x</b>').includes(']]><b>'))
  })

  it('takes colours out of chats by authors who may not use them', async function () {
    await save({ postsModsOnly: 'on' })
    try {
      for (const message of ['-=-=nested=-=-', '~[hi]~(red,blue) and -=(bg:red)more=-']) {
        const data = await lib.parseChat({ message, fromuid: 2, parsedMessage: await render(message) })
        assert.ok(!data.parsedMessage.includes('<span'), data.parsedMessage)
      }
    } finally {
      await save({ postsModsOnly: 'off' })
    }
  })
})

describe('settings', function () {
  const load = () => lib.onLoad({ router: {} })
  const themeNames = async () => (await lib.configGet({})).rainbows.themes

  let before

  beforeEach(function () { before = { ...settingsStore } })

  afterEach(async function () {
    Object.keys(settingsStore).forEach((key) => { delete settingsStore[key] })
    await save(before)
  })

  const replaceStore = (values) => {
    Object.keys(settingsStore).forEach((key) => { delete settingsStore[key] })
    Object.assign(settingsStore, values)
  }

  it('uses the defaults on a new forum', async function () {
    replaceStore({})
    await load()
    assert.deepStrictEqual((await lib.configGet({})).rainbows, {
      postsEnabled: true,
      postsModsOnly: false,
      tagsEnabled: true,
      topicsEnabled: true,
      topicsModsOnly: false,
      hueModifier: 0,
      lumModifier: 40,
      themes: ['flutter', 'dashie', 'sunbutt']
    })
  })

  it('only fills in defaults for its own settings', async function () {
    assert.deepStrictEqual(await lib.getSettings({ plugin: 'other', values: { a: 1 } }), { plugin: 'other', values: { a: 1 } })
  })

  it('uses new settings after a save', async function () {
    await load()
    await save({ themes: '[{"name":"fresh","value":"red,blue"}]', hueModifier: '120', tagsEnabled: 'off' })
    const { rainbows } = await lib.configGet({})
    assert.deepStrictEqual([rainbows.themes, rainbows.hueModifier, rainbows.tagsEnabled], [['fresh'], 120, false])
  })

  it('keeps an empty theme list empty, and survives a broken one', async function () {
    await load()
    await save({ themes: '[]' })
    assert.deepStrictEqual(await themeNames(), [])
    await save({ themes: 'oops' })
    assert.deepStrictEqual(await themeNames(), [])
  })

  it('moves settings from older versions once', async function () {
    const old = JSON.stringify({ themes: [{ name: 'mine', value: 'red' }], postsEnabled: 1, tagsEnabled: false, topicsEnabled: 0, postsModsOnly: true, topicsModsOnly: 0, hueModifier: 120, lumModifier: 0 })
    replaceStore({ v: '1.2.0', _: old })
    await load()

    const expected = {
      themes: '[{"name":"mine","value":"red"}]',
      postsEnabled: 'on',
      tagsEnabled: 'off',
      topicsEnabled: 'off',
      postsModsOnly: 'on',
      topicsModsOnly: 'off',
      hueModifier: '120',
      lumModifier: '0'
    }
    assert.deepStrictEqual({ ...settingsStore }, expected)

    // If the old JSON is still around later, it must not undo newer settings.
    await save({ hueModifier: '5', _: old })
    await load()
    assert.deepStrictEqual({ ...settingsStore }, { ...expected, hueModifier: '5' })
  })

  it('falls back to the defaults if the old settings are broken', async function () {
    replaceStore({ v: '1.2.0', _: '{oops' })
    await load()
    assert.deepStrictEqual(await themeNames(), ['flutter', 'dashie', 'sunbutt'])
  })
})
