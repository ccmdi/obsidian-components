// cocytus recipe for the Components plugin. Copy into your vault's components folder.
(() => {
  var __create = Object.create;
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __getProtoOf = Object.getPrototypeOf;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __commonJS = (cb, mod) => function __require() {
    return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
  };
  var __copyProps = (to, from, except, desc) => {
    if (from && typeof from === "object" || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
    }
    return to;
  };
  var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
    // If the importer is in node compatibility mode or this is not an ESM
    // file that has been converted to a CommonJS file using a Babel-
    // compatible transform (i.e. "__esModule" has not been set), then set
    // "default" to the CommonJS "module.exports" for node compatibility.
    isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
    mod
  ));

  // runtime-api:obsidian
  var require_obsidian = __commonJS({
    "runtime-api:obsidian"(exports, module) {
      module.exports = obsidian;
    }
  });

  // src/markup/adapters/obsidian/bases.ts
  var import_obsidian = __toESM(require_obsidian());

  // src/markup/standard/tasks.ts
  var taskMark = (mark) => "xX".includes(mark) ? "done" : " /R".includes(mark) ? "open" : "closed";

  // src/markup/adapters/obsidian/bases.ts
  var FEED_VIEW_TYPE = "components-feed";
  var feedViewRegistered = false;
  var EXT_PROPS = {
    openTasks: (_file, cache) => {
      var _a, _b;
      return (_b = (_a = cache == null ? void 0 : cache.listItems) == null ? void 0 : _a.filter((li) => li.task !== void 0 && taskMark(li.task) === "open").length) != null ? _b : 0;
    }
  };
  function parseQuerySpec(raw) {
    let unless;
    const unlessIdx = raw.indexOf(" UNLESS ");
    if (unlessIdx !== -1) {
      const parsed = parseQuerySpec(raw.slice(unlessIdx + 8));
      if (!parsed)
        return null;
      unless = parsed;
      raw = raw.slice(0, unlessIdx);
    }
    let sum;
    const sumMatch = raw.match(/\s+SUM\s+([a-zA-Z_]\w*)\s*$/);
    if (sumMatch) {
      if (!(sumMatch[1] in EXT_PROPS))
        return null;
      sum = sumMatch[1];
      raw = raw.slice(0, sumMatch.index);
    }
    const [target, ...extParts] = raw.split(/\s+WHERE\s+/);
    const ext = [];
    for (const disjunct of extParts.join(" AND ").split(/\s+OR\s+/)) {
      const group = [];
      for (const part of disjunct.split(/\s+AND\s+/).filter(Boolean)) {
        const m = part.trim().match(/^([a-zA-Z_][\w.]*)\s*(>=|<=|==|!=|>|<)\s*(-?\d+(?:\.\d+)?|'[^']*'|"[^"]*")$/);
        if (!m)
          return null;
        const literal = m[3];
        group.push({
          prop: m[1],
          op: m[2],
          value: /^['"]/.test(literal) ? literal.slice(1, -1) : Number(literal)
        });
      }
      if (group.length)
        ext.push(group);
    }
    const trimmed = target.trim();
    if (!trimmed)
      return null;
    let source;
    if (trimmed.includes(".base")) {
      const hash = trimmed.indexOf("#");
      source = {
        type: "file",
        path: hash === -1 ? trimmed : trimmed.slice(0, hash).trim(),
        view: hash === -1 ? void 0 : trimmed.slice(hash + 1).trim()
      };
    } else {
      source = { type: "inline", filter: trimmed };
    }
    return { source, ext: ext.length ? ext : void 0, sum, unless };
  }
  function matchesExt(app2, entry, ext) {
    const cache = app2.metadataCache.getFileCache(entry.file);
    return ext.some(
      (group) => group.every(({ prop, op, value }) => {
        const raw = prop in EXT_PROPS ? EXT_PROPS[prop](entry.file, cache) : entry.value(prop);
        const cmp = typeof value === "number" ? Number(raw) - value : String(raw != null ? raw : "").localeCompare(value);
        switch (op) {
          case ">":
            return cmp > 0;
          case "<":
            return cmp < 0;
          case ">=":
            return cmp >= 0;
          case "<=":
            return cmp <= 0;
          case "==":
            return cmp === 0;
          case "!=":
            return cmp !== 0;
        }
      })
    );
  }
  function resolveBaseFile(app2, path) {
    var _a, _b;
    if (!path) {
      return (_a = app2.vault.getFiles().find((f) => f.extension === "base")) != null ? _a : null;
    }
    const file = (_b = app2.vault.getAbstractFileByPath(path)) != null ? _b : app2.metadataCache.getFirstLinkpathDest(path, "");
    return file instanceof import_obsidian.TFile && file.extension === "base" ? file : null;
  }
  var DISPOSE_LINGER_MS = 6e4;
  var EMIT_QUIET_MS = 100;
  var READY_TIMEOUT_MS = 3e3;
  var BaseFeed = class {
    constructor(app2, key, source) {
      this.app = app2;
      this.key = key;
      this.subscribers = /* @__PURE__ */ new Set();
      this.embed = null;
      this.container = null;
      this.emitTimer = null;
      this.disposeTimer = null;
      this.metadataRef = null;
      this.lastSignature = null;
      this.disposed = false;
      /** Notified on every result change after the initial settle */
      this.signal = (notify) => this.subscribe(notify);
      this.ready = this.init(source);
    }
    async init(source) {
      var _a, _b;
      const file = resolveBaseFile(this.app, source.type === "file" ? source.path : void 0);
      if (!file)
        return;
      const embedCreator = (_b = (_a = this.app.embedRegistry) == null ? void 0 : _a.embedByExtension) == null ? void 0 : _b.base;
      if (!embedCreator)
        return;
      this.container = document.body.createDiv();
      this.container.style.cssText = "position: fixed; left: -9999px; top: 0; width: 800px; height: 600px; overflow: hidden;";
      this.embed = embedCreator({ app: this.app, containerEl: this.container }, file, "");
      let settle;
      const settled = new Promise((resolve) => {
        settle = resolve;
      });
      const readyTimeout = window.setTimeout(() => settle(), READY_TIMEOUT_MS);
      try {
        this.embed.load();
        await this.embed.loadFile();
        const controller = this.embed.controller;
        const debounced = controller.requestNotifyView;
        const notify = Object.assign(
          () => {
            debounced();
            this.emit(false, settle);
            return notify;
          },
          {
            run: () => {
              debounced.run();
              this.emit(false, settle);
            },
            cancel: () => {
              debounced.cancel();
              return notify;
            }
          }
        );
        controller.requestNotifyView = notify;
        this.metadataRef = this.app.metadataCache.on("changed", (changed) => {
          var _a2;
          if ((_a2 = controller.results) == null ? void 0 : _a2.has(changed))
            this.emit(true);
        });
        const viewType = feedViewRegistered ? FEED_VIEW_TYPE : "table";
        if (source.type === "inline") {
          const yaml = `filters:
  and:
    - ${source.filter}
views:
  - type: ${viewType}
    name: All
`;
          const query = controller.query.constructor.fromString(yaml);
          query.file = controller.query.file;
          controller.setQuery(query);
          controller.selectView("All");
        } else {
          const viewName = source.view && controller.getQueryViewNames().includes(source.view) ? source.view : controller.getQueryViewNames()[0];
          if (feedViewRegistered) {
            const query = controller.query;
            const view = query.views.find((v) => v.name === viewName);
            if (view)
              view.type = FEED_VIEW_TYPE;
            controller.setQuery(query);
          }
          if (viewName)
            controller.selectView(viewName);
        }
        controller.updateCurrentFile(file);
        controller.update();
        await settled;
      } catch (e) {
        this.dispose();
      } finally {
        window.clearTimeout(readyTimeout);
      }
    }
    resultSignature() {
      var _a, _b;
      const results = (_b = (_a = this.embed) == null ? void 0 : _a.controller) == null ? void 0 : _b.results;
      if (!results)
        return "";
      return Array.from(results.keys(), (f) => `${f.path}|${f.stat.mtime}`).join("\n");
    }
    emit(force = false, then) {
      if (this.emitTimer)
        window.clearTimeout(this.emitTimer);
      this.emitTimer = window.setTimeout(() => {
        const sig = this.resultSignature();
        const changed = this.lastSignature !== null && (force || sig !== this.lastSignature);
        this.lastSignature = sig;
        then == null ? void 0 : then();
        if (changed)
          for (const cb of this.subscribers)
            cb();
      }, EMIT_QUIET_MS);
    }
    files(ext) {
      return this.entries(ext).map((e) => e.file);
    }
    entries(ext) {
      var _a, _b;
      const results = (_b = (_a = this.embed) == null ? void 0 : _a.controller) == null ? void 0 : _b.results;
      if (!results)
        return [];
      const entries = Array.from(results.entries()).map(([file, entry]) => ({
        file,
        value: (id) => {
          try {
            return entry.getValue(id);
          } catch (e) {
            return void 0;
          }
        }
      }));
      return ext ? entries.filter((e) => matchesExt(this.app, e, ext)) : entries;
    }
    subscribe(callback) {
      this.subscribers.add(callback);
      if (this.disposeTimer) {
        window.clearTimeout(this.disposeTimer);
        this.disposeTimer = null;
      }
      return () => {
        this.subscribers.delete(callback);
        if (this.subscribers.size === 0) {
          this.disposeTimer = window.setTimeout(() => {
            if (this.subscribers.size === 0)
              this.dispose();
          }, DISPOSE_LINGER_MS);
        }
      };
    }
    destroy() {
      this.dispose();
    }
    dispose() {
      var _a, _b;
      if (this.disposed)
        return;
      this.disposed = true;
      feeds.delete(this.key);
      if (this.emitTimer)
        window.clearTimeout(this.emitTimer);
      if (this.disposeTimer)
        window.clearTimeout(this.disposeTimer);
      if (this.metadataRef)
        this.app.metadataCache.offref(this.metadataRef);
      (_a = this.embed) == null ? void 0 : _a.unload();
      (_b = this.container) == null ? void 0 : _b.remove();
      this.embed = null;
      this.container = null;
    }
  };
  var feeds = /* @__PURE__ */ new Map();
  var appTrackers = /* @__PURE__ */ new WeakMap();
  function trackAppFeeds(app2, onFeed) {
    const raw = appTrackers.has(app2) ? Object.getPrototypeOf(app2) : app2;
    const proxy = Object.create(raw);
    const watched = /* @__PURE__ */ new Set();
    appTrackers.set(proxy, (feed) => {
      if (watched.has(feed))
        return;
      watched.add(feed);
      onFeed(feed);
    });
    return proxy;
  }
  async function queryEntries(app2, raw) {
    const spec = parseQuerySpec(raw);
    if (!spec)
      return [];
    if (spec.unless) {
      const suppressor = acquireFeed(app2, spec.unless);
      await suppressor.ready;
      if (suppressor.files(spec.unless.ext).length > 0)
        return [];
    }
    const feed = acquireFeed(app2, spec);
    await feed.ready;
    return feed.entries(spec.ext);
  }
  function acquireFeed(app2, spec) {
    var _a, _b;
    const key = spec.source.type === "file" ? `file:${spec.source.path}#${(_a = spec.source.view) != null ? _a : ""}` : `inline:${spec.source.filter}`;
    let feed = feeds.get(key);
    if (!feed) {
      const rawApp = appTrackers.has(app2) ? Object.getPrototypeOf(app2) : app2;
      feed = new BaseFeed(rawApp, key, spec.source);
      feeds.set(key, feed);
    }
    (_b = appTrackers.get(app2)) == null ? void 0 : _b(feed);
    return feed;
  }

  // src/markup/kernel/cell.ts
  function same(a, b) {
    if (Object.is(a, b))
      return true;
    if (!a || !b || typeof a !== "object" || typeof b !== "object")
      return false;
    if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b))
      return false;
    if (!Array.isArray(a) && Object.getPrototypeOf(a) !== Object.prototype && Object.getPrototypeOf(a) !== null)
      return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((k) => Object.prototype.hasOwnProperty.call(b, k) && same(a[k], b[k]));
  }

  // src/markup/kernel/resources.ts
  var Publication = class {
    constructor(lifetime, sink) {
      this.lifetime = lifetime;
      this.sink = sink;
      this.revision = 0;
    }
    read(work, project) {
      const revision = ++this.revision;
      work().then(
        (value) => {
          if (revision === this.revision && !this.lifetime.disposed)
            this.sink.ready(project ? project(value) : value);
        },
        (error) => {
          if (revision === this.revision && !this.lifetime.disposed)
            this.sink.fail(error);
        }
      );
    }
  };

  // recipes/cocytus/completions.ts
  var TASK = /^\s*[-*+] \[(.)\] (.+?)\s*$/;
  function marks(text) {
    const found = /* @__PURE__ */ new Map();
    for (const line of text.split("\n")) {
      const task = TASK.exec(line);
      if (task)
        found.set(task[2], taskMark(task[1]));
    }
    return found;
  }
  var ticks = (before) => before === "open" || before === void 0;
  function ticked(versions) {
    var _a;
    const done = /* @__PURE__ */ new Set();
    let was = marks((_a = versions[0]) != null ? _a : "");
    for (const version of versions.slice(1)) {
      const now = marks(version != null ? version : "");
      for (const [task, mark] of now) {
        const before = was.get(task);
        if (mark === "done" && ticks(before))
          done.add(task);
        else if (mark !== "done" && before === "done")
          done.delete(task);
      }
      was = now;
    }
    return [...done];
  }
  function installedHistory(app2) {
    var _a, _b;
    const plugins = app2.plugins.plugins;
    return (_b = (_a = plugins.cocytus) == null ? void 0 : _a.api) != null ? _b : null;
  }
  var holdsNow = (window2) => window2.start <= Date.now() && Date.now() < window2.end;
  async function recorded(history, notes, window2) {
    const counted = new Set(notes.map((note) => note.path)), within = /* @__PURE__ */ new Map(), last = /* @__PURE__ */ new Map();
    for (const change of await history.changes(0, window2.end)) {
      if (!counted.has(change.path))
        continue;
      if (change.time < window2.start) {
        last.set(change.path, change);
        continue;
      }
      const changes = within.get(change.path);
      if (changes)
        changes.push(change);
      else
        within.set(change.path, [change]);
    }
    const unchanged = holdsNow(window2) ? notes.filter((note) => !within.has(note.path)) : [];
    return new Map(
      await Promise.all([
        ...[...within].map(async ([path, changes]) => [
          path,
          await Promise.all([changes[0].previous(), ...changes.map((change) => change.read())])
        ]),
        ...unchanged.map(async (note) => {
          var _a, _b;
          return [
            note.path,
            [(_b = await ((_a = last.get(note.path)) == null ? void 0 : _a.read())) != null ? _b : null]
          ];
        })
      ])
    );
  }
  function follow(app2, history, window2, sink, lifetime) {
    const publication = new Publication(lifetime, sink);
    const tracked = trackAppFeeds(app2, (feed) => {
      lifetime.own(
        feed.subscribe(() => {
          count().catch(fail);
        })
      );
    });
    let notes = /* @__PURE__ */ new Map(), versions = Promise.resolve(/* @__PURE__ */ new Map());
    const answer = async () => {
      const live = holdsNow(window2), held = await versions;
      const found = await Promise.all(
        [...held].map(async ([path, before]) => ({
          path,
          tasks: ticked(live ? [...before, await app2.vault.cachedRead(notes.get(path))] : before)
        }))
      );
      return found.filter((note) => note.tasks.length > 0);
    };
    function fail(error) {
      if (!lifetime.disposed)
        sink.fail(error);
    }
    function publish() {
      publication.read(answer);
    }
    function record() {
      versions = recorded(history, [...notes.values()], window2);
      publish();
    }
    async function count() {
      const entries = await queryEntries(tracked, window2.query), before = notes;
      notes = new Map(entries.map((entry) => [entry.file.path, entry.file]));
      if (notes.size !== before.size || [...notes.keys()].some((path) => !before.has(path)))
        record();
      else
        publish();
    }
    const changed = app2.metadataCache.on("changed", (file) => {
      if (notes.has(file.path) && holdsNow(window2))
        publish();
    });
    lifetime.own(() => app2.metadataCache.offref(changed));
    lifetime.own(history.onChange(record));
    count().catch(fail);
  }
  var completions = (app2) => ({
    key: (input) => JSON.stringify([input.start, input.end, input.query]),
    equal: same,
    kept: true,
    open(input, sink, lifetime) {
      if (typeof input.query !== "string")
        throw new Error("completions requires a query");
      const history = installedHistory(app2);
      if (!history || !(input.start < input.end))
        sink.ready([]);
      else
        follow(app2, history, input, sink, lifetime);
    }
  });

  // recipes/cocytus/index.ts
  var recipe = ({ app: app2 }) => ({ resources: { completions: completions(app2) } });
  var cocytus_default = recipe;

  // recipes/cocytus/cocytus.package.ts
  api.install({ ...cocytus_default({ app }), namespace: "cocytus", sources: [{ "path": "cocytus/cocytus.component", "text": "" }] });
})();
