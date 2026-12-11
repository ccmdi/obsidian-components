/** Scripts by address, each loaded once into a document for everyone who asks there; a load that fails is forgotten, so the next ask tries again. */
export class Scripts {
    private loads = new WeakMap<Document, Map<string, Promise<void>>>();
    load(url: string, doc: Document): Promise<void> {
        let loads = this.loads.get(doc);
        if (!loads) this.loads.set(doc, (loads = new Map()));
        let load = loads.get(url);
        if (!load)
            loads.set(
                url,
                (load = new Promise<void>((resolve, reject) => {
                    const script = doc.createElement('script');
                    script.src = url;
                    script.addEventListener('load', () => resolve());
                    script.addEventListener('error', () => {
                        loads!.delete(url);
                        script.remove();
                        reject(new Error(`Failed to load script: ${url}`));
                    });
                    doc.head.appendChild(script);
                })),
            );
        return load;
    }
}
