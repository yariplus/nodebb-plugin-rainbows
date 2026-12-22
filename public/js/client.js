/* globals $, config, socket, ajaxify, bootbox */

// Leading semicolon because NodeBB concatenates plugin scripts.
;(function () {
  'use strict'

  const settings = config.rainbows || {}

  const PRESETS = [
    'red', 'orange', 'yellow', 'lime', 'cyan', 'blue', 'blueviolet', 'violet', 'magenta',
    'maroon', 'sienna', 'olive', 'green', 'teal', 'navy', 'purple',
    'white', 'silver', 'gray', 'black'
  ]

  const escapeHtml = text => $('<div>').text(text).html()

  // The code that reads rainbows on the server too, from lib/markers.js.
  let markers = null
  const loadMarkers = () => new Promise(function (resolve, reject) {
    if (markers) return resolve()

    require(['rainbows-markers'], function (loaded) {
      markers = loaded
      resolve()
    }, reject)
  })
  loadMarkers().catch(console.error)

  const plainText = text => markers ? markers.stripText(text) : text

  // Composer button + dialog
  if (settings.postsEnabled) {
    // First event is the popup composer, second is the full-page one.
    $(window).one('action:composer.loaded action:composer.enhanced', function () {
      require(['composer/formatting'], function (formatting) {
        formatting.addButtonDispatch('rainbows', function (textarea, selectionStart, selectionEnd) {
          // The dialog would open behind a composer that fills the screen.
          formatting.exitFullscreen()
          openDialog(textarea, selectionStart, selectionEnd)
        })
      })
    })
  }

  // The preview doesn't know who's writing, so it has colours for everyone.
  if (!settings.postsAllowed) {
    require(['hooks'], function (hooks) {
      hooks.on('action:composer.preview', function (data) {
        data.preview.find('.rainbowified').each(function () { $(this).replaceWith(document.createTextNode($(this).text())) })
      })
    })
  }

  // Whether the dialog is open or opening, so a double click opens only one
  let dialogOpen = false

  function openDialog (textarea, selectionStart, selectionEnd) {
    if (dialogOpen) return
    dialogOpen = true

    const failed = function (err) {
      dialogOpen = false
      console.error(err)
    }

    require(['translator'], function (translator) {
      loadMarkers().then(function () {
        return translator.translate('[[rainbows:example-text]]')
      }).then(function (example) {
        return buildDialog(translator, example, textarea, selectionStart, selectionEnd)
      }).catch(failed)
    }, failed)
  }

  // What to put in the new rainbow: { start, end, text }, where text is what's
  // between start and end, without any rainbows that are there already.
  function readSelection (value, start, end) {
    const selected = value.slice(start, end)

    // Leave out the spaces around it. If there's nothing else, only use start.
    if (selected.trim()) {
      start += selected.length - selected.trimStart().length
      end -= selected.length - selected.trimEnd().length
    } else {
      end = start
    }

    const masked = markers.maskMarkdown(value)

    // Rainbows can't be inside each other, so if it's in one, or has a part of
    // one in it, change all of that one.
    markers.findRainbows(masked).forEach(function (rainbow) {
      if (rainbow.start < end && rainbow.end > start) {
        start = Math.min(start, rainbow.start)
        end = Math.max(end, rainbow.end)
      }
    })

    return { start, end, text: markers.stripMarkers(value.slice(start, end), masked.slice(start, end)) }
  }

  function buildDialog (translator, example, textarea, selectionStart, selectionEnd) {
    const { start, end, text } = readSelection($(textarea).val(), selectionStart, selectionEnd)
    const colors = []
    const themes = Array.isArray(settings.themes) ? settings.themes : []
    let theme = ''

    const swatch = color => '<button type="button" class="btn btn-light border p-1 m-1 rainbows-color" data-color="' + color + '" title="' + color + '">' +
      '<span class="d-block rainbows-swatch" style="background-color:' + color + '"></span></button>'

    const themePicker = themes.length ?
      '<label class="form-label" for="rainbows-theme">[[rainbows:theme]]</label>' +
      '<select class="form-select mb-3 rainbows-theme" id="rainbows-theme">' +
        '<option value="">[[rainbows:no-theme]]</option>' +
        themes.map(name => '<option value="' + escapeHtml(name) + '">' + escapeHtml(name) + '</option>').join('') +
      '</select>' :
      ''

    const html =
      '<div class="rainbows-dialog">' +
        '<label class="form-label">[[rainbows:preview]]</label>' +
        '<div class="card card-body mb-3 rainbows-preview"></div>' +
        themePicker +
        '<label class="form-label">[[rainbows:add-color]]</label>' +
        '<div class="mb-2">' + PRESETS.map(swatch).join('') + '</div>' +
        '<div class="d-flex align-items-center gap-2 mb-3">' +
          '<input type="color" class="form-control form-control-color rainbows-custom" value="#ff69b4" title="[[rainbows:custom-color]]">' +
          '<button type="button" class="btn btn-light border rainbows-add-custom"><i class="fa fa-plus"></i> [[rainbows:add-custom-color]]</button>' +
        '</div>' +
        '<label class="form-label">[[rainbows:remove-color]]</label>' +
        '<div>' +
          '<button type="button" class="btn btn-light border me-1 rainbows-remove-one"><i class="fa fa-minus"></i> [[rainbows:remove-one]]</button>' +
          '<button type="button" class="btn btn-light border rainbows-remove-all"><i class="fa fa-minus"></i> [[rainbows:remove-all]]</button>' +
        '</div>' +
      '</div>'

    // Theme colours go first, then any picked here.
    const options = () => {
      const all = (theme ? ['theme:' + theme] : []).concat(colors)
      return all.length ? '(' + all.join(',') + ')' : ''
    }

    return Promise.all([
      translator.translate(html),
      translator.translate('[[rainbows:rainbows]]'),
      translator.translate('[[modules:bootbox.cancel]]'),
      translator.translate('[[rainbows:insert]]')
    ]).then(function (translated) {
      const $body = $(translated[0])

      function preview () {
        // Server escapes the text. Long selections are cut to 500 chars.
        socket.emit('plugins.rainbows.colorPost', '~[' + Array.from(text || example).slice(0, 500).join('') + ']~' + options(), function (err, html) {
          if (err) return console.error(err)
          $body.find('.rainbows-preview').html(html)
        })
      }

      $body.on('change', '.rainbows-theme', function () {
        theme = $(this).val()
        preview()
      })
      $body.on('click', '.rainbows-color', function () {
        colors.push($(this).attr('data-color'))
        preview()
      })
      $body.on('click', '.rainbows-add-custom', function () {
        colors.push($body.find('.rainbows-custom').val())
        preview()
      })
      $body.on('click', '.rainbows-remove-one', function () {
        colors.pop()
        preview()
      })
      $body.on('click', '.rainbows-remove-all', function () {
        colors.length = 0
        preview()
      })

      function insert () {
        require(['composer/controls', 'composer/preview'], function (controls, composerPreview) {
          const inserted = text || example

          controls.updateTextareaSelection(textarea, start, end)
          if (start === end) {
            controls.insertIntoTextarea(textarea, '~[' + inserted + ']~' + options())
          } else if (text === $(textarea).val().slice(start, end)) {
            controls.wrapSelectionInTextareaWith(textarea, '~[', ']~' + options())
          } else {
            controls.replaceSelectionInTextareaWith(textarea, '~[' + inserted + ']~' + options())
          }
          controls.updateTextareaSelection(textarea, start + 2, start + 2 + inserted.length)

          composerPreview.render($(textarea).parents('[component="composer"]'))
        })
      }

      bootbox.dialog({
        title: translated[1],
        message: $body,
        className: 'rainbows-modal',
        onEscape: true,
        buttons: {
          cancel: { label: translated[2], className: 'btn-link' },
          insert: { label: translated[3], className: 'btn-primary', callback: insert }
        }
      }).on('hidden.bs.modal', function () {
        dialogOpen = false
        textarea.focus()
      })

      preview()
    })
  }

  // Colour tags based on their first few letters.
  if (settings.tagsEnabled) {
    // 0 to 25 for a to z. Other alphabets, numbers and signs get one of those
    // as well, and if the tag is too short it counts as an m.
    const index = (tag, i) => {
      const letter = tag.charAt(i).toLowerCase() || 'm'
      return letter >= 'a' && letter <= 'z' ? letter.charCodeAt(0) - 97 : letter.charCodeAt(0) % 26
    }

    // Use [data-tag], not .tag: Harmony puts .tag on the whole tag page.
    // It's empty on the "All tags" entry of the tag filter.
    const TAGS = '[data-tag]:not([data-tag=""])'

    const colorTags = function ($tags) {
      if (ajaxify.data && ajaxify.data.template && String(ajaxify.data.template.name).startsWith('admin')) return

      $tags.each(function () {
        // The x that removes a tag from the search filters
        if ($(this).is('[component="tag/filter/delete"]')) return

        const tag = String($(this).attr('data-tag'))
        // In the tag filter, the name has a colour of its own.
        const name = $(this).find('[component="tag-markup"]')[0] || this
        const x = index(tag, 0)
        const y = index(tag, 1)
        const z = index(tag, 2)
        const lumModifier = settings.lumModifier > 80 || settings.lumModifier < 0 ? 40 : settings.lumModifier
        const hue = (x * 14 + z * 28 + settings.hueModifier) % 360
        const sat = 100 - z
        const lum = 95 - y / 6 - lumModifier

        // Harmony sets tag colours with !important, so we have to as well.
        name.style.setProperty('color', 'hsl(' + hue + ',' + sat + '%,' + lum + '%)', 'important')
      })
    }

    // NodeBB has no event for some of the places that add tags, such as the
    // tag search and a topic whose tags were edited, so watch the page.
    new MutationObserver(function (changes) {
      changes.forEach(function (change) {
        change.addedNodes.forEach(function (node) {
          if (node.nodeType === Node.ELEMENT_NODE) colorTags($(node).find(TAGS).addBack(TAGS))
        })
      })
    }).observe(document.documentElement, { childList: true, subtree: true })

    // For the tags that were on the page before this script
    $(window).on('action:ajaxify.end', function () { colorTags($(TAGS)) })
  }

  const onTopicPage = () => !!(ajaxify.data && ajaxify.data.tid && ajaxify.data.template && ajaxify.data.template.name === 'topic')

  const colorTopics = function (tids, apply) {
    tids = tids.filter(Boolean)
    if (!tids.length) return

    socket.emit('plugins.rainbows.colorTopics', { tids: tids }, function (err, result) {
      if (err || !result || !Array.isArray(result.topics)) return
      result.topics.forEach(apply)
    })
  }

  const askTopicPage = function () {
    if (!onTopicPage()) return

    colorTopics([ajaxify.data.tid], function (topic) {
      const $title = $('[component="topic/title"]')
      const $navbarTitle = $('[component="navbar/title"] span')
      const $breadcrumb = $('[component="breadcrumb/current"]')

      // After an edit NodeBB fades the titles out, puts the new text in and
      // fades them back. Wait for that, or it would overwrite ours.
      $title.add($navbarTitle).add($breadcrumb).promise().done(function () {
        if (!onTopicPage() || String(topic.tid) !== String(ajaxify.data.tid)) return

        $title.html(topic.title)
        $navbarTitle.text(topic.plain)
        // Up to 4.13 NodeBB takes the span out of it when it changes the text.
        $breadcrumb.each(function () {
          const $span = $(this).find('span')
          ;($span.length ? $span : $(this)).text(topic.plain)
        })

        // NodeBB uses these for the composer and share links. Up to 4.13 title
        // is html, titleRaw is the text, and both have [[ escaped.
        const old = ajaxify.data.titleRaw !== undefined
        const escaped = topic.plain.replace(/\[\[/g, '&lsqb;&lsqb;').replace(/\]\]/g, '&rsqb;&rsqb;')
        ajaxify.data.title = old ? escapeHtml(topic.plain).replace(/\[\[/g, '&lsqb;&lsqb;').replace(/\]\]/g, '&rsqb;&rsqb;') : topic.plain
        if (old) ajaxify.data.titleRaw = escaped
      })
    })
  }

  // NodeBB shows an edited title as typed, markers and all. This runs before
  // NodeBB's own listener, so take them out, and then ask for the colours.
  // This is needed with coloured titles off too.
  socket.on('event:post_edited', function (data) {
    if (!data || !data.topic || !data.topic.renamed || !data.topic.title) return

    const plain = plainText(data.topic.title)
    if (plain === data.topic.title) return

    data.topic.title = plain
    if (onTopicPage() && String(data.topic.tid) === String(ajaxify.data.tid)) askTopicPage()
  })

  // Themes like Peace and Lavender have the title in the first post, and when
  // NodeBB loads more posts, it's as typed. Needed with coloured titles off too.
  $(window).on('action:posts.loaded', function () {
    if (!onTopicPage()) return

    const $typed = $('[component="topic/title"]').filter(function () {
      return plainText($(this).text()) !== $(this).text()
    })
    if (!$typed.length) return

    $typed.each(function () { $(this).text(plainText($(this).text())) })
    askTopicPage()
  })

  // The World page shows the titles of new posts as they come in.
  socket.on('event:new_post', function (data) {
    (data && Array.isArray(data.posts) ? data.posts : []).forEach(function (post) {
      if (post && post.topic && post.topic.title) post.topic.title = plainText(post.topic.title)
    })
  })

  // Titles arrive plain, with the coloured html in rainbowTitle (see
  // parseController in library.js). Topics without a rainbowTitle field
  // didn't go through it, so fetch those over the socket.
  if (settings.topicsEnabled) {
    // Compare whole ids: topics from other servers have ones like 3f2b0c1e-…
    // In the Lavender theme, the header is the link.
    const listTitles = tid => $('[component="category/topic"]').filter(function () {
      return $(this).attr('data-tid') === String(tid)
    }).find('[component="topic/header"] a, a[component="topic/header"]')

    // Apply any rainbowTitles we have. Returns the tids that had none.
    const applyTitles = function (topics) {
      const unknown = []

      ;(topics || []).forEach(function (topic) {
        if (!topic) return
        if (topic.rainbowTitle === undefined) return unknown.push(topic.tid)
        if (topic.rainbowTitle) listTitles(topic.tid).html(topic.rainbowTitle)
      })

      return unknown
    }

    const applyTopicPage = function () {
      if (onTopicPage() && ajaxify.data.rainbowTitle) $('[component="topic/title"]').html(ajaxify.data.rainbowTitle)
    }

    // Fires once the page content is in the DOM, before it's shown.
    $(window).on('action:ajaxify.contentLoaded', function () {
      if (!ajaxify.data) return
      applyTitles(ajaxify.data.topics)
      applyTopicPage()
    })

    // Topic lists, including infinite scroll
    $(window).on('action:topics.loaded', function (ev, data) {
      colorTopics(applyTitles(data && data.topics), function (topic) {
        listTitles(topic.tid).html(topic.title)
      })
    })

    $(window).on('action:topic.loaded', function () {
      if (onTopicPage() && ajaxify.data.rainbowTitle === undefined) return askTopicPage()
      applyTopicPage()
    })
  }
}())
