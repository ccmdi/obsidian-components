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
  var colors = { online: "#23a55a", idle: "#f0b232", dnd: "#f23f43" };
  var kinds = { 0: "Playing", 1: "Streaming", 2: "Listening to", 3: "Watching", 5: "Competing in" };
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
    const status = presence2.discord_status;
    return {
      profile: {
        name: user.display_name || user.username,
        avatar: `https://cdn.discordapp.com/avatars/${userId}/${user.avatar}.png?size=128`,
        alt: `${user.username}'s avatar`,
        status: status.charAt(0).toUpperCase() + status.slice(1),
        color: (_a = colors[status]) != null ? _a : "#80848e",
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
      (0, import_obsidian.requestUrl)({ url: `https://discord.com/api/v10/applications/${application}/rpc` }).then((response) => {
        var _a;
        return ((_a = response.json) == null ? void 0 : _a.icon) ? `https://cdn.discordapp.com/app-icons/${application}/${response.json.icon}.png` : null;
      }).catch(() => null).then((address) => sink.ready(address));
    }
  };
  function elapsed(start, now) {
    const seconds = Math.floor((now - start) / 1e3), minutes = Math.floor(seconds / 60), hours = Math.floor(minutes / 60);
    const pad = (value) => String(value).padStart(2, "0");
    return hours > 0 ? `${hours}:${pad(minutes % 60)}:${pad(seconds % 60)}` : `${minutes}:${pad(seconds % 60)}`;
  }
  var recipe = () => ({
    resources: { presence, icon },
    functions: { elapsed: { parameters: ["start", "now"], invoke: ({ start, now }) => elapsed(Number(start), Number(now)) } }
  });
  var discord_default = recipe;

  // recipes/discord/discord.package.ts
  api.install({ ...discord_default({ app }), namespace: "discord", sources: [{ "path": "discord/discord.component", "text": `<Component name="status" description="Show a Discord user's status and activity">
 <Arg name="userId" type="string" required={true}/>
 <Arg name="showActivity" type="boolean" default={true}/>
 <Arg name="hideProfile" type="boolean" default={false}/>
 <Host css:position="relative"/>
 <Read name="presence" from="presence" userId={args.userId}/>
 <Let name="connection" value={if(presence.connected, "connection-status", "connection-status disconnected")}/>
 <html:div class={if(args.hideProfile, "discord-status-container hide-profile", "discord-status-container")}>
  <Choose when={presence.problem != null}>
   <html:div class="discord-error" style="color: var(--text-error); padding: 16px; text-align: center; background: var(--background-secondary); border: 1px solid var(--background-modifier-border); border-radius: 12px;">{"\u274C " + presence.problem}</html:div>
   <Else>
    <Choose when={presence.profile != null}>
     <html:div class="discord-status-wrapper">
      <html:div class="discord-avatar">
       <html:img src={presence.profile.avatar} alt={presence.profile.alt}/>
       <html:div class="status-indicator" css:background-color={presence.profile.color}/>
      </html:div>
      <html:div class="discord-info">
       <html:div class="discord-username">{presence.profile.name}</html:div>
       <html:div class="discord-status-text">{presence.profile.status}</html:div>
       <html:div class="custom-status" when={presence.profile.custom != null}>{presence.profile.custom}</html:div>
      </html:div>
     </html:div>
     <Each items={if(args.showActivity, presence.activities, array())} as="activity" key={activity.key}>
      <activity activity={activity}/>
     </Each>
     <html:div class={connection}/>
     <Else>
      <html:div class={connection}/>
      <html:div class="discord-status-wrapper">
       <html:div class="discord-avatar">
        <html:div class="loading-placeholder" style="width:clamp(32px, 12vw, 48px); height:clamp(32px, 12vw, 48px); border-radius:50%;"/>
        <html:div class="loading-placeholder status-indicator" style="width:clamp(12px, 4vw, 16px); height:clamp(12px, 4vw, 16px); border-radius:50%;"/>
       </html:div>
       <html:div class="discord-info">
        <html:div class="discord-username loading-placeholder" style="width:60%; height:clamp(14px, 4vw, 16px); border-radius:4px;"/>
        <html:div class="discord-status-text loading-placeholder" style="width:40%; height:clamp(11px, 3.2vw, 13px); border-radius:4px; margin-top:4px;"/>
       </html:div>
      </html:div>
     </Else>
    </Choose>
   </Else>
  </Choose>
 </html:div>
 <html:div class="discord-tooltip"/>
</Component>
<Component name="activity">
 <Arg name="activity" type="record" required={true}/>
 <Choose when={args.activity.application != null}>
  <Read name="icon" from="icon" application={args.activity.application}/>
  <card activity={args.activity} artwork={icon}/>
  <Else><card activity={args.activity} artwork={args.activity.artwork}/></Else>
 </Choose>
</Component>
<Component name="card">
 <Arg name="activity" type="record" required={true}/>
 <Arg name="artwork" type="string"/>
 <html:div class="discord-activity-card" data-key={args.activity.key}>
  <Each items={array(args.artwork ?? "")} as="address" key={address}>
   <artwork address={address} title={args.activity.name}/>
  </Each>
  <html:div class="activity-info">
   <html:div class="activity-title">{args.activity.name}</html:div>
   <html:div class="activity-subtitle">{args.activity.subtitle}</html:div>
  </html:div>
  <html:div class="activity-controls">
   <timer when={args.activity.start != null} start={args.activity.start}/>
  </html:div>
 </html:div>
</Component>
<Component name="artwork">
 <Arg name="address" type="string" required={true}/>
 <Arg name="title" type="string" required={true}/>
 <State name="loaded" initial={false}>
  <html:div class={if(loaded, "activity-artwork has-image", "activity-artwork")}>
   <html:img when={args.address != ""} src={args.address} alt={args.title + " artwork"} class={if(loaded, "loaded", null)}>
    <On event="load"><Invoke command="std/commit" location={state.loaded} operation="set" value={true}/></On>
   </html:img>
  </html:div>
 </State>
</Component>
<Component name="timer">
 <Arg name="start" type="number" required={true}/>
 <Read name="now" from="obsidian/clock" interval={1000}/>
 <html:div class="activity-timer">{elapsed(args.start, now)}</html:div>
</Component>
` }, { "path": "discord/discord.css", "text": ".discord-status-container {\r\n    background: var(--background-secondary);\r\n    border: 1px solid var(--background-modifier-border);\r\n    border-radius: 12px;\r\n    padding: 8px;\r\n    font-family: var(--font-interface);\r\n    transition: all 0.2s ease;\r\n    max-width: 100%;\r\n    box-sizing: border-box;\r\n    container-type: inline-size;\r\n    min-height: 64px;\r\n    display: flex;\r\n    flex-direction: column;\r\n    justify-content: center;\r\n}\r\n\r\n/* Use CSS clamp for truly responsive height based on container width */\r\n.discord-status-container {\r\n    min-height: 72px;\r\n}\r\n\r\n/* Widget-space specific adjustments */\r\n.widget-content .discord-status-container {\r\n    min-height: clamp(48px, 12vw, 60px);\r\n}\r\n.discord-status-wrapper {\r\n    display: flex;\r\n    align-items: center;\r\n    gap: 3%;\r\n    width: 100%;\r\n}\r\n.discord-status-container.hide-profile .discord-status-wrapper {\r\n    display: none;\r\n}\r\n.discord-status-container.hide-profile {\r\n    padding: 0;\r\n    background: none;\r\n    border: none;\r\n}\r\n.discord-avatar {\r\n    position: relative;\r\n    flex-shrink: 0;\r\n}\r\n.discord-avatar img {\r\n    width: clamp(32px, 12vw, 48px);\r\n    height: clamp(32px, 12vw, 48px);\r\n    border-radius: 50%;\r\n    border: 2px solid var(--background-secondary);\r\n}\r\n.status-indicator {\r\n    position: absolute;\r\n    bottom: -2px;\r\n    right: -2px;\r\n    width: clamp(12px, 4vw, 16px);\r\n    height: clamp(12px, 4vw, 16px);\r\n    border-radius: 50%;\r\n    border: 3px solid var(--background-secondary);\r\n    box-shadow: 0 2px 4px rgba(0,0,0,0.2);\r\n}\r\n.discord-info {\r\n    flex: 1;\r\n    min-width: 0;\r\n}\r\n@container (max-width: 200px) {\r\n    .discord-info {\r\n        display: none !important;\r\n    }\r\n    .activity-info {\r\n        display: none !important;\r\n    }\r\n    .discord-activity-card {\r\n        gap: 3%;\r\n    }\r\n    .activity-artwork {\r\n        flex: 1;\r\n        width: 50%;\r\n        height: 100%;\r\n        aspect-ratio: 1;\r\n    }\r\n    .activity-artwork img {\r\n        aspect-ratio: 1;\r\n        object-fit: cover;\r\n    }\r\n    .activity-controls {\r\n        flex: 1;\r\n        align-items: center !important;\r\n        justify-content: center;\r\n    }\r\n    .activity-timer {\r\n        font-size: clamp(12px, 4vw, 18px);\r\n        font-weight: 600;\r\n    }\r\n    .discord-avatar {\r\n        flex: 1;\r\n        display: flex;\r\n        align-items: center;\r\n        justify-content: center;\r\n        padding: 8px;\r\n    }\r\n    .discord-avatar img {\r\n        width: clamp(45px, 15vw, 65px);\r\n        height: clamp(45px, 15vw, 65px);\r\n        aspect-ratio: 1;\r\n    }\r\n    .discord-avatar .status-indicator {\r\n        position: absolute;\r\n        bottom: 6%;\r\n        right: 33%;\r\n    }\r\n}\r\n.discord-username {\r\n    font-weight: 600;\r\n    font-size: clamp(14px, 4vw, 16px);\r\n    color: var(--text-normal);\r\n    margin-bottom: 2px;\r\n    white-space: nowrap;\r\n    overflow: hidden;\r\n    text-overflow: ellipsis;\r\n}\r\n.discord-status-text {\r\n    font-size: clamp(11px, 3.2vw, 13px);\r\n    color: var(--text-muted);\r\n    margin-bottom: 4px;\r\n}\r\n.custom-status {\r\n    font-size: clamp(10px, 3vw, 12px);\r\n    color: var(--text-faint);\r\n    font-style: italic;\r\n    margin-top: 2px;\r\n}\r\n.discord-activity {\r\n    margin-top: 2%;\r\n    padding: 4px;\r\n    background: var(--background-primary);\r\n    border-radius: 8px;\r\n    border-left: 3px solid var(--interactive-accent);\r\n}\r\n.activity-name {\r\n    font-weight: 500;\r\n    font-size: 13px;\r\n    color: var(--text-normal);\r\n    margin-bottom: 2px;\r\n}\r\n.activity-details, .activity-state {\r\n    font-size: 11px;\r\n    color: var(--text-muted);\r\n    line-height: 1.3;\r\n}\r\n.discord-activity-card {\r\n    margin-top: 2%;\r\n    padding: 4px;\r\n    background: var(--background-secondary);\r\n    border-radius: 12px;\r\n    display: flex;\r\n    align-items: center;\r\n    gap: 3%;\r\n    position: relative;\r\n    overflow: hidden;\r\n}\r\n.activity-artwork {\r\n    width: clamp(32px, 10vw, 40px);\r\n    background: var(--background-primary);\r\n    border: 1px solid var(--background-modifier-border);\r\n    border-radius: 6px;\r\n    flex-shrink: 0;\r\n    display: flex;\r\n    align-items: center;\r\n    justify-content: center;\r\n    font-size: clamp(14px, 4.5vw, 18px);\r\n    color: var(--text-muted);\r\n    position: relative;\r\n    overflow: hidden;\r\n}\r\n.activity-artwork img {\r\n    width: 100%;\r\n    height: 100%;\r\n    object-fit: cover;\r\n    border-radius: 6px;\r\n    opacity: 0;\r\n    transition: opacity 0.3s ease;\r\n}\r\n.activity-artwork img.loaded {\r\n    opacity: 1;\r\n}\r\n.activity-artwork::after {\r\n    content: '\u266A';\r\n    position: absolute;\r\n    font-size: 14px;\r\n    color: var(--text-faint);\r\n    z-index: 1;\r\n    transition: opacity 0.3s ease;\r\n}\r\n.activity-artwork.has-image::after {\r\n    opacity: 0;\r\n}\r\n.activity-info {\r\n    flex: 1;\r\n    min-width: 0;\r\n    display: flex;\r\n    flex-direction: column;\r\n    gap: 2px;\r\n}\r\n.activity-title {\r\n    font-weight: 500;\r\n    font-size: clamp(12px, 3.5vw, 14px);\r\n    color: var(--text-normal);\r\n    white-space: nowrap;\r\n    overflow: hidden;\r\n    text-overflow: ellipsis;\r\n}\r\n.activity-subtitle {\r\n    font-size: clamp(10px, 3vw, 12px);\r\n    color: var(--text-muted);\r\n    white-space: nowrap;\r\n    overflow: hidden;\r\n    text-overflow: ellipsis;\r\n}\r\n.activity-controls {\r\n    display: flex;\r\n    flex-direction: column;\r\n    align-items: flex-end;\r\n    gap: 4px;\r\n    flex-shrink: 0;\r\n}\r\n.activity-timer {\r\n    color: var(--text-faint);\r\n    font-family: var(--font-interface);\r\n}\r\n.connection-status {\r\n    position: absolute;\r\n    top: 8px;\r\n    right: 8px;\r\n    width: 8px;\r\n    height: 8px;\r\n    border-radius: 50%;\r\n    background: var(--text-error);\r\n    transition: opacity 0.2s ease;\r\n    opacity: 0;\r\n}\r\n.connection-status.disconnected {\r\n    opacity: 1;\r\n}\r\n.loading-placeholder {\r\n    background: linear-gradient(90deg, var(--background-modifier-border) 25%, transparent 37%, var(--background-modifier-border) 63%);\r\n    background-size: 400% 100%;\r\n    animation: loading 1.4s ease infinite;\r\n}\r\n@keyframes loading {\r\n    0% { background-position: 100% 50%; }\r\n    100% { background-position: 0% 50%; }\r\n}\r\n.discord-tooltip {\r\n    position: absolute;\r\n    background: var(--background-tooltip);\r\n    color: var(--text-on-accent);\r\n    padding: 8px 12px;\r\n    border-radius: 6px;\r\n    font-size: 12px;\r\n    white-space: nowrap;\r\n    z-index: 1000;\r\n    opacity: 0;\r\n    transition: opacity 0.2s ease;\r\n    pointer-events: none;\r\n    transform: translateX(-50%) translateY(-100%);\r\n    margin-top: -8px;\r\n    box-shadow: 0 4px 12px rgba(0,0,0,0.15);\r\n}\r\n" }] });
})();
