'use strict'

define('admin/plugins/rainbows', ['settings', 'alerts', 'translator'], function (settings, alerts, translator) {
  const ACP = {}

  ACP.init = function () {
    // NodeBB 4.15+ doesn't translate [[...]] in ACP templates anymore, so do
    // it here. On older versions this is a no-op.
    const $form = $('#rainbows')
    const $save = $('#save')

    // Disable save until settings load, so we don't save blanks over them.
    $save.prop('disabled', true)

    Promise.all([
      translator.translate($form.html()),
      translator.translate('[[rainbows:admin.theme-name]]|[[rainbows:admin.theme-name-format]]|[[rainbows:admin.theme-options]]|[[rainbows:admin.remove-theme]]')
    ]).then(function (translated) {
      $form.html(translated[0])
      setup($form, $save, translated[1].split('|'))
    }).catch(alerts.error)
  }

  function setup ($form, $save, [name, format, options, remove]) {
    const $themes = $form.find('#rainbows-themes')

    // The rows below aren't saved themselves. Their themes go in this hidden
    // field, as JSON.
    const $saved = $form.find('[name="themes"]')

    function addTheme (theme) {
      const $row = $(
        '<div class="d-flex gap-2 mb-2 rainbows-theme">' +
          '<input type="text" class="form-control w-25 rainbows-theme-name" pattern="[A-Za-z0-9_#]+">' +
          '<input type="text" class="form-control rainbows-theme-value" placeholder="red,orange,yellow">' +
          '<button type="button" class="btn btn-light border"><i class="fa fa-times"></i></button>' +
        '</div>'
      )

      $row.find('.rainbows-theme-name').attr({ placeholder: name, 'aria-label': name, title: format }).val((theme && theme.name) || '')
      $row.find('.rainbows-theme-value').attr('aria-label', options).val((theme && theme.value) || '')
      $row.find('button').attr({ title: remove, 'aria-label': remove }).on('click', function () {
        $row.remove()
        storeThemes()
      })

      $themes.append($row)
    }

    function storeThemes () {
      const themes = []

      $themes.find('.rainbows-theme').each(function () {
        const $name = $(this).find('.rainbows-theme-name')
        const theme = {
          name: $name.val().trim(),
          value: $(this).find('.rainbows-theme-value').val().trim()
        }

        // Empty rows are left out, but options need a name.
        $name.val(theme.name).prop('required', !!theme.value)
        if (theme.name) themes.push(theme)
      })

      // The change event tells NodeBB there are unsaved changes.
      $saved.val(JSON.stringify(themes)).trigger('change')
    }

    $form.find('#rainbows-add-theme').on('click', function () { addTheme() })

    let loaded = false

    function load () {
      if (loaded) return

      settings.load('rainbows', $form, function (err, values) {
        if (loaded) return
        if (err) return alerts.error(err)

        loaded = true
        show(values)
      })
    }

    // If the connection drops first, the answer never comes, so ask again.
    $(window).on('action:reconnected', load)
    $(window).one('action:ajaxify.start', function () { $(window).off('action:reconnected', load) })
    load()

    function show (values) {
      let themes
      try {
        themes = JSON.parse(values.themes)
      } catch (e) {}
      ;(Array.isArray(themes) ? themes : []).forEach(addTheme)

      $save.prop('disabled', false)
    }

    $save.on('click', function (ev) {
      ev.preventDefault()
      storeThemes()

      settings.save('rainbows', $form, function (err) {
        if (err) {
          // NodeBB counts this as saved. The change event undoes that.
          $saved.trigger('change')
          return alerts.error(err)
        }

        alerts.success('[[rainbows:admin.saved]]')
      })
    })
  }

  return ACP
})
