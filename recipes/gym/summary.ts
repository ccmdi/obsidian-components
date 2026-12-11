import { ExerciseData, WorkoutExercise, WorkoutFile, WorkoutRow } from './types';

export interface ExerciseSummary {
    name: string;
    sessions: number;
    completedSets: number;
    totalSets: number;
    maxReps: number;
    avgReps: number;
    maxWeight: number;
    lastPerformed: string | null;
}
export interface ExerciseProgress {
    name: string;
    sessions: number;
    maxRepsChange: number;
    avgRepsChange: number;
    weightChange: number;
    volumeTrend: string;
    lastWorkout: string | null;
}
export interface WorkoutSummary {
    date: string;
    routines: string | null;
    completedSets: number;
    totalSets: number;
}
export interface Summary {
    workouts: number;
    completedSets: number;
    totalSets: number;
    recentWorkouts: number;
    exercises: ExerciseSummary[];
    progress: ExerciseProgress[];
    latest: WorkoutSummary[];
}

/** Workout notes folded per exercise, newest note first by its name; the past 30 days end at `now`. */
export function summary(rows: WorkoutRow[], now: number): Summary {
    const workoutFiles: WorkoutFile[] = [];
    for (const row of [...rows].sort(
        (a, b) => new Date(String(b.name)).getTime() - new Date(String(a.name)).getTime(),
    )) {
        const exercises = row.exercises;
        if (exercises && exercises.length > 0)
            workoutFiles.push({ date: row.date as string, exercises, routines: row.routines });
    }

    const thirtyDaysAgo = new Date(now);
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

    const exerciseData: { [key: string]: ExerciseData } = {};
    let totalSetsCompleted = 0;

    workoutFiles.forEach(workout => {
        const workoutDate = new Date(workout.date + 'T00:00:00');
        const isRecent = workoutDate >= thirtyDaysAgo;

        workout.exercises.forEach((exercise: WorkoutExercise) => {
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
                        lastWorkout: null,
                    },
                };
            }

            const data = exerciseData[exercise.name];
            data.sessions++;
            data.lastPerformed =
                !data.lastPerformed || workout.date > data.lastPerformed ? workout.date : data.lastPerformed;

            if (isRecent) {
                data.recent30Days.sessions++;
                if (!data.recent30Days.firstWorkout || workoutDate < new Date(data.recent30Days.firstWorkout)) {
                    data.recent30Days.firstWorkout = workout.date;
                }
                if (!data.recent30Days.lastWorkout || workoutDate > new Date(data.recent30Days.lastWorkout)) {
                    data.recent30Days.lastWorkout = workout.date;
                }
            }

            exercise.sets.forEach(set => {
                data.totalSets++;
                if (isRecent) data.recent30Days.totalSets++;

                if (set.completed) {
                    data.completedSets++;
                    totalSetsCompleted++;

                    const reps = parseInt(set.actualReps || set.targetReps || '0');
                    if (reps > data.maxReps) data.maxReps = reps;

                    if (set.actualWeight || set.targetWeight) {
                        const weight = parseFloat(set.actualWeight || set.targetWeight);
                        if (!data.maxWeight || weight > data.maxWeight) {
                            data.maxWeight = weight;
                        }
                    }

                    data.repHistory.push(reps);

                    if (isRecent) {
                        data.recent30Days.completedSets++;
                        if (reps > data.recent30Days.maxReps) data.recent30Days.maxReps = reps;
                        data.recent30Days.repHistory.push(reps);

                        if (set.actualWeight || set.targetWeight) {
                            const weight = parseFloat(set.actualWeight || set.targetWeight);
                            if (!data.recent30Days.maxWeight || weight > data.recent30Days.maxWeight) {
                                data.recent30Days.maxWeight = weight;
                            }
                            data.recent30Days.weightHistory.push({
                                weight: weight,
                                date: workoutDate,
                                reps: reps,
                            });
                        }
                    }
                }
            });

            if (data.repHistory.length > 0) {
                data.avgReps = Math.round(data.repHistory.reduce((a, b) => a + b, 0) / data.repHistory.length);
            }
            if (data.recent30Days.repHistory.length > 0) {
                data.recent30Days.avgReps = Math.round(
                    data.recent30Days.repHistory.reduce((a, b) => a + b, 0) / data.recent30Days.repHistory.length,
                );
            }
        });
    });

    const progress = Object.values(exerciseData)
        .filter(ex => ex.recent30Days.sessions > 0)
        .map(exercise => {
            const recent = exercise.recent30Days;

            const midpoint = Math.floor(recent.repHistory.length / 2);
            const firstHalf = recent.repHistory.slice(0, midpoint);
            const secondHalf = recent.repHistory.slice(midpoint);

            const firstHalfAvg = firstHalf.length > 0 ? firstHalf.reduce((a, b) => a + b, 0) / firstHalf.length : 0;
            const secondHalfAvg = secondHalf.length > 0 ? secondHalf.reduce((a, b) => a + b, 0) / secondHalf.length : 0;

            const sortedWeights = [...recent.weightHistory].sort(
                (a, b) => new Date(a.date).getTime() - new Date(b.date).getTime(),
            );
            const firstWeight = sortedWeights.length > 0 ? sortedWeights[0].weight : 0;
            const lastWeight = sortedWeights.length > 0 ? sortedWeights[sortedWeights.length - 1].weight : 0;

            return {
                name: exercise.name,
                sessions: recent.sessions,
                maxRepsChange: recent.maxReps - (exercise.maxReps - recent.maxReps || 0),
                avgRepsChange: secondHalfAvg - firstHalfAvg,
                weightChange: lastWeight - firstWeight,
                volumeTrend:
                    secondHalf.length > firstHalf.length
                        ? 'Increasing'
                        : secondHalf.length < firstHalf.length
                          ? 'Decreasing'
                          : 'Stable',
                lastWorkout: recent.lastWorkout,
            };
        })
        .sort((a, b) => b.sessions - a.sessions);

    const latest = [...workoutFiles]
        .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
        .slice(0, 5)
        .map(workout => ({
            date: workout.date,
            routines: workout.routines ? workout.routines.map(r => r.name).join(', ') : null,
            completedSets: workout.exercises.reduce((sum, ex) => sum + ex.sets.filter(s => s.completed).length, 0),
            totalSets: workout.exercises.reduce((sum, ex) => sum + ex.sets.length, 0),
        }));

    return {
        workouts: workoutFiles.length,
        completedSets: totalSetsCompleted,
        totalSets: Object.values(exerciseData).reduce((sum, ex) => sum + ex.totalSets, 0),
        recentWorkouts: workoutFiles.filter(w => new Date(w.date) >= thirtyDaysAgo).length,
        exercises: Object.values(exerciseData)
            .sort((a, b) => b.sessions - a.sessions)
            .map(exercise => ({
                name: exercise.name,
                sessions: exercise.sessions,
                completedSets: exercise.completedSets,
                totalSets: exercise.totalSets,
                maxReps: exercise.maxReps,
                avgReps: exercise.avgReps,
                maxWeight: exercise.maxWeight,
                lastPerformed: exercise.lastPerformed,
            })),
        progress,
        latest,
    };
}
