'use strict'

// library.js loads NodeBB's modules through require.main.require. Only the
// settings object is needed to colour text, the rest are stubs.

const settingsStore = {
  themes: [
    { name: 'flutter', value: 'magenta,yellow' },
    { name: 'loop', value: 'theme:loop' },
    { name: 'ping', value: 'theme:pong' },
    { name: 'pong', value: 'theme:ping,red' }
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
  validator: require('validator')
}

// Mocha may load the tests as ES modules, with no main module to hang the
// stubs on. Modules loaded after this see this one as require.main.
if (!process.mainModule) process.mainModule = { require: null }
process.mainModule.require = id => stubs[id] || {}

exports.settingsStore = settingsStore
