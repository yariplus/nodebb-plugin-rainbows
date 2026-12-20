'use strict'

// library.js loads NodeBB modules via require.main.require. Colouring only
// needs settings, so everything else is stubbed.

const settingsStore = {
  themes: [
    { name: 'flutter', value: 'magenta,yellow' },
    { name: 'loop', value: 'theme:loop' },
    { name: 'ping', value: 'theme:pong' },
    { name: 'pong', value: 'theme:ping,red' },
    // Each refers to the next twice: 2^30 steps if nothing stops it.
    ...Array.from({ length: 30 }, (x, i) => ({ name: 'tree' + i, value: 'theme:tree' + (i + 1) + ',theme:tree' + (i + 1) }))
  ],
  postsEnabled: 1,
  postsModsOnly: 0,
  tagsEnabled: 1,
  topicsEnabled: 1,
  topicsModsOnly: 0,
  hueModifier: 0,
  lumModifier: 0
}

function Settings (hash, version, defaults, callback) {
  this.get = key => (key ? settingsStore[key] : settingsStore)
  this.set = (key, value) => { settingsStore[key] = value }
  this.persist = callback => callback && callback()
  this.sync = callback => callback && callback()
  setImmediate(callback)
}

const stubs = {
  './src/settings': Settings,
  './src/pubsub': { on () {}, publish () {} },
  './src/routes/helpers': { setupAdminPageRoute () {} },
  './src/socket.io/admin': { settings: {} },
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
