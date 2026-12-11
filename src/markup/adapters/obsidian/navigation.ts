import { App, TFile } from 'obsidian';

export async function useTemplate(
    app: App,
    templatePath: string,
    folderPath: string,
    targetName: string,
): Promise<void> {
    const fullPath = folderPath ? `${folderPath}/${targetName}.md` : `${targetName}.md`;
    const fileExists = app.vault.getAbstractFileByPath(fullPath);

    if (!fileExists) {
        const tp = app.plugins.plugins['templater-obsidian']?.templater?.current_functions_object;
        if (tp && templatePath) {
            const templateFile = tp.file.find_tfile(templatePath);
            if (templateFile) {
                await tp.file.create_new(templateFile, targetName, true, folderPath);
            } else {
                await app.vault.create(fullPath, '');
            }
        } else {
            const templateFile = templatePath ? app.vault.getFileByPath(templatePath) : null;
            const content = templateFile ? await app.vault.read(templateFile) : '';
            await app.vault.create(fullPath, content);
        }
    }

    const pathTFile = app.vault.getFileByPath(fullPath);
    if (pathTFile) {
        await app.workspace.getLeaf(false).openFile(pathTFile);
    }
}

export async function useNavigation(app: App, filePath: string, isNewTab = false): Promise<void> {
    const file = app.vault.getAbstractFileByPath(filePath);
    if (file instanceof TFile) {
        await app.workspace.getLeaf(isNewTab).openFile(file);
    }
}
