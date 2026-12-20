'use strict'

define('admin/plugins/rainbows', ['alerts', 'translator'], function (alerts, translator) {
  const ACP = {}

  const SWITCHES = ['postsEnabled', 'postsModsOnly', 'tagsEnabled', 'topicsEnabled', 'topicsModsOnly']

  ACP.init = function () {
    // NodeBB 4.15 and later no longer translate [[...]] in page html, so the
    // form is translated here. Earlier versions have done it already.
    const $form = $('#rainbows')

    translator.translate($form.html()).then(function (html) {
      $form.html(html)
      setup($form)
    })
  }

  function setup ($form) {
    const $themes = $('#rainbows-themes')
    const $save = $('#save')

    function addTheme (theme) {
      const $row = $(
        '<div class="d-flex gap-2 mb-2 rainbows-theme">' +
          '<input type="text" class="form-control w-25 rainbows-theme-name" pattern="[A-Za-z0-9_#]+">' +
          '<input type="text" class="form-control rainbows-theme-value" placeholder="red,orange,yellow">' +
          '<button type="button" class="btn btn-light border"><i class="fa fa-times"></i></button>' +
        '</div>'
      )

      translator.translate('[[rainbows:admin.theme-name]]|[[rainbows:admin.theme-options]]|[[rainbows:admin.remove-theme]]').then(function (text) {
        const [name, options, remove] = text.split('|')
        $row.find('.rainbows-theme-name').attr({ placeholder: name, 'aria-label': name })
        $row.find('.rainbows-theme-value').attr('aria-label', options)
        $row.find('button').attr({ title: remove, 'aria-label': remove })
      })

      $row.find('.rainbows-theme-name').val((theme && theme.name) || '')
      $row.find('.rainbows-theme-value').val((theme && theme.value) || '')
      $row.find('button').on('click', function () { $row.remove() })

      $themes.append($row)
    }

    function fill (values) {
      SWITCHES.forEach(function (key) {
        $form.find('[data-key="' + key + '"]').prop('checked', !!values[key])
      })
      $form.find('[data-key="hueModifier"]').val(values.hueModifier)
      $form.find('[data-key="lumModifier"]').val(values.lumModifier)

      $themes.empty()
      ;(values.themes || []).forEach(addTheme)
    }

    function read () {
      const values = {}

      SWITCHES.forEach(function (key) {
        values[key] = $form.find('[data-key="' + key + '"]').is(':checked')
      })
      values.hueModifier = $form.find('[data-key="hueModifier"]').val()
      values.lumModifier = $form.find('[data-key="lumModifier"]').val()
      values.themes = $themes.find('.rainbows-theme').toArray().map(function (row) {
        return {
          name: $(row).find('.rainbows-theme-name').val().trim(),
          value: $(row).find('.rainbows-theme-value').val().trim()
        }
      }).filter(theme => theme.name)

      return values
    }

    $('#rainbows-add-theme').on('click', function () { addTheme() })

    // Saving before the stored settings have loaded would overwrite them with blanks.
    $save.prop('disabled', true)

    socket.emit('admin.settings.getRainbows', {}, function (err, values) {
      if (err) return alerts.error(err)

      fill(values)
      $save.prop('disabled', false)
    })

    $save.on('click', function (ev) {
      ev.preventDefault()

      if (!$form.get(0).reportValidity()) return

      socket.emit('admin.settings.setRainbows', { settings: read() }, function (err, values) {
        if (err) return alerts.error(err)

        fill(values)
        alerts.success('[[rainbows:admin.saved]]')
      })
    })
  }

  return ACP
})
