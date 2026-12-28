'use strict'

const assert = require('assert')
const { alice, bob, forum, plugins, settingsStore, save } = require('./setup')
const markdown = require('markdown-it')({ html: false, xhtmlOut: true, breaks: true, linkify: true })
const sbd = require('sbd')
const pretty = require('pretty')
const lib = require('../library')
const markers = require('../lib/markers')
const RainbowVis = require('../lib/rainbowvis')

// Render like a post: markdown with NodeBB's defaults, then rainbows.
const render = async text => lib.parseRaw(markdown.render(text))

// Strip the colour spans so we can compare structure.
const plain = html => html.replace(/<span style="color:#[\da-f]{6}">([^<]*?)<\/span>/g, '$1')

// Run test with some settings changed.
const withSettings = (values, test) => async function () {
  const before = Object.fromEntries(Object.keys(values).map(key => [key, settingsStore[key]]))
  await save(values)
  try {
    await test()
  } finally {
    await save(before)
  }
}

describe('parse', function () {
  before(async function () {
    await lib.onLoad({ router: {} })
  })

  it('colours each character of a rainbow', async function () {
    const html = await render('-=hello=-')
    assert.strictEqual((html.match(/<span style="color:#/g) || []).length, 5)
    assert.strictEqual(plain(html), '<p><span class="rainbowified">hello</span></p>\n')
  })

  it('leaves dividers alone', async function () {
    for (const text of ['-=-=-=-=-', '=-=-=-=', '-=-=- Rules -=-=-', '-=-=a=-=-', 'x ---===--- x', '-===-', '-==- Rules -==-', '-=--=--=-']) {
      assert.strictEqual(await render(text), '<p>' + text + '</p>\n')
    }
    assert.strictEqual(plain(await render('~[-=-=- Rules -=-=-]~(red)')), '<p><span class="rainbowified">-=-=- Rules -=-=-</span></p>\n')
    assert.strictEqual(plain(await render('-=(red)a -=-=- b=-')), '<p><span class="rainbowified">a -=-=- b</span></p>\n')
    assert.strictEqual(plain(await render('-=-----=-')), '<p><span class="rainbowified">-----</span></p>\n')
    assert.strictEqual(plain(await render('---== a ==---')), '<p>--<span class="rainbowified">= a =</span>--</p>\n')
    assert.strictEqual(plain(await render('-=a=--=b=- -==[c]==-')), '<p><span class="rainbowified">a</span><span class="rainbowified">b</span> <span class="rainbowified">=[c]=</span></p>\n')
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
    await withSettings({ themes: '[{"name":"party","value":"Theme:party,red"}]' }, async function () {
      assert.ok((await render('-=(theme:party)hi=-')).includes('rainbowified'))
    })()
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

  it('takes the markers out when posts are off', withSettings({ postsEnabled: 'off' }, async function () {
    assert.strictEqual(await render('-=hi=- `a -= b`'), '<p>hi <code>a -= b</code></p>\n')
  }))

  it('takes the markers off a rainbow with only an emoji, image or code in it', async function () {
    const image = '<img src="/a.png" alt="a" />'
    assert.strictEqual(await lib.parseRaw('<p>-=' + image + '=- ~[' + image + ' ' + image + ']~(red,blue)</p>'), '<p>' + image + ' ' + image + ' ' + image + '</p>')
    assert.strictEqual(await render('-=`a`=-'), '<p><code>a</code></p>\n')
  })

  it('still colours what comes after one of those', async function () {
    assert.strictEqual(plain(await lib.parseRaw('-=<img src="/a.png">=- -=hi=-')), '<img src="/a.png"> <span class="rainbowified">hi</span>')
  })

  it('leaves empty rainbows as they are', async function () {
    for (const text of ['-= =-', '-=<em></em>=-', '-=(red)=-']) assert.strictEqual(await lib.parseRaw(text), text)
  })

  it('only reads brackets as options if there is nothing else in them', async function () {
    const spaced = text => plain(text).replace(/<\/?span[^>]*>/g, '')

    for (const [text, expected] of [
      ['-=(Solved) My question=-', '(Solved) My question'],
      ['-=(2024) Summer=-', '(2024) Summer'],
      ['-=(Welcome)=-', '(Welcome)'],
      ['-=(red,oops)hi=-', '(red,oops)hi'],
      ['-=(#1234) Login=-', '(#1234) Login'],
      ['-=(Menu) Pizza=-', '(Menu) Pizza'],
      ['-=(100000) members=-', '(100000) members'],
      ['-=(length: 2h) Movie=-', '(length: 2h) Movie'],
      ['-=(Note: hi) all=-', '(Note: hi) all'],
      ['~[hi]~(there)', 'hi(there)'],
      ['~[hi]~ (red)', 'hi (red)']
    ]) {
      assert.strictEqual(spaced(await lib.parseRaw(text)), expected)
      assert.ok((await lib.parseRaw(text)).includes('rainbowified'))
      assert.strictEqual((await lib.cleanFederatedNote({ object: { name: text } })).object.name, expected)
    }

    for (const options of ['red', 'RED, #f00', '#ff0000,ff0000', 'mirror', 'range:3,bg:blue', 'length:2', 'theme:none', ' ', 'rebeccapurple', 'Range:2,BG:Red', 'red,speed:2', '#ff0000,000000']) {
      assert.strictEqual(spaced(await lib.parseRaw('-=(' + options + ')hi=- ~[hi]~(' + options + ')')), 'hi hi', options)
    }
  })

  it('reads option names in any case', async function () {
    const html = await lib.parseRaw('-=(Red,Blue,Range:2,Mirror,BG:white)abcd=-')
    assert.strictEqual(html, await lib.parseRaw('-=(red,blue,range:2,mirror,bg:white)abcd=-'))
    assert.ok(html.includes('background-color:white'))
  })

  it('has the same colour names as RainbowVis', function () {
    const names = require('fs').readFileSync(require.resolve('../lib/rainbowvis'), 'utf8').match(/\w+(?=: "[\dA-F]{6}")/g)
    assert.ok(names.length > 100)
    for (const name of names) assert.ok(markers.isRainbowColour(name), name)
    for (const name of ['menu', 'mark', 'inherit', 'transparent', '#1234', 'constructor']) {
      assert.ok(!markers.isRainbowColour(name), name)
      assert.throws(() => new RainbowVis().setSpectrum(name, name))
    }
  })

  it('skips colours it does not know in themes', withSettings({ themes: '[{"name":"typo","value":"rde,blue"},{"name":"wrong","value":"rde"}]' }, async function () {
    assert.deepStrictEqual((await lib.parseRaw('-=(theme:typo)ab=-')).match(/#[\da-f]{6}/g), ['#0000ff', '#0000ff'])
    assert.ok((await lib.parseRaw('-=(theme:wrong)ab=-')).includes('rainbowified'))
  }))

  it('does not take =- into the address of a link', async function () {
    const html = plain(await render('-=https://example.com/a=- and -=(red)see https://example.com/b=-'))
    assert.strictEqual(html, '<p><a href="https://example.com/a"><span class="rainbowified">https://example.com/a</span></a> and ' +
      '<span class="rainbowified">see </span><a href="https://example.com/b"><span class="rainbowified">https://example.com/b</span></a></p>\n')
  })
})

describe('posts', function () {
  const post = async (postData, type = 'default') => (await lib.parsePost({ postData, type })).postData.content

  before(async function () {
    forum.topics = { 1: { tid: 1, cid: 1 }, 2: { tid: 2, cid: 2 } }
    forum.posts = { 11: 1, 22: 2 }
    await lib.onLoad({ router: {} })
  })

  it('colours posts, but not posts for other servers', async function () {
    assert.ok((await post({ content: '-=hi=-' })).includes('rainbowified'))
    for (const type of ['activitypub.note', 'activitypub.article']) {
      assert.strictEqual(await post({ content: '<p>-=hi=- <code>-=a=-</code></p>' }, type), '<p>hi <code>-=a=-</code></p>')
    }
    assert.strictEqual(await post({ content: '-=hi=-' }, 'markdown'), '-=hi=-')
  })

  it('lets no translation tokens through that NodeBB would have escaped', async function () {
    const escape = async (content, type) => (await lib.escapeBrackets({ postData: { content }, type })).postData.content
    // What's left after NodeBB escapes them and something takes the spans out.
    const text = async content => (await escape(await post({ content }))).replace(/\[\[/g, '&lsqb;&lsqb;').replace(/\]\]/g, '&rsqb;&rsqb;').replace(/<[^>]*>/g, '')
    const shown = html => html.replace(/&lsqb;/g, '[').replace(/&rsqb;/g, ']')

    try {
      forum.version = '4.13.0'
      await lib.onLoad({ router: {} })

      assert.strictEqual(await text('-=[[a:b, c]]=-'), '&lsqb;&lsqb;a:b, c&rsqb;&rsqb;')
      assert.strictEqual(await text('[[a]] -=[b] [ [=-'), '&lsqb;&lsqb;a&rsqb;&rsqb; [b] [ [')
      // The spans don't have to be ours, and code for editing isn't html.
      const typed = '[<span class="rainbowified">[a:b, c]</span>]'
      assert.strictEqual(await escape(typed), '&lsqb;<span class="rainbowified">&lsqb;a:b, c&rsqb;</span>&rsqb;')
      assert.strictEqual(await escape(typed, 'markdown'), typed)

      assert.strictEqual(await escape('[<span title="[[">[</span>[<span>['), '&lsqb;<span title="[[">&lsqb;</span>&lsqb;<span>&lsqb;')
      const long = '[<span>'.repeat(20000)
      assert.strictEqual((await escape(long + '[')).length, long.length + 5 * 20000 + 6)

      // U+0600 and U+0301 make one character with the bracket next to them.
      const parts = ['[', '[', '[', ']', ']', ']', 'a', ' ', '-=', '=-', '~[', ']~', '(red)', '&amp;', '\u0600', '\u0301', '\u200d', '\ufe0f', '\ud83d\ude00', '\ud83c\uddf3', '\u1100', '\u0e33', '\r\n', 'word '.repeat(400)]
      for (let i = 0; i < 1000; i++) {
        const content = '-=' + Array.from({ length: 3 + i % 12 }, (x, j) => parts[Math.floor(Math.random() * parts.length)]).join('') + '=-'
        const plain = await text(content)
        assert.ok(!/\[\[|\]\]/.test(plain), JSON.stringify(content))
        assert.strictEqual(shown(plain), (await post({ content })).replace(/<[^>]*>/g, ''))
      }
    } finally {
      forum.version = '4.17.1'
      await lib.onLoad({ router: {} })
    }

    // Newer versions don't translate their pages.
    const html = await post({ content: '-=[[a:b, c]]=-' })
    assert.strictEqual(await escape(html), html)
  })

  it('leaves code alone in the text versions of posts', async function () {
    // Run our hooks in their order, with NodeBB's own in between.
    const core = { priority: 10, method: async data => ({ ...data, postData: { ...data.postData, content: data.postData.content.replace(/<[^>]*>/g, '') } }) }
    const hooks = require('../plugin.json').hooks
      .filter(({ hook }) => hook === 'filter:parse.post')
      .map(({ method, priority }) => ({ priority, method: lib[method] }))
      .concat(core)
      .sort((a, b) => a.priority - b.priority)

    let data = { postData: { content: '<p>-=(red)hi=- <code>i -= 1; x=-2</code></p>' }, type: 'plaintext' }
    for (const { method } of hooks) data = await method(data)
    assert.strictEqual(data.postData.content, 'hi i -= 1; x=-2')

    const coloured = await lib.cleanPlaintext({ postData: { content: '-=hi=-' }, type: 'default' })
    assert.strictEqual(coloured.postData.content, '-=hi=-')
  })

  it('sends new posts to readers with their colours', async function () {
    forum.saved = { 11: { content: '-=hi=-' }, 12: { content: '<b>hi</b>' }, 13: { content: 'hi', sourceContent: '-=hey=-' } }

    // NodeBB gives each reader a copy of the post.
    const send = async (pid, content) => {
      const { post } = await lib.keepNewPost({ uidsTo: [alice], post: { pid, content } })
      assert.strictEqual(post.content, content)
      return (await lib.restoreNewPost({ uid: alice, post: { ...post } })).post.content
    }

    for (const content of ['hi', '-=hi=-']) assert.strictEqual(plain(await send(11, content)), '<span class="rainbowified">hi</span>')
    assert.strictEqual(plain(await send(13, 'hey')), '<span class="rainbowified">hey</span>')
    assert.strictEqual(await send(12, 'hi'), '<b>hi</b>')
    assert.ok(await lib.keepNewPost({}))
  })

  it('only colours posts by moderators of their category, with or without a tid', withSettings({ postsModsOnly: 'on' }, async function () {
    const coloured = async postData => (await post({ content: '-=hi=-', ...postData })).includes('rainbowified')

    assert.strictEqual(await coloured({ uid: alice, tid: 1 }), true)
    assert.strictEqual(await coloured({ uid: alice, tid: 2 }), false)
    assert.strictEqual(await coloured({ uid: alice, pid: 11 }), true)
    assert.strictEqual(await coloured({ uid: alice, pid: 22 }), false)
    assert.strictEqual(await coloured({ uid: alice }), false)
    assert.strictEqual(await coloured({ uid: bob, tid: 1 }), false)
  }))

  it('clears the post cache when moderators change or a topic moves', withSettings({ postsModsOnly: 'on' }, async function () {
    const clears = async (change) => {
      const before = forum.resets
      await change()
      return forum.resets > before
    }

    for (const groupNames of [['administrators'], ['Global Moderators'], ['global-moderators'], ['cid:1:privileges:moderate'], ['cid:1:privileges:groups:moderate'], ['others', 'helpers']]) {
      assert.strictEqual(await clears(() => lib.onGroupChange({ groupNames, uid: bob })), true, groupNames.join())
    }
    assert.strictEqual(await clears(() => lib.onGroupChange({ groupName: 'helpers', uid: bob })), true)
    assert.strictEqual(await clears(() => lib.onModsMayDiffer({ tid: 1 })), true)

    for (const groupNames of [['others'], ['cid:1:privileges:topics:read'], []]) {
      assert.strictEqual(await clears(() => lib.onGroupChange({ groupNames, uid: bob })), false, groupNames.join())
    }
  }))

  it('does not cut off flagged chat messages after a few letters', async function () {
    // NodeBB does this with the html.
    const notify = async (message) => {
      forum.messages[7] = message
      const html = await lib.parseRaw(message)
      const bodyLong = html.length > 500 ? html.slice(0, 497) + '...' : html
      return (await lib.cleanNotification({ data: { type: 'new-message-flag', nid: 'flag:message:7:2', bodyLong } })).data.bodyLong
    }

    assert.strictEqual(await notify('-=You are a terrible person and I will find you=- **now**'), '<p>You are a terrible person and I will find you <strong>now</strong></p>\n')
    assert.strictEqual(await notify('-=Hi=-'), 'Hi')
    assert.strictEqual(await notify('-=(red,blue)' + 'word '.repeat(200) + '=-'), ('<p>' + 'word '.repeat(200)).slice(0, 497) + '...')
    assert.strictEqual(await notify('word '.repeat(200)), 'word '.repeat(200).slice(0, 497) + '...')
  })

  it('keeps the post cache when everybody may use colours', async function () {
    const before = forum.resets
    await lib.onGroupChange({ groupNames: ['administrators'], uid: bob })
    await lib.onModsMayDiffer({ tid: 1 })
    assert.strictEqual(forum.resets, before)
  })

  it('only shows the composer button to people who can use it', async function () {
    const shown = async payload => (await lib.composerFormatting({ options: [], ...payload })).options.length > 0

    assert.strictEqual(await shown({ uid: bob }), true)
    await withSettings({ postsModsOnly: 'on' }, async function () {
      assert.strictEqual(await shown({ uid: bob }), false)
      assert.strictEqual(await shown({ uid: alice }), true)
      // NodeBB 4.0 doesn't say who it's for.
      assert.strictEqual(await shown({}), true)

      assert.strictEqual((await lib.configGet({ uid: bob })).rainbows.postsAllowed, false)
      assert.strictEqual((await lib.configGet({ uid: alice })).rainbows.postsAllowed, true)
    })()
    await withSettings({ postsEnabled: 'off' }, async function () {
      assert.strictEqual(await shown({ uid: alice }), false)
    })()
  })
})

describe('link previews', function () {
  const hook = (id, priority = 10) => ({ id, priority })
  const plaintext = hook('nodebb-plugin-rainbows', 9)
  const rainbows = () => hook('nodebb-plugin-rainbows', 100)
  const preview = () => hook('nodebb-plugin-link-preview')

  const order = async (hooks) => {
    plugins.loadedHooks = { 'filter:parse.post': hooks }
    await lib.onLoad({ router: {} })
    return plugins.loadedHooks['filter:parse.post'].map(({ id }) => id.replace('nodebb-plugin-', '')).join(' ')
  }

  afterEach(async function () {
    plugins.loadedHooks = {}
    await lib.onLoad({ router: {} })
  })

  it('runs before link previews, after mentions, and before the html is cleaned', async function () {
    assert.strictEqual(
      await order([hook('nodebb-plugin-markdown', 5), plaintext, preview(), hook('nodebb-plugin-mentions'), hook('core'), hook('nodebb-plugin-camo', 100), rainbows()]),
      'markdown rainbows mentions rainbows link-preview core camo'
    )
    assert.strictEqual(await order([hook('nodebb-plugin-mentions'), preview(), rainbows()]), 'mentions rainbows link-preview')
  })

  it('changes nothing without them, or when loaded again', async function () {
    assert.strictEqual(await order([hook('core'), hook('nodebb-plugin-camo', 100), rainbows()]), 'core camo rainbows')
    assert.strictEqual(await order([rainbows(), preview(), hook('core')]), 'rainbows link-preview core')
  })

  it('keeps a coloured link from being replaced by a preview', async function () {
    // A link that's alone in its paragraph gets a preview.
    const alone = /<p><a [^>]*>.*?<\/a><\/p>/
    const text = '~[https://example.com]~(red,blue)\n\n-=one\n\nhttps://example.com\n\ntwo=-'

    await order([rainbows(), preview()])
    const [link, ...rest] = (await render(text)).split('\n')
    assert.ok(!alone.test(link), link)
    assert.ok(alone.test(rest.join('\n')))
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

  it('takes the markers out of federated markdown, but not out of code', async function () {
    const clean = async content => (await lib.cleanFederatedNote({ object: { source: { content } } })).object.source.content

    assert.strictEqual(await clean('-=(red)a=- `-=b=-` ~[c]~(blue)'), 'a `-=b=-` c')
    assert.strictEqual(await clean('```\n-=a=- `x`\n```\n-=b=-'), '```\n-=a=- `x`\n```\nb')
    assert.strictEqual(await clean('``-=a=- ` `` -=`=-'), '``-=a=- ` `` `')
    // Blocks of code, addresses of links
    for (const text of ['~~~\ni -= 2; y=-2\n~~~', 'x\n\n    i -= 1;\n    x=-1;', '\ti -= 1;\n\tx=-1;', '[a](https://e.com/?a-=1&b=-2)', 'https://e.com/?a-=1&b=-2', '<https://e.com/~[a]~>']) {
      assert.strictEqual(await clean(text + '\n\n-=b=-'), text + '\n\nb')
    }
    assert.strictEqual(await clean('-=https://e.com/a=- ~[https://e.com/b]~(red), -=x\n    y=-'), 'https://e.com/a https://e.com/b, x\n    y')
    assert.strictEqual(await clean('(https://e.com)-=(red)wow=- https://e.com-=(red)a=- https://e.com/a_(b)-=c'), '(https://e.com)wow https://e.coma https://e.com/a_(b)-=c')

    for (const link of ['https://e.com', 'Join us at https://e.com']) {
      assert.strictEqual(await clean('~[' + link + ']~(red) -=' + link + '=-'), link + ' ' + link)
    }
    assert.strictEqual(await clean('~~~\r\n-=a=-\r\n~~~\r\n-=b=-'), '~~~\r\n-=a=-\r\n~~~\r\nb')

    // A block can start on the line of a list item, and backticks only make
    // code within a paragraph.
    assert.strictEqual(await clean('1. ```\n   -=code=-\n   ```\n2. -=(red)Hi=-'), '1. ```\n   -=code=-\n   ```\n2. Hi')
    assert.strictEqual(await clean('&#96;&#96;&#96;\n-=code=-\n\n-=code=-\n&#96;&#96;&#96;\n-=(red)Hi=-'), '&#96;&#96;&#96;\n-=code=-\n\n-=code=-\n&#96;&#96;&#96;\nHi')
    for (const between of ['\n\n', '\r\n \r\n', '\n- ', '\n# ', '\n> ', '\n~~~\nx\n~~~\n']) {
      assert.strictEqual(await clean('don`t -=(red)a=-' + between + 'I can`t'), 'don`t a' + between + 'I can`t')
    }
    assert.strictEqual(await clean('# don`t -=(red)a=-\nI can`t'), '# don`t a\nI can`t')
    assert.strictEqual(await clean('`-=a\n-1=-` -=b=-'), '`-=a\n-1=-` b')

    // Text in lists is indented as well, and code in them even more.
    assert.strictEqual(await clean('1. One\n\n    -=(red)a=-\n\n- x\n\n    - -=(red)b=-\n\n          -=code=-'), '1. One\n\n    a\n\n- x\n\n    - b\n\n          -=code=-')
    for (const end of ['\n\nend', '\n> end', '\n# end', '\n```\nend\n```']) {
      assert.strictEqual(await clean('- x' + end + '\n\n    -=code=-'), '- x' + end + '\n\n    -=code=-')
    }
    assert.strictEqual((await lib.cleanFederatedNote({ object: { source: null } })).object.source, null)
  })

  it('reads options with the commas NodeBB escapes in notifications', async function () {
    const { data } = await lib.cleanNotification({ data: { bodyShort: '[[notifications:user-posted-to, bob, -=(red&#44;blue)Hi=- ~[you]~(red&#44; blue)&#44; there]]' } })
    assert.strictEqual(data.bodyShort, '[[notifications:user-posted-to, bob, Hi you&#44; there]]')
  })

  it('finds markers next to brackets that NodeBB has escaped', async function () {
    const notify = async title => (await lib.cleanNotification({ data: { bodyShort: '[[notifications:x, bob, ' + title + ']]' } })).data.bodyShort

    assert.strictEqual(await notify('~&lsqb;&lsqb;Guide] How to post]~(red&#44;blue)'), '[[notifications:x, bob, [Guide] How to post]]')
    assert.strictEqual(await notify('~&lsqb;&lsqb;a] &lsqb;&lsqb;b&rsqb;&rsqb;]~'), '[[notifications:x, bob, [a] &lsqb;&lsqb;b&rsqb;&rsqb;]]')

    // A bracket at the end, next to the ones of the token
    assert.strictEqual(await notify('~[Rules [updated&rsqb;&rsqb;~'), '[[notifications:x, bob, Rules [updated]]]')
    assert.strictEqual(await notify('-=Rules [updated]=-'), '[[notifications:x, bob, Rules [updated]]]')
    assert.strictEqual(await notify('Rules [updated]'), '[[notifications:x, bob, Rules [updated]]]')
    assert.strictEqual(await notify('-=Use=- [[x]]'), '[[notifications:x, bob, Use [[x]]]]')
  })

  it('strips titles as text, not html', async function () {
    const title = '-=I <3 you & me=- >_<'
    assert.strictEqual((await lib.cleanNotification({ data: { topicTitle: title } })).data.topicTitle, 'I <3 you & me >_<')
    assert.strictEqual((await lib.renderHeader({ templateData: { browserTitle: title } })).templateData.browserTitle, 'I <3 you & me >_<')
  })

  it('takes the markers out of titles in emails, where = is escaped', async function () {
    const { html } = await lib.cleanEmail({ html: '<a>-&#x3D;(red,blue)Hi&#x3D;- a &#x3D; b</a>' })
    assert.strictEqual(html, '<a>Hi a &#x3D; b</a>')
  })

  it('does not pair up code from different topics in digests', async function () {
    for (const template of ['digest', 'notification']) {
      const email = { template, subject: 'About -=Hi=-', html: '<p>Why does i -&#x3D; 1 fail?</p><p>I set x&#x3D;-2</p>', plaintext: 'Why does i -= 1 fail?\n\nI set x=-2' }
      assert.deepStrictEqual(await lib.cleanEmail({ ...email }), { ...email, subject: 'About Hi' })
    }
  })

  it('takes markers out of the title in emails about queued posts', async function () {
    const email = await lib.cleanEmail({ template: 'notification', html: '<p>-=(red)Sale=-</p><p><code>i -= 1; x=-2</code></p>', plaintext: '-=(red)Sale=-\n\ni -= 1; x=-2', _raw: { notification: { type: 'post-queue' } } })
    assert.strictEqual(email.html, '<p>Sale</p><p><code>i -= 1; x=-2</code></p>')
    assert.strictEqual(email.plaintext, 'Sale\n\ni -= 1; x=-2')
  })

  it('leaves code in the text version of emails alone', async function () {
    const { plaintext } = await lib.cleanEmail({ html: '<p>-=Hi=-</p><pre><code>if (a &lt; b) i -= 1;\nx=-1;</code></pre>', plaintext: '-=Hi=-\n\nif (a < b) i -= 1;\nx=-1;' })
    assert.strictEqual(plaintext, 'Hi\n\nif (a < b) i -= 1;\nx=-1;')

    const wrapped = await lib.cleanEmail({ html: '<p><code>a -= 1; b =- 2</code></p>', plaintext: 'a -=\n1; b =- 2' })
    assert.strictEqual(wrapped.plaintext, 'a -=\n1; b =- 2')

    const long = 'x -= ' + '1 '.repeat(10000) + '=- y'
    assert.strictEqual((await lib.cleanEmail({ html: '<code>' + long + '</code> -=Hi=-', plaintext: long + ' -=Hi=-' })).plaintext, long + ' Hi')
  })

  it('takes the markers out of posts in notifications', async function () {
    const { data } = await lib.cleanNotification({ data: { bodyLong: '<p>-=(red,blue)hello=- <code>-=a=-</code> ~[you]~ -&#x3D;x&#x3D;-</p>' } })
    assert.strictEqual(data.bodyLong, '<p>hello <code>-=a=-</code> you x</p>')

    // NodeBB sends an email right away if this is over 1000 characters.
    const text = 'Are you coming to the party on Saturday?'
    const chat = await lib.cleanNotification({ data: { type: 'new-chat', bodyLong: '<p>' + await lib.parseRaw('-=' + text + '=-') + '</p>' } })
    assert.strictEqual(chat.data.bodyLong, '<p>' + text + '</p>')
  })

  it('keeps code whole when NodeBB puts a post in a notification as it is saved', async function () {
    const clean = async (saved, bodyLong = saved.content) => {
      forum.saved = { 1: saved }
      return (await lib.cleanNotification({ data: { pid: 1, bodyLong } })).data.bodyLong
    }

    const content = '-=(red,blue)Hi=- **you** `-=a=-`\n\n```\n<b> i -= 1;\nx=-2;\n```'
    const html = '<p>Hi <strong>you</strong> <code>-=a=-</code></p>\n<pre><code>&lt;b&gt; i -= 1;\nx=-2;\n</code></pre>\n'
    assert.strictEqual(await clean({ content, markdown: true }), html)
    // Already coloured
    assert.strictEqual(await clean({ content, markdown: true }, html.replace('Hi', await lib.parseRaw('-=(red,blue)Hi=-'))), html)

    // An edited post, with the old one in the cache
    forum.cached = { 1: '<p>old</p>' }
    assert.strictEqual(await clean({ content, markdown: true }), html)

    // Posts from other servers, and from composers that write html
    const code = '<p>Run <code>i -= 1; x=-2</code> <strong>twice</strong></p>'
    assert.strictEqual(await clean({ content: code }), code)
    assert.strictEqual(await clean({ content: code, sourceContent: 'Run `i -= 1; x=-2` **twice**', markdown: true }), code + '\n')

    // Posts by members who can't use colours
    await withSettings({ postsModsOnly: 'on' }, async () => {
      assert.strictEqual(await clean({ content, markdown: true }), html)
    })()
  })

  it('never leaves a title empty', async function () {
    for (const title of ['-=(red)=-', '-= =-']) {
      assert.strictEqual((await lib.cleanFederatedNote({ object: { name: title } })).object.name, title)
    }
  })

  it('takes the markers out of the chat list', async function () {
    const data = await lib.cleanTeaser({ teaser: { content: '-=(red)hello=- ~[you]~(blue) there' } })
    assert.strictEqual(data.teaser.content, 'hello you there')
    assert.strictEqual((await lib.cleanTeaser({ teaser: null })).teaser, null)

    const code = 'use `i -= 1` and `x=-1`'
    assert.strictEqual((await lib.cleanTeaser({ teaser: { content: code } })).teaser.content, code)
    const old = code.replace(/`/g, '&#96;')
    assert.strictEqual((await lib.cleanTeaser({ teaser: { content: old } })).teaser.content, old)
  })

  it('keeps a brightness of 0 (#32)', async function () {
    const { rainbows } = await lib.configGet({})
    assert.strictEqual(rainbows.lumModifier, 0)
  })
})

describe('topic titles', function () {
  const title = '-=(red)A & B=- <ok>'
  const escaped = '-=(red)A &amp; B=- &lt;ok&gt;'
  const colouredTitle = '<span class="rainbowified">A &amp; B</span> &lt;ok&gt;'

  const clean = async (topic, uid = bob) => (await lib.cleanTopics({ uid, topics: [topic] })).topics[0]

  before(async function () {
    await lib.onLoad({ router: {} })
  })

  it('colours and cleans the titles in every list', async function () {
    const topic = await clean({ tid: 1, title })
    assert.strictEqual(topic.title, 'A & B <ok>')
    assert.strictEqual(plain(topic.rainbowTitle), colouredTitle)
    assert.strictEqual((await clean({ tid: 1, title: 'plain' })).rainbowTitle, null)
    assert.deepStrictEqual((await lib.cleanTopics({ topics: [null] })).topics, [null])
  })

  it('does not escape titles twice on NodeBB 4.13 and older', async function () {
    const topic = await clean({ tid: 1, title: escaped, titleRaw: title })
    assert.strictEqual(topic.title, 'A &amp; B &lt;ok&gt;')
    assert.strictEqual(topic.titleRaw, 'A & B <ok>')
    assert.strictEqual(plain(topic.rainbowTitle), colouredTitle)

    const tagged = '~&lsqb;&lsqb;Tag] Rules [new&rsqb;&rsqb;~(red,blue)'
    const { title: stripped, titleRaw, rainbowTitle } = await clean({ tid: 1, title: tagged, titleRaw: tagged })
    assert.strictEqual(stripped, '[Tag] Rules [new]')
    assert.strictEqual(titleRaw, '[Tag] Rules [new]')
    assert.strictEqual(plain(rainbowTitle), '<span class="rainbowified">&lsqb;Tag] Rules [new&rsqb;</span>')
  })

  it('does not give away the titles of deleted topics', async function () {
    const deleted = { tid: 1, cid: 1, title, deleted: 1 }
    assert.strictEqual((await clean({ ...deleted })).rainbowTitle, null)
    assert.ok((await clean({ ...deleted }, alice)).rainbowTitle)
    assert.ok((await clean({ ...deleted, isOwner: true })).rainbowTitle)
  })

  it('sends coloured and plain titles over the socket', async function () {
    const { colorTopics } = process.mainModule.require('./src/socket.io/plugins').rainbows

    forum.topics = { 1: { tid: 1, title }, 2: { tid: 2, title: 'plain' }, 'a-b': { tid: 'a-b', title: escaped, titleRaw: title } }
    const { topics } = await colorTopics({ uid: bob }, { tids: [1, 2, 'a-b'] })
    assert.deepStrictEqual(topics.map(topic => ({ ...topic, title: plain(topic.title) })), [
      { tid: 1, title: colouredTitle, plain: 'A & B <ok>' },
      { tid: 'a-b', title: colouredTitle, plain: 'A & B <ok>' }
    ])

    // NodeBB 4.13 and older escape [[ in both.
    forum.topics = { 1: { tid: 1, title: '-=a=- &lsqb;&lsqb;b&rsqb;&rsqb;', titleRaw: '-=a=- &lsqb;&lsqb;b&rsqb;&rsqb;' } }
    assert.strictEqual((await colorTopics({ uid: bob }, { tids: [1] })).topics[0].plain, 'a [[b]]')
  })

  it('takes the markers out of titles all over a page', async function () {
    const page = async templateData => (await lib.parseController({ templateData })).templateData

    const topic = await page({
      tid: 1,
      title,
      breadcrumbs: [{ text: title }],
      merger: { mergedIntoTitle: title },
      forker: { forkedFromTitle: title },
      posts: [{ topic: { title } }],
      history: { flags: [{ pid: 1, title }] }
    })
    assert.ok(topic.rainbowTitle)
    delete topic.rainbowTitle
    assert.ok(!JSON.stringify(topic).includes('-='), JSON.stringify(topic))

    // NodeBB 4.13 escapes = in these.
    const code = 'Type -=text=- for colours'
    const metaTags = [{ name: 'title', content: '-&#x3D;(red,blue)A&#x3D;- = b' }, { content: 1 }, { name: 'description', content: code }, { property: 'og:description', content: code }]
    await lib.parseController({ templateData: { tid: 1, title }, res: { locals: { metaTags } } })
    assert.deepStrictEqual(metaTags, [{ name: 'title', content: 'A = b' }, { content: 1 }, { name: 'description', content: code }, { property: 'og:description', content: code }])

    // One that already went through cleanTopics keeps its colours.
    const list = await page({ topics: [await clean({ tid: 1, title })] })
    assert.strictEqual(plain(list.topics[0].rainbowTitle), colouredTitle)

    const categories = await page({ categories: [{ posts: [{ tid: 1, repliedString: '[[topic:replied-in-ago, /a, ' + title + ']]' }] }] })
    assert.ok(!JSON.stringify(categories).includes('-='))
  })

  it('only shows the markers in the composer when it can edit the title', async function () {
    const compose = async data => (await lib.parseController({ templateData: { template: { compose: true }, topicTitle: title, ...data } })).templateData.topicTitle
    assert.strictEqual(await compose({}), 'A & B <ok>')
    assert.strictEqual(await compose({ isTopicOrMain: true }), title)

    const { templateData } = await lib.parseController({ templateData: { template: { compose: true }, titleLabel: '[[topic:composer.replying-to, "-=(red&#44;blue)Hi=- all"]]' } })
    assert.strictEqual(templateData.titleLabel, '[[topic:composer.replying-to, "Hi all"]]')

    assert.strictEqual((await lib.cleanComposer({ title, isMain: false })).title, 'A & B <ok>')
    assert.strictEqual((await lib.cleanComposer({ title, isMain: true })).title, title)
  })

  it('cleans titles that NodeBB makes from a post', async function () {
    // What NodeBB does, here and in posts from other servers
    const sentence = text => sbd.sentences(text, { sanitize: true, newline_boundaries: true })[0]
    const clean = async (title, content) => (await lib.cleanNewTopic({ topic: { tid: 5, title, slug: '5/old', generatedTitle: 1 }, data: { content } })).topic

    assert.deepStrictEqual(
      await clean('-=(red,blue)Good morning.', '-=(red,blue)Good morning. I made this=-'),
      { tid: 5, title: 'Good morning.', slug: '5/good-morning', generatedTitle: 1 }
    )

    for (const [content, title] of [
      // Whole rainbows keep their colours.
      ['-=(red)Hello=- you. More', '-=(red)Hello=- you.'],
      ['-=a=- ~[good. More]~', 'a good.'],
      ['-=(Solved) It works. More=-', '(Solved) It works.'],
      ['~[Good day. All]~(red)', 'Good day.'],
      ['-=(red)I <3 you all. Thanks=-\n\n> quote', 'I &lt;3 you all.'],
      // With the marker on a line of its own
      ['-=(red)\n\nWelcome to my shop\nWe sell things=-', 'Welcome to my shop'],
      ['~[\n' + 'a'.repeat(60) + ']~', 'a'.repeat(47) + '...'],
      ['News: -=\nWe moved=-', 'News:'],
      // NodeBB splits the text at four or more signs in a row, like **-=.
      ['**-=(red)Big sale=- this weekend**', '**Big sale this weekend**'],
      ['**-=(red)Big sale=-, -=(blue)now=-!**', '**Big sale, now!**'],
      ['-=a=--=b=- c', 'ab c'],
      ['---===---\n-=Hi=-', '-=Hi=-'],
      // Nothing to clean
      ['plain. -=a=-', 'plain.'],
      ['(red) Hi -=(red)all=-', '(red) Hi -=(red)all=-'],
      ['Use `i -= 1` to count down. Then -=(red)good luck=-!', 'Use `i -= 1` to count down.'],
      ['Read x~[0] first. -=(red)Good luck=-!', 'Read x~[0] first.']
    ]) {
      assert.strictEqual((await clean(sentence(content), content)).title, title, content)
    }

    for (const [content, title] of [
      ['<p>-=(red)Don&#39;t panic. We are here=-</p>', "Don't panic."],
      ['<p>~[</p><p>I &lt;3 <b>you</b></p><p>all]~</p>', 'I &lt;3 you'],
      ['<p>Use <code>i -= 1</code> to count down. -=Hi=-</p>', 'Use i -= 1 to count down.']
    ]) {
      assert.strictEqual((await clean(sentence(pretty(content)), content)).title, title, content)
    }

    // A content warning
    assert.strictEqual((await clean('Spiders', '<p>-=(red)Look. A spider=-</p>')).title, 'Spiders')
    // A title somebody typed
    const typed = { topic: { title: '-=typed' }, data: { content: '-=typed' } }
    assert.strictEqual((await lib.cleanNewTopic(typed)).topic.title, '-=typed')
  })

  it('leaves the options out of the titles to sort by', async function () {
    const { titles } = await lib.cleanSortTitles({ titles: ['-=(yellow,red)Apple=-', '~[Date]~(blue)', 'Plain', '', undefined] })
    assert.deepStrictEqual(titles, ['Apple', 'Date', 'Plain', '', undefined])
  })

  it('leaves the options out of addresses', async function () {
    const slug = async title => (await lib.cleanSlug({ topic: { tid: 5, title, slug: '5/old' } })).topic.slug

    assert.strictEqual(await slug('-=(red,blue)Good news=- everyone'), '5/good-news-everyone')
    assert.strictEqual((await lib.cleanNewTopic({ topic: { tid: 5, title: '~[Hi]~(red)' }, data: {} })).topic.slug, '5/hi')
    assert.strictEqual(await slug('-=(red)?!=-'), '5/topic')
    assert.strictEqual(await slug('plain'), '5/old')
    assert.strictEqual(await slug(undefined), '5/old')
  })

  it('takes the markers out of titles in responses', async function () {
    let middleware
    await lib.onLoad({ app: { use: fn => { middleware = fn } }, router: {} })

    const send = (path, body, method = 'GET') => {
      let sent
      const res = { json: (body) => { sent = body } }
      let passed = false
      middleware({ path, method }, res, () => { passed = true })
      assert.ok(passed)
      res.json(body)
      return sent
    }

    assert.strictEqual(send('/api/v3/topics/1', { response: { tid: 1, title } }).response.title, 'A & B <ok>')
    assert.strictEqual(send('/forum/api/v3/posts/1/diffs/2', { response: { pid: 1, topic: { title } } }).response.topic.title, 'A & B <ok>')
    assert.strictEqual(send('/api/v3/topics', { response: { tid: 1, title } }, 'POST').response.title, title)
    for (const path of ['/topic/1', '/topic/1/', '/topic/1/a-b', '/forum/topic/1/a-b/2']) assert.strictEqual(send(path, { name: title }).name, 'A & B <ok>')
    assert.strictEqual(send('/api/recent/posts/day', [{ topic: { title } }])[0].topic.title, 'A & B <ok>')
    assert.strictEqual(send('/forum/api/topic/teaser/1', { topic: { title } }).topic.title, 'A & B <ok>')
    assert.strictEqual(send('/user/bob', { name: title }).name, title)
    assert.strictEqual(send('/api/v3/ping', null), null)
  })

  it('takes the markers out of quick search results', async function () {
    const { result } = await lib.cleanSearch({ result: { posts: [{ topic: { title } }, null] } })
    assert.strictEqual(result.posts[0].topic.title, 'A & B <ok>')
    await lib.cleanSearch({ result: {} })
  })

  it('leaves posts in search results without colours, since NodeBB highlights words there', async function () {
    const search = async content => (await lib.cleanSearch({ result: { posts: [{ content: await lib.parseRaw(content) }] } })).result.posts[0].content

    assert.strictEqual(await search('<p>-=(red,blue)big <b>sale</b> &amp; more=- today <code>-=a=-</code> ~[now]~(red,bg:black)</p>'), '<p>big <b>sale</b> &amp; more today <code>-=a=-</code> now</p>')
    const long = 'word '.repeat(6000)
    assert.strictEqual(await search('-=' + long + '=-'), long)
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

  it('works for guests, since forums can let them post', async function () {
    assert.ok((await preview('~[a]~', 0)).includes('rainbowified'))
  })

  it('is off when rainbows in posts are', withSettings({ postsEnabled: 'off' }, async function () {
    await assert.rejects(preview('~[a]~'))
  }))

  it('refuses long text', async function () {
    await assert.rejects(preview('~[' + 'a'.repeat(3000) + ']~'))
  })
})

describe('hardening', function () {
  // The pattern the plugin used before, to check the new matching against.
  // It took anything in the brackets as options. With the pieces used below,
  // only red and empty ones are.
  const options = '\\( *(?:red)? *(?:, *(?:red)? *)*\\)'
  const oldPattern = new RegExp('-=[^\\0]+?=-|~\\[[^\\0]+?\\]~(?:' + options + ')?', 'g')
  const oldContent = match => match.startsWith('-=')
    ? match.slice(2, -2).replace(new RegExp('^(?!\\(\\))' + options), '')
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

  it('takes linear time on many rainbows', async function () {
    this.timeout(60000)
    const start = Date.now()
    for (const piece of ['-=a=- ', '-=a=-', '~[]~', ']~~[']) {
      const text = piece.repeat(Math.ceil(600000 / piece.length)) + '~[b]~'
      await lib.parseRaw(text)
      await strip(text)
    }
    assert.ok(Date.now() - start < 3000, 'took ' + (Date.now() - start) + 'ms')
  })

  it('finds the same rainbows as the old pattern', async function () {
    const pieces = ['-=', '-=', '-=(', '=-', '=-', '~[', '~[', ']~', ']~(', '(', ')', ')', 'red', 'red', ',', ':', '#', ' ', 'x', 'y', '\n', '\0', '-', '=', '~']
    let seed = 1
    const random = (n) => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff
      return (seed >>> 12) % n
    }
    let options = 0

    for (let i = 0; i < 30000; i++) {
      let text = ''
      for (let n = 1 + random(25); n > 0; n--) text += pieces[random(pieces.length)]

      // Dividers are left alone now.
      if (/-=-=|=-=-|-=[-=]*=-/.test(text)) continue

      const expected = text.replace(oldPattern, oldContent)
      if (/-=\([^)]*red[^)]*\)[^\0]*=-/.test(text)) options++
      // Text that would end up empty is left alone.
      assert.strictEqual(await strip(text), expected.trim() ? expected : text, JSON.stringify(text))
    }

    assert.ok(options > 200, 'only ' + options + ' with options')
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

  it('takes linear time on rainbows that stay plain', async function () {
    this.timeout(10000)
    const start = Date.now()
    for (const piece of ['-=<img src="a">=-<br>', '-= =-<br>', '-=(oops)a=-<br>', '~[a]~(oops)<br>', '-=<code>a</code>=-<br>']) await lib.parseRaw(piece.repeat(30000))
    assert.ok(Date.now() - start < 3000, 'took ' + (Date.now() - start) + 'ms')
  })

  it('takes linear time on markdown', async function () {
    const start = Date.now()
    for (const text of ['~'.repeat(200000) + '\u2028x', '`'.repeat(200000) + '\rx', 'https://a/('.repeat(20000), '    -=a\n\n'.repeat(20000), '- '.repeat(100000) + 'x', '\n ` \n'.repeat(50000), '\n' + ' '.repeat(200000) + 'x']) markers.stripMarkdown(text)
    assert.ok(Date.now() - start < 1000, 'took ' + (Date.now() - start) + 'ms')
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
      postsAllowed: true,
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

  it('moves themes and the tag setting from 1.0 to 1.5', async function () {
    replaceStore({ v: '1.0.0', _: JSON.stringify({ rainbowifyTags: false, themes: ['mine=red,blue', 'oops'], lumModifier: 500 }) })
    await load()
    assert.strictEqual(settingsStore.themes, '[{"name":"mine","value":"red,blue"}]')
    assert.strictEqual(settingsStore.tagsEnabled, 'off')
    assert.strictEqual(settingsStore.lumModifier, '40')

    replaceStore({ v: '1.4.0', _: JSON.stringify({ themes: { mine: 'red,blue', yours: 'pink' } }) })
    await load()
    assert.strictEqual(settingsStore.themes, '[{"name":"mine","value":"red,blue"},{"name":"yours","value":"pink"}]')
  })

  it('falls back to the defaults if the old settings are broken', async function () {
    replaceStore({ v: '1.2.0', _: '{oops' })
    await load()
    assert.deepStrictEqual(await themeNames(), ['flutter', 'dashie', 'sunbutt'])
  })
})
