// discord recipe for the Components plugin. Copy into your vault's components folder.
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

  // recipes/discord/index.ts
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

  // recipes/discord/lanyard.ts
  var SOCKET_URL = "wss://api.lanyard.rest/socket";
  var RECONNECT_MS = 5e3;
  var NOT_FOUND = "User not found. Make sure the user ID is correct and the user is in the Lanyard Discord server (https://discord.gg/lanyard).";
  var INVALID = "Invalid user ID or request format. Make sure the user ID is correct.";
  var statuses = {
    online: { status: "Online", color: "#23a55a" },
    idle: { status: "Idle", color: "#f0b232" },
    dnd: { status: "Do Not Disturb", color: "#f23f43" },
    offline: { status: "Offline", color: "#80848e" }
  };
  var kinds = {
    0: "Playing",
    1: "Streaming",
    2: "Listening to",
    3: "Watching",
    5: "Competing in"
  };
  function artwork(activity) {
    var _a;
    const image = (_a = activity.assets) == null ? void 0 : _a.large_image;
    if (!image)
      return null;
    if (image.startsWith("spotify:"))
      return `https://i.scdn.co/image/${image.replace("spotify:", "")}`;
    if (image.startsWith("mp:external/"))
      return `https://media.discordapp.net/external/${image.replace("mp:external/", "")}`;
    return activity.application_id ? `https://cdn.discordapp.com/app-assets/${activity.application_id}/${image}.png` : null;
  }
  function card(activity) {
    var _a, _b, _c;
    return {
      key: `${activity.type}-${activity.name}`,
      name: activity.name,
      subtitle: `${(_a = kinds[activity.type]) != null ? _a : "Custom"}${activity.details ? ` \u2022 ${activity.details}` : ""}${activity.state ? ` \u2022 ${activity.state}` : ""}`,
      artwork: artwork(activity),
      application: ((_b = activity.assets) == null ? void 0 : _b.large_image) ? null : activity.application_id || null,
      start: ((_c = activity.timestamps) == null ? void 0 : _c.start) || null
    };
  }
  function cards(activities) {
    const byKey = /* @__PURE__ */ new Map();
    for (const activity of activities.filter((a) => a.type !== 4))
      byKey.set(`${activity.type}-${activity.name}`, card(activity));
    return [...byKey.values()];
  }
  function shown(userId, user, presence2) {
    var _a, _b;
    return {
      profile: {
        name: user.display_name || user.username,
        avatar: `https://cdn.discordapp.com/avatars/${userId}/${user.avatar}.png?size=128`,
        alt: `${user.username}'s avatar`,
        ...(_a = statuses[presence2.discord_status]) != null ? _a : statuses.offline,
        custom: ((_b = presence2.activities.find((a) => a.type === 4)) == null ? void 0 : _b.state) || null
      },
      activities: cards(presence2.activities)
    };
  }
  var presence = {
    key: ({ userId }) => String(userId),
    equal: same,
    open({ userId }, sink, lifetime) {
      if (typeof userId !== "string" || !userId)
        throw new Error("discord status requires a userId");
      let last = { connected: false, profile: null, activities: [], problem: null };
      sink.ready(last);
      let socket, heartbeat, retry;
      const show = (change) => sink.ready(last = { ...last, ...change });
      const connect = () => {
        const ws = socket = new WebSocket(SOCKET_URL);
        ws.onmessage = (event) => {
          if (lifetime.disposed)
            return;
          const message = JSON.parse(String(event.data));
          if (message.op === 1) {
            ws.send(JSON.stringify({ op: 2, d: { subscribe_to_id: userId } }));
            clearInterval(heartbeat);
            heartbeat = setInterval(() => {
              if (ws.readyState === ws.OPEN)
                ws.send(JSON.stringify({ op: 3 }));
            }, message.d.heartbeat_interval);
            show({ connected: true });
          } else if (message.op === 0 && (message.t === "INIT_STATE" || message.t === "PRESENCE_UPDATE")) {
            const data = message.d;
            if (data == null ? void 0 : data.discord_user)
              show({ ...shown(userId, data.discord_user, data), problem: null });
            else if (message.t === "INIT_STATE")
              show({ problem: NOT_FOUND });
          }
        };
        ws.onclose = (event) => {
          clearInterval(heartbeat);
          if (lifetime.disposed)
            return;
          show({ connected: false });
          if (event.code === 4004 || event.code === 4006)
            show({ problem: INVALID });
          else if (event.code !== 1e3)
            retry = setTimeout(connect, RECONNECT_MS);
        };
        ws.onerror = () => {
          clearInterval(heartbeat);
          if (lifetime.disposed)
            return;
          show({ connected: false });
          if (ws.readyState !== ws.CLOSED)
            ws.close();
        };
      };
      lifetime.own(() => {
        clearInterval(heartbeat);
        clearTimeout(retry);
        socket == null ? void 0 : socket.close();
      });
      connect();
    }
  };

  // recipes/discord/index.ts
  var icon = {
    key: ({ application }) => String(application),
    open({ application }, sink) {
      if (typeof application !== "string" || !application)
        throw new Error("icon requires an application id");
      (0, import_obsidian.requestUrl)({ url: `https://discord.com/api/v10/applications/${application}/rpc` }).then(
        (response) => {
          var _a;
          return ((_a = response.json) == null ? void 0 : _a.icon) ? `https://cdn.discordapp.com/app-icons/${application}/${response.json.icon}.png` : null;
        }
      ).catch(() => null).then((address) => sink.ready(address));
    }
  };
  function elapsed(start, now) {
    const seconds = Math.floor((now - start) / 1e3), minutes = Math.floor(seconds / 60), hours = Math.floor(minutes / 60);
    const pad = (value) => String(value).padStart(2, "0");
    return hours > 0 ? `${hours}:${pad(minutes % 60)}:${pad(seconds % 60)}` : `${minutes}:${pad(seconds % 60)}`;
  }
  var recipe = () => ({
    resources: { presence, icon },
    functions: {
      elapsed: { parameters: ["start", "now"], invoke: ({ start, now }) => elapsed(Number(start), Number(now)) }
    }
  });
  var discord_default = recipe;

  // recipes/discord/discord.package.ts
  api.install({ ...discord_default({ app }), namespace: "discord", sources: [{ "path": "discord/discord.component", "text": `<Component name="status" description="Show a Discord user's status and activity">\r
 <Arg name="userId" type="string" required={true}/>\r
 <Arg name="showActivity" type="boolean" default={true}/>\r
 <Arg name="hideProfile" type="boolean" default={false}/>\r
 <Host css:position="relative"/>\r
 <Read name="presence" from="presence" userId={args.userId}/>\r
 <Let name="connection" value={if(presence.connected, "connection-status", "connection-status disconnected")}/>\r
 <html:div class={if(args.hideProfile, "discord-status-container hide-profile", "discord-status-container")}>\r
  <Choose when={presence.problem != null}>\r
   <html:div class="discord-error" style="color: var(--text-error); padding: 16px; text-align: center; background: var(--background-secondary); border: 1px solid var(--background-modifier-border); border-radius: 12px;">{"\u274C " + presence.problem}</html:div>\r
   <Else>\r
    <Choose when={presence.profile != null}>\r
     <html:div class="discord-status-wrapper">\r
      <html:div class="discord-avatar">\r
       <html:img src={presence.profile.avatar} alt={presence.profile.alt}/>\r
       <html:div class="status-indicator" css:background-color={presence.profile.color}/>\r
      </html:div>\r
      <html:div class="discord-info">\r
       <html:div class="discord-username">{presence.profile.name}</html:div>\r
       <html:div class="discord-status-text">{presence.profile.status}</html:div>\r
       <html:div class="custom-status" when={presence.profile.custom != null}>{presence.profile.custom}</html:div>\r
      </html:div>\r
     </html:div>\r
     <Each items={if(args.showActivity, presence.activities, array())} as="activity" key={activity.key}>\r
      <activity activity={activity}/>\r
     </Each>\r
     <html:div class={connection}/>\r
     <Else>\r
      <html:div class={connection}/>\r
      <html:div class="discord-status-wrapper">\r
       <html:div class="discord-avatar">\r
        <html:div class="loading-placeholder" style="width:clamp(32px, 12vw, 48px); height:clamp(32px, 12vw, 48px); border-radius:50%;"/>\r
        <html:div class="loading-placeholder status-indicator" style="width:clamp(12px, 4vw, 16px); height:clamp(12px, 4vw, 16px); border-radius:50%;"/>\r
       </html:div>\r
       <html:div class="discord-info">\r
        <html:div class="discord-username loading-placeholder" style="width:60%; height:clamp(14px, 4vw, 16px); border-radius:4px;"/>\r
        <html:div class="discord-status-text loading-placeholder" style="width:40%; height:clamp(11px, 3.2vw, 13px); border-radius:4px; margin-top:4px;"/>\r
       </html:div>\r
      </html:div>\r
     </Else>\r
    </Choose>\r
   </Else>\r
  </Choose>\r
 </html:div>\r
 <html:div class="discord-tooltip"/>\r
</Component>\r
<Component name="activity" part={true}>\r
 <Arg name="activity" type="record" required={true}/>\r
 <Choose when={args.activity.application != null}>\r
  <Read name="icon" from="icon" application={args.activity.application}/>\r
  <card activity={args.activity} artwork={icon}/>\r
  <Else><card activity={args.activity} artwork={args.activity.artwork}/></Else>\r
 </Choose>\r
</Component>\r
<Component name="card" part={true}>\r
 <Arg name="activity" type="record" required={true}/>\r
 <Arg name="artwork" type="string"/>\r
 <html:div class="discord-activity-card" data-key={args.activity.key}>\r
  <Each items={array(args.artwork ?? "")} as="address" key={address}>\r
   <artwork address={address} title={args.activity.name}/>\r
  </Each>\r
  <html:div class="activity-info">\r
   <html:div class="activity-title">{args.activity.name}</html:div>\r
   <html:div class="activity-subtitle">{args.activity.subtitle}</html:div>\r
  </html:div>\r
  <html:div class="activity-controls">\r
   <timer when={args.activity.start != null} start={args.activity.start}/>\r
  </html:div>\r
 </html:div>\r
</Component>\r
<Component name="artwork" part={true}>\r
 <Arg name="address" type="string" required={true}/>\r
 <Arg name="title" type="string" required={true}/>\r
 <State name="loaded" initial={false}>\r
  <html:div class={if(loaded, "activity-artwork has-image", "activity-artwork")}>\r
   <html:img when={args.address != ""} src={args.address} alt={args.title + " artwork"} class={if(loaded, "loaded", null)}>\r
    <On event="load"><Invoke command="std/commit" location={state.loaded} operation="set" value={true}/></On>\r
   </html:img>\r
  </html:div>\r
 </State>\r
</Component>\r
<Component name="timer" part={true}>\r
 <Arg name="start" type="number" required={true}/>\r
 <Read name="now" from="obsidian/clock" interval={1000}/>\r
 <html:div class="activity-timer">{elapsed(args.start, now)}</html:div>\r
</Component>\r
` }, { "path": "discord/discord.css", "text": ".discord-status-container {\n    background: var(--background-secondary);\n    border: 1px solid var(--background-modifier-border);\n    border-radius: 12px;\n    padding: 8px;\n    font-family: var(--font-interface);\n    transition: all 0.2s ease;\n    max-width: 100%;\n    box-sizing: border-box;\n    container-type: inline-size;\n    min-height: 64px;\n    display: flex;\n    flex-direction: column;\n    justify-content: center;\n}\n\n/* Use CSS clamp for truly responsive height based on container width */\n.discord-status-container {\n    min-height: 72px;\n}\n\n/* Widget-space specific adjustments */\n.widget-content .discord-status-container {\n    min-height: clamp(48px, 12vw, 60px);\n}\n.discord-status-wrapper {\n    display: flex;\n    align-items: center;\n    gap: 3%;\n    width: 100%;\n}\n.discord-status-container.hide-profile .discord-status-wrapper {\n    display: none;\n}\n.discord-status-container.hide-profile {\n    padding: 0;\n    background: none;\n    border: none;\n}\n.discord-avatar {\n    position: relative;\n    flex-shrink: 0;\n}\n.discord-avatar img {\n    width: clamp(32px, 12vw, 48px);\n    height: clamp(32px, 12vw, 48px);\n    border-radius: 50%;\n    border: 2px solid var(--background-secondary);\n}\n.status-indicator {\n    position: absolute;\n    bottom: -2px;\n    right: -2px;\n    width: clamp(12px, 4vw, 16px);\n    height: clamp(12px, 4vw, 16px);\n    border-radius: 50%;\n    border: 3px solid var(--background-secondary);\n    box-shadow: 0 2px 4px rgba(0, 0, 0, 0.2);\n}\n.discord-info {\n    flex: 1;\n    min-width: 0;\n}\n@container (max-width: 200px) {\n    .discord-info {\n        display: none !important;\n    }\n    .activity-info {\n        display: none !important;\n    }\n    .discord-activity-card {\n        gap: 3%;\n    }\n    .activity-artwork {\n        flex: 1;\n        width: 50%;\n        height: 100%;\n        aspect-ratio: 1;\n    }\n    .activity-artwork img {\n        aspect-ratio: 1;\n        object-fit: cover;\n    }\n    .activity-controls {\n        flex: 1;\n        align-items: center !important;\n        justify-content: center;\n    }\n    .activity-timer {\n        font-size: clamp(12px, 4vw, 18px);\n        font-weight: 600;\n    }\n    .discord-avatar {\n        flex: 1;\n        display: flex;\n        align-items: center;\n        justify-content: center;\n        padding: 8px;\n    }\n    .discord-avatar img {\n        width: clamp(45px, 15vw, 65px);\n        height: clamp(45px, 15vw, 65px);\n        aspect-ratio: 1;\n    }\n    .discord-avatar .status-indicator {\n        position: absolute;\n        bottom: 6%;\n        right: 33%;\n    }\n}\n.discord-username {\n    font-weight: 600;\n    font-size: clamp(14px, 4vw, 16px);\n    color: var(--text-normal);\n    margin-bottom: 2px;\n    white-space: nowrap;\n    overflow: hidden;\n    text-overflow: ellipsis;\n}\n.discord-status-text {\n    font-size: clamp(11px, 3.2vw, 13px);\n    color: var(--text-muted);\n    margin-bottom: 4px;\n}\n.custom-status {\n    font-size: clamp(10px, 3vw, 12px);\n    color: var(--text-faint);\n    font-style: italic;\n    margin-top: 2px;\n}\n.discord-activity {\n    margin-top: 2%;\n    padding: 4px;\n    background: var(--background-primary);\n    border-radius: 8px;\n    border-left: 3px solid var(--interactive-accent);\n}\n.activity-name {\n    font-weight: 500;\n    font-size: 13px;\n    color: var(--text-normal);\n    margin-bottom: 2px;\n}\n.activity-details,\n.activity-state {\n    font-size: 11px;\n    color: var(--text-muted);\n    line-height: 1.3;\n}\n.discord-activity-card {\n    margin-top: 2%;\n    padding: 4px;\n    background: var(--background-secondary);\n    border-radius: 12px;\n    display: flex;\n    align-items: center;\n    gap: 3%;\n    position: relative;\n    overflow: hidden;\n}\n.activity-artwork {\n    width: clamp(32px, 10vw, 40px);\n    background: var(--background-primary);\n    border: 1px solid var(--background-modifier-border);\n    border-radius: 6px;\n    flex-shrink: 0;\n    display: flex;\n    align-items: center;\n    justify-content: center;\n    font-size: clamp(14px, 4.5vw, 18px);\n    color: var(--text-muted);\n    position: relative;\n    overflow: hidden;\n}\n.activity-artwork img {\n    width: 100%;\n    height: 100%;\n    object-fit: cover;\n    border-radius: 6px;\n    opacity: 0;\n    transition: opacity 0.3s ease;\n}\n.activity-artwork img.loaded {\n    opacity: 1;\n}\n.activity-artwork::after {\n    content: '\u266A';\n    position: absolute;\n    font-size: 14px;\n    color: var(--text-faint);\n    z-index: 1;\n    transition: opacity 0.3s ease;\n}\n.activity-artwork.has-image::after {\n    opacity: 0;\n}\n.activity-info {\n    flex: 1;\n    min-width: 0;\n    display: flex;\n    flex-direction: column;\n    gap: 2px;\n}\n.activity-title {\n    font-weight: 500;\n    font-size: clamp(12px, 3.5vw, 14px);\n    color: var(--text-normal);\n    white-space: nowrap;\n    overflow: hidden;\n    text-overflow: ellipsis;\n}\n.activity-subtitle {\n    font-size: clamp(10px, 3vw, 12px);\n    color: var(--text-muted);\n    white-space: nowrap;\n    overflow: hidden;\n    text-overflow: ellipsis;\n}\n.activity-controls {\n    display: flex;\n    flex-direction: column;\n    align-items: flex-end;\n    gap: 4px;\n    flex-shrink: 0;\n}\n.activity-timer {\n    color: var(--text-faint);\n    font-family: var(--font-interface);\n}\n.connection-status {\n    position: absolute;\n    top: 8px;\n    right: 8px;\n    width: 8px;\n    height: 8px;\n    border-radius: 50%;\n    background: var(--text-error);\n    transition: opacity 0.2s ease;\n    opacity: 0;\n}\n.connection-status.disconnected {\n    opacity: 1;\n}\n.loading-placeholder {\n    background: linear-gradient(\n        90deg,\n        var(--background-modifier-border) 25%,\n        transparent 37%,\n        var(--background-modifier-border) 63%\n    );\n    background-size: 400% 100%;\n    animation: loading 1.4s ease infinite;\n}\n@keyframes loading {\n    0% {\n        background-position: 100% 50%;\n    }\n    100% {\n        background-position: 0% 50%;\n    }\n}\n.discord-tooltip {\n    position: absolute;\n    background: var(--background-tooltip);\n    color: var(--text-on-accent);\n    padding: 8px 12px;\n    border-radius: 6px;\n    font-size: 12px;\n    white-space: nowrap;\n    z-index: 1000;\n    opacity: 0;\n    transition: opacity 0.2s ease;\n    pointer-events: none;\n    transform: translateX(-50%) translateY(-100%);\n    margin-top: -8px;\n    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);\n}\n" }] });
})();
