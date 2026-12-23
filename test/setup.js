'use strict'

const markdown = require('markdown-it')()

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

// A small forum: alice moderates category 1, bob is a member.
const alice = 1
const bob = 2
const forum = {
  // tid -> topic
  topics: {},
  // pid -> cid
  posts: {},
  // pid -> what's in the database, with markdown: true if that's markdown
  saved: {},
  // mid -> text of a chat message
  messages: {},
  // pid -> html in the post cache
  cached: {},
  // cid -> groups that moderate it
  modGroups: { 1: [], 2: ['helpers'] },
  version: '4.17.1',
  // How many times the post cache was cleared
  resets: 0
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
    getSortedSetRange: async () => Object.keys(forum.modGroups),
    isMemberOfSortedSets: async (keys, name) => keys.map(key => forum.modGroups[key.split(':')[2]].includes(name)),
    deleteObjectFields: async (key, fields) => fields.forEach((field) => { delete settingsStore[field] })
  },
  './src/meta': {
    config: { maximumTitleLength: 50 },
    settings: {
      get: async plugin => (await require('../library').getSettings({ plugin, values: { ...settingsStore } })).values,
      set: async (plugin, values) => save(values)
    }
  },
  './src/pubsub': { on (event, listener) { listeners[event] = listener } },
  './src/routes/helpers': { setupAdminPageRoute () {} },
  './src/socket.io/plugins': {},
  './src/posts/cache': { reset () { forum.resets++ } },
  './src/plugins': {
    loadedHooks: {},
    hooks: { fire: async (hook, text) => require('../library').parseRaw(markdown.render(text)) }
  },
  './src/messaging': { getMessageField: async mid => forum.messages[mid] },
  './src/user': {
    isAdminOrGlobalMod: async () => false,
    isModerator: async (uid, cid) => uid === alice && String(cid) === '1',
    isModeratorOfAnyCategory: async uid => uid === alice
  },
  './src/groups': { isPrivilegeGroup: name => name.startsWith('cid:') },
  './src/posts': {
    getCidByPid: async pid => forum.posts[pid],
    getPostFields: async pid => ({ uid: bob, tid: 1, ...forum.saved[pid] }),
    clearCachedPost (pid) { delete forum.cached[pid] },
    parsePost: async (postData) => {
      if (forum.cached[postData.pid]) return { ...postData, content: forum.cached[postData.pid] }
      postData.content = postData.sourceContent || postData.content
      if (postData.markdown) postData.content = markdown.render(postData.content)
      return (await require('../library').parsePost({ postData, type: 'default' })).postData
    }
  },
  './src/topics': {
    getTopicField: async (tid, field) => forum.topics[tid][field],
    getTopicsFields: async tids => tids.map(tid => forum.topics[tid] && { ...forum.topics[tid] })
  },
  './src/privileges': {
    categories: { get: async (cid, uid) => ({ view_deleted: uid === alice }) },
    topics: { filterTids: async (privilege, tids) => tids }
  },
  './src/slugify': text => text.toLowerCase().replace(/[^a-z]+/g, '-').replace(/^-|-$/g, ''),
  nconf: { get: () => forum.version },
  validator: require('validator'),
  sbd: require('sbd'),
  pretty: require('pretty')
}

// Mocha can load tests as ES modules, which leaves no require.main to hang
// the stubs on, so fake one if needed.
if (!process.mainModule) process.mainModule = { require: null }
process.mainModule.require = id => stubs[id] || {}

exports.alice = alice
exports.bob = bob
exports.forum = forum
exports.plugins = stubs['./src/plugins']
exports.settingsStore = settingsStore
exports.save = save
