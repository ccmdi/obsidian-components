import { NodeDriver } from '../../view/model';
import { Scripts } from './scripts';

export const CHART_JS = 'https://cdn.jsdelivr.net/npm/chart.js@4.6.2/dist/chart.umd.min.js';
export interface ChartInstance {
    data: unknown;
    update(): void;
    destroy(): void;
}
export type ChartLibrary = new (canvas: HTMLCanvasElement, configuration: Record<string, unknown>) => ChartInstance;

const BAR = 'rgba(54, 162, 235, 0.8)',
    REACHED = 'rgba(75, 192, 192, 0.8)';

type ChartWindow = Window & { Chart?: ChartLibrary };
/** The Chart.js on a document's window, else the pinned one once it has loaded there. */
export const chartLibrary =
    (scripts: Scripts) =>
    (doc: Document): ChartLibrary | Promise<ChartLibrary> => {
        const win = doc.defaultView as ChartWindow;
        return win.Chart ?? scripts.load(CHART_JS, doc).then(() => win.Chart!);
    };

function data(props: Record<string, unknown>): Record<string, unknown> {
    const values = props.values as number[],
        threshold = Number(props.threshold ?? 0);
    return {
        labels: props.labels,
        datasets: [
            {
                label: props.label,
                data: values,
                backgroundColor: threshold > 0 ? values.map(value => (value >= threshold ? REACHED : BAR)) : BAR,
            },
        ],
    };
}

/**
 * One series of values over labels as a Chart.js chart of a type, its bars at or over a positive threshold in a second colour, on a canvas
 * laid out at the size Chart.js gives it before the library arrives; new values redraw it in place, and the chart goes with the canvas.
 * A library that fails to load is reported as the block's error.
 */
export function chartElement(library: (doc: Document) => ChartLibrary | Promise<ChartLibrary>): NodeDriver {
    return {
        args: {
            type: { type: 'string', required: true, params: {} },
            label: { type: 'string', required: true, params: {} },
            labels: { type: 'list', required: true, params: {} },
            values: { type: 'list', required: true, params: {} },
            threshold: { type: 'number', required: false, params: {} },
        },
        make(props, owner, doc) {
            const canvas = doc.createElement('canvas');
            // Chart.js reads a placed canvas's default width; a canvas not yet placed must carry it to be sized the same.
            canvas.setAttribute('width', '300');
            canvas.style.setProperty('display', 'block');
            canvas.style.setProperty('box-sizing', 'border-box');
            let latest = props,
                chart: ChartInstance | undefined,
                Chart: ChartLibrary | undefined;
            const draw = () => {
                chart?.destroy();
                chart = new Chart!(canvas, {
                    type: latest.type,
                    data: data(latest),
                    options: {
                        responsive: true,
                        maintainAspectRatio: false,
                        scales: { y: { beginAtZero: true, grid: { color: 'rgba(255, 255, 255, 0.1)' } } },
                    },
                });
            };
            const arrive = (found: ChartLibrary) => {
                if (owner.disposed) return;
                Chart = found;
                draw();
            };
            owner.own(() => chart?.destroy());
            const found = library(doc);
            if (found instanceof Promise)
                found.then(arrive, error => {
                    if (!owner.disposed) owner.report(error);
                });
            else arrive(found);
            return {
                node: canvas,
                update(next) {
                    const retyped = next.type !== latest.type;
                    latest = next;
                    if (!chart) return;
                    if (retyped) return draw();
                    chart.data = data(next);
                    chart.update();
                },
            };
        },
    };
}
