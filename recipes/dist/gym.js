// gym recipe for the Components plugin. Copy into your vault's components folder.
(() => {
  // recipes/gym/summary.ts
  function summary(rows, now) {
    const workoutFiles = [];
    for (const row of [...rows].sort((a, b) => new Date(String(b.name)).getTime() - new Date(String(a.name)).getTime())) {
      const exercises = row.exercises;
      if (exercises && exercises.length > 0)
        workoutFiles.push({ date: row.date, exercises, routines: row.routines });
    }
    const thirtyDaysAgo = new Date(now);
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
    const exerciseData = {};
    let totalSetsCompleted = 0;
    workoutFiles.forEach((workout) => {
      const workoutDate = new Date(workout.date + "T00:00:00");
      const isRecent = workoutDate >= thirtyDaysAgo;
      workout.exercises.forEach((exercise) => {
        if (!exerciseData[exercise.name]) {
          exerciseData[exercise.name] = {
            name: exercise.name,
            totalSets: 0,
            completedSets: 0,
            sessions: 0,
            lastPerformed: null,
            maxReps: 0,
            maxWeight: 0,
            avgReps: 0,
            repHistory: [],
            recent30Days: {
              sessions: 0,
              completedSets: 0,
              totalSets: 0,
              maxReps: 0,
              maxWeight: 0,
              avgReps: 0,
              repHistory: [],
              weightHistory: [],
              firstWorkout: null,
              lastWorkout: null
            }
          };
        }
        const data = exerciseData[exercise.name];
        data.sessions++;
        data.lastPerformed = !data.lastPerformed || workout.date > data.lastPerformed ? workout.date : data.lastPerformed;
        if (isRecent) {
          data.recent30Days.sessions++;
          if (!data.recent30Days.firstWorkout || workoutDate < new Date(data.recent30Days.firstWorkout)) {
            data.recent30Days.firstWorkout = workout.date;
          }
          if (!data.recent30Days.lastWorkout || workoutDate > new Date(data.recent30Days.lastWorkout)) {
            data.recent30Days.lastWorkout = workout.date;
          }
        }
        exercise.sets.forEach((set) => {
          data.totalSets++;
          if (isRecent)
            data.recent30Days.totalSets++;
          if (set.completed) {
            data.completedSets++;
            totalSetsCompleted++;
            const reps = parseInt(set.actualReps || set.targetReps || "0");
            if (reps > data.maxReps)
              data.maxReps = reps;
            if (set.actualWeight || set.targetWeight) {
              const weight = parseFloat(set.actualWeight || set.targetWeight);
              if (!data.maxWeight || weight > data.maxWeight) {
                data.maxWeight = weight;
              }
            }
            data.repHistory.push(reps);
            if (isRecent) {
              data.recent30Days.completedSets++;
              if (reps > data.recent30Days.maxReps)
                data.recent30Days.maxReps = reps;
              data.recent30Days.repHistory.push(reps);
              if (set.actualWeight || set.targetWeight) {
                const weight = parseFloat(set.actualWeight || set.targetWeight);
                if (!data.recent30Days.maxWeight || weight > data.recent30Days.maxWeight) {
                  data.recent30Days.maxWeight = weight;
                }
                data.recent30Days.weightHistory.push({
                  weight,
                  date: workoutDate,
                  reps
                });
              }
            }
          }
        });
        if (data.repHistory.length > 0) {
          data.avgReps = Math.round(data.repHistory.reduce((a, b) => a + b, 0) / data.repHistory.length);
        }
        if (data.recent30Days.repHistory.length > 0) {
          data.recent30Days.avgReps = Math.round(data.recent30Days.repHistory.reduce((a, b) => a + b, 0) / data.recent30Days.repHistory.length);
        }
      });
    });
    const progress = Object.values(exerciseData).filter((ex) => ex.recent30Days.sessions > 0).map((exercise) => {
      const recent = exercise.recent30Days;
      const midpoint = Math.floor(recent.repHistory.length / 2);
      const firstHalf = recent.repHistory.slice(0, midpoint);
      const secondHalf = recent.repHistory.slice(midpoint);
      const firstHalfAvg = firstHalf.length > 0 ? firstHalf.reduce((a, b) => a + b, 0) / firstHalf.length : 0;
      const secondHalfAvg = secondHalf.length > 0 ? secondHalf.reduce((a, b) => a + b, 0) / secondHalf.length : 0;
      const sortedWeights = [...recent.weightHistory].sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
      const firstWeight = sortedWeights.length > 0 ? sortedWeights[0].weight : 0;
      const lastWeight = sortedWeights.length > 0 ? sortedWeights[sortedWeights.length - 1].weight : 0;
      return {
        name: exercise.name,
        sessions: recent.sessions,
        maxRepsChange: recent.maxReps - (exercise.maxReps - recent.maxReps || 0),
        avgRepsChange: secondHalfAvg - firstHalfAvg,
        weightChange: lastWeight - firstWeight,
        volumeTrend: secondHalf.length > firstHalf.length ? "Increasing" : secondHalf.length < firstHalf.length ? "Decreasing" : "Stable",
        lastWorkout: recent.lastWorkout
      };
    }).sort((a, b) => b.sessions - a.sessions);
    const latest = [...workoutFiles].sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()).slice(0, 5).map((workout) => ({
      date: workout.date,
      routines: workout.routines ? workout.routines.map((r) => r.name).join(", ") : null,
      completedSets: workout.exercises.reduce((sum, ex) => sum + ex.sets.filter((s) => s.completed).length, 0),
      totalSets: workout.exercises.reduce((sum, ex) => sum + ex.sets.length, 0)
    }));
    return {
      workouts: workoutFiles.length,
      completedSets: totalSetsCompleted,
      totalSets: Object.values(exerciseData).reduce((sum, ex) => sum + ex.totalSets, 0),
      recentWorkouts: workoutFiles.filter((w) => new Date(w.date) >= thirtyDaysAgo).length,
      exercises: Object.values(exerciseData).sort((a, b) => b.sessions - a.sessions).map((exercise) => ({
        name: exercise.name,
        sessions: exercise.sessions,
        completedSets: exercise.completedSets,
        totalSets: exercise.totalSets,
        maxReps: exercise.maxReps,
        avgReps: exercise.avgReps,
        maxWeight: exercise.maxWeight,
        lastPerformed: exercise.lastPerformed
      })),
      progress,
      latest
    };
  }

  // recipes/gym/index.ts
  var recipe = () => ({
    functions: {
      summary: { parameters: ["rows", "now"], invoke: ({ rows, now }) => summary(rows, Number(now)) }
    }
  });
  var gym_default = recipe;

  // recipes/gym/gym.package.ts
  api.install({ ...gym_default({ app }), namespace: "gym", sources: [{ "path": "gym/gym.component", "text": '<Component name="frame">\r\n <Arg name="header" type="view"/>\r\n <Arg name="content" type="view"/>\r\n <html:div class="gym-routine-container">\r\n  <Slot name="header"/>\r\n  <html:div class="gym-routine-main"><Slot name="content"/></html:div>\r\n </html:div>\r\n</Component>\r\n<Component name="section">\r\n <Arg name="title" type="string" required={true}/>\r\n <Arg name="content" type="view"/>\r\n <html:div class="gym-routine-view-section">\r\n  <html:h3 class="gym-section-title">{args.title}</html:h3>\r\n  <Slot name="content"/>\r\n </html:div>\r\n</Component>\r\n<Component name="table">\r\n <Arg name="head" type="view"/>\r\n <Arg name="content" type="view"/>\r\n <html:div class="gym-routine-table-container">\r\n  <html:table class="gym-routine-table">\r\n   <html:thead><html:tr><Slot name="head"/></html:tr></html:thead>\r\n   <html:tbody><Slot name="content"/></html:tbody>\r\n  </html:table>\r\n </html:div>\r\n</Component>\r\n<Component name="otherwise">\r\n <Arg name="value" type="any"/>\r\n <Arg name="fallback" type="string" required={true}/>\r\n {if(text(args.value) != null && args.value != 0 && args.value != false, args.value, args.fallback)}\r\n</Component>\r\n\r\n<Component name="workout-tracker">\r\n <Read name="stored" from="obsidian/propertyLocation" path={host.path} property="exercises"/>\r\n <Let name="exercises" value={list(stored.value)}/>\r\n <html:p when={length(exercises) == 0}>No exercises found for today</html:p>\r\n <frame when={length(exercises) > 0}>\r\n  <Each items={distinct(exercises, "routine")} as="routine" key={routine}>\r\n   <section title={routine}>\r\n    <table>\r\n     <template:head>\r\n      <html:th class="exercise-name">Exercise</html:th>\r\n      <html:th class="set-number">Set</html:th>\r\n      <html:th class="reps-cell">Reps</html:th>\r\n      <html:th class="weight-cell">Weight</html:th>\r\n      <html:th class="complete-cell">\u2713</html:th>\r\n     </template:head>\r\n     <Each items={exercises} as="exercise" index="e" key={e}>\r\n      <Choose when={text(exercise.routine) == routine}>\r\n       <Each items={exercise.sets} as="set" index="s" key={s}>\r\n        <Let name="marks" value={classes(if(set.completed, "completed"), if(s == 0, "exercise-start"))}/>\r\n        <html:tr class={if(marks != "", marks, null)}>\r\n         <html:td class="exercise-name" rowspan={length(exercise.sets)} when={s == 0}>{exercise.name}</html:td>\r\n         <html:td class="set-number">{set.setNumber}</html:td>\r\n         <html:td class="reps-cell">\r\n          <set-field value={set.actualReps} target={set.targetReps}>\r\n           <On event="change"><Invoke command="std/commit" location={stored} operation="set" path={array(e, "sets", s, "actualReps")} value={event.text}/></On>\r\n          </set-field>\r\n         </html:td>\r\n         <html:td class="weight-cell">\r\n          <set-field value={set.actualWeight} target={set.targetWeight}>\r\n           <On event="change"><Invoke command="std/commit" location={stored} operation="set" path={array(e, "sets", s, "actualWeight")} value={event.text}/></On>\r\n          </set-field>\r\n         </html:td>\r\n         <html:td class="complete-cell">\r\n          <html:div class="checkbox-wrap">\r\n           <html:input type="checkbox" checked={if(set.completed, true, false)}>\r\n            <On event="change"><Invoke command="std/commit" location={stored} operation="set" path={array(e, "sets", s, "completed")} value={event.checked}/></On>\r\n           </html:input>\r\n          </html:div>\r\n         </html:td>\r\n        </html:tr>\r\n       </Each>\r\n      </Choose>\r\n     </Each>\r\n    </table>\r\n   </section>\r\n  </Each>\r\n </frame>\r\n</Component>\r\n<Component name="set-field">\r\n <Arg name="value" type="any"/>\r\n <Arg name="target" type="any"/>\r\n <Arg name="change" type="action"/>\r\n <html:input type="number" value={args.value} placeholder={text(args.target)} inputmode="numeric">\r\n  <On event="change"><Invoke action={args.change}/></On>\r\n </html:input>\r\n</Component>\r\n\r\n<Component name="routine-menu">\r\n <Read name="stored" from="obsidian/propertyLocation" path={host.path} property="routines"/>\r\n <Let name="routines" value={list(stored.value)}/>\r\n <State name="screen" initial="list">\r\n  <State name="chosen" initial={null}>\r\n   <State name="draft" initial={null}>\r\n    <frame>\r\n     <template:header>\r\n      <html:div class="gym-routine-header">\r\n       <html:div class="empty-column"/>\r\n       <html:h2>Gym Routines</html:h2>\r\n       <html:button class="add-routine-btn">\r\n        <On event="click">\r\n         <Invoke command="obsidian/uniqueId"/>\r\n         <Then as="id"/>\r\n         <Invoke command="std/commit" location={state.draft} operation="set" value={record("id", id, "name", "", "days", list(null), "exercises", list(null))}/>\r\n         <Invoke command="std/commit" location={state.chosen} operation="set" value={null}/>\r\n         <Invoke command="std/commit" location={state.screen} operation="set" value="form"/>\r\n        </On>+</html:button>\r\n      </html:div>\r\n     </template:header>\r\n     <Choose when={screen == "form"}>\r\n      <routine-form draft={state.draft} editing={chosen != null}>\r\n       <On event="back"><Invoke command="std/commit" location={state.screen} operation="set" value="list"/></On>\r\n       <On event="save">\r\n        <Choose when={trim(draft.name) == ""}>\r\n         <Invoke command="obsidian/notice" message="Please enter a routine name"/>\r\n         <Else>\r\n          <Invoke command="std/commit" location={stored} operation="set"\r\n           value={if(chosen != null, setIn(routines, setIn(draft, trim(draft.name), "name"), chosen), append(routines, setIn(draft, trim(draft.name), "name")))}/>\r\n          <Invoke command="std/commit" location={state.screen} operation="set" value="list"/>\r\n         </Else>\r\n        </Choose>\r\n       </On>\r\n       <On event="delete">\r\n        <Invoke command="std/commit" location={stored} operation="set" value={removeAt(routines, chosen)}/>\r\n        <Invoke command="std/commit" location={state.screen} operation="set" value="list"/>\r\n        <Invoke command="obsidian/notice" message="Routine deleted"/>\r\n       </On>\r\n      </routine-form>\r\n      <Else>\r\n       <Choose when={screen == "view"}>\r\n        <routine-view routine={at(routines, chosen)}>\r\n         <On event="back"><Invoke command="std/commit" location={state.screen} operation="set" value="list"/></On>\r\n         <On event="edit">\r\n          <Invoke command="std/commit" location={state.draft} operation="set" value={at(routines, chosen)}/>\r\n          <Invoke command="std/commit" location={state.screen} operation="set" value="form"/>\r\n         </On>\r\n        </routine-view>\r\n        <Else>\r\n         <html:div class="gym-routine-empty" when={length(routines) == 0}><html:p>No routines yet. Create your first workout routine!</html:p></html:div>\r\n         <html:div class="gym-routines-list" when={length(routines) > 0}>\r\n          <Each items={routines} as="routine" index="i" key={i}>\r\n           <routine-card routine={routine}>\r\n            <On event="open">\r\n             <Invoke command="std/commit" location={state.chosen} operation="set" value={i}/>\r\n             <Invoke command="std/commit" location={state.screen} operation="set" value="view"/>\r\n            </On>\r\n            <On event="edit">\r\n             <Invoke command="std/commit" location={state.draft} operation="set" value={routine}/>\r\n             <Invoke command="std/commit" location={state.chosen} operation="set" value={i}/>\r\n             <Invoke command="std/commit" location={state.screen} operation="set" value="form"/>\r\n            </On>\r\n           </routine-card>\r\n          </Each>\r\n         </html:div>\r\n        </Else>\r\n       </Choose>\r\n      </Else>\r\n     </Choose>\r\n    </frame>\r\n   </State>\r\n  </State>\r\n </State>\r\n</Component>\r\n<Component name="routine-card">\r\n <Arg name="routine" type="record" required={true}/>\r\n <Arg name="open" type="action"/>\r\n <Arg name="edit" type="action"/>\r\n <html:div class="gym-routine-card">\r\n  <On event="click"><Invoke action={args.open}/></On>\r\n  <html:div class="gym-routine-card-header">\r\n   <html:h3>{args.routine.name}</html:h3>\r\n   <html:button class="edit-btn"><On event="click"><Invoke action={args.edit}/></On>Edit</html:button>\r\n  </html:div>\r\n  <html:div class="info"><html:strong>Days: </html:strong>{if(length(args.routine.days) > 0, join(args.routine.days, ", "), "No days selected")}</html:div>\r\n  <html:div class="info"><html:strong>Exercises: </html:strong>{length(args.routine.exercises) + " exercises"}</html:div>\r\n </html:div>\r\n</Component>\r\n<Component name="routine-view">\r\n <Arg name="routine" type="record" required={true}/>\r\n <Arg name="back" type="action"/>\r\n <Arg name="edit" type="action"/>\r\n <html:div class="gym-routine-view">\r\n  <html:div class="gym-routine-view-header">\r\n   <html:div class="gym-routine-view-header-left">\r\n    <html:button class="back-btn"><On event="click"><Invoke action={args.back}/></On>\u2190</html:button>\r\n    <html:h3>{args.routine.name}</html:h3>\r\n   </html:div>\r\n   <html:button class="edit-btn"><On event="click"><Invoke action={args.edit}/></On>Edit Routine</html:button>\r\n  </html:div>\r\n  <html:div class="gym-routine-view-content">\r\n   <html:div class="gym-routine-view-section">\r\n    <html:h4>Schedule</html:h4>\r\n    <html:div class="schedule-info"><html:strong>Days: </html:strong>{if(length(args.routine.days) > 0, join(args.routine.days, ", "), "No days scheduled")}</html:div>\r\n   </html:div>\r\n   <table when={length(args.routine.exercises) > 0}>\r\n    <template:head><html:th>Exercise</html:th><html:th>Sets</html:th><html:th>Reps</html:th><html:th>Weight</html:th></template:head>\r\n    <Each items={args.routine.exercises} as="exercise" key={index}>\r\n     <html:tr>\r\n      <html:td><otherwise value={exercise.name} fallback="Unnamed exercise"/></html:td>\r\n      <html:td><otherwise value={exercise.sets} fallback="-"/></html:td>\r\n      <html:td><otherwise value={exercise.reps} fallback="-"/></html:td>\r\n      <html:td><otherwise value={exercise.weight} fallback="-"/></html:td>\r\n     </html:tr>\r\n    </Each>\r\n   </table>\r\n   <html:div class="gym-routine-view-empty" when={length(args.routine.exercises) == 0}>No exercises in this routine yet.</html:div>\r\n  </html:div>\r\n </html:div>\r\n</Component>\r\n<Component name="routine-form">\r\n <Arg name="draft" type="record" required={true}/>\r\n <Arg name="editing" type="boolean" default={false}/>\r\n <Arg name="back" type="action"/>\r\n <Arg name="save" type="action"/>\r\n <Arg name="delete" type="action"/>\r\n <Let name="routine" value={args.draft.value}/>\r\n <html:div class="gym-routine-form">\r\n  <html:div class="gym-routine-form-header">\r\n   <html:button class="back-btn"><On event="click"><Invoke action={args.back}/></On>\u2190</html:button>\r\n   <html:h3>{if(args.editing, "Edit Routine", "Create New Routine")}</html:h3>\r\n  </html:div>\r\n  <html:div class="gym-routine-form-content">\r\n   <html:div class="gym-routine-form-section">\r\n    <html:label>Routine Name</html:label>\r\n    <html:input type="text" value={routine.name} placeholder="Enter routine name...">\r\n     <On event="input"><Invoke command="std/commit" location={args.draft} operation="set" path={array("name")} value={event.text}/></On>\r\n    </html:input>\r\n   </html:div>\r\n   <html:div class="gym-routine-form-section">\r\n    <html:label>Days of the Week</html:label>\r\n    <html:div class="gym-routine-days">\r\n     <day-button letter="M" day="Mon" draft={args.draft}/>\r\n     <day-button letter="T" day="Tue" draft={args.draft}/>\r\n     <day-button letter="W" day="Wed" draft={args.draft}/>\r\n     <day-button letter="T" day="Thu" draft={args.draft}/>\r\n     <day-button letter="F" day="Fri" draft={args.draft}/>\r\n     <day-button letter="S" day="Sat" draft={args.draft}/>\r\n     <day-button letter="S" day="Sun" draft={args.draft}/>\r\n    </html:div>\r\n   </html:div>\r\n   <html:div class="gym-routine-form-section">\r\n    <html:div class="gym-routine-exercises-header">\r\n     <html:div/>\r\n     <html:label>Exercises</html:label>\r\n     <html:button class="add-exercise-btn">\r\n      <On event="click"><Invoke command="std/commit" location={args.draft} operation="set"\r\n       value={setIn(routine, append(routine.exercises, record("name", "", "sets", "", "reps", "", "weight", "")), "exercises")}/></On>+</html:button>\r\n    </html:div>\r\n    <html:div>\r\n     <html:div class="gym-routine-exercises-empty" when={length(routine.exercises) == 0}>No exercises added yet.</html:div>\r\n     <Each items={routine.exercises} as="exercise" index="i" key={i}>\r\n      <html:div class="gym-routine-exercise-row">\r\n       <exercise-field draft={args.draft} index={i} field="name" type="text" placeholder="Exercise name" value={exercise.name}/>\r\n       <exercise-field draft={args.draft} index={i} field="sets" type="number" placeholder="Sets" value={exercise.sets}/>\r\n       <exercise-field draft={args.draft} index={i} field="reps" type="number" placeholder="Reps" value={exercise.reps}/>\r\n       <exercise-field draft={args.draft} index={i} field="weight" type="text" placeholder="Weight" value={exercise.weight}/>\r\n       <html:button class="remove-btn">\r\n        <On event="click"><Invoke command="std/commit" location={args.draft} operation="set" value={setIn(routine, removeAt(routine.exercises, i), "exercises")}/></On>\xD7</html:button>\r\n      </html:div>\r\n     </Each>\r\n    </html:div>\r\n   </html:div>\r\n   <html:div class="gym-routine-form-buttons">\r\n    <html:button class="save-btn"><On event="click"><Invoke action={args.save}/></On>{if(args.editing, "Update Routine", "Create Routine")}</html:button>\r\n    <html:button class="delete-btn" when={args.editing}><On event="click"><Invoke action={args.delete}/></On>Delete</html:button>\r\n   </html:div>\r\n  </html:div>\r\n </html:div>\r\n</Component>\r\n<Component name="day-button">\r\n <Arg name="letter" type="string" required={true}/>\r\n <Arg name="day" type="string" required={true}/>\r\n <Arg name="draft" type="record" required={true}/>\r\n <Let name="days" value={args.draft.value.days}/>\r\n <html:button class={if(includes(days, args.day), "selected", null)}>\r\n  <On event="click"><Invoke command="std/commit" location={args.draft} operation="set"\r\n   value={setIn(args.draft.value, if(includes(days, args.day), removeAt(days, indexOf(days, args.day)), append(days, args.day)), "days")}/></On>\r\n  {args.letter}\r\n </html:button>\r\n</Component>\r\n<Component name="exercise-field">\r\n <Arg name="draft" type="record" required={true}/>\r\n <Arg name="index" type="number" required={true}/>\r\n <Arg name="field" type="string" required={true}/>\r\n <Arg name="type" type="string" required={true}/>\r\n <Arg name="placeholder" type="string" required={true}/>\r\n <Arg name="value" type="any"/>\r\n <html:input type={args.type} value={args.value} placeholder={args.placeholder}>\r\n  <On event="change"><Invoke command="std/commit" location={args.draft} operation="set" path={array("exercises", args.index, args.field)} value={event.text}/></On>\r\n </html:input>\r\n</Component>\r\n\r\n<Component name="stats">\r\n <Arg name="query" type="string" required={true}/>\r\n <Read name="rows" from="obsidian/rows" query={args.query}/>\r\n <Read name="now" from="obsidian/clock" interval={60000}/>\r\n <Let name="figures" value={summary(rows, now)}/>\r\n <Let name="steadiest" value={at(figures.exercises, 0)}/>\r\n <html:p when={figures.workouts == 0}>No workout data found</html:p>\r\n <frame when={figures.workouts > 0}>\r\n  <template:header>\r\n   <html:div class="gym-routine-header"><html:div/><html:h2>Exercise Analytics</html:h2><html:div/></html:div>\r\n  </template:header>\r\n  <section title="Summary Stats">\r\n   <html:div class="gym-stats-grid">\r\n    <stat value={figures.workouts} label="Total Workouts"/>\r\n    <stat value={figures.completedSets} label="Total Sets Completed"/>\r\n    <stat value={length(figures.exercises)} label="Unique Exercises"/>\r\n    <stat value={round(figures.completedSets / figures.totalSets * 100) + "%"} label="Completion Rate"/>\r\n    <stat value={round(figures.recentWorkouts / 30 * 7 * 10) / 10 + "/week"} label="Weekly Frequency (30d)"/>\r\n    <stat value={if(text(steadiest.name) != null, steadiest.name, "None")} label="Most Consistent Exercise"/>\r\n   </html:div>\r\n  </section>\r\n  <section title="Past 30 Days Progress">\r\n   <table>\r\n    <template:head>\r\n     <html:th>Exercise</html:th><html:th>Sessions</html:th><html:th>Max Reps \u0394</html:th><html:th>Avg Reps \u0394</html:th>\r\n     <html:th>Max Weight \u0394</html:th><html:th>Volume Trend</html:th><html:th>Last Session</html:th>\r\n    </template:head>\r\n    <Each items={figures.progress} as="exercise" key={index}>\r\n     <html:tr>\r\n      <html:td class="text-left">{exercise.name}</html:td>\r\n      <html:td>{exercise.sessions}</html:td>\r\n      <html:td><change value={exercise.maxRepsChange}/></html:td>\r\n      <html:td><change value={exercise.avgRepsChange} suffix=" reps"/></html:td>\r\n      <html:td><change value={exercise.weightChange} suffix="lbs" places={1}/></html:td>\r\n      <html:td>{exercise.volumeTrend}</html:td>\r\n      <html:td>{if(exercise.lastWorkout, obsidian:dateFormat(exercise.lastWorkout, "MMM D"), "Never")}</html:td>\r\n     </html:tr>\r\n    </Each>\r\n    <html:tr when={length(figures.progress) == 0}><html:td class="no-data-cell" colspan="7">No exercise data found for the past 30 days</html:td></html:tr>\r\n   </table>\r\n  </section>\r\n  <section title="Exercise Breakdown">\r\n   <table>\r\n    <template:head>\r\n     <html:th>Exercise</html:th><html:th>Sessions</html:th><html:th>Sets Complete</html:th><html:th>Completion %</html:th>\r\n     <html:th>Max Reps</html:th><html:th>Avg Reps</html:th><html:th>Max Weight</html:th><html:th>Last Done</html:th>\r\n    </template:head>\r\n    <Each items={figures.exercises} as="exercise" key={index}>\r\n     <html:tr>\r\n      <html:td class="text-left">{exercise.name}</html:td>\r\n      <html:td>{exercise.sessions}</html:td>\r\n      <html:td>{exercise.completedSets + "/" + exercise.totalSets}</html:td>\r\n      <html:td>{round(exercise.completedSets / exercise.totalSets * 100) + "%"}</html:td>\r\n      <html:td><otherwise value={exercise.maxReps} fallback="-"/></html:td>\r\n      <html:td><otherwise value={exercise.avgReps} fallback="-"/></html:td>\r\n      <html:td><otherwise value={exercise.maxWeight} fallback="-"/></html:td>\r\n      <html:td>{if(exercise.lastPerformed, obsidian:dateFormat(exercise.lastPerformed, "MMM D"), "Never")}</html:td>\r\n     </html:tr>\r\n    </Each>\r\n   </table>\r\n  </section>\r\n  <section title="Recent Activity">\r\n   <Each items={figures.latest} as="workout" key={index}>\r\n    <html:div class="gym-workout-card">\r\n     <html:div class="gym-workout-date">{obsidian:dateFormat(workout.date, "MMMM D, YYYY")}</html:div>\r\n     <html:div class="gym-workout-routine">{"Routine: " + (workout.routines ?? "Unknown")}</html:div>\r\n     <html:div class="gym-workout-sets">{workout.completedSets + "/" + workout.totalSets + " sets completed (" + round(workout.completedSets / workout.totalSets * 100) + "%)"}</html:div>\r\n    </html:div>\r\n   </Each>\r\n  </section>\r\n </frame>\r\n</Component>\r\n<Component name="stat">\r\n <Arg name="value" type="any"/>\r\n <Arg name="label" type="string" required={true}/>\r\n <html:div class="gym-stat-card">\r\n  <html:div class="gym-stat-value">{args.value}</html:div>\r\n  <html:div class="gym-stat-label">{args.label}</html:div>\r\n </html:div>\r\n</Component>\r\n<Component name="change">\r\n <Arg name="value" type="any"/>\r\n <Arg name="suffix" type="string" default=""/>\r\n <Arg name="places" type="number" default={0}/>\r\n <html:span class={if(args.value > 0, "gym-change-positive", if(args.value < 0, "gym-change-negative", "gym-change-neutral"))}>\r\n  <Choose when={args.value == 0}>&#8212;<Else>{if(args.value > 0, "+", "") + fixed(args.value, args.places) + args.suffix}</Else></Choose>\r\n </html:span>\r\n</Component>\r\n' }, { "path": "gym/gym.css", "text": `/* Fix empty cell height issues */\r
.gym-routine-container td > span > ul {\r
    margin: 0 !important;\r
    padding: 0 !important;\r
    height: 0 !important;\r
    min-height: 0 !important;\r
    line-height: 0 !important;\r
    display: none !important;\r
}\r
\r
/* Main container */\r
.gym-routine-container {\r
    width: 100%;\r
    margin: 0;\r
    padding: 20px;\r
    background: var(--background-secondary);\r
    border-radius: 12px;\r
    border: 1px solid var(--background-modifier-border);\r
    font-family: var(--font-interface);\r
    color: var(--text-normal);\r
    box-sizing: border-box;\r
}\r
\r
/* Header */\r
.gym-routine-header {\r
    display: grid;\r
    grid-template-columns: 32px 1fr 32px;\r
    align-items: center;\r
    margin-bottom: 20px;\r
    padding-bottom: 15px;\r
    border-bottom: 2px solid var(--background-modifier-border);\r
}\r
\r
.gym-routine-header h2 {\r
    margin: 0;\r
    color: var(--text-accent);\r
    font-size: 24px;\r
    text-align: center;\r
    grid-column: 2;\r
}\r
\r
.gym-routine-header button {\r
    background: var(--interactive-accent);\r
    color: var(--text-on-accent);\r
    border: none;\r
    padding: 10px;\r
    border-radius: 6px;\r
    cursor: pointer;\r
    font-weight: bold;\r
    transition: opacity 0.2s;\r
    width: 32px;\r
    height: 32px;\r
    display: flex;\r
    align-items: center;\r
    justify-content: center;\r
    font-size: 18px;\r
    grid-column: 3;\r
}\r
\r
.gym-routine-header button:hover {\r
    opacity: 0.8;\r
}\r
\r
/* Main content */\r
.gym-routine-main {\r
    height: 100%;\r
    min-height: 300px;\r
    overflow-y: auto;\r
    overflow-x: hidden;\r
    margin: auto;\r
}\r
\r
/* Empty state */\r
.gym-routine-empty {\r
    text-align: center;\r
    padding: 60px 20px;\r
    color: var(--text-muted);\r
    font-size: 18px;\r
}\r
\r
/* Routines list */\r
.gym-routines-list {\r
    display: grid;\r
    gap: 15px;\r
    grid-template-columns: 1fr 1fr;\r
    justify-content: start;\r
    align-content: start;\r
}\r
\r
/* Routine card */\r
.gym-routine-card {\r
    background: var(--background-secondary);\r
    border: 1px solid var(--background-modifier-border);\r
    border-radius: 8px;\r
    padding: 20px;\r
    cursor: pointer;\r
    transition: all 0.2s;\r
    position: relative;\r
}\r
\r
.gym-routine-card:hover:not(:has(.edit-btn:hover)) {\r
    border-color: var(--interactive-accent);\r
    background: var(--background-modifier-hover);\r
}\r
\r
.gym-routine-card-header {\r
    display: flex;\r
    justify-content: space-between;\r
    align-items: start;\r
    margin-bottom: 15px;\r
}\r
\r
.gym-routine-card h3 {\r
    margin: 0;\r
    color: var(--text-accent);\r
    font-size: 20px;\r
}\r
\r
.gym-routine-card .edit-btn {\r
    background: var(--interactive-accent);\r
    color: var(--text-on-accent);\r
    border: none;\r
    padding: 5px 10px;\r
    border-radius: 4px;\r
    cursor: pointer;\r
    font-size: 12px;\r
    transition: opacity 0.2s;\r
}\r
\r
.gym-routine-card .edit-btn:hover {\r
    opacity: 0.8;\r
}\r
\r
.gym-routine-card .info {\r
    color: #bbb;\r
    margin-bottom: 15px;\r
}\r
\r
/* Form styles */\r
.gym-routine-form {\r
    max-width: 600px;\r
    margin: 0 auto;\r
}\r
\r
.gym-routine-form-header {\r
    display: flex;\r
    align-items: center;\r
    margin-bottom: 30px;\r
}\r
\r
.gym-routine-form .back-btn {\r
    background: var(--interactive-accent);\r
    color: var(--text-on-accent);\r
    border: none;\r
    padding: 8px 12px;\r
    border-radius: 4px;\r
    cursor: pointer;\r
    margin-right: 15px;\r
    font-size: 16px;\r
    transition: opacity 0.2s;\r
}\r
\r
.gym-routine-form .back-btn:hover {\r
    opacity: 0.8;\r
}\r
\r
.gym-routine-form h3 {\r
    margin: 0;\r
    color: var(--text-accent);\r
    font-size: 22px;\r
}\r
\r
.gym-routine-form-content {\r
    background: var(--background-modifier-form-field);\r
    padding: 25px;\r
    border-radius: 8px;\r
    border: 1px solid var(--background-modifier-border);\r
}\r
\r
/* Form sections */\r
.gym-routine-form-section {\r
    margin-bottom: 25px;\r
}\r
\r
.gym-routine-form label {\r
    display: block;\r
    margin-bottom: 8px;\r
    color: #ccc;\r
    font-weight: bold;\r
}\r
\r
.gym-routine-form input[type="text"],\r
.gym-routine-form input[type="number"] {\r
    width: 100%;\r
    padding: 12px;\r
    border: 1px solid #555;\r
    border-radius: 6px;\r
    background: #1a1a1a;\r
    color: #e0e0e0;\r
    font-size: 16px;\r
    box-sizing: border-box;\r
}\r
\r
/* Days selector */\r
.gym-routine-days {\r
    display: flex;\r
    gap: 4px;\r
    flex-wrap: nowrap;\r
}\r
\r
.gym-routine-days button {\r
    padding: 8px 12px;\r
    border: 1px solid var(--background-modifier-border);\r
    border-radius: 4px;\r
    background: var(--background-modifier-form-field);\r
    color: var(--text-normal);\r
    cursor: pointer;\r
    transition: opacity 0.2s;\r
    font-size: 14px;\r
    font-weight: bold;\r
    flex: 1;\r
    min-width: 0;\r
}\r
\r
.gym-routine-days button:hover {\r
    opacity: 0.8;\r
}\r
\r
.gym-routine-days button.selected {\r
    background: var(--interactive-accent);\r
    border-color: var(--interactive-accent);\r
    color: var(--text-on-accent);\r
}\r
\r
/* Exercises section */\r
.gym-routine-exercises-header {\r
    display: grid;\r
    grid-template-columns: 24px 1fr 24px;\r
    align-items: center;\r
    margin-bottom: 15px;\r
}\r
\r
.gym-routine-exercises-header label {\r
    color: #ccc;\r
    font-weight: bold;\r
    text-align: center;\r
    grid-column: 2;\r
}\r
\r
.gym-routine-exercises-header .add-exercise-btn {\r
    background: var(--interactive-accent);\r
    color: var(--text-on-accent);\r
    border: none;\r
    padding: 4px;\r
    border-radius: 4px;\r
    cursor: pointer;\r
    font-size: 14px;\r
    font-weight: bold;\r
    width: 24px;\r
    height: 24px;\r
    display: flex;\r
    align-items: center;\r
    justify-content: center;\r
    grid-column: 3;\r
    transition: opacity 0.2s;\r
}\r
\r
.gym-routine-exercises-header .add-exercise-btn:hover {\r
    opacity: 0.8;\r
}\r
\r
/* Exercise rows */\r
.gym-routine-exercise-row {\r
    display: grid;\r
    grid-template-columns: 0.4fr 0.25fr 0.25fr 0.25fr 0.1fr;\r
    gap: 12px;\r
    align-items: center;\r
    padding: 12px;\r
    background: var(--background-modifier-form-field);\r
    border: 1px solid var(--background-modifier-border);\r
    border-radius: 6px;\r
    margin-bottom: 10px;\r
}\r
\r
.gym-routine-exercise-row input {\r
    padding: 8px;\r
    border: 1px solid var(--background-modifier-border);\r
    border-radius: 4px;\r
    background: var(--background-primary);\r
    color: var(--text-normal);\r
    width: 100%;\r
    box-sizing: border-box;\r
    min-width: 0;\r
}\r
\r
.gym-routine-exercise-row .remove-btn {\r
    background: var(--background-modifier-form-field);\r
    color: var(--text-normal);\r
    border: 1px solid var(--background-modifier-border);\r
    padding: 8px;\r
    border-radius: 4px;\r
    cursor: pointer;\r
    width: 100%;\r
    height: 1fr;\r
    display: flex;\r
    align-items: center;\r
    justify-content: center;\r
    font-size: 16px;\r
    font-weight: bold;\r
    box-sizing: border-box;\r
    transition: opacity 0.2s;\r
}\r
\r
.gym-routine-exercise-row .remove-btn:hover {\r
    opacity: 0.7;\r
}\r
\r
/* Exercise empty state */\r
.gym-routine-exercises-empty {\r
    text-align: center;\r
    padding: 30px;\r
    color: var(--text-muted);\r
    border: 2px dashed var(--background-modifier-border);\r
    border-radius: 6px;\r
}\r
\r
/* Form buttons */\r
.gym-routine-form-buttons {\r
    display: flex;\r
    gap: 15px;\r
    margin-top: 30px;\r
}\r
\r
.gym-routine-form-buttons button {\r
    border: none;\r
    padding: 12px 30px;\r
    border-radius: 6px;\r
    cursor: pointer;\r
    font-weight: bold;\r
    font-size: 16px;\r
    transition: opacity 0.2s;\r
}\r
\r
.gym-routine-form-buttons button:hover {\r
    opacity: 0.8;\r
}\r
\r
.gym-routine-form-buttons .save-btn {\r
    background: var(--interactive-accent);\r
    color: var(--text-on-accent);\r
    flex: 1;\r
}\r
\r
.gym-routine-form-buttons .delete-btn {\r
    background: var(--background-modifier-form-field);\r
    color: var(--text-normal);\r
    border: 1px solid var(--background-modifier-border);\r
}\r
\r
/* View routine styles */\r
.gym-routine-view {\r
    max-width: 700px;\r
    margin: 0 auto;\r
}\r
\r
.gym-routine-view-header {\r
    display: flex;\r
    align-items: center;\r
    justify-content: space-between;\r
    margin-bottom: 30px;\r
}\r
\r
.gym-routine-view-header-left {\r
    display: flex;\r
    align-items: center;\r
}\r
\r
.gym-routine-view .back-btn {\r
    background: var(--interactive-accent);\r
    color: var(--text-on-accent);\r
    border: none;\r
    padding: 8px 12px;\r
    border-radius: 4px;\r
    cursor: pointer;\r
    margin-right: 15px;\r
    font-size: 16px;\r
    transition: opacity 0.2s;\r
}\r
\r
.gym-routine-view .back-btn:hover {\r
    opacity: 0.8;\r
}\r
\r
.gym-routine-view h3 {\r
    margin: 0;\r
    color: var(--text-accent);\r
    font-size: 24px;\r
}\r
\r
.gym-routine-view .edit-btn {\r
    background: var(--interactive-accent);\r
    color: var(--text-on-accent);\r
    border: none;\r
    padding: 10px 20px;\r
    border-radius: 6px;\r
    cursor: pointer;\r
    font-weight: bold;\r
    transition: opacity 0.2s;\r
}\r
\r
.gym-routine-view .edit-btn:hover {\r
    opacity: 0.8;\r
}\r
\r
.gym-routine-view-content {\r
    background: var(--background-modifier-form-field);\r
    padding: 25px;\r
    border-radius: 8px;\r
    border: 1px solid var(--background-modifier-border);\r
}\r
\r
.gym-routine-view-section {\r
    margin-bottom: 25px;\r
}\r
\r
.gym-routine-view h4 {\r
    color: var(--text-accent);\r
    margin-bottom: 10px;\r
}\r
\r
.gym-routine-view .schedule-info {\r
    color: var(--text-muted);\r
}\r
\r
/* Table styles */\r
.gym-routine-container .gym-routine-table-container {\r
    overflow-x: auto;\r
}\r
\r
.gym-routine-container .gym-routine-table {\r
    width: 100% !important;\r
    table-layout: fixed;\r
    border-collapse: collapse;\r
    background: var(--background-primary);\r
    overflow: hidden;\r
}\r
\r
.gym-routine-container .gym-routine-table thead tr {\r
    border-bottom: 2px solid var(--background-modifier-border);\r
}\r
\r
.gym-routine-container .gym-routine-table th {\r
    padding: 8px 6px;\r
    color: var(--text-accent);\r
    font-weight: bold;\r
    font-size: 13px;\r
    text-align: center;\r
}\r
\r
.gym-routine-container .gym-routine-table tr {\r
    height: auto;\r
    line-height: 1.2;\r
}\r
\r
.gym-routine-container .gym-routine-table td {\r
    padding: 4px 6px;\r
    color: var(--text-normal);\r
    vertical-align: middle;\r
    line-height: 1.2;\r
    text-align: center;\r
}\r
\r
/* Tracker column widths; all five sized so the name can't absorb the slack */\r
.gym-routine-container .gym-routine-table .exercise-name { width: 30%; }\r
.gym-routine-container .gym-routine-table .set-number { width: 10%; }\r
.gym-routine-container .gym-routine-table .reps-cell,\r
.gym-routine-container .gym-routine-table .weight-cell { width: 22%; }\r
.gym-routine-container .gym-routine-table .complete-cell { width: 16%; }\r
\r
.gym-routine-container .gym-routine-table td.exercise-name {\r
    font-weight: 500;\r
    white-space: normal;\r
    overflow-wrap: anywhere;\r
    background: var(--background-primary);\r
}\r
\r
.gym-routine-container .gym-routine-table tr.exercise-start td {\r
    border-top: 2px solid var(--background-modifier-border) !important;\r
}\r
\r
/* View empty state */\r
.gym-routine-view-empty {\r
    text-align: center;\r
    padding: 30px;\r
    color: var(--text-muted);\r
    border: 2px dashed #444;\r
    border-radius: 6px;\r
}\r
\r
.gym-routine-container .gym-routine-table td,\r
.gym-routine-container .gym-routine-table th {\r
    border: 1px solid var(--background-modifier-border) !important;\r
}\r
\r
.gym-routine-container h3 {\r
    margin-top: 0px !important;\r
}\r
\r
.gym-routine-view-section > div > span:first-child {\r
    display: none !important;\r
}\r
\r
/* Section titles */\r
.gym-section-title {\r
    color: var(--text-accent);\r
    margin-bottom: 15px;\r
    margin-top: 0;\r
}\r
\r
/* Completed row; excludes the rowspan'd name cell, which spans sets of mixed state */\r
.gym-routine-container .gym-routine-table tr.completed td:not(.exercise-name) {\r
    background: hsla(var(--accent-h), var(--accent-s), var(--accent-l), 0.16);\r
}\r
\r
/* Table inputs */\r
.gym-routine-container .gym-routine-table input[type="number"],\r
.gym-routine-container .gym-routine-table input[type="text"] {\r
    border: 1px solid var(--background-modifier-border);\r
    background: var(--background-primary);\r
    color: var(--text-normal);\r
    display: block;\r
    width: 100%;\r
    max-width: 5.5em;\r
    margin: 0 auto;\r
    text-align: center;\r
    padding: 4px;\r
    box-sizing: border-box;\r
}\r
\r
/* Flex centring rather than inline alignment, so neither baseline nor the\r
   margin-inline-end core puts on every checkbox can pull the box off centre. */\r
.gym-routine-container .gym-routine-table .checkbox-wrap {\r
    display: flex;\r
    align-items: center;\r
    justify-content: center;\r
}\r
\r
.gym-routine-container .gym-routine-table .checkbox-wrap input[type="checkbox"] {\r
    cursor: pointer;\r
    accent-color: var(--interactive-accent);\r
    margin: 0;\r
    top: 0;\r
    left: 0;\r
}\r
\r
/* Stats grid */\r
.gym-stats-grid {\r
    display: grid;\r
    grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));\r
    gap: 15px;\r
    margin-bottom: 30px;\r
}\r
\r
/* Stat card */\r
.gym-stat-card {\r
    background: var(--background-primary);\r
    border: 1px solid var(--background-modifier-border);\r
    border-radius: 6px;\r
    padding: 15px;\r
    text-align: center;\r
}\r
\r
.gym-stat-value {\r
    font-size: 24px;\r
    font-weight: bold;\r
    color: var(--text-accent);\r
    margin-bottom: 5px;\r
}\r
\r
.gym-stat-label {\r
    color: var(--text-muted);\r
    font-size: 14px;\r
}\r
\r
/* Workout card */\r
.gym-workout-card {\r
    background: var(--background-primary);\r
    border: 1px solid var(--background-modifier-border);\r
    border-radius: 6px;\r
    padding: 15px;\r
    margin-bottom: 10px;\r
}\r
\r
.gym-workout-date {\r
    font-weight: bold;\r
    color: var(--text-accent);\r
    margin-bottom: 8px;\r
}\r
\r
.gym-workout-routine {\r
    color: var(--text-muted);\r
    font-size: 14px;\r
    margin-bottom: 8px;\r
}\r
\r
.gym-workout-sets {\r
    color: var(--text-normal);\r
    font-size: 14px;\r
}\r
\r
/* Change indicators */\r
.gym-change-positive {\r
    color: #4CAF50;\r
}\r
\r
.gym-change-negative {\r
    color: #F44336;\r
}\r
\r
.gym-change-neutral {\r
    color: var(--text-muted);\r
}\r
\r
/* Table cell alignment */\r
.gym-routine-container .gym-routine-table td.text-left {\r
    text-align: left;\r
}\r
\r
/* No data row */\r
.gym-routine-container .gym-routine-table .no-data-cell {\r
    padding: 20px;\r
    text-align: center;\r
    color: var(--text-muted);\r
}\r
\r
/* Mobile horizontal scroll */\r
@media (max-width: 768px) {\r
    .el-pre:has(.gym-routine-table) {\r
        width: 95% !important;\r
        max-width: 95% !important;\r
    }\r
\r
    .el-pre:has(.gym-routine-container) {\r
        width: 95% !important;\r
        max-width: 95% !important;\r
    }\r
\r
    .gym-routine-container {\r
        padding: 12px;\r
    }\r
\r
    .gym-routine-container .gym-routine-table th,\r
    .gym-routine-container .gym-routine-table td {\r
        padding: 4px 3px;\r
        font-size: 13px;\r
    }\r
\r
    /* Drives core's width/height and the tick together; hardcoding the box\r
       decouples it from the marker and lands the tick high and left. */\r
    .gym-routine-container .gym-routine-table {\r
        --checkbox-size: 22px;\r
    }\r
}\r
` }] });
})();
