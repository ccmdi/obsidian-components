# Chores board with date-only due dates

```component
<Read name="rows" from="obsidian/rows" query="E2E fixtures/Kanban cards"/>
<kanban items={rows} dueDateProperty="day" showTags={false}/>
```
