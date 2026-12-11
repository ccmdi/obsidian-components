# Chores board with options

```component
<Read name="rows" from="obsidian/rows" query="E2E fixtures/Kanban cards"/>
<kanban items={rows} columns="todo:Later:#c33,in-progress,done::,blocked:Stuck:var(--text-faint)" sortBy="name" limit={2} showCount={false} scrollable={false} showCover={true} showTags={false}/>
```

```component
<Read name="rows" from="obsidian/rows" query="(E2E fixtures/Kanban cards) &amp;&amp; (file.hasTag(&quot;errand&quot;))"/>
<kanban items={rows} sortBy="dueDate" showDescription={false} showPriority={false}/>
```

```component
<Read name="rows" from="obsidian/rows" query="E2E fixtures/Kanban cards"/>
<kanban items={rows} statusProperty="stage" sortBy="mtime" showDueDate={false} showCover={true}/>
```
