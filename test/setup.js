'use strict'

// library.js loads NodeBB modules via require.main.require. Colouring only
// needs settings, so everything else is stubbed.

// What the db has in settings:rainbows.
const settingsStore = {
  themes: JSON.stringify([
    { name: 'flutter', value: 'magenta,yellow' },
    { name: 'loop', value: 'theme:loop' },
    { name: 'ping', value: 'theme:pong' },
    { name: 'pong', value: 'theme:ping,red' },
    // Each refers to the next twice: 2^30 steps if nothing stops it.
    ...Array.from({ length: 30 }, (x, i) => ({ name: 'tree' + i, value: 'theme:tree' + (i + 1) + ',theme:tree' + (i + 1) }))
  ]),
  postsEnabled: 'on',
  postsModsOnly: 'off',
  tagsEnabled: 'on',
  topicsEnabled: 'on',
  topicsModsOnly: 'off',
  hueModifier: '0',
  lumModifier: '0'
}

const listeners = {}

// Save settings like NodeBB does, and wait for the plugin to reload them.
async function save (values) {
  Object.assign(settingsStore, values)
  if (listeners['action:settings.set.rainbows']) listeners['action:settings.set.rainbows']()
  await new Promise(resolve => setImmediate(resolve))
}

const stubs = {
  './src/database': {
    getObject: async () => ({ ...settingsStore }),
    deleteObjectFields: async (key, fields) => fields.forEach((field) => { delete settingsStore[field] })
  },
  './src/meta': {
    settings: {
      get: async plugin => (await require('../library').getSettings({ plugin, values: { ...settingsStore } })).values,
      set: async (plugin, values) => save(values)
    }
  },
  './src/pubsub': { on (event, listener) { listeners[event] = listener } },
  './src/routes/helpers': { setupAdminPageRoute () {} },
  './src/socket.io/plugins': {},
  './src/posts/cache': { reset () {} },
  './src/user': { isAdminOrGlobalMod: async () => false, isModerator: async () => false },
  validator: require('validator')
}

// Mocha can load tests as ES modules, which leaves no require.main to hang
// the stubs on, so fake one if needed.
if (!process.mainModule) process.mainModule = { require: null }
process.mainModule.require = id => stubs[id] || {}

exports.settingsStore = settingsStore
exports.save = save
