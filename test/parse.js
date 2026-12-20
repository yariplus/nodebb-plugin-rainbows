'use strict'

const assert = require('assert')
const { settingsStore } = require('./setup')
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

  it('mirrors the colours (#33)', async function () {
    const html = await render('-=(mirror,red,blue)abcde=-')
    assert.deepStrictEqual(html.match(/#[\da-f]{6}/g), ['#ff0000', '#800080', '#0000ff', '#800080', '#ff0000'])
  })

  it('takes the markers out when posts are off', async function () {
    settingsStore.postsEnabled = 0
    try {
      assert.strictEqual(await render('-=hi=- `a -= b`'), '<p>hi <code>a -= b</code></p>\n')
    } finally {
      settingsStore.postsEnabled = 1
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
