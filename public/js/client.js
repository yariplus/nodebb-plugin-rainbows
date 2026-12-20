/* globals $, config, socket, ajaxify, bootbox */

// NodeBB joins plugin scripts into one file, hence the leading semicolon.
;(function () {
  'use strict'

  const settings = config.rainbows || {}

  const PRESETS = [
    'red', 'orange', 'yellow', 'lime', 'cyan', 'blue', 'blueviolet', 'violet', 'magenta',
    'maroon', 'sienna', 'olive', 'green', 'teal', 'navy', 'purple',
    'white', 'silver', 'gray', 'black'
  ]

  const escapeHtml = text => $('<div>').text(text).html()

  // Composer button and its dialog.
  if (settings.postsEnabled) {
    // The pop-up composer fires the first of these, the full-page one the second.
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

    // A theme's colours come first, the colours picked here are added to them.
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
        // The server escapes the text before colouring it. Only the start of
        // a long selection is shown.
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

  // Tags get a colour derived from their first letters.
  if (settings.tagsEnabled) {
    const LETTERS = 'abcdefghijklmnopqrstuvwxyz'
    const index = (tag, i) => {
      const at = LETTERS.indexOf((tag.charAt(i) || 'm').toLowerCase())
      return at === -1 ? 12 : at
    }

    const colorTags = function () {
      if (ajaxify.data && ajaxify.data.template && String(ajaxify.data.template.name).startsWith('admin')) return

      // Only tags carry data-tag. Harmony also has a .tag class on the whole
      // tag page, which must not be coloured.
      $('[data-tag]').each(function () {
        const $tag = $(this)
        const tag = String($tag.attr('data-tag') || $tag.text())
        const x = index(tag, 0)
        const y = index(tag, 1)
        const z = index(tag, 2)
        const lumModifier = settings.lumModifier > 80 || settings.lumModifier < 0 ? 40 : settings.lumModifier
        const hue = (x * 14 + z * 28 + settings.hueModifier) % 360
        const sat = 100 - z
        const lum = 95 - y / 6 - lumModifier

        // Harmony sets the colour of tag badges with !important.
        this.style.setProperty('color', 'hsl(' + hue + ',' + sat + '%,' + lum + '%)', 'important')
      })
    }

    $(window).on('action:ajaxify.end action:topics.loaded action:posts.loaded', colorTags)
  }

  // Topic titles are sent without colours, with the coloured html beside them
  // as rainbowTitle: see parseController in library.js. A topic that did not
  // come through it has no rainbowTitle at all, and is asked for by socket.
  if (settings.topicsEnabled) {
    const listSelector = tid => '[component="category/topic"][data-tid="' + parseInt(tid, 10) + '"] [component="topic/header"] a'
    const onTopicPage = () => !!(ajaxify.data && ajaxify.data.tid && ajaxify.data.template && ajaxify.data.template.name === 'topic')

    const colorTopics = function (tids, apply) {
      tids = tids.filter(Boolean)
      if (!tids.length) return

      socket.emit('plugins.rainbows.colorTopics', { tids: tids }, function (err, result) {
        if (err || !result || !Array.isArray(result.topics)) return
        result.topics.forEach(apply)
      })
    }

    // Puts the coloured titles that came with the topics in place, and
    // returns the tids of the topics that came without any.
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

    const askTopicPage = function () {
      if (!onTopicPage()) return

      colorTopics([ajaxify.data.tid], function (topic) {
        if (String(topic.tid) !== String(ajaxify.data.tid)) return
        $('[component="topic/title"]').html(topic.title)
      })
    }

    // Fired as soon as a page's content is in the document, before it is shown.
    $(window).on('action:ajaxify.contentLoaded', function () {
      if (!ajaxify.data) return
      applyTitles(ajaxify.data.topics)
      applyTopicPage()
    })

    // Topic lists, and more of them loaded by scrolling.
    $(window).on('action:topics.loaded', function (ev, data) {
      colorTopics(applyTitles(data && data.topics), function (topic) {
        $(listSelector(topic.tid)).html(topic.title)
      })
    })

    $(window).on('action:topic.loaded', function () {
      if (onTopicPage() && ajaxify.data.rainbowTitle === undefined) return askTopicPage()
      applyTopicPage()
    })

    // The title may have been edited, so ask for it again.
    $(window).on('action:posts.edited', function (ev, data) {
      if (data && data.topic) setTimeout(askTopicPage, 250)
    })
  }
}())
