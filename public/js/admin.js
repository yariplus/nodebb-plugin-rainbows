'use strict'

define('admin/plugins/rainbows', ['settings', 'alerts'], function (settings, alerts) {
  const ACP = {}

  ACP.init = function () {
    const $form = $('#rainbows')
    const $themes = $('#rainbows-themes')

    // The themes are a list of { name, value } pairs. They are edited here and
    // not with the settings module's own array/object fields.
    function addTheme (theme) {
      const $row = $(
        '<div class="d-flex gap-2 mb-2 rainbows-theme">' +
          '<input type="text" class="form-control w-25" placeholder="Name" aria-label="Theme name">' +
          '<input type="text" class="form-control" placeholder="red,orange,yellow" aria-label="Theme options">' +
          '<button type="button" class="btn btn-light border" title="Remove theme"><i class="fa fa-times"></i></button>' +
        '</div>'
      )

      $row.find('input').eq(0).val((theme && theme.name) || '')
      $row.find('input').eq(1).val((theme && theme.value) || '')
      $row.find('button').on('click', function () { $row.remove() })

      $themes.append($row)
    }

    function readThemes () {
      return $themes.find('.rainbows-theme').toArray().map(function (row) {
        const $inputs = $(row).find('input')
        return { name: $inputs.eq(0).val().trim(), value: $inputs.eq(1).val().trim() }
      }).filter(theme => theme.name)
    }

    $('#rainbows-add-theme').on('click', function () { addTheme() })

    // Saving before the stored settings have loaded would overwrite them with blanks.
    const $save = $('#save').prop('disabled', true)

    settings.sync('rainbows', $form, function (err) {
      if (err) return alerts.error(err)

      const themes = settings.get().themes
      ;(Array.isArray(themes) ? themes : []).forEach(addTheme)

      $save.prop('disabled', false)
    })

    $save.on('click', function () {
      settings.get().themes = readThemes()

      settings.persist('rainbows', $form, function () {
        socket.emit('admin.settings.syncRainbows', {}, function (err) {
          if (err) alerts.error(err)
        })
      })
    })
  }

  return ACP
})
