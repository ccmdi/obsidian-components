// github recipe for the Components plugin. Copy into your vault's components folder.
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

  // recipes/github/index.ts
  var import_obsidian = __toESM(require_obsidian());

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

  // recipes/remote.ts
  function remote(send, request, read, every) {
    return {
      key: (input) => JSON.stringify(input),
      equal: same,
      open(input, sink, lifetime) {
        let last, timer;
        const attempt = async () => {
          let next;
          try {
            next = { value: read(await send({ ...request(input), throw: false })) };
          } catch (error) {
            next = { ...last, error: error.message };
          }
          if (lifetime.disposed)
            return;
          sink.ready(last = next);
          timer = setTimeout(attempt, every);
        };
        lifetime.own(() => clearTimeout(timer));
        void attempt();
      }
    };
  }

  // recipes/github/index.ts
  var MINUTE = 60 * 1e3;
  var TYPE_ICONS = {
    PullRequest: "git-pull-request",
    Issue: "circle-dot",
    Commit: "git-commit",
    Release: "tag",
    Discussion: "message-circle",
    CheckSuite: "check-circle",
    SecurityAdvisory: "shield-alert"
  };
  var REASON_LABELS = {
    review_requested: "Review Requested",
    assign: "Assigned",
    author: "You Created",
    comment: "Comment",
    mention: "Mentioned",
    team_mention: "Team Mentioned",
    state_change: "State Changed",
    subscribed: "Subscribed"
  };
  var contributionsQuery = "{ viewer { login, contributionsCollection { contributionCalendar { weeks { contributionDays { date, contributionCount } } } } } }";
  var authorized = (token) => ({ Authorization: `Bearer ${token}` });
  function streak(response) {
    const viewer = response.json.data.viewer;
    const days = viewer.contributionsCollection.contributionCalendar.weeks.flatMap(
      (week) => week.contributionDays
    );
    return {
      login: viewer.login,
      days: days.slice(-7).map(({ date, contributionCount: count }) => {
        const [year, month, day] = date.split("-").map(Number);
        const formatted = new Date(year, month - 1, day).toLocaleString("en-US", {
          weekday: "short",
          month: "short",
          day: "numeric"
        });
        return {
          date,
          opacity: count === 0 ? 0.1 : Math.min(0.2 + count / 20 * 0.8, 1),
          tooltip: `${count} contributions on ${formatted}`
        };
      })
    };
  }
  function ago(updated) {
    const seconds = Math.floor((Date.now() - new Date(updated).getTime()) / 1e3);
    if (seconds < 60)
      return "just now";
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60)
      return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24)
      return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    if (days < 7)
      return `${days}d ago`;
    return `${Math.floor(days / 7)}w ago`;
  }
  function page(notification) {
    var _a;
    const match = /repos\/([^/]+\/[^/]+)\/(pulls|issues)\/(\d+)/.exec((_a = notification.subject.url) != null ? _a : "");
    return match ? `https://github.com/${match[1]}/${match[2] === "pulls" ? "pull" : "issues"}/${match[3]}` : notification.repository.html_url;
  }
  function inbox(response) {
    if (response.status < 200 || response.status >= 300)
      throw new Error(`GitHub API error: ${response.status}`);
    return response.json.map((notification) => ({
      id: notification.id,
      unread: notification.unread,
      repository: notification.repository.full_name,
      icon: TYPE_ICONS[notification.subject.type] || "bell",
      title: notification.subject.title.replace(/^Ci /, "CI "),
      reason: REASON_LABELS[notification.reason] || notification.reason.replace(/_/g, " "),
      time: ago(notification.updated_at),
      url: page(notification)
    }));
  }
  var brandIcon = (send) => ({
    args: {
      name: { type: "string", required: true, params: {} },
      class: { type: "string", required: false, params: {} }
    },
    make({ name, class: cls }, _owner, doc) {
      const node = doc.createElement("div");
      for (const [property, value] of [
        ["display", "flex"],
        ["align-items", "center"],
        ["justify-content", "center"]
      ])
        node.style.setProperty(property, value);
      if (cls)
        node.classList.add(String(cls));
      send({ url: `https://cdn.simpleicons.org/${name}`, throw: false }).then((response) => {
        const parsed = new doc.defaultView.DOMParser().parseFromString(
          response.text,
          "image/svg+xml"
        ), svg = parsed.querySelector("svg");
        if (!svg || parsed.querySelector("parsererror"))
          return;
        for (const [property, value] of [
          ["width", "100%"],
          ["height", "100%"],
          ["fill", "var(--text-accent)"]
        ])
          svg.style.setProperty(property, value);
        node.append(svg);
      }).catch((error) => console.error(`Failed to load icon "${name}":`, error));
      return { node };
    }
  });
  function github(send) {
    return {
      resources: {
        contributions: remote(
          send,
          ({ token }) => ({
            url: "https://api.github.com/graphql",
            method: "POST",
            contentType: "application/json",
            headers: authorized(token),
            body: JSON.stringify({ query: contributionsQuery })
          }),
          streak,
          30 * MINUTE
        ),
        notifications: remote(
          send,
          ({ token, all }) => ({
            url: all ? "https://api.github.com/notifications?all=true&per_page=50" : "https://api.github.com/notifications?per_page=50",
            headers: { ...authorized(token), Accept: "application/vnd.github.v3+json" }
          }),
          inbox,
          5 * MINUTE
        )
      },
      elements: { "brand-icon": brandIcon(send) }
    };
  }
  var recipe = () => github(import_obsidian.requestUrl);
  var github_default = recipe;

  // recipes/github/github.package.ts
  api.install({ ...github_default({ app }), namespace: "github", sources: [{ "path": "github/github.component", "text": '<Component name="stats" title="GitHub stats" description="Display your GitHub contribution streak">\r\n <Arg name="GITHUB_TOKEN" type="string" required={true}/>\r\n <Host css:position="relative"/>\r\n <Boundary>\r\n  <Read name="streak" from="contributions" token={args.GITHUB_TOKEN}/>\r\n  <template:pending>\r\n   <html:div class="github-streak-container">\r\n    <html:div class="github-streak-wrapper">\r\n     <html:div class="github-icon"><html:div class="loading-placeholder" style="width:100%; aspect-ratio:1;"/></html:div>\r\n     <html:div class="github-streak">\r\n      <Each items={range(0, 7)} as="day" key={day}><html:div class="day-square loading-placeholder" style="aspect-ratio:1;"/></Each>\r\n     </html:div>\r\n    </html:div>\r\n   </html:div>\r\n  </template:pending>\r\n  <html:pre class="component-error" when={streak.error != null}>{"[github-stats] Error:\\n" + streak.error}</html:pre>\r\n  <html:div class="github-streak-container" when={streak.error == null}>\r\n   <html:div class="github-streak-wrapper">\r\n    <html:div class="github-icon"><html:a href={"https://github.com/" + streak.value.login}><brand-icon name="github"/></html:a></html:div>\r\n    <html:div class="github-streak">\r\n     <State name="hovered" initial={null}>\r\n      <Each items={streak.value.days} as="day" key={day.date}>\r\n       <html:div class="day-square" style={"background-color: var(--text-accent); opacity: " + day.opacity + ";"} data-tooltip={day.tooltip}>\r\n        <On event="mouseenter"><Invoke command="std/commit" location={state.hovered} operation="set" value={index}/></On>\r\n        <flyout when={hovered == index}>\r\n         <On event="leave"><Invoke command="std/commit" location={state.hovered} operation="set" value={null}/></On>\r\n         <html:div class="github-tooltip" css:opacity="1" css:transform="none">{day.tooltip}</html:div>\r\n        </flyout>\r\n       </html:div>\r\n      </Each>\r\n     </State>\r\n    </html:div>\r\n   </html:div>\r\n  </html:div>\r\n </Boundary>\r\n</Component>\r\n\r\n<Component name="notifications" title="GitHub notifications" description="Display your GitHub notification inbox">\r\n <Arg name="GITHUB_TOKEN" type="string" required={true}/>\r\n <Arg name="showRead" type="boolean" default={true}/>\r\n <Arg name="showRefreshButton" type="boolean" default={false}/>\r\n <Arg name="limit" type="number" default={10}/>\r\n <State name="asked" initial={0}>\r\n  <html:div class="github-notifications-container">\r\n   <html:div class="github-notifications-header">\r\n    <html:div class="github-notifications-title">\r\n     <brand-icon name="github" class="github-notifications-icon"/>\r\n     <html:a href="https://github.com/notifications" target="_blank" style="color: inherit; text-decoration: none;">Notifications</html:a>\r\n     <Boundary>\r\n      <Read name="inbox" from="notifications" token={args.GITHUB_TOKEN} all={args.showRead} asked={asked}/>\r\n      <Let name="unread" value={length(where(inbox.value ?? array(), "unread", true))}/>\r\n      <template:pending><html:span class="c-pill accent github-notifications-count" css:display="none"/></template:pending>\r\n      <html:span class="c-pill accent github-notifications-count" css:display={if(unread > 0, null, "none")}>{if(unread > 0, unread, "")}</html:span>\r\n     </Boundary>\r\n    </html:div>\r\n    <html:button class="github-notifications-refresh" when={args.showRefreshButton}>\r\n     <On event="click"><Invoke command="std/commit" location={state.asked} operation="set" value={asked + 1}/></On>\u21BB</html:button>\r\n   </html:div>\r\n   <html:div class="github-notifications-list">\r\n    <Boundary retain={false}>\r\n     <Read name="inbox" from="notifications" token={args.GITHUB_TOKEN} all={args.showRead} asked={asked}/>\r\n     <template:pending>\r\n      <html:div class="github-notifications-loading">\r\n       <Each items={range(0, 3)} as="row" key={row}><html:div class="github-notification-skeleton"/></Each>\r\n      </html:div>\r\n     </template:pending>\r\n     <html:div class="github-notifications-error" when={inbox.error != null}>{"Error: " + inbox.error}</html:div>\r\n     <html:div class="github-notifications-empty" when={inbox.error == null && length(inbox.value) == 0}><html:div>All caught up!</html:div></html:div>\r\n     <Each items={if(inbox.error == null, group(if(args.limit > 0, take(inbox.value, args.limit), inbox.value), "repository"), array())} as="repo" key={repo.key}>\r\n      <Let name="repoUnread" value={length(where(repo.items, "unread", true))}/>\r\n      <html:div class="github-notifications-repo-group">\r\n       <html:div class="github-notifications-repo-header">\r\n        <html:span>{repo.key}</html:span>\r\n        <pill accent={true} class="github-notifications-repo-count" when={repoUnread > 0}>{repoUnread}</pill>\r\n       </html:div>\r\n       <Each items={repo.items} as="item" key={item.id}>\r\n        <html:div class={if(item.unread, "github-notification-item github-notification-unread", "github-notification-item")}>\r\n         <On event="click"><Invoke command="obsidian/openExternal" url={item.url}/></On>\r\n         <html:div class="github-notification-header">\r\n          <html:span class="github-notification-type-icon"><obsidian:icon name={item.icon}/></html:span>\r\n          <html:span class="github-notification-title">{item.title}</html:span>\r\n         </html:div>\r\n         <html:div class="github-notification-meta">\r\n          <html:span class="github-notification-reason">{item.reason}</html:span>\r\n          <html:span class="github-notification-time">{item.time}</html:span>\r\n         </html:div>\r\n        </html:div>\r\n       </Each>\r\n      </html:div>\r\n     </Each>\r\n    </Boundary>\r\n   </html:div>\r\n  </html:div>\r\n </State>\r\n</Component>\r\n' }, { "path": "github/notifications.css", "text": ".github-notifications-container {\n    background: var(--background-secondary);\n    border: 1px solid var(--background-modifier-border);\n    border-radius: 8px;\n    padding: 12px;\n    padding-right: 6px;\n    box-sizing: border-box;\n    width: 100%;\n    max-width: 100%;\n}\n\n.github-notifications-header {\n    display: flex;\n    align-items: center;\n    justify-content: space-between;\n    margin-bottom: 12px;\n    padding-bottom: 8px;\n    border-bottom: 1px solid var(--background-modifier-border);\n}\n\n.github-notifications-title {\n    display: flex;\n    align-items: center;\n    gap: 8px;\n    font-weight: 600;\n    font-size: 14px;\n    color: var(--text-normal);\n}\n\n.github-notifications-icon {\n    width: 18px;\n    height: 18px;\n    opacity: 0.8;\n}\n\n.github-notifications-icon svg {\n    width: 100%;\n    height: 100%;\n}\n\n.github-notifications-refresh {\n    cursor: pointer;\n    padding: 4px 8px;\n    border-radius: 4px;\n    font-size: 12px;\n    color: var(--text-muted);\n    background: transparent;\n    border: 1px solid var(--background-modifier-border);\n    transition: all 0.2s;\n}\n\n.github-notifications-refresh:hover {\n    background: var(--background-modifier-hover);\n    color: var(--text-normal);\n}\n\n.github-notifications-list {\n    display: flex;\n    flex-direction: column;\n    gap: 16px;\n    max-height: 600px;\n    overflow-y: auto;\n    padding-right: 6px;\n    cursor: default;\n}\n\n.github-notifications-list::-webkit-scrollbar {\n    cursor: pointer;\n}\n\n.github-notifications-repo-group {\n    display: flex;\n    flex-direction: column;\n    gap: 6px;\n}\n\n.github-notifications-repo-header {\n    display: flex;\n    align-items: center;\n    justify-content: space-between;\n    gap: 8px;\n    font-size: 11px;\n    font-weight: 600;\n    color: var(--text-muted);\n    text-transform: uppercase;\n    letter-spacing: 0.5px;\n    padding: 0 4px 4px 4px;\n    border-bottom: 1px solid var(--background-modifier-border);\n    font-family: monospace;\n}\n\n.github-notification-item {\n    padding: 10px;\n    border-radius: 6px;\n    background: var(--background-primary);\n    border: 1px solid var(--background-modifier-border);\n    cursor: pointer;\n    transition: all 0.2s;\n    display: flex;\n    flex-direction: column;\n    gap: 6px;\n}\n\n.github-notification-item:hover {\n    background: var(--background-modifier-hover);\n    border-color: var(--text-accent);\n}\n\n.github-notification-unread {\n    border-left: 3px solid var(--text-accent);\n    background: var(--background-primary-alt);\n}\n\n.github-notification-header {\n    display: flex;\n    align-items: center;\n    gap: 8px;\n}\n\n.github-notification-type-icon {\n    flex-shrink: 0;\n    display: flex;\n    align-items: center;\n    justify-content: center;\n    width: 16px;\n    height: 16px;\n}\n\n.github-notification-type-icon svg {\n    width: 14px;\n    height: 14px;\n    color: var(--text-accent);\n    fill: var(--text-accent);\n}\n\n.github-notification-title {\n    flex: 1;\n    font-size: 13px;\n    font-weight: 500;\n    color: var(--text-normal);\n    overflow: hidden;\n    text-overflow: ellipsis;\n    white-space: nowrap;\n}\n\n.github-notification-meta {\n    display: flex;\n    align-items: center;\n    gap: 8px;\n    font-size: 11px;\n    color: var(--text-muted);\n    margin-left: 24px;\n}\n\n.github-notification-repo {\n    font-family: monospace;\n}\n\n.github-notification-reason {\n    background: var(--background-secondary);\n    padding: 2px 6px;\n    border-radius: 3px;\n    text-transform: capitalize;\n}\n\n.github-notification-time {\n    margin-left: auto;\n}\n\n.github-notifications-empty {\n    text-align: center;\n    padding: 40px 20px;\n    color: var(--text-muted);\n    font-size: 13px;\n}\n\n.github-notifications-error {\n    background: var(--background-modifier-error);\n    color: var(--text-error);\n    padding: 12px;\n    border-radius: 6px;\n    font-size: 12px;\n    text-align: center;\n}\n\n.github-notifications-loading {\n    display: flex;\n    flex-direction: column;\n    gap: 8px;\n}\n\n.github-notification-skeleton {\n    height: 60px;\n    background: var(--background-modifier-border);\n    border-radius: 6px;\n    animation: pulse 1.5s cubic-bezier(0.4, 0, 0.6, 1) infinite;\n}\n\n@keyframes pulse {\n    0%,\n    100% {\n        opacity: 0.4;\n    }\n    50% {\n        opacity: 0.8;\n    }\n}\n" }, { "path": "github/stats.css", "text": "/* Container for the entire GitHub widget */\n.github-streak-container {\n    --gh-gap: 12px; /* Define gap as a variable for consistency */\n\n    background: var(--background-secondary);\n    border: 1px solid var(--background-modifier-border);\n    border-radius: 8px;\n    padding: var(--gh-gap);\n    box-sizing: border-box;\n    width: 100%;\n    max-width: 100%;\n    margin: 0 auto;\n}\n\n/* Flex wrapper for the icon and the streak graph */\n.github-streak-wrapper {\n    display: flex;\n    align-items: center;\n    gap: var(--gh-gap);\n    width: 100%;\n}\n\n/* Icon styling */\n.github-icon {\n    width: 10%;\n    aspect-ratio: 1;\n    display: flex;\n    align-items: center;\n    justify-content: center;\n    filter: brightness(0.8);\n}\n\n.github-icon svg {\n    width: 90%;\n    height: 90%;\n    filter: brightness(0.9);\n    display: block;\n    margin: 0 auto;\n}\n\n/* Container for the 7 day squares */\n.github-streak {\n    display: flex;\n    justify-content: space-between;\n    flex-grow: 1;\n}\n\n/* Individual contribution day square */\n.day-square {\n    width: 12%; /* Simplified width */\n    aspect-ratio: 1;\n    border-radius: 3px;\n    cursor: pointer;\n    transform: scale(0.9);\n}\n\n.component:has(.github-streak-container) {\n    width: unset !important;\n}\n\n/* Tooltip that appears on hover */\n.github-tooltip {\n    position: fixed;\n    padding: 6px 10px;\n    background: var(--background-secondary-alt);\n    border: 1px solid var(--background-modifier-border);\n    color: var(--text-normal);\n    border-radius: 6px;\n    font-size: 12px;\n    white-space: nowrap;\n    z-index: 1000;\n    opacity: 0;\n    pointer-events: none;\n    transform: translate(-50%, calc(-100% - 5px));\n    transition: opacity 0.15s ease-in-out;\n}\n\n/* Skeleton loader placeholder style */\n.loading-placeholder {\n    background: var(--background-modifier-border);\n    border-radius: 4px; /* Match the element it's replacing */\n    animation: pulse 1.5s cubic-bezier(0.4, 0, 0.6, 1) infinite;\n}\n\n/* Loading animation */\n@keyframes pulse {\n    0%,\n    100% {\n        opacity: 0.4;\n    }\n    50% {\n        opacity: 0.8;\n    }\n}\n" }] });
})();
