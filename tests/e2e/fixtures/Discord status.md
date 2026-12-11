---
e2e-held-at: 2031-06-14T10:09:30Z
---
# Discord status

Online, with a custom status and a game whose icon is read from Discord:

```component
<discord:status userId="100000000000000001"/>
```

Do not disturb, listening on Spotify, watching with external artwork, and a game without an icon:

```component
<discord:status userId="100000000000000002"/>
```

Idle, with no display name and no activity:

```component
<discord:status userId="100000000000000003"/>
```

Offline, with a game shown by its application asset:

```component
<discord:status userId="100000000000000004"/>
```

The profile hidden:

```component
<discord:status userId="100000000000000001" hideProfile={true}/>
```

Activities hidden:

```component
<discord:status userId="100000000000000002" showActivity={false}/>
```

A user Lanyard does not know:

```component
<discord:status userId="100000000000000005"/>
```

A user Lanyard has not answered for yet:

```component
<discord:status userId="100000000000000006"/>
```
