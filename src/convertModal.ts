// Asks how to open a note that is not a mind map yet: converting in place
// rewrites it on the first save, a copy leaves it untouched.
import { App, Modal, Setting } from 'obsidian';
import { t } from './i18n.ts';
import type { MapdownSettings } from './settings.ts';
import { DOM } from './view/contract.ts';

type ConvertChoice = 'in-place' | 'copy';
type ConversionDefaults = Pick<MapdownSettings, 'headLevel' | 'backupOnConvert'>;

export function askConvertMode(
    app: App,
    noteName: string,
    defaults?: ConversionDefaults,
    copyOnly = false,
): Promise<{ choice: ConvertChoice; defaults?: ConversionDefaults } | null> {
    return new Promise((resolve) => {
        let choice: ConvertChoice | null = null;
        const draft = defaults && { ...defaults };
        const modal = new Modal(app);
        modal.modalEl.addClass(DOM.convertModal);
        modal.titleEl.setText(t(copyOnly ? 'Save as a new mind map' : 'Open as a mind map?'));
        modal.contentEl.createEl('p', { text: t(copyOnly ? 'Convert copy explanation' : 'Convert note explanation', noteName) });
        if (draft) {
            modal.contentEl.createEl('p', { text: t('Conversion defaults explanation') });
            new Setting(modal.contentEl)
                .setName(t('set-headLevel'))
                .setDesc(t('set-headLevel-desc'))
                .addDropdown((d) => {
                    d.selectEl.setAttribute('data-convert-setting', 'headLevel');
                    for (let i = 0; i <= 6; i++) d.addOption(String(i), String(i));
                    d.setValue(String(draft.headLevel)).onChange((value) => { draft.headLevel = Number(value); });
                });
            new Setting(modal.contentEl)
                .setName(t('set-backupOnConvert'))
                .setDesc(t('set-backupOnConvert-desc'))
                .addToggle((toggle) => {
                    toggle.toggleEl.setAttribute('data-convert-setting', 'backupOnConvert');
                    toggle.setValue(draft.backupOnConvert).onChange((value) => { draft.backupOnConvert = value; });
                });
        }
        const buttons = new Setting(modal.contentEl)
            .addButton((b) => b.setButtonText(t('Cancel')).onClick(() => modal.close()).buttonEl.setAttribute(DOM.actionAttr, 'cancel'))
            .addButton((b) => {
                b.setButtonText(t('Save as a new mind map')).onClick(() => {
                    choice = 'copy';
                    modal.close();
                });
                if (copyOnly) b.setCta();
                b.buttonEl.setAttribute(DOM.actionAttr, 'save-as-new');
            });
        if (!copyOnly) {
            buttons.addButton((b) => b.setButtonText(t('Convert this note')).setCta().onClick(() => {
                choice = 'in-place';
                modal.close();
            }).buttonEl.setAttribute(DOM.actionAttr, 'convert'));
        }
        modal.onClose = () => resolve(choice === null ? null : { choice, defaults: draft });
        modal.open();
    });
}
