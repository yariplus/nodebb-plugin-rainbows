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

  // Composer button + dialog
  if (settings.postsEnabled) {
    // First event is the popup composer, second is the full-page one.
    $(window).one('action:composer.loaded action:composer.enhanced', function () {
      require(['composer/formatting'], function (formatting) {
        formatting.addButtonDispatch('rainbows', openDialog)
      })
    })
  }

  function openDialog (textarea, selectionStart, selectionEnd) {
    require(['translator'], function (translator) {
      translator.translate('[[rainbows:example-text]]').then(function (example) {
        buildDialog(translator, example, textarea, selectionStart, selectionEnd)
      })
    })
  }

  function buildDialog (translator, example, textarea, selectionStart, selectionEnd) {
    const selection = $(textarea).val().slice(selectionStart, selectionEnd)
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

    Promise.all([
      translator.translate(html),
      translator.translate('[[rainbows:rainbows]]'),
      translator.translate('[[modules:bootbox.cancel]]'),
      translator.translate('[[rainbows:insert]]')
    ]).then(function (translated) {
      const $body = $(translated[0])

      function preview () {
        // Server escapes the text. Long selections are cut to 500 chars.
        socket.emit('plugins.rainbows.colorPost', '~[' + Array.from(selection || example).slice(0, 500).join('') + ']~' + options(), function (err, html) {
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
          if (selectionStart === selectionEnd) {
            controls.insertIntoTextarea(textarea, '~[' + example + ']~' + options())
            controls.updateTextareaSelection(textarea, selectionStart + 2, selectionStart + 2 + example.length)
          } else {
            controls.wrapSelectionInTextareaWith(textarea, '~[', ']~' + options())
            controls.updateTextareaSelection(textarea, selectionStart + 2, selectionEnd + 2)
          }

          composerPreview.render($(textarea).parents('[component="composer"]'))
        })
      }

      bootbox.dialog({
        title: translated[1],
        message: $body,
        className: 'rainbows-modal',
        buttons: {
          cancel: { label: translated[2], className: 'btn-link' },
          insert: { label: translated[3], className: 'btn-primary', callback: insert }
        }
      })

      preview()
    })
  }

  // Colour tags based on their first few letters.
  if (settings.tagsEnabled) {
    const LETTERS = 'abcdefghijklmnopqrstuvwxyz'
    const index = (tag, i) => {
      const at = LETTERS.indexOf((tag.charAt(i) || 'm').toLowerCase())
      return at === -1 ? 12 : at
    }

    const colorTags = function () {
      if (ajaxify.data && ajaxify.data.template && String(ajaxify.data.template.name).startsWith('admin')) return

      // Use [data-tag], not .tag: Harmony puts .tag on the whole tag page.
      // It's empty on the "All tags" entry of the tag filter.
      $('[data-tag]:not([data-tag=""])').each(function () {
        const $tag = $(this)
        const tag = String($tag.attr('data-tag'))
        const x = index(tag, 0)
        const y = index(tag, 1)
        const z = index(tag, 2)
        const lumModifier = settings.lumModifier > 80 || settings.lumModifier < 0 ? 40 : settings.lumModifier
        const hue = (x * 14 + z * 28 + settings.hueModifier) % 360
        const sat = 100 - z
        const lum = 95 - y / 6 - lumModifier

        // Harmony sets tag colours with !important, so we have to as well.
        this.style.setProperty('color', 'hsl(' + hue + ',' + sat + '%,' + lum + '%)', 'important')
      })
    }

    $(window).on('action:ajaxify.end action:topics.loaded action:posts.loaded', colorTags)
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

      // After an edit NodeBB fades the titles out, puts the new text in and
      // fades them back. Wait for that, or it would overwrite ours.
      $title.add($navbarTitle).promise().done(function () {
        if (!onTopicPage() || String(topic.tid) !== String(ajaxify.data.tid)) return

        $title.html(topic.title)
        $navbarTitle.text(topic.plain)
        // NodeBB uses this for the composer and share links.
        ajaxify.data.title = topic.plain
      })
    })
  }

  // NodeBB shows an edited title as typed, markers and all, so fetch it again.
  // This is needed with coloured titles off too.
  $(window).on('action:posts.edited', function (ev, data) {
    if (data && data.topic && data.topic.renamed) askTopicPage()
  })

  // Titles arrive plain, with the coloured html in rainbowTitle (see
  // parseController in library.js). Topics without a rainbowTitle field
  // didn't go through it, so fetch those over the socket.
  if (settings.topicsEnabled) {
    const listSelector = tid => '[component="category/topic"][data-tid="' + parseInt(tid, 10) + '"] [component="topic/header"] a'

    // Apply any rainbowTitles we have. Returns the tids that had none.
    const applyTitles = function (topics) {
      const unknown = []

      ;(topics || []).forEach(function (topic) {
        if (!topic) return
        if (topic.rainbowTitle === undefined) return unknown.push(topic.tid)
        if (topic.rainbowTitle) $(listSelector(topic.tid)).html(topic.rainbowTitle)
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
        $(listSelector(topic.tid)).html(topic.title)
      })
    })

    $(window).on('action:topic.loaded', function () {
      if (onTopicPage() && ajaxify.data.rainbowTitle === undefined) return askTopicPage()
      applyTopicPage()
    })
  }
}())
